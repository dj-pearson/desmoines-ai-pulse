/**
 * WEB-ADS-041: the personal weekly digest hid paid sponsored listings from
 * free readers and showed them, unlabelled, to Insider/VIP members who are
 * sold "Ad-free browsing". The upgrade email sold "premium picks", which no
 * plan lists.
 *
 * Run: `deno test --allow-read supabase/functions/_tests/digest-sponsored.test.ts`
 */
import { assert, assertEquals, assertFalse } from "jsr:@std/assert@1";
import {
  DIGEST_SPONSORED_CAP,
  type DigestPlaceRow,
  digestIsAdFree,
  isSponsorshipActive,
  pickDigestPlaces,
  renderDigestPlaces,
} from "../_shared/digestSponsored.ts";
import { buildUpgradePromptEmail } from "../_shared/billingLinks.ts";

const NOW = new Date("2025-12-06T18:00:00Z");
const SITE = "https://desmoinesinsider.test";

const rows: DigestPlaceRow[] = [
  { id: "o1", name: "Organic One", is_sponsored: false },
  { id: "s1", name: "Paid Bistro", is_sponsored: true, sponsored_until: "2025-12-31T00:00:00Z" },
  { id: "s2", name: "Paid Diner", is_sponsored: true, sponsored_until: null },
  { id: "x1", name: "Lapsed Cafe", is_sponsored: true, sponsored_until: "2025-11-01T00:00:00Z" },
  { id: "o2", name: "Organic Two", is_sponsored: null },
];

function render(picked: ReturnType<typeof pickDigestPlaces>) {
  return renderDigestPlaces(picked, { heading: "New restaurants", path: "restaurants", fallbackName: "Restaurant", site: SITE });
}

Deno.test("Insider and VIP tiers are ad-free; free is not; a failed tier read is ad-free", () => {
  assert(digestIsAdFree("insider", false));
  assert(digestIsAdFree("vip", false));
  assertFalse(digestIsAdFree("free", false));
  assertFalse(digestIsAdFree(undefined, false));
  assert(digestIsAdFree("free", true), "not knowing the tier must not show ads to someone who may have paid to avoid them");
});

Deno.test("a free reader gets an active sponsored listing, first, capped, and labelled in HTML and text", () => {
  const picked = pickDigestPlaces(rows, { adFree: false, limit: 3, now: NOW });
  assertEquals(picked.map((p) => p.id), ["s1", "o1", "x1"]);
  assertEquals(picked.filter((p) => p.sponsored).length, DIGEST_SPONSORED_CAP);
  const out = render(picked);
  assert(out.html.includes(`${SITE}/restaurants/s1">Paid Bistro</a> <em>(Sponsored)</em>`), out.html);
  assert(out.text.includes("Paid Bistro (Sponsored)"), out.text);
  // Organic and lapsed rows carry no label.
  assertEquals(out.text.match(/\(Sponsored\)/g)?.length, 1);
  assertEquals(out.html.match(/Sponsored/g)?.length, 1);
});

Deno.test("an Insider/VIP digest contains no active sponsored listing", () => {
  const picked = pickDigestPlaces(rows, { adFree: true, limit: 5, now: NOW });
  assertEquals(picked.map((p) => p.id), ["o1", "x1", "o2"]);
  assertFalse(picked.some((p) => p.sponsored));
  const out = render(picked);
  assertFalse(out.html.includes("Sponsored"));
  assertFalse(out.html.includes("Paid Bistro") || out.html.includes("Paid Diner"));
});

Deno.test("an expired sponsorship is treated as organic: shown to everyone, never labelled", () => {
  const lapsed = rows[3];
  assertFalse(isSponsorshipActive(lapsed, NOW));
  assert(isSponsorshipActive(rows[1], NOW));
  assert(isSponsorshipActive(rows[2], NOW), "no sponsored_until means open-ended");
  for (const adFree of [true, false]) {
    const picked = pickDigestPlaces([lapsed], { adFree, limit: 3, now: NOW });
    assertEquals(picked, [{ ...lapsed, sponsored: false }]);
  }
});

// Counter-assertion: the cap and the filter are what keep paid rows out. With
// a larger cap the second paid row appears, and labelled, so the assertions
// above are not passing because pick ignores sponsored rows entirely.
Deno.test("negative control: raising the cap admits the second paid row, still labelled", () => {
  const picked = pickDigestPlaces(rows, { adFree: false, limit: 5, now: NOW, sponsoredCap: 2 });
  assertEquals(picked.filter((p) => p.sponsored).map((p) => p.id), ["s1", "s2"]);
  assertEquals(render(picked).text.match(/\(Sponsored\)/g)?.length, 2);
});

Deno.test("both copies of the agent pick and render through the shared helper", async () => {
  for (const file of ["../_shared/agents/weekly-digest-personal.ts", "../agent-weekly-digest/index.ts"]) {
    const code = await Deno.readTextFile(new URL(file, import.meta.url));
    assert(code.includes("pickDigestPlaces(restaurants, { adFree"), `${file} picks restaurants through the helper`);
    assert(code.includes("pickDigestPlaces(attractions, { adFree"), `${file} picks attractions through the helper`);
    assert(code.includes("renderDigestPlaces(pickedRest") && code.includes("renderDigestPlaces(pickedAttr"), `${file} renders through the helper`);
    assert(code.includes("is_sponsored, sponsored_until"), `${file} reads sponsored_until`);
    assertFalse(/is_sponsored\)\)/.test(code), `${file} has no hand-rolled sponsored filter left`);
  }
});

Deno.test("the upgrade email names only benefits planBenefits.ts sells", async () => {
  const plans = await Deno.readTextFile(new URL("../../../src/lib/planBenefits.ts", import.meta.url));
  const up = buildUpgradePromptEmail(SITE);
  for (const part of [up.html, up.text]) {
    assertFalse(/premium picks/i.test(part), "no plan sells 'premium picks'");
    assert(/ad-free browsing/i.test(part));
    assert(/AI Trip Planner/.test(part));
  }
  assert(plans.includes('"Ad-free browsing"'), "planBenefits.ts still sells ad-free browsing");
  assert(plans.includes('key: "trip_planner"'), "planBenefits.ts still sells the trip planner");
});
