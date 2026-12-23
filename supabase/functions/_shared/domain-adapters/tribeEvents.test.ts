/**
 * Unit tests for the WordPress "The Events Calendar" REST adapter.
 * Run with: `deno test --allow-none supabase/functions/_shared/domain-adapters/tribeEvents.test.ts`
 *
 * `globalThis.fetch` is stubbed, so no network access is needed. The payloads
 * below match the plugin's documented /wp-json/tribe/events/v1/events response
 * shape, including the awkward bits: HTML entities in titles, `image: false`
 * when no featured image is set, a `venue` that can arrive as an object or an
 * array, all-day events, and a non-JSON 200 from a site without the plugin.
 */
import { normalizeStartDate, tribeEventsAdapter } from "./tribeEvents.ts";
import { parseEventDateTime } from "../eventDateTime.ts";
import { createDedupIndex, type ExistingEvent } from "../eventDedup.ts";
import { clearKnownVenuesCache, findKnownVenue, ingestCoordinates } from "../knownVenues.ts";
import botanicalGarden from "./fixtures/dmbotanicalgarden.json" with { type: "json" };
import artCenter from "./fixtures/desmoinesartcenter.json" with { type: "json" };
import historyFarms from "./fixtures/livinghistoryfarms.json" with { type: "json" };

function assert(cond: boolean, msg: string): void {
  if (!cond) throw new Error(`assertion failed: ${msg}`);
}

type Handler = (url: string) => { status: number; body: string; json?: boolean };

/** Swap in a fetch stub for the duration of `run`. */
async function withFetch<T>(handler: Handler, run: () => Promise<T>): Promise<T> {
  const original = globalThis.fetch;
  globalThis.fetch = ((input: string | URL | Request) => {
    const url = typeof input === "string" ? input : input.toString();
    const { status, body, json = true } = handler(url);
    return Promise.resolve(
      new Response(body, {
        status,
        headers: {
          "content-type": json ? "application/json" : "text/html; charset=utf-8",
        },
      }),
    );
    // deno-lint-ignore no-explicit-any
  }) as any;
  // fetchAllowed goes through fetchPublicUrl (WEB-SEC-061), which resolves the
  // host before fetching and fails closed when it cannot. Answer the lookup
  // with a public literal so the suite still needs no --allow-net.
  const originalResolve = Deno.resolveDns;
  Object.defineProperty(Deno, "resolveDns", {
    configurable: true,
    writable: true,
    value: (_host: string, type: string) =>
      Promise.resolve(type === "A" ? ["93.184.216.34"] : []),
  });
  try {
    return await run();
  } finally {
    globalThis.fetch = original;
    Object.defineProperty(Deno, "resolveDns", {
      configurable: true,
      writable: true,
      value: originalResolve,
    });
  }
}

const FULL_PAYLOAD = JSON.stringify({
  total: 3,
  total_pages: 1,
  events: [
    {
      id: 101,
      title: "An Evening with Someone &amp; Friends",
      excerpt: "<p>An intimate acoustic set.</p>",
      url: "https://hoytsherman.org/event/an-evening-with-someone/",
      start_date: "2026-09-12 20:00:00",
      end_date: "2026-09-12 22:30:00",
      all_day: false,
      timezone: "America/Chicago",
      cost: "$35 - $65",
      status: "publish",
      image: {
        url: "https://hoytsherman.org/wp-content/uploads/thumb.jpg",
        sizes: {
          medium: { url: "https://hoytsherman.org/wp-content/uploads/med.jpg", width: 300 },
          full: { url: "https://hoytsherman.org/wp-content/uploads/full.jpg", width: 1600 },
        },
      },
      venue: {
        venue: "Hoyt Sherman Place",
        address: "1501 Woodland Ave",
        city: "Des Moines",
        state: "IA",
        zip: "50309",
      },
      categories: [{ name: "Concerts" }],
    },
    {
      id: 102,
      title: "Gallery Open House",
      excerpt: "",
      url: "https://hoytsherman.org/event/gallery-open-house/",
      start_date: "2026-09-20 00:00:00",
      all_day: true,
      cost: "Free",
      status: "publish",
      image: false,
      // Some installs serialize venue as a single-element array.
      venue: [{ venue: "Hoyt Sherman Place", city: "Des Moines", state: "IA" }],
      categories: [{ name: "Art Gallery" }],
    },
    {
      id: 103,
      title: "Draft Event",
      start_date: "2026-10-01 19:00:00",
      status: "draft",
      url: "https://hoytsherman.org/event/draft/",
    },
  ],
});

