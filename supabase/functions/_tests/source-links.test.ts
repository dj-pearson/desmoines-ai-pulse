/**
 * Which link on a Catch Des Moines page becomes events.source_url (WEB-BE-081).
 *
 * Run with:
 *   deno test --allow-read supabase/functions/_tests/source-links.test.ts
 *
 * 157 rows pointed at the cookie banner's vendor on 2026-12-21. The writer was
 * extract-catchdesmoines-urls: on a page with no "Visit Website" button its
 * third pattern ran from the banner's link to the words in the label JSON.
 * crawlers/test_event_detail.py runs the same fixture and the same cases.
 */

import { strict as assert } from "node:assert";
import denyList from "../_shared/sourceLinkDenyList.json" with { type: "json" };
import {
  catchDetailUrl,
  isBetterSourceUrl,
  isCatchListingUrl,
  isDeniedSourceUrl,
  linkCatchItems,
} from "../_shared/sourceLinks.ts";
import {
  extractExternalUrlFallback,
  extractVisitWebsiteUrl,
} from "../_shared/domain-adapters/catchdesmoinesParse.ts";

const DETAIL = "https://www.catchdesmoines.com/event/yoga-with-cats/60320/";
const PAGE = Deno.readTextFileSync(new URL("./fixtures/catchdesmoines-detail.html", import.meta.url));
const NO_BUTTON = PAGE.replace(/<a [^>]*>(?:<i[^>]*><\/i>)Visit Website<\/a>/, "");

/** What extract-catchdesmoines-urls stores: null leaves the detail URL in place. */
const pick = (html: string) =>
  extractVisitWebsiteUrl(html, DETAIL) ?? extractExternalUrlFallback(html, DETAIL);

Deno.test("the deny list's own cases hold", () => {
  assert.ok(denyList.cases.length >= 8);
  for (const c of denyList.cases) assert.equal(isDeniedSourceUrl(c.url), c.denied, c.url);
});

Deno.test("with the cookie banner present, the button's link is used, decoded", () => {
  assert.equal(pick(PAGE), "https://venue.example.org/cats?a=1&b=2");
});

Deno.test("with no button there is no link, though the banner and label JSON are there", () => {
  assert.notEqual(NO_BUTTON, PAGE);
  // The pattern this replaced, on the same page, to show the fixture has the trap.
  const old =
    /<a\s[^>]*href=["']([^"']+)["'][^>]*>(?:[^<]*<[^>]*>)*[^<]*Visit\s*Website[^<]*(?:<[^>]*>[^<]*)*<\/a>/i;
  assert.match(old.exec(NO_BUTTON)?.[1] ?? "", /cookieyes/);
  assert.equal(pick(NO_BUTTON), null);
});

Deno.test("a button that points at a denied host is not used", () => {
  const html = PAGE.replace("https://venue.example.org/cats", "https://www.onetrust.com/x");
  assert.equal(pick(html), null);
});

Deno.test("extract-catchdesmoines-urls goes through these helpers", () => {
  const src = Deno.readTextFileSync(
    new URL("../extract-catchdesmoines-urls/index.ts", import.meta.url),
  );
  assert.match(src, /extractVisitWebsiteUrl\(html, detailPageUrl\)/);
  assert.doesNotMatch(src, /allLinksPattern|priorityDomains|EXCLUDED_DOMAINS/);
});

// ── The listing page as an event's source link ──────────────────────────────

const LISTING = "https://www.catchdesmoines.com/events/?view=grid&sort=date&skip=12";
const at = (path: string) => `https://www.catchdesmoines.com/event/${path}/`;
// Real slugs from the site's sitemap; the cards around them are cut down.
const LISTING_HTML = [
  "artists-on-fire%3a-todd-hido-exhibit/59770",
  "holiday-paint-classes-%26-festive-diy-sessions/60415",
  "%245-55-movie-ticket-wednesdays!/55264",
  "jingle-bell-junction-pop-up/59877",
  "jingle-bell-junction-pop-up/60218",
].map((p) => `<div class="card"><a href="/event/${p}/"><img></a><a class="title" href="/event/${p}/">x</a></div>`)
  .join("") + '<a href="/events/">All events</a>';

const linkOf = (item: Record<string, unknown>, html = LISTING_HTML, page = LISTING) =>
  (linkCatchItems([item], html, page)[0] as { source_url?: string }).source_url;

