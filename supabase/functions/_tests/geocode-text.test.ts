// Run with:
//   deno test --allow-read supabase/functions/_tests/geocode-text.test.ts
//
// WEB-BE-088: the geocoder took the first hit in the world, which put three
// Des Moines restaurants in Washington, California and Burlington, Iowa. The
// hits below are Nominatim's own answers, read 2026-12-22.
import { strict as assert } from "node:assert";
import { geocodeText, type NominatimHit } from "../_shared/geocodeText.ts";

const hit = (lat: string, lon: string, town: string, state: string, code: string): NominatimHit => ({
  lat, lon, address: { town, state, "ISO3166-2-lvl4": `US-${code}` },
});
const WASHINGTON = hit("47.3600726", "-122.3240678", "Des Moines", "Washington", "WA");
const CALIFORNIA = hit("37.9479786", "-122.0607963", "Pleasant Hill", "California", "CA");
const PLEASANT_HILL = hit("41.5964843", "-93.5148963", "Pleasant Hill", "Iowa", "IA");
const BURLINGTON = hit("40.8069073", "-91.1035143", "Burlington", "Iowa", "IA");
const LE_MARS = hit("42.7935225", "-96.1665780", "Le Mars", "Iowa", "IA");
const CRESTED_BUTTE = hit("38.8696710", "-106.9879630", "Crested Butte", "Colorado", "CO");

async function look(text: string, answer: (q: string) => NominatimHit[] | number) {
  const asked: URL[] = [];
  const fetchFn = ((input: URL) => {
    asked.push(input);
    const a = answer(input.searchParams.get("q")!);
    return Promise.resolve(typeof a === "number" ? new Response("", { status: a }) : Response.json(a));
  }) as typeof fetch;
  return { found: await geocodeText(text, { fetchFn, pauseMs: 0 }), asked };
}

Deno.test("a suburb's name finds the suburb, not its namesake", async () => {
  const { found, asked } = await look("Pleasant Hill", () => [CALIFORNIA, PLEASANT_HILL]);
  assert.deepEqual(found, { latitude: 41.5964843, longitude: -93.5148963 });
  assert.equal(asked[0].searchParams.get("viewbox"), "-94.4,42.2,-92.9,41.1");
});

Deno.test("no coordinates is the answer when every hit is somewhere the text does not name", async () => {
  assert.equal((await look("Pleasant Hill", () => [CALIFORNIA])).found, null);
  assert.equal((await look("Des Moines area", () => [WASHINGTON])).found, null);
  assert.equal((await look("9 Washington St, Des Moines, IA", () => [WASHINGTON])).found, null);
  assert.equal((await look("208 Third St., Des Moines, IA", () => [BURLINGTON])).found, null, "Des Moines County");
});

Deno.test("an address that names a town outside the area still resolves", async () => {
  assert.equal((await look("35 Central Ave NW, Le Mars, IA 51031, USA", () => [LE_MARS])).found?.latitude, 42.7935225);
  assert.equal((await look("120 Elk Ave, Crested Butte, CO 81224, USA", () => [CRESTED_BUTTE])).found?.latitude, 38.869671);
});

Deno.test("a failed or empty answer moves on to the address without its suite", async () => {
  const { found, asked } = await look("5 Main St Suite 160, Pleasant Hill, IA 50327, USA", (q) =>
    /Suite/.test(q) ? 503 : [PLEASANT_HILL]);
  assert.equal(found?.latitude, 41.5964843);
  assert.equal(asked.length, 2);
  const same = await look("Ankeny", () => []);
  assert.equal(same.found, null);
  assert.equal(same.asked.length, 1, "the same text is not asked twice");
});
