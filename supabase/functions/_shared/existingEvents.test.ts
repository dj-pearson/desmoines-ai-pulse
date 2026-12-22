/**
 * The dedup index must give the verdict a full scan gives, and the loader must
 * read every row in the window rather than the first page of it.
 *
 * Run: `deno test supabase/functions/_shared/existingEvents.test.ts`
 */
import { assert, assertEquals, assertFalse, assertRejects } from "jsr:@std/assert@1";
import {
  createDedupIndex,
  findIgnoringStatusNotice,
  generateEventFingerprint,
  isDuplicateEvent,
  type DedupEvent,
  type ExistingEvent,
} from "./eventDedup.ts";
import { dedupWindow, loadExistingEvents } from "./existingEvents.ts";
import { statusToWrite, schemaEventStatus, splitTitleStatus, writeEventStatuses } from "./eventStatus.ts";
import cases from "./eventStatusCases.json" with { type: "json" };

function existing(id: string, title: string, date: string, venue: string, source_url = "https://a.example/x"): ExistingEvent {
  return {
    id,
    title,
    date,
    venue,
    source_url,
    fingerprint: generateEventFingerprint({ title, date: new Date(date), venue, source_url }),
  };
}

function incoming(title: string, date: string, venue: string, source_url = "https://b.example/y"): DedupEvent {
  return {
    title,
    date: new Date(date),
    venue,
    source_url,
    fingerprint: generateEventFingerprint({ title, date: new Date(date), venue, source_url }),
  };
}

Deno.test("a multi-night run is three events, not one", () => {
  // The bug this replaces: a title+venue lookup with no date, so nights two and
  // three matched night one and were never written.
  const index = createDedupIndex([
    existing("1", "Hamilton", "2026-10-02T00:30:00Z", "Des Moines Civic Center"),
  ]);
  assertFalse(index.find(incoming("Hamilton", "2026-10-03T00:30:00Z", "Des Moines Civic Center")).isDuplicate);
  assertFalse(index.find(incoming("Hamilton", "2026-10-04T00:30:00Z", "Des Moines Civic Center")).isDuplicate);
  assert(index.find(incoming("Hamilton", "2026-10-02T00:30:00Z", "Des Moines Civic Center")).isDuplicate);
});

Deno.test("an 8pm Central show matches across the UTC midnight it straddles", () => {
  // 8pm CDT on Sep 25 is 01:00Z on Sep 26. Same Central day, different UTC day.
  const index = createDedupIndex([
    existing("1", "George Thorogood & The Destroyers", "2026-09-26T01:00:00Z", "Hoyt Sherman Place"),
  ]);
  const verdict = index.find(
    incoming("George Thorogood and the Destroyers: The Baddest Show on Earth", "2026-09-25T23:00:00Z", "Hoyt Sherman Place"),
  );
  assert(verdict.isDuplicate);
  assertEquals(verdict.existingEvent?.id, "1");
});

Deno.test("the index agrees with a full scan on every pair", () => {
  const rows: ExistingEvent[] = [];
  const titles = ["Comedy Night: Bob", "Comedy Night: Sue", "Iowa Cubs vs Omaha", "Symphony Pops", "Symphony Pops: Encore"];
  const venues = ["Wooly's", "Principal Park", "Des Moines Civic Center"];
  let n = 0;
  for (const t of titles) {
    for (const v of venues) {
      for (let day = 1; day <= 5; day++) {
        rows.push(existing(String(n++), t, `2026-11-0${day}T0${day}:00:00Z`, v, day % 2 ? "https://a.example/x" : "https://c.example/z"));
      }
    }
  }
  const index = createDedupIndex(rows);
  for (const t of [...titles, "Symphony Pops Live"]) {
    for (const v of venues) {
      for (const hour of ["2026-11-03T02:00:00Z", "2026-11-03T18:00:00Z", "2026-11-07T01:00:00Z"]) {
        const probe = incoming(t, hour, v, "https://a.example/x");
        const scan = isDuplicateEvent(probe, rows);
        const indexed = index.find(probe);
        // The VERDICT, not the reason: isDuplicateEvent returns the first ROW
        // that matches any tier, so which reason is reported depends on list
        // order, and bucketing by day changes the order.
        assertEquals(indexed.isDuplicate, scan.isDuplicate, `${t} @ ${v} ${hour}`);
      }
    }
  }
});

