// Run with:
//   deno test --allow-read supabase/functions/_tests/api-restaurants-query.test.ts
//
// The public restaurant API sent assistants to places that had shut, listed a
// merged duplicate beside the row it was merged into, and paged on name alone.

import { strict as assert } from "node:assert";
import { API_RESTAURANT_COLUMNS, applyApiRestaurantFilters, formatApiRestaurant } from "../api-restaurants/query.ts";

/** Records the calls a supabase-js builder would get. */
function recorder() {
  const calls: string[] = [];
  const builder: Record<string, unknown> = {};
  for (const method of ["neq", "eq", "ilike", "or", "order", "range"]) {
    builder[method] = (...args: unknown[]) => {
      calls.push(`${method}:${args.map((a) => (typeof a === "object" ? JSON.stringify(a) : String(a))).join("|")}`);
      return builder;
    };
  }
  return { builder, calls };
}

function callsFor(params: Record<string, unknown> = {}) {
  const { builder, calls } = recorder();
  const out = applyApiRestaurantFilters(builder, { limit: 20, offset: 40, ...params });
  assert.equal(out, builder);
  return calls;
}

const NOT_CLOSED = "or:status.is.null,status.not.in.(closed,permanently_closed,closed_permanently)";
const NOT_GOOGLE_CLOSED = "or:business_status.is.null,business_status.neq.CLOSED_PERMANENTLY";

Deno.test("merged and closed places are left out, and a null status is kept", () => {
  const calls = callsFor();
  assert.ok(calls.includes("neq:is_merged|true"));
  assert.ok(calls.includes(NOT_CLOSED));
  assert.ok(calls.includes(NOT_GOOGLE_CLOSED));
});

Deno.test("an explicit status is the caller's own filter", () => {
  const closed = callsFor({ status: "closed" });
  assert.ok(closed.includes("eq:status|closed"));
  assert.ok(!closed.includes(NOT_CLOSED), "asking for closed places would return none");
  assert.ok(!closed.includes(NOT_GOOGLE_CLOSED));
  assert.ok(closed.includes("neq:is_merged|true"));

  // Our status says open and Google says it shut: still not one to send anybody to.
  const open = callsFor({ status: "open" });
  assert.ok(open.includes("eq:status|open"));
  assert.ok(!open.includes(NOT_CLOSED));
  assert.ok(open.includes(NOT_GOOGLE_CLOSED));
});

Deno.test("the order ends in a unique key, before the page is cut", () => {
  const calls = callsFor();
  assert.deepEqual(calls.slice(-3), ['order:name|{"ascending":true}', 'order:id|{"ascending":true}', "range:40|59"]);
});

Deno.test("the filters and their aliases still apply", () => {
  const calls = callsFor({ cuisine: "Thai", location: "Ankeny", term: "pho", price: "$$" });
  assert.ok(calls.includes("ilike:cuisine|%Thai%"));
  assert.ok(calls.includes("or:city.ilike.%Ankeny%,location.ilike.%Ankeny%"));
  assert.ok(calls.includes("or:name.ilike.%pho%,description.ilike.%pho%,cuisine.ilike.%pho%"));
  assert.ok(calls.includes("eq:price_range|$$"));
});

Deno.test("a result gains slug, url and business_status and loses nothing", () => {
  const row = { id: "r1", slug: "a-dong", name: "A Dong", business_status: "OPERATIONAL", latitude: 41.5, longitude: -93.6 };
  const out = formatApiRestaurant(row);
  assert.equal(out.url, "https://desmoinesinsider.com/restaurants/a-dong");
  assert.equal(out.slug, "a-dong");
  assert.equal(out.business_status, "OPERATIONAL");
  assert.deepEqual(out.coordinates, { latitude: 41.5, longitude: -93.6 });
  assert.equal(formatApiRestaurant({ id: "r2" }).url, "https://desmoinesinsider.com/restaurants/r2");
  assert.equal(formatApiRestaurant({ id: "r2" }).coordinates, null);
  // The fields shipped callers read.
  for (
    const field of [
      "id", "name", "cuisine", "description", "location", "city", "rating", "price_range", "phone", "website",
      "image_url", "opening_date", "status", "coordinates", "google_place_id", "opening_timeframe",
    ]
  ) assert.ok(field in out, field);
  for (const column of ["slug", "business_status"]) assert.ok(API_RESTAURANT_COLUMNS.split(", ").includes(column));
});
