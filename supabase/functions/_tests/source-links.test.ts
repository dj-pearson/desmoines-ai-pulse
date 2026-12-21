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
import { isDeniedSourceUrl } from "../_shared/sourceLinks.ts";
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