Deno.test("a row added mid-run catches the second copy of the same event", () => {
  const index = createDedupIndex<ExistingEvent>([]);
  const first = incoming("Des Moines Arts Festival", "2026-06-27T15:00:00Z", "Western Gateway Park");
  assertFalse(index.find(first).isDuplicate);
  index.add(existing("new-1", first.title, first.date.toISOString(), first.venue));
  assertEquals(index.size, 1);
  assertEquals(index.find(first).existingEvent?.id, "new-1");
});

Deno.test("dedupWindow pads the item range by a day and ignores invalid dates", () => {
  const w = dedupWindow([new Date("2026-10-05T12:00:00Z"), new Date("invalid"), new Date("2026-10-01T12:00:00Z")]);
  assertEquals(w?.from.toISOString(), "2026-09-30T12:00:00.000Z");
  assertEquals(w?.to.toISOString(), "2026-10-06T12:00:00.000Z");
  assertEquals(dedupWindow([]), null);
});

/** A stand-in for the PostgREST builder: records the range asked for and hands
 *  back at most `maxRows` rows, the way a project's max-rows setting does. */
function fakeClient(total: number, maxRows: number, failAt = -1) {
  const calls: Array<[number, number]> = [];
  const filters: string[] = [];
  const all = Array.from({ length: total }, (_, i) => ({
    id: String(i).padStart(6, "0"),
    title: `Event ${i}`,
    date: "2026-10-01T00:00:00Z",
    venue: "Somewhere",
    source_url: null,
    image_url: null,
  }));
  const builder = {
    select() { return builder; },
    or(filter: string) { filters.push(filter); return builder; },
    order() { return builder; },
    range(from: number, to: number) {
      calls.push([from, to]);
      if (calls.length - 1 === failAt) return Promise.resolve({ data: null, error: { message: "boom" } });
      const end = Math.min(to + 1, from + maxRows);
      return Promise.resolve({ data: all.slice(from, end), error: null });
    },
  };
  return { client: { from: () => builder }, calls, filters };
}

const window = { from: new Date("2026-09-30T00:00:00Z"), to: new Date("2026-10-02T00:00:00Z") };

Deno.test("loadExistingEvents reads past the first page", async () => {
  const { client, calls } = fakeClient(2500, 1000);
  // deno-lint-ignore no-explicit-any
  const rows = await loadExistingEvents(client as any, window);
  assertEquals(rows.length, 2500);
  assertEquals(calls.length, 4); // three pages and the empty one that ends it
});

Deno.test("loadExistingEvents is not fooled by a max-rows below its page size", async () => {
  // A short page is not the end when the server caps every page at 300.
  const { client } = fakeClient(1100, 300);
  // deno-lint-ignore no-explicit-any
  const rows = await loadExistingEvents(client as any, window);
  assertEquals(rows.length, 1100);
  assert(rows.every((r) => typeof r.fingerprint === "string" && r.source_url === ""));
});

Deno.test("loadExistingEvents throws on a failed page rather than returning a prefix", async () => {
  const { client } = fakeClient(2500, 1000, 1);
  // deno-lint-ignore no-explicit-any
  await assertRejects(() => loadExistingEvents(client as any, window), Error, "boom");
});

// ── Tier 5: covered by a running event (WEB-BE-082, issue #487) ─────────────

function running(id: string, title: string, date: string, end: string, venue: string): ExistingEvent {
  return { ...existing(id, title, date, venue), end_date: end };
}

