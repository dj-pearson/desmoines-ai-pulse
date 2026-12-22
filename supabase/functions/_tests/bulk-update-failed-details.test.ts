// Run with:
//   deno test --allow-read --allow-net --allow-env --allow-sys supabase/functions/_tests/bulk-update-failed-details.test.ts
//
// WEB-BE-088: when Google's Place Details call failed, the row was written as
// enhanced 'completed' and counted in `updated`. Runs the real handler against
// a stubbed Google and database.
import { strict as assert } from "node:assert";

const env = {
  SUPABASE_URL: "https://db.test",
  SUPABASE_SERVICE_ROLE_KEY: "service-role-for-test",
  GOOGLE_SEARCH_API: "places-key-for-test",
};
const id = (n: number) => `00000000-0000-4000-8000-00000000000${n}`;
const stored = (n: number, over = {}) => ({
  id: id(n), name: `Cafe ${n}`, location: `${n} Main St`, google_place_id: `place-${n}`, enhanced: null, description: null, ...over,
});

Deno.test("a failed Place Details call is an error, not an enrichment", async () => {
  for (const [k, v] of Object.entries(env)) Deno.env.set(k, v);
  const rows = [
    stored(1),
    stored(2),
    stored(3),
    stored(4, { google_place_id: null }), // search finds it, details fail
    stored(5, { google_place_id: null }), // search itself fails
    stored(6, { google_place_id: null, location: null }),
  ];
  const patches = new Map<string, Record<string, unknown>>();
  const json = (body: unknown, status = 200) =>
    new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
  const realFetch = globalThis.fetch;
  const realServe = Deno.serve;
  let handler: ((req: Request) => Promise<Response>) | null = null;
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const req = new Request(input, init);
    const url = new URL(req.url);
    if (url.hostname === "places.googleapis.com") {
      if (url.pathname.endsWith(":searchText")) {
        const { textQuery } = await req.json();
        return textQuery.startsWith("Cafe 5") ? json({}, 429) : json({ places: [{ id: "found-4", displayName: { text: "Cafe 4" } }] });
      }
      if (url.pathname.endsWith("/place-1")) return json({ id: "place-1", rating: 4.5, nationalPhoneNumber: "(515) 555-0100" });
      return json({ error: "no" }, url.pathname.endsWith("/place-3") ? 404 : 429);
    }
    assert.equal(url.hostname, "db.test", `unexpected request to ${url.hostname}`);
    if (url.pathname === "/rest/v1/restaurants") {
      if (req.method === "GET") return json(rows);
      patches.set(url.searchParams.get("id")!.slice(3), await req.json());
      return json([{}]);
    }
    if (url.pathname === "/rest/v1/automation_job_runs" && req.method === "POST") return json({ id: "run1" });
    return json([]);
  }) as typeof fetch;
  // deno-lint-ignore no-explicit-any
  (Deno as any).serve = (h: typeof handler) => { handler = h; };
  try {
    await import("../bulk-update-restaurants/index.ts");
    const res = await handler!(new Request("https://fn.test", {
      method: "POST",
      headers: { Authorization: `Bearer ${env.SUPABASE_SERVICE_ROLE_KEY}` },
      body: JSON.stringify({ restaurantIds: rows.map((r) => r.id), batchSize: 6 }),
    }));
    const body = await res.json();
    assert.equal(res.status, 200);
    assert.equal(body.updated, 1);
    assert.deepEqual(body.errorDetails.map((e: { id: string; error: string }) => [e.id, e.error]), [
      [id(2), "Places 429"],
      [id(3), "Places 404"],
      [id(4), "Places 429"],
      [id(5), "Places search 429"],
      [id(6), "No Google place id, and no address to search with"],
    ]);

    // Counter-case: the row Google answered for is enriched and marked.
    assert.equal(patches.get(id(1))?.enhanced, "completed");
    assert.equal(patches.get(id(1))?.phone, "(515) 555-0100");
    for (const n of [2, 3, 4, 5, 6]) assert.equal(patches.get(id(n))?.enhanced, undefined, `row ${n} is still due`);
    assert.ok(!patches.has(id(2)), "nothing learned, nothing written");
    assert.ok(patches.get(id(3))?.enrich_checked_at, "Google dropped the id: checked, not enriched");
    assert.equal(patches.get(id(4))?.google_place_id, "found-4", "the id the search paid for is kept");
    assert.equal(patches.get(id(4))?.enrich_checked_at, undefined, "and the row is retried next run");
  } finally {
    globalThis.fetch = realFetch;
    // deno-lint-ignore no-explicit-any
    (Deno as any).serve = realServe;
  }
});