Deno.test("maps a Tribe payload into complete AdapterEvents", async () => {
  const result = await withFetch(
    (url) =>
      url.includes("/wp-json/tribe/events/v1/events")
        ? { status: 200, body: FULL_PAYLOAD }
        : { status: 404, body: "{}" },
    () => tribeEventsAdapter.fetch("https://hoytsherman.org/events/", "events"),
  );

  assert(result.success, `success, error was: ${result.error}`);
  assert(result.items.length === 2, `2 published events, got ${result.items.length}`);

  const [concert, openHouse] = result.items;

  assert(
    concert.title === "An Evening with Someone & Friends",
    `entities decoded, got "${concert.title}"`,
  );
  assert(concert.date === "2026-09-12 20:00:00", `exact start time, got ${concert.date}`);
  assert(concert.venue === "Hoyt Sherman Place", "venue from the plugin");
  assert(
    concert.location === "1501 Woodland Ave, Des Moines, IA, 50309",
    `full address, got ${concert.location}`,
  );
  assert(concert.category === "Music", `Concerts → Music, got ${concert.category}`);
  assert(concert.price === "$35 - $65", `cost passed through, got ${concert.price}`);
  assert(
    concert.image_url === "https://hoytsherman.org/wp-content/uploads/full.jpg",
    `largest size chosen, got ${concert.image_url}`,
  );
  assert(
    concert.source_url === "https://hoytsherman.org/event/an-evening-with-someone/",
    "per-event permalink, not the listing page",
  );
  assert(
    concert.description === "An intimate acoustic set.",
    `excerpt de-tagged, got "${concert.description}"`,
  );

  // WEB-BE-059: an all-day event is the DATE ONLY, so the shared parser stamps
  // NO_TIME_MARKER. Not 00:00 (reads as "yesterday" in a day view) and not
  // 19:00 (reads as a real 7pm show).
  assert(
    openHouse.date === "2026-09-20",
    `all-day → date only, got ${openHouse.date}`,
  );
  assert(openHouse.price === "Free", "Free normalized");
  assert(openHouse.image_url === null, "image:false → null");
  assert(openHouse.venue === "Hoyt Sherman Place", "venue array form handled");
  assert(openHouse.category === "Arts", `Art Gallery → Arts, got ${openHouse.category}`);
});

Deno.test("a site without the plugin fails cleanly so the next adapter runs", async () => {
  const result = await withFetch(
    () => ({ status: 404, body: '{"code":"rest_no_route"}' }),
    () => tribeEventsAdapter.fetch("https://dmplayhouse.com/shows/", "events"),
  );
  assert(!result.success, "must not report success");
  assert(result.items.length === 0, "no items");
  assert(
    (result.error ?? "").includes("falling through"),
    `error should say it is falling through, got: ${result.error}`,
  );
});

Deno.test("an HTML 200 (SPA/404 page) is not parsed as JSON", async () => {
  const result = await withFetch(
    () => ({ status: 200, body: "<!doctype html><html>Not found</html>", json: false }),
    () => tribeEventsAdapter.fetch("https://www.theaterdesmoines.com/events/", "events"),
  );
  assert(!result.success, "HTML content-type must be rejected");
});

Deno.test("an empty events array is a fall-through, not a success", async () => {
  const result = await withFetch(
    () => ({ status: 200, body: '{"events":[],"total":0}' }),
    () => tribeEventsAdapter.fetch("https://hoytsherman.org/events/", "events"),
  );
  assert(!result.success, "zero events must fall through");
});

Deno.test("only hosts whose profile declares tribe-rest are probed", () => {
  assert(
    tribeEventsAdapter.matches("https://hoytsherman.org/events/"),
    "Hoyt Sherman declares tribe-rest",
  );
  assert(
    tribeEventsAdapter.matches("https://www.dmsymphony.org/concerts-events/"),
    "Symphony declares tribe-rest",
  );
  assert(
    !tribeEventsAdapter.matches("https://www.catchdesmoines.com/events"),
    "Catch Des Moines is adapter-owned and must not be probed",
  );
  assert(
    !tribeEventsAdapter.matches("https://seatgeek.com/search?f=1"),
    "SeatGeek must not be probed",
  );
  assert(
    !tribeEventsAdapter.matches("https://example.com/events/"),
    "unknown hosts must not be probed",
  );
  assert(!tribeEventsAdapter.supports("restaurants"), "events only");
});