Deno.test("an ongoing event listed again on a later day is the same event", () => {
  // Measured 2026-12-19: Photos with Santa had a row per day since Nov 28, each
  // ending Dec 25, and /events/today listed it seven times.
  const santa = running("s", "Photos with Santa", "2024-12-05T01:31:58Z", "2024-12-26T05:59:59Z", "Merle Hay Mall");
  const index = createDedupIndex([santa]);
  const verdict = index.find(incoming("Photos with Santa", "2024-12-20T01:31:58Z", "Merle Hay Mall"));
  assert(verdict.isDuplicate);
  assertEquals(verdict.reason, "covered_by_running_event");
  assertEquals(verdict.existingEvent?.id, "s");
  // The noon copy the cloud scraper writes, with its own wording of the venue.
  assert(index.find(incoming("Photos With Santa", "2024-12-21T18:00:00Z", "Merle Hay Mall ")).isDuplicate);
});

Deno.test("counter: the same rows without an end date are separate days", () => {
  const index = createDedupIndex([existing("s", "Photos with Santa", "2024-12-05T01:31:58Z", "Merle Hay Mall")]);
  assertFalse(index.find(incoming("Photos with Santa", "2024-12-20T01:31:58Z", "Merle Hay Mall")).isDuplicate);
});

Deno.test("a running event does not swallow a day after it ends", () => {
  const index = createDedupIndex([
    running("p", "Holiday Pop Up at Rock River Grill", "2024-12-13T01:31:58Z", "2024-12-20T05:59:59Z", "Des Moines Marriott Downtown"),
  ]);
  // Dec 19 Central is covered; Dec 20 Central (Dec 21 01:31Z) is past the end.
  assert(index.find(incoming("Holiday Pop Up at Rock River Grill", "2024-12-19T18:00:00Z", "Des Moines Marriott Downtown")).isDuplicate);
  assertFalse(index.find(incoming("Holiday Pop Up at Rock River Grill", "2024-12-21T01:31:58Z", "Des Moines Marriott Downtown")).isDuplicate);
});

Deno.test("a running event does not swallow a different event at the same venue", () => {
  const index = createDedupIndex([
    running("x", "Artists on Fire: Todd Hido Exhibit", "2024-12-04T01:31:58Z", "2025-01-12T05:59:59Z", "Des Moines Art Center"),
  ]);
  assertFalse(index.find(incoming("Art Center Family Day", "2024-12-20T17:00:00Z", "Des Moines Art Center")).isDuplicate);
  assertFalse(index.find(incoming("Artists on Fire: Todd Hido Exhibit", "2024-12-20T17:00:00Z", "Des Moines Civic Center")).isDuplicate);
});

Deno.test("an end date on the start day does not make a running event", () => {
  const index = createDedupIndex([
    running("h", "Hamilton", "2024-10-02T00:30:00Z", "2024-10-02T03:00:00Z", "Des Moines Civic Center"),
  ]);
  assertFalse(index.find(incoming("Hamilton", "2024-10-03T00:30:00Z", "Des Moines Civic Center")).isDuplicate);
});

Deno.test("a series end does not make a running event", () => {
  // Until the WEB-BE-079 repair runs, a weekly trivia night carries the date
  // its series ends. Taken at its word it would drop every later Thursday.
  const trivia: ExistingEvent = {
    ...running("t", "Geeks Who Drink Trivia Night", "2024-12-04T01:00:00Z", "2026-11-17T05:59:59Z", "Rook Room"),
    category: "Entertainment",
    original_description: "Recurring weekly on Thursday until November 16, 2028.",
  };
  const index = createDedupIndex([trivia]);
  assertFalse(index.find(incoming("Geeks Who Drink Trivia Night", "2024-12-11T01:00:00Z", "Rook Room")).isDuplicate);
  // Counter: a month of daily Photos with Santa with the same wording style is one event.
  const santa: ExistingEvent = {
    ...running("s", "Photos with Santa", "2024-11-28T18:00:00Z", "2024-12-25T05:59:59Z", "Merle Hay Mall"),
    category: "Family",
    original_description: "Recurring daily until December 24, 2026.",
  };
  assert(createDedupIndex([santa]).find(incoming("Photos with Santa", "2024-12-20T18:00:00Z", "Merle Hay Mall")).isDuplicate);
});