Deno.test("an event read off a listing gets its own page, by title", () => {
  assert.equal(linkOf({ title: "Artists on Fire: Todd Hido Exhibit" }), at("artists-on-fire%3a-todd-hido-exhibit/59770"));
  assert.equal(
    linkOf({ title: "Holiday Paint Classes and Festive DIY Sessions" }),
    at("holiday-paint-classes-%26-festive-diy-sessions/60415"),
  );
  assert.equal(linkOf({ title: "$5.55 Movie Ticket Wednesdays!" }), at("%245-55-movie-ticket-wednesdays!/55264"));
});

Deno.test("no link rather than the listing, or a guess between two pages", () => {
  assert.equal(linkOf({ title: "A Christmas Carol" }), "");
  assert.equal(linkOf({ title: "A Christmas Carol", source_url: LISTING }), "");
  assert.equal(linkOf({ title: "Artists on Fire: Todd Hido Exhibit" }, "page text, no links"), "");
  assert.equal(linkOf({ title: "Jingle Bell Junction Pop-Up" }), "");
});

Deno.test("the model's detail_url settles it only when the page has that link", () => {
  assert.equal(
    linkOf({ title: "Jingle Bell Junction Pop-Up", detail_url: "/event/jingle-bell-junction-pop-up/60218/" }),
    at("jingle-bell-junction-pop-up/60218"),
  );
  // The prompt's own example, which a model can echo back.
  assert.equal(linkOf({ title: "A Christmas Carol", detail_url: "/event/event-name/12345/" }), "");
});

Deno.test("a link the item already has, and any other site, are left alone", () => {
  assert.equal(linkOf({ title: "Annie", source_url: "https://dmplayhouse.com/annie" }), "https://dmplayhouse.com/annie");
  const item = { title: "Annie", detail_url: "/event/annie/1/" };
  assert.equal(linkCatchItems([item], LISTING_HTML, "https://hoytsherman.org/events/")[0], item);
  assert.equal(linkCatchItems([item], LISTING_HTML, at("annie/56289"))[0], item);
});

Deno.test("listing and event pages are told apart", () => {
  for (const u of [LISTING, "https://www.catchdesmoines.com/events", "https://catchdesmoines.com/"]) {
    assert.equal(isCatchListingUrl(u), true, u);
  }
  for (const u of [at("annie/56289"), "https://hoytsherman.org/events/", "", null, "not a url"]) {
    assert.equal(isCatchListingUrl(u), false, String(u));
  }
  assert.equal(catchDetailUrl("/event/annie/56289?utm_source=x"), at("annie/56289"));
  assert.equal(catchDetailUrl("https://evil.example/event/annie/56289/"), null);
});

Deno.test("a stored link is only ever replaced by a better one", () => {
  const page = at("annie/56289");
  assert.ok(isBetterSourceUrl(LISTING, page));
  assert.ok(isBetterSourceUrl("", page));
  assert.ok(isBetterSourceUrl(page, "https://dmplayhouse.com/annie"));
  assert.ok(!isBetterSourceUrl(page, LISTING));
  assert.ok(!isBetterSourceUrl(page, ""));
  assert.ok(!isBetterSourceUrl("", LISTING));
  // The old check took any "/events/" in the stored link for the listing, so
  // the venue's own page would have been replaced by the aggregator's.
  assert.ok(!isBetterSourceUrl("https://dmplayhouse.com/events/annie", page));
});

Deno.test("both scrapers link their Catch Des Moines items and never fall back to the listing", () => {
  const read = (fn: string) => Deno.readTextFileSync(new URL(`../${fn}/index.ts`, import.meta.url));
  const firecrawl = read("firecrawl-scraper");
  assert.match(firecrawl, /linkCatchItems\(jsonLdEvents, /);
  assert.match(firecrawl, /linkCatchItems\(pageItems, /);
  assert.doesNotMatch(firecrawl, /source_url: item\.source_url \|\| url,/);
  const ai = read("ai-crawler");
  assert.match(ai, /linkCatchItems\(extractedData, /);
  assert.match(ai, /linkCatchItems\(extractEventsFromJsonLd\(/);
  assert.doesNotMatch(ai, /a\[class\*=/);
});