Deno.test("the hyphenated Hoyt Sherman alias probes the real host", async () => {
  // Existing job rows may hold hoyt-sherman.org; the profile's canonical listing
  // URL must decide which origin is probed.
  const probed: string[] = [];
  await withFetch(
    (url) => {
      probed.push(url);
      return { status: 200, body: FULL_PAYLOAD };
    },
    () => tribeEventsAdapter.fetch("https://hoyt-sherman.org/events/", "events"),
  );
  assert(
    probed[0].startsWith("https://hoytsherman.org/wp-json/"),
    `probed the canonical origin, got ${probed[0]}`,
  );
});

Deno.test("pagination stops once a short page arrives", async () => {
  const pageOne = JSON.stringify({
    total: 51,
    events: Array.from({ length: 50 }, (_, i) => ({
      id: i,
      title: `Event ${i}`,
      start_date: "2026-09-01 19:00:00",
      status: "publish",
      url: `https://hoytsherman.org/event/e${i}/`,
    })),
  });
  const pageTwo = JSON.stringify({
    total: 51,
    events: [{
      id: 99,
      title: "Last One",
      start_date: "2026-09-02 19:00:00",
      status: "publish",
      url: "https://hoytsherman.org/event/last/",
    }],
  });

  let calls = 0;
  const result = await withFetch(
    (url) => {
      calls++;
      return { status: 200, body: url.includes("page=1") ? pageOne : pageTwo };
    },
    () => tribeEventsAdapter.fetch("https://hoytsherman.org/events/", "events"),
  );

  assert(result.items.length === 51, `all 51 events, got ${result.items.length}`);
  assert(calls === 2, `stopped after the short page, made ${calls} calls`);
});

// WEB-BE-059. Every no-time shape is the date only, so the shared parser stamps
// NO_TIME_MARKER; a published time passes through untouched.
Deno.test("normalizeStartDate: date only when there is no time, verbatim when there is", () => {
  const norm = (start_date: string, all_day = false) => normalizeStartDate({ start_date, all_day });
  assert(norm("2026-09-20 00:00:00", true) === "2026-09-20", "all-day midnight → date only");
  assert(norm("2026-09-20 18:00:00", true) === "2026-09-20", "all-day with a clock → date only");
  assert(norm("2026-09-20") === "2026-09-20", "bare date → date only");
  assert(norm("2026-09-12 20:00:00") === "2026-09-12 20:00:00", "timed start unchanged");
  assert(norm("2026-09-12T19:30") === "2026-09-12 19:30:00", "T separator, no seconds → :00");
  assert(norm("2026-09-12 00:00:00") === "2026-09-12 00:00:00", "a published midnight is kept");
  assert(norm("soon") === null, "unreadable → null");
});

// WEB-BE-106. The fixtures are each venue's own response, read 2026-12-21 and
// trimmed to the fields the adapter reads and a few representative entries.
const VENUE_FEEDS = [
  { url: "https://dmbotanicalgarden.com/events/", feed: botanicalGarden },
  { url: "https://desmoinesartcenter.org/calendar/", feed: artCenter },
  { url: "https://www.lhf.org/events/", feed: historyFarms },
];

async function readFeed(url: string, feed: unknown, requested: string[] = []) {
  const result = await withFetch(
    (u) => {
      requested.push(u);
      return { status: u.endsWith("/robots.txt") ? 404 : 200, body: JSON.stringify(feed) };
    },
    () => tribeEventsAdapter.fetch(url, "events"),
  );
  assert(result.success, `${url}: ${result.error}`);
  return result.items;
}

const equal = (actual: unknown, expected: unknown, what: string) =>
  assert(
    JSON.stringify(actual) === JSON.stringify(expected),
    `${what}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`,
  );

Deno.test("Botanical Garden: events in, closure notices and summer camp days out", async () => {
  const items = await readFeed(VENUE_FEEDS[0].url, VENUE_FEEDS[0].feed);
  equal(items.map((i) => i.title), [
    "ARTrageous! Winter Break 3-Day Camp 1",
    "Dome for the Holidays",
    "Dome for the Holidays",
    "Botanical Blues: Weary Ramblers",
    "Sip & Stroll: Tropical Oasis",
    "Sip & Stroll: Tropical Oasis",
  ], "titles");
  for (const item of items) {
    const source = botanicalGarden.events.find((e) => e.url === item.source_url)!;
    equal(item.date, source.start_date, `${item.title}: the published start`);
  }

  const dome = items[1];
  equal(dome.category, "Family", "the first category that means something, not 'Adult'");
  equal(dome.price, "$18", "price");
  equal(dome.source_url, "https://dmbotanicalgarden.com/event/dome-for-the-holidays-12-21-26/", "link");
  assert(dome.description.startsWith("Enjoy all the glow"), `description from the body, got "${dome.description}"`);
  // `venue: []` on this one entry.
  equal(items[0].venue, "Greater Des Moines Botanical Garden", "venue default");
});