Deno.test("the last nights of a weekly series are not copies of the one before", () => {
  // Measured 2026-12-21: Pub Quiz's Dec 22 row carries the series end of
  // Dec 29, seven days out, so the final night was skipped as covered.
  const quiz: ExistingEvent = {
    ...running("q", "Pub Quiz", "2024-12-18T01:00:00Z", "2024-12-25T05:59:59Z", "Truman's Pizza Tavern"),
    category: "Entertainment",
    original_description: "Recurring weekly on Tuesday until December 24, 2024. Pub quiz night.",
  };
  assertFalse(createDedupIndex([quiz]).find(incoming("Pub Quiz", "2024-12-25T01:00:00Z", "Truman's Pizza Tavern")).isDuplicate);
  // Counter: the same row worded as running every day is one event.
  const daily = { ...quiz, original_description: "Recurring weekly every day until December 24, 2024." };
  assert(createDedupIndex([daily]).find(incoming("Pub Quiz", "2024-12-25T01:00:00Z", "Truman's Pizza Tavern")).isDuplicate);
});

Deno.test("a show ending after midnight does not swallow the next night", () => {
  const late = running("l", "Late Night Comedy", "2024-12-20T04:00:00Z", "2024-12-20T07:00:00Z", "Teehee's");
  assertFalse(createDedupIndex([late]).find(incoming("Late Night Comedy", "2024-12-21T04:00:00Z", "Teehee's")).isDuplicate);
});

Deno.test("the index agrees with a full scan when running rows are present", () => {
  const rows: ExistingEvent[] = [
    running("a", "Jolly Holiday Lights", "2024-11-28T01:31:58Z", "2025-01-05T05:59:59Z", "Iowa State Fairgrounds"),
    running("b", "Annie", "2024-12-05T01:31:58Z", "2024-12-29T05:59:59Z", "Des Moines Community Playhouse"),
    existing("c", "Annie", "2024-12-20T01:00:00Z", "Des Moines Community Playhouse"),
    existing("d", "Iowa Wolves vs Rip City", "2024-12-20T01:00:00Z", "Wells Fargo Arena"),
  ];
  const index = createDedupIndex(rows);
  for (const t of ["Jolly Holiday Lights", "Annie", "Iowa Wolves vs Rip City", "Something Else"]) {
    for (const v of ["Iowa State Fairgrounds", "Des Moines Community Playhouse", "Wells Fargo Arena"]) {
      for (const at of ["2024-11-20T18:00:00Z", "2024-12-15T18:00:00Z", "2024-12-28T18:00:00Z", "2025-01-10T18:00:00Z"]) {
        const probe = incoming(t, at, v);
        assertEquals(index.find(probe).isDuplicate, isDuplicateEvent(probe, rows).isDuplicate, `${t} @ ${v} ${at}`);
      }
    }
  }
});

Deno.test("loadExistingEvents also asks for rows running into the window", async () => {
  const { client, filters } = fakeClient(10, 1000);
  // deno-lint-ignore no-explicit-any
  await loadExistingEvents(client as any, window);
  assertEquals(
    filters[0],
    "and(date.gte.2026-09-30T00:00:00.000Z,date.lte.2026-10-02T00:00:00.000Z)," +
      "and(date.lt.2026-09-30T00:00:00.000Z,end_date.gte.2026-09-30T00:00:00.000Z)",
  );
});

Deno.test("the shared status cases: titles and schema.org values (WEB-BE-082)", () => {
  assert(cases.titles.length >= 10 && cases.schema.length >= 8);
  for (const c of cases.titles) assertEquals(splitTitleStatus(c.title), { status: c.status, title: c.plain }, c.title);
  for (const c of cases.schema) assertEquals(schemaEventStatus(c.raw), c.status, String(c.raw));
});

