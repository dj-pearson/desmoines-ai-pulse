/**
 * search-new-restaurants: a second location is offered, not hidden.
 *
 * The search dropped any Places result whose name matched a listed row, and
 * the name set came only from rows with a place id, so every name match was a
 * different place: another location. Identity is now the place id; a
 * same-name result is kept and names the listings it shares a name with.
 */
import { strict as assert } from "node:assert";
const assertEquals = (a: unknown, b: unknown) => assert.deepStrictEqual(a, b);
import {
  classifyCandidate,
  indexListed,
  restaurantNameKey,
} from "../search-new-restaurants/candidates.ts";

const LISTED = indexListed([
  { name: "Fong's Pizza", location: "223 4th St, Des Moines, IA 50309, USA", google_place_id: "place-downtown" },
  { name: "Unlinked Cafe", location: "1 Main St, Ankeny, IA 50023, USA", google_place_id: null },
  { name: null, location: null, google_place_id: "place-nameless" },
]);

Deno.test("the same place id is already listed", () => {
  assertEquals(classifyCandidate("place-downtown", "Fong's Pizza", LISTED), { kind: "listed" });
});

Deno.test("a same-name result at a different place is another location, kept", () => {
  const v = classifyCandidate("place-ankeny", "Fong's Pizza", LISTED);
  assertEquals(v.kind, "new");
  if (v.kind === "new") {
    assertEquals(v.sameNameListings, [
      { location: "223 4th St, Des Moines, IA 50309, USA", has_place_id: true },
    ]);
  }
});

Deno.test("curly apostrophes, case and spacing do not hide the match", () => {
  const v = classifyCandidate("place-x", "FONG’S   pizza", LISTED);
  assertEquals(v.kind === "new" && v.sameNameListings.length, 1);
  assertEquals(restaurantNameKey(" Fong’s  Pizza "), "fong's pizza");
});

Deno.test("a listing without a place id is reported, flagged, not treated as identity", () => {
  const v = classifyCandidate("place-unlinked", "unlinked cafe", LISTED);
  assertEquals(v, { kind: "new", sameNameListings: [{ location: "1 Main St, Ankeny, IA 50023, USA", has_place_id: false }] });
});

Deno.test("an unknown name is new with nothing attached", () => {
  assertEquals(classifyCandidate("place-new", "Brand New Bistro", LISTED), { kind: "new", sameNameListings: [] });
});

Deno.test("a place-id-less row still indexes; a nameless row only by id", () => {
  assertEquals(LISTED.placeIds.has("place-nameless"), true);
  assertEquals(LISTED.byName.has(""), false);
});

Deno.test("index.ts no longer filters on the name set", async () => {
  const src = await Deno.readTextFile(new URL("../search-new-restaurants/index.ts", import.meta.url));
  assertEquals(src.includes("existingNames"), false);
  assertEquals(src.includes('.not("google_place_id", "is", null)'), false);
});