Deno.test("the profile's horizon bounds the request; a profile without one asks for everything", async () => {
  const garden: string[] = [];
  await readFeed(VENUE_FEEDS[0].url, VENUE_FEEDS[0].feed, garden);
  const query = new URL(garden.find((u) => u.includes("/wp-json/"))!).searchParams;
  const days = (Date.parse(query.get("end_date")!) - Date.parse(query.get("start_date")!)) / 86_400_000;
  equal(days, 90, "days asked for");

  const hoyt: string[] = [];
  await readFeed("https://hoytsherman.org/events/", JSON.parse(FULL_PAYLOAD), hoyt);
  assert(!hoyt.some((u) => u.includes("end_date")), "no end_date without a horizon");
});

Deno.test("Art Center and Living History Farms entries read cleanly", async () => {
  const art = await readFeed(VENUE_FEEDS[1].url, VENUE_FEEDS[1].feed);
  const tour = art.find((i) => i.title.includes("Exhibition Tour"))!;
  equal(tour.title, '"Let Us Gather in a Flourishing Way" Exhibition Tour', "numeric quote entities");
  equal(art.map((i) => i.category), ["Arts", "Arts", "Family", "Arts"], "Guided Tours falls to the default");

  const farm = await readFeed(VENUE_FEEDS[2].url, VENUE_FEEDS[2].feed);
  equal(farm[0].venue, "Living History Farms", "venue default");
  assert(farm[0].image_url!.endsWith("-1024x768.jpg"), `string widths still rank, got ${farm[0].image_url}`);
});

Deno.test("a feed that names the city as its venue gets the profile's venue", async () => {
  // Horizon's own venue record as its feed served it on 2026-12-22.
  const venue = { venue: "Clive", address: "2100 NW 100th St", city: "Clive", stateprovince: "Iowa", zip: "50325" };
  const read = async (v: unknown) =>
    (await readFeed("https://www.horizoneventscenter.com/upcoming-events/", {
      events: [{
        title: "West Des Moines Home Show",
        start_date: "2099-01-15 12:00:00",
        url: "https://www.horizoneventscenter.com/event/west-des-moines-home-show/",
        venue: v,
      }],
    }))[0];
  const item = await read(venue);
  equal(item.venue, "Horizon Events Center", "venue");
  equal(item.location, "2100 NW 100th St, Clive, Iowa, 50325", "the feed's address stands");
  equal((await read({ ...venue, venue: "Clive Community Hall" })).venue, "Clive Community Hall", "a real name wins");
});

Deno.test("venue feed rows take known-venue coordinates and the shared dedup", async () => {
  // name, aliases and coordinates as production held them on 2026-12-21.
  const rows = [
    ["Greater Des Moines Botanical Garden", ["Botanical Garden"], 41.5917, -93.6156],
    ["Des Moines Art Center", ["Art Center", "DMAC"], 41.5847, -93.6686],
    ["Living History Farms", ["Living History", "LHF"], 41.6494, -93.8069],
  ].map(([name, aliases, latitude, longitude]) => ({ name, aliases, latitude, longitude }));
  const db = { from: () => ({ select: () => ({ eq: () => Promise.resolve({ data: rows, error: null }) }) }) };
  clearKnownVenuesCache();

  const kept: Record<string, number> = {};
  for (const [i, { url, feed }] of VENUE_FEEDS.entries()) {
    const index = createDedupIndex<ExistingEvent>([]);
    for (const item of await readFeed(url, feed)) {
      const venue = await findKnownVenue(db, item.venue);
      equal(ingestCoordinates(venue, item), {
        latitude: rows[i].latitude,
        longitude: rows[i].longitude,
      }, `${item.title} at ${item.venue}`);

      const event = {
        title: item.title,
        date: parseEventDateTime(item.date)!.event_start_utc!,
        venue: venue!.name,
        source_url: item.source_url!,
      };
      if (index.find(event).isDuplicate) continue;
      index.add({ ...event, id: item.source_url!, date: event.date.toISOString() });
    }
    kept[url] = index.size;

    // The same feed read again tomorrow adds nothing.
    for (const item of await readFeed(url, feed)) {
      assert(
        index.find({
          title: item.title,
          date: parseEventDateTime(item.date)!.event_start_utc!,
          venue: item.venue,
          source_url: item.source_url!,
        }).isDuplicate,
        `${item.title} would be inserted twice`,
      );
    }
  }
  // Two nights of one show stay two rows; two seatings on one day are one.
  equal(Object.values(kept), [5, 4, 2], "rows kept per venue");
  clearKnownVenuesCache();
});