Deno.test("a show re-listed as cancelled is the stored row, not a second one (WEB-BE-082)", () => {
  const day = "2026-08-02T00:00:00.000Z";
  const index = createDedupIndex([existing("jazz", "Jazz Night", day, "Noce")]);
  const noticed = incoming("CANCELLED: Jazz Night", day, "Noce");
  assertFalse(index.find(noticed).isDuplicate, "the plain lookup is what listed it twice");
  assertEquals(findIgnoringStatusNotice(index, noticed).existingEvent?.id, "jazz");
  assertFalse(findIgnoringStatusNotice(index, incoming("CANCELLED: Blues Night", day, "Noce")).isDuplicate);
  assertFalse(findIgnoringStatusNotice(index, incoming("Blues Night", day, "Noce")).isDuplicate);
});

Deno.test("only the event that was called off is marked (WEB-BE-082)", () => {
  const item = { title: "Morning Yoga in the Park with Ann/CANCELLED" };
  assertEquals(statusToWrite(item, { title: "Morning Yoga in the Park with Ann" }), "cancelled");
  assertEquals(statusToWrite(item, { title: "Morning Yoga in the Park with Amy" }), null);
  assertEquals(statusToWrite({ title: "Jazz", event_status: "postponed" }), "postponed");
  assertEquals(statusToWrite({ title: "Jazz", event_status: "scheduled" }), null);
  // A typed notice beats the template's EventScheduled.
  assertEquals(statusToWrite({ title: "CANCELLED: Jazz", event_status: "scheduled" }, { title: "Jazz" }), "cancelled");
  // Back on: only when the row's own site says so, and never by silence.
  const row = { title: "Jazz", source_url: "https://www.venue.example/jazz" };
  const back = { title: "Jazz", event_status: "scheduled", source_url: "https://venue.example/calendar" };
  assertEquals(statusToWrite(back, row), "scheduled");
  assertEquals(statusToWrite({ ...back, source_url: "https://tickets.example/jazz" }, row), null);
  assertEquals(statusToWrite({ ...back, event_status: undefined }, row), null);
});

Deno.test("statuses are written one row at a time and stop at a missing column (WEB-BE-082)", async () => {
  const calls: unknown[][] = [];
  const client = (error: { message: string } | null) => {
    const query: Record<string, unknown> = {};
    for (const m of ["from", "update", "eq", "or", "is", "in"]) {
      query[m] = (...args: unknown[]) => (calls.push([m, ...args]), query);
    }
    query.select = () => Promise.resolve({ data: error ? null : [{ id: "x" }], error });
    return query;
  };
  const statuses = new Map([["a", "cancelled"], ["b", "postponed"]] as const);
  assertEquals(await writeEventStatuses(client(null), statuses), { written: 2, error: null });
  assertEquals(calls.filter((c) => c[0] === "eq"), [["eq", "id", "a"], ["eq", "id", "b"]]);
  // An admin's lock is part of the statement, so a locked row is not matched.
  assertEquals(calls.filter((c) => c[0] === "is").length, 2);
  assertEquals(calls.find((c) => c[0] === "is"), ["is", "locked_fields->status", null]);

  // Back on: one statement for all of them, touching called-off rows only.
  calls.length = 0;
  const backOn = new Map([["c", "scheduled"], ["d", "scheduled"]] as const);
  await writeEventStatuses(client(null), backOn);
  assertEquals(calls.filter((c) => c[0] === "update").length, 1);
  assertEquals(calls.filter((c) => c[0] === "in"), [["in", "id", ["c", "d"]], ["in", "event_status", ["cancelled", "postponed"]]]);

  calls.length = 0;
  const missing = await writeEventStatuses(client({ message: "column events.event_status does not exist" }), statuses);
  assertEquals(missing.written, 0);
  assert(missing.error?.includes("event_status"));
  assertEquals(calls.filter((c) => c[0] === "update").length, 1);
});
