// Run with:
//   deno test --allow-read --allow-net --allow-env --allow-sys supabase/functions/_tests/restaurant-discovery.test.ts
//
// WEB-BE-088: the weekly discovery sweep, its review queue, and the opening
// scraper's duplicate check. No request leaves the process: fetch is replaced.

import { strict as assert } from "node:assert";
import * as pglite from "npm:@electric-sql/pglite@0.3.15";
import {
  type Cell,
  cellRadius,
  type DiscoveredPlace,
  GRID_COLS,
  GRID_ROWS,
  HARD_MAX_REQUESTS,
  METRO,
  pickCandidates,
  requestCap,
  seedCells,
  sweepMetro,
} from "../restaurant-discovery/sweep.ts";
import { findExistingOpening, townIn } from "../restaurant-opening-scraper/match.ts";
import { buildDoNotIngestList } from "../_shared/restaurantDoNotIngest.ts";
import { fetchAllRows } from "../_shared/fetchAllRows.ts";
import { isExcludedChain } from "../_shared/restaurantChains.ts";

const REPO = new URL("../../../", import.meta.url);

// --- the sweep -------------------------------------------------------------

type Point = { id: string; latitude: number; longitude: number };

/** Answers like searchNearby: inside the circle, at most 20. */
function fakePlaces(points: Point[]) {
  const calls: Cell[] = [];
  return {
    calls,
    search: (cell: Cell) => {
      calls.push(cell);
      const r = cellRadius(cell);
      const inside = points.filter((p) => {
        const dy = (p.latitude - cell.latitude) * 111_320;
        const dx = (p.longitude - cell.longitude) * 111_320 * Math.cos((cell.latitude * Math.PI) / 180);
        return Math.hypot(dx, dy) <= r;
      });
      return Promise.resolve({ places: inside.slice(0, 20).map((p): DiscoveredPlace => ({ id: p.id })) });
    },
  };
}

/** 100 places on a 10 by 10 lattice about 250 m apart, downtown. */
const DOWNTOWN: Point[] = Array.from({ length: 100 }, (_, i) => ({
  id: `d${i}`,
  latitude: 41.58 + Math.floor(i / 10) * 0.00225,
  longitude: -93.64 + (i % 10) * 0.003,
}));

Deno.test("a full cell is split until every place in it is seen", async () => {
  const google = fakePlaces(DOWNTOWN);
  const out = await sweepMetro(google.search, { maxRequests: HARD_MAX_REQUESTS });
  assert.equal(out.places.length, 100, "one unsplit search would have shown 20");
  assert.equal(out.stopped, "complete");
  assert.equal(out.cellsTruncated, 0);
  assert.equal(out.requests, google.calls.length);
  assert.ok(Math.min(...google.calls.map(cellRadius)) < 1000, "dense cells are searched at a small radius");
});

Deno.test("the sweep never exceeds its cap, and capped runs together cover the whole metro", async () => {
  const seen = new Set<string>();
  const edge: Point = { id: "last", latitude: METRO.maxLatitude - 0.01, longitude: METRO.maxLongitude - 0.01 };
  let startSeed = 0;
  let runs = 0;
  for (; runs < 12 && !(seen.has("last") && seen.size === 101); runs++) {
    const google = fakePlaces([...DOWNTOWN, edge]);
    const out = await sweepMetro(google.search, { maxRequests: 43, startSeed });
    assert.ok(google.calls.length <= 43, `${google.calls.length} requests`);
    out.places.forEach((p) => seen.add(p.id!));
    startSeed = out.nextSeed;
  }
  assert.equal(seen.size, 101);
  assert.ok(runs > 1, "counter-check: one capped run is not enough");
});

Deno.test("a cell too dense for the cap does not hold every later run in place", async () => {
  const out = await sweepMetro(
    () => Promise.resolve({ places: Array.from({ length: 20 }, (_, i) => ({ id: `x${i}` })) }),
    { maxRequests: 7, startSeed: 79 },
  );
  assert.equal(out.requests, 7);
  assert.equal(out.stopped, "cap");
  assert.equal(out.nextSeed, 0, "passes over the cell and wraps");
});

Deno.test("a refusal from Google stops the spending at once; a transient error does not", async () => {
  let calls = 0;
  const refused = await sweepMetro(() => {
    calls++;
    return Promise.resolve({ error: "Places 403", fatal: true });
  }, { maxRequests: 200, startSeed: 5 });
  assert.equal(calls, 1);
  assert.equal(refused.nextSeed, 5, "the unsearched cell is where the next run starts");

  calls = 0;
  const flaky = await sweepMetro(() => {
    calls++;
    return Promise.resolve(calls === 1 ? { error: "timeout", fatal: false } : { places: [] });
  }, { maxRequests: 200 });
  assert.equal(calls, GRID_ROWS * GRID_COLS);
  assert.deepEqual(flaky.errors, ["timeout"]);
});

Deno.test("the caller can lower the cap and cannot raise it past the hard limit", () => {
  assert.equal(requestCap(undefined), 200);
  assert.equal(requestCap("nonsense"), 200);
  assert.equal(requestCap(-1), 200);
  assert.equal(requestCap(10), 10);
  assert.equal(requestCap(1e9), HARD_MAX_REQUESTS);
});

Deno.test("the grid covers the same box the site calls the metro", async () => {
  const geo = await Deno.readTextFile(new URL("src/lib/geo.ts", REPO));
  const box = geo.slice(geo.indexOf("DES_MOINES_METRO_BOUNDS = {"));
  for (const [k, v] of Object.entries(METRO)) {
    assert.equal(Number(box.match(new RegExp(`${k}: (-?[\\d.]+)`))?.[1]), v, k);
  }
  const cells = seedCells();
  assert.ok(Math.abs(Math.min(...cells.map((c) => c.latitude - c.halfLat)) - METRO.minLatitude) < 1e-9);
  assert.ok(Math.abs(Math.max(...cells.map((c) => c.longitude + c.halfLng)) - METRO.maxLongitude) < 1e-9);
});

// --- what gets proposed ----------------------------------------------------

const place = (id: string, name: string, over: Partial<DiscoveredPlace> = {}): DiscoveredPlace => ({
  id,
  displayName: { text: name },
  formattedAddress: "1 Main St, Ankeny, IA 50023, USA",
  location: { latitude: 41.73, longitude: -93.6 },
  businessStatus: "OPERATIONAL",
  types: ["restaurant", "food"],
  primaryType: "restaurant",
  ...over,
});

Deno.test("only unlisted, unblocked, open restaurants are proposed, and each skip says why", () => {
  const { rows, skipped } = pickCandidates(
    [
      place("new", "New Noodle House"),
      place("branch", "Fong's Pizza"),
      place("have", "Renamed Since"),
      place("blocked", "Anything"),
      place("blocked-by-name", "Gone Grill"),
      place("shut", "Shut Cafe", { businessStatus: "CLOSED_PERMANENTLY" }),
      place("pump", "Fuel Stop", { primaryType: "gas_station" }),
      place("w", "Wendy\u2019s"),
      place("noname", ""),
    ],
    [
      { id: "r1", name: "Fong\u2019s Pizza", google_place_id: "other-branch" },
      { id: "r2", name: "Old Name", google_place_id: "have" },
    ],
    buildDoNotIngestList([{ google_place_id: "blocked", restaurant_name: "X" }, { restaurant_name: "Gone Grill" }]),
  );
  assert.deepEqual(rows.map((r) => [r.google_place_id, r.same_name_restaurant_ids]), [["new", []], ["branch", ["r1"]]]);
  assert.deepEqual(skipped, {
    incomplete: 1, not_operational: 1, not_restaurant: 1, chain: 1, stored: 1, do_not_ingest: 2,
  });
});

Deno.test("chains match with an apostrophe and only from the start of a word", () => {
  for (const n of ["Wendy's", "Arby\u2019s", "McDonald's", "Casey's", "Hy-Vee Market Grille"]) assert.ok(isExcludedChain(n), n);
  for (const n of ["Masonic Lodge Kitchen", "Lucca", ""]) assert.ok(!isExcludedChain(n), n);
});

Deno.test("fetchAllRows reads past the 1000-row page and throws on a failed page", async () => {
  const table = Array.from({ length: 2300 }, (_, i) => i);
  const rows = await fetchAllRows<number>((a, b) => Promise.resolve({ data: table.slice(a, b + 1), error: null }));
  assert.equal(rows.length, 2300);
  await assert.rejects(() => fetchAllRows(() => Promise.resolve({ data: null, error: { message: "boom" } })), /boom/);
});

// --- the opening scraper's duplicate check ---------------------------------

const row = (name: string, location: string | null, over = {}) => ({ id: name + location, name, location, city: null, ...over });

Deno.test("a row whose location enrichment rewrote to a street address is still the same restaurant", () => {
  const stored = [row("Smokey's BBQ", "1615 SW Main St, Ankeny, IA 50023, USA")];
  assert.equal(findExistingOpening(stored, { name: "Smokey's BBQ", location: "Ankeny, IA" }), stored[0]);
  assert.equal(findExistingOpening(stored, { name: "Smokey\u2019s  BBQ Restaurant", location: "Des Moines" }), stored[0]);
  assert.equal(findExistingOpening(stored, { name: "Smokey's BBQ" }), stored[0], "no location in the article");
  assert.equal(findExistingOpening(stored, { name: "Smokey Joe's", location: "Ankeny, IA" }), null, "counter-check");
  assert.equal(findExistingOpening(stored, { name: "" }), null);
});

Deno.test("a branch in a different suburb is a different restaurant", () => {
  const dsm = row("Fong's Pizza", "223 4th St, Des Moines, IA 50309, USA");
  const ankeny = row("Fong's Pizza", "1450 SW Vintage Pkwy, Ankeny, IA 50023, USA");
  assert.equal(findExistingOpening([dsm], { name: "Fong's Pizza", location: "Waukee, IA" }), null);
  assert.equal(findExistingOpening([dsm, ankeny], { name: "Fong's Pizza", location: "Ankeny" }), ankeny);
  assert.equal(findExistingOpening([dsm], { name: "Fong's Pizza", location: "West Des Moines, IA" }), null);
});

Deno.test("a merged duplicate still counts as stored, and the live row is preferred", () => {
  const gone = row("Iowa Taproom", "215 E 3rd St, Des Moines, IA", { is_merged: true });
  const live = row("The Iowa Taproom", "215 E 3rd St, Des Moines, IA");
  assert.equal(findExistingOpening([gone, live], { name: "Iowa Taproom", location: "Des Moines" }), live);
  assert.equal(findExistingOpening([gone], { name: "Iowa Taproom", location: "Des Moines" }), gone);
});

Deno.test("townIn reads the town, not a street or a shorter name inside it", () => {
  assert.equal(townIn("100 5th St, West Des Moines, IA"), "west des moines");
  assert.equal(townIn("12 Adel Ave, Ankeny, IA"), "ankeny");
  assert.equal(townIn("Downtown Des Moines"), "des moines");
  assert.equal(townIn("5 Jamestown Rd"), null, "ames inside a word");
});

// --- the queue table -------------------------------------------------------

interface PGlite {
  exec(sql: string): Promise<unknown>;
  query<T>(sql: string): Promise<{ rows: T[] }>;
}

Deno.test("the queue is readable by admins only, and a rejected place cannot be proposed again", async () => {
  const pg = new (pglite as unknown as { PGlite: new () => PGlite }).PGlite();
  await pg.exec(`
    CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role BYPASSRLS;
    CREATE TABLE public.who (admin boolean); INSERT INTO public.who VALUES (false);
    GRANT SELECT ON public.who TO PUBLIC;
    CREATE FUNCTION public.is_admin() RETURNS boolean LANGUAGE sql AS 'SELECT admin FROM public.who';
  `);
  const sql = await Deno.readTextFile(new URL("supabase/migrations/20261221080010_restaurant_candidates.sql", REPO));
  await pg.exec(sql);
  await pg.exec(sql); // safe to apply twice
  const propose = `INSERT INTO public.restaurant_candidates (google_place_id, name) VALUES ('p1', 'X')
    ON CONFLICT (google_place_id) DO NOTHING RETURNING id`;
  await pg.exec("SET ROLE service_role");
  assert.equal((await pg.query(propose)).rows.length, 1);
  await pg.exec("UPDATE public.restaurant_candidates SET status = 'rejected'");
  assert.equal((await pg.query(propose)).rows.length, 0);

  const read = "SELECT status FROM public.restaurant_candidates";
  await pg.exec("RESET ROLE; SET ROLE anon");
  await assert.rejects(() => pg.query(read), /permission denied/);
  await pg.exec("RESET ROLE; SET ROLE authenticated");
  assert.equal((await pg.query(read)).rows.length, 0, "a signed-in visitor sees nothing");
  await assert.rejects(() => pg.query("UPDATE public.restaurant_candidates SET status = 'approved'"), /permission denied/);
  await pg.exec("RESET ROLE; UPDATE public.who SET admin = true; SET ROLE authenticated");
  assert.deepEqual((await pg.query(read)).rows, [{ status: "rejected" }]);
});

// --- approving and rejecting -------------------------------------------------

const SLUGS = "supabase/migrations/20260822000018_slug_city_suffix.sql";
const REVIEW = "supabase/migrations/20261222150010_restaurant_candidate_review.sql";
const UNDO = "supabase/migrations/20261224170010_undo_restaurant_candidate_rejection.sql";

/** The queue, the tables the RPCs touch, the real slug trigger, and an admin signed in. */
async function reviewDb() {
  const pg = new (pglite as unknown as { PGlite: new () => PGlite }).PGlite();
  const sql = (path: string) => Deno.readTextFile(new URL(path, REPO));
  const admin = "00000000-0000-4000-8000-0000000000ad";
  await pg.exec(`
    CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role BYPASSRLS;
    CREATE SCHEMA auth; GRANT USAGE ON SCHEMA auth TO PUBLIC;
    CREATE TABLE auth.users (id uuid PRIMARY KEY); INSERT INTO auth.users VALUES ('${admin}');
    CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql AS $$ SELECT '${admin}'::uuid $$;
    CREATE TABLE public.who (admin boolean); INSERT INTO public.who VALUES (true);
    GRANT SELECT ON public.who TO PUBLIC;
    CREATE FUNCTION public.is_admin() RETURNS boolean LANGUAGE sql AS 'SELECT admin FROM public.who';
    CREATE TABLE public.restaurants (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(), name text NOT NULL, slug text UNIQUE, location text, city text,
      latitude float8, longitude float8, google_place_id text, status text, cuisine text, is_featured boolean,
      is_merged boolean NOT NULL DEFAULT false, merged_into uuid, hidden_at timestamptz,
      created_at timestamptz DEFAULT now());
    CREATE FUNCTION public.generate_restaurant_slug(n text) RETURNS text LANGUAGE sql AS
      $$ SELECT regexp_replace(lower(n), '[^a-z0-9]+', '-', 'g') $$;
  `);
  await pg.exec(await sql(SLUGS));
  await pg.exec(`CREATE TRIGGER slug BEFORE INSERT OR UPDATE OF name ON public.restaurants
    FOR EACH ROW EXECUTE FUNCTION public.auto_generate_restaurant_slug()`);
  // The table as created, with its CHECKs, less its foreign key and RLS.
  const blacklist = await sql("supabase/migrations/20260127000000_restaurant_blacklist.sql");
  await pg.exec(blacklist.slice(0, blacklist.indexOf("-- Trigger for updated_at")));
  await pg.exec(await sql("supabase/migrations/20261221080010_restaurant_candidates.sql"));
  await pg.exec(await sql(REVIEW));
  await pg.exec(await sql(REVIEW)); // safe to apply twice
  await pg.exec(await sql(UNDO));

  const propose = async (placeId: string, name = "Taco Spot", address = "5 Oak St, Ankeny, IA 50023, USA") =>
    (await pg.query<{ id: string }>(`INSERT INTO public.restaurant_candidates
      (google_place_id, name, formatted_address, latitude, longitude)
      VALUES ('${placeId}', '${name}', '${address}', 41.7, -93.6) RETURNING id`)).rows[0].id;
  const rpc = async (call: string, role = "authenticated") => {
    await pg.exec(`SET ROLE ${role}`);
    try {
      return (await pg.query<{ r: Record<string, unknown> }>(`SELECT public.${call} AS r`)).rows[0].r;
    } finally {
      await pg.exec("RESET ROLE");
    }
  };
  const approve = (id: string, role?: string) => rpc(`approve_restaurant_candidate('${id}')`, role);
  const reject = (id: string, reason: string, note = "") =>
    rpc(`reject_restaurant_candidate('${id}', '${reason}', '${note}')`);
  const rows = async (query: string) => (await pg.query<Record<string, unknown>>(query)).rows;
  const undo = (id: string, role?: string) => rpc(`undo_restaurant_candidate_rejection('${id}')`, role);
  return { pg, admin, propose, approve, reject, undo, rows };
}

Deno.test("approve adds the listing once, with the town and coordinates, and only for an admin", async () => {
  const { pg, admin, propose, approve, reject, rows } = await reviewDb();
  const id = await propose("p1");
  await assert.rejects(() => approve(id, "anon"), /permission denied/);
  await pg.exec("UPDATE public.who SET admin = false");
  await assert.rejects(() => approve(id), /Admins only/);
  await assert.rejects(() => reject(id, "chain"), /Admins only/);
  await pg.exec("UPDATE public.who SET admin = NULL");
  await assert.rejects(() => approve(id), /Admins only/);
  assert.equal((await rows("SELECT 1 FROM public.restaurants")).length, 0);

  await pg.exec("UPDATE public.who SET admin = true");
  const result = await approve(id);
  assert.equal(result.outcome, "added");
  assert.deepEqual(
    await rows("SELECT id, name, slug, city, latitude, google_place_id, status, cuisine FROM public.restaurants"),
    [{
      id: result.restaurant_id, name: "Taco Spot", slug: "taco-spot", city: "Ankeny", latitude: 41.7,
      google_place_id: "p1", status: "open", cuisine: null,
    }],
  );
  assert.deepEqual(await rows("SELECT status, restaurant_id, reviewed_by FROM public.restaurant_candidates"), [
    { status: "approved", restaurant_id: result.restaurant_id, reviewed_by: admin },
  ]);
  await assert.rejects(() => approve(id), /Already approved/);
  await assert.rejects(() => reject(id, "chain"), /Already approved/);

  // Another branch of the same name is a second listing with its own slug.
  assert.equal((await approve(await propose("p2", "Taco Spot", "1 Elm, Bondurant, IA 50035, USA"))).outcome, "added");
  // An address with no town in it leaves city empty instead of storing a street.
  await approve(await propose("p3", "Cart", "Hwy 65, IA 50035"));
  assert.deepEqual(await rows("SELECT slug, city FROM public.restaurants WHERE google_place_id <> 'p1' ORDER BY slug"), [
    { slug: "cart", city: null },
    { slug: "taco-spot-bondurant", city: "Bondurant" },
  ]);
});

Deno.test("approve never adds a place id that is already listed, merged, hidden or blocked", async () => {
  const { pg, propose, approve, rows } = await reviewDb();
  await pg.exec(`
    INSERT INTO public.restaurants (id, name, google_place_id) VALUES
      ('00000000-0000-4000-8000-000000000001', 'Live', 'live'),
      ('00000000-0000-4000-8000-000000000002', 'Kept', 'kept');
    INSERT INTO public.restaurants (name, google_place_id, is_merged, merged_into) VALUES
      ('Old', 'merged', true, '00000000-0000-4000-8000-000000000002');
    INSERT INTO public.restaurants (name, google_place_id, hidden_at) VALUES ('Gone', 'hidden', now());
    INSERT INTO public.restaurant_blacklist (google_place_id, restaurant_name, reason, reason_category, expires_at) VALUES
      ('blocked', 'B', 'x', 'spam', NULL), ('lapsed', 'L', 'x', 'spam', now() - interval '1 day');
  `);
  const listed = (n: number) => ({ outcome: "already_listed", restaurant_id: `00000000-0000-4000-8000-00000000000${n}` });
  assert.deepEqual(await approve(await propose("live")), listed(1));
  assert.deepEqual(await approve(await propose("merged")), listed(2));
  const hidden = await propose("hidden");
  const blocked = await propose("blocked");
  await assert.rejects(() => approve(hidden), /admin hid this listing/);
  await assert.rejects(() => approve(blocked), /do-not-add list/);
  assert.equal((await rows("SELECT 1 FROM public.restaurants")).length, 4, "nothing was added");
  assert.equal((await rows("SELECT 1 FROM public.restaurant_candidates WHERE status = 'pending'")).length, 2);
  // Counter-case: an expired block no longer blocks.
  assert.equal((await approve(await propose("lapsed"))).outcome, "added");
});

Deno.test("a unique violation resolves to the listing that won, and any other one still fails", async () => {
  const { pg, propose, approve, rows } = await reviewDb();
  // The index slice 3 adds. A row another session commits between the check
  // and the insert is stood in for by a policy that hides it from the function
  // until an insert has been tried (a sequence survives the rolled-back insert).
  await pg.exec(`
    CREATE UNIQUE INDEX one_place ON public.restaurants (google_place_id);
    INSERT INTO public.restaurants (id, name, google_place_id)
      VALUES ('00000000-0000-4000-8000-000000000001', 'Winner', 'raced');
    CREATE SEQUENCE public.tried;
    CREATE FUNCTION public.note_try() RETURNS trigger LANGUAGE plpgsql AS
      $$ BEGIN PERFORM nextval('public.tried'); RETURN NEW; END $$;
    CREATE TRIGGER a_try BEFORE INSERT ON public.restaurants FOR EACH ROW EXECUTE FUNCTION public.note_try();
    CREATE ROLE definer;
    GRANT ALL ON ALL TABLES IN SCHEMA public TO definer;
    GRANT ALL ON ALL SEQUENCES IN SCHEMA public TO definer;
    GRANT USAGE, CREATE ON SCHEMA public TO definer;
    ALTER TABLE public.restaurants ENABLE ROW LEVEL SECURITY;
    CREATE POLICY see ON public.restaurants FOR SELECT TO definer
      USING (google_place_id <> 'raced' OR (SELECT is_called FROM public.tried));
    CREATE POLICY add ON public.restaurants FOR INSERT TO definer WITH CHECK (true);
    ALTER TABLE public.restaurant_candidates DISABLE ROW LEVEL SECURITY;
    ALTER FUNCTION public.approve_restaurant_candidate(uuid) OWNER TO definer;
  `);
  assert.deepEqual(await approve(await propose("raced")), {
    outcome: "already_listed",
    restaurant_id: "00000000-0000-4000-8000-000000000001",
  });
  assert.equal((await rows("SELECT 1 FROM public.restaurants")).length, 1);

  await pg.exec("CREATE UNIQUE INDEX one_name ON public.restaurants (name)");
  const clash = await propose("different-place", "Winner");
  await assert.rejects(() => approve(clash), /one_name/);
  assert.deepEqual(await rows(`SELECT status FROM public.restaurant_candidates WHERE id = '${clash}'`), [
    { status: "pending" },
  ]);
});

Deno.test("reject blocks the place, and blocks the name only when the reason is about the name", async () => {
  const { propose, reject, rows } = await reviewDb();
  const listNow = async () =>
    buildDoNotIngestList(await rows("SELECT google_place_id, restaurant_name FROM public.restaurant_blacklist"));
  const branch = (id: string): DiscoveredPlace[] => [place(id, "Taco Spot")];

  const far = await propose("far");
  await assert.rejects(() => reject(far, "admin_hidden"), /Unknown reason/);
  await assert.rejects(() => reject(far, "other", "  "), /Say why/);
  await reject(far, "out_of_scope", "In Ames");
  assert.equal(pickCandidates(branch("far"), [], await listNow()).rows.length, 0, "not proposed again");
  assert.equal(pickCandidates(branch("near"), [], await listNow()).rows.length, 1, "the metro branch still is");

  await reject(await propose("chain-1"), "chain");
  assert.equal(pickCandidates(branch("near"), [], await listNow()).rows.length, 0, "a chain is blocked by name");
  assert.deepEqual(await rows("SELECT reason, reason_category FROM public.restaurant_blacklist ORDER BY reason"), [
    { reason: "In Ames", reason_category: "out_of_scope" },
    { reason: "Rejected in the discovery queue", reason_category: "chain" },
  ]);
  assert.equal((await rows("SELECT 1 FROM public.restaurant_candidates WHERE status = 'rejected'")).length, 2);
});

Deno.test("undo returns a rejected place to the queue and lifts only the block its rejection added", async () => {
  const { pg, propose, approve, reject, undo, rows } = await reviewDb();
  const names = () => rows("SELECT restaurant_name AS n FROM public.restaurant_blacklist ORDER BY 1");
  const id = await propose("p1");
  await assert.rejects(() => undo(id), /Not rejected, it is pending/);
  await reject(await propose("p2", "Other Spot"), "chain");
  await reject(id, "chain");

  await assert.rejects(() => undo(id, "anon"), /permission denied/);
  await pg.exec("UPDATE public.who SET admin = false");
  await assert.rejects(() => undo(id), /Admins only/);
  await pg.exec("UPDATE public.who SET admin = true");
  assert.deepEqual(await names(), [{ n: "Other Spot" }, { n: "Taco Spot" }]);

  assert.deepEqual(await undo(id), { still_blocked: false });
  assert.deepEqual(await names(), [{ n: "Other Spot" }]);
  assert.deepEqual(await rows(`SELECT status, reviewed_at, reviewed_by FROM public.restaurant_candidates WHERE id = '${id}'`), [
    { status: "pending", reviewed_at: null, reviewed_by: null },
  ]);

  // A block someone added separately is not this rejection's to lift.
  // Dated, because PGlite's clock ticks in milliseconds and now() could tie.
  await pg.exec(`INSERT INTO public.restaurant_blacklist (google_place_id, restaurant_name, reason, reason_category, blocked_at)
    VALUES ('p1', 'Added by hand', 'x', 'spam', now() - interval '1 day')`);
  await reject(id, "duplicate");
  assert.deepEqual(await undo(id), { still_blocked: true });
  assert.deepEqual(await names(), [{ n: "Added by hand" }, { n: "Other Spot" }]);
  await pg.exec("DELETE FROM public.restaurant_blacklist WHERE restaurant_name = 'Added by hand'");
  assert.equal((await approve(id)).outcome, "added", "and it can be approved again");
});

// --- the function itself ---------------------------------------------------

Deno.test("the function writes candidates only, and spends nothing while the queue is missing", async () => {
  const env = {
    SUPABASE_URL: "https://db.test",
    SUPABASE_SERVICE_ROLE_KEY: "service-role-for-test",
    GOOGLE_SEARCH_API: "places-key-for-test",
  };
  for (const [k, v] of Object.entries(env)) Deno.env.set(k, v);
  let queueExists = false;
  let placesCalls = 0;
  const writes: { path: string; body: string }[] = [];
  const json = (body: unknown, status = 200) =>
    new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

  const realFetch = globalThis.fetch;
  const realServe = Deno.serve;
  let handler: ((req: Request) => Promise<Response>) | null = null;
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const req = new Request(input, init);
    const url = new URL(req.url);
    if (url.hostname === "places.googleapis.com") {
      placesCalls++;
      return json({ places: placesCalls === 1 ? [place("fresh", "Fresh Place"), place("have", "Lucca")] : [] });
    }
    assert.equal(url.hostname, "db.test", `unexpected request to ${url.hostname}`);
    const path = url.pathname.replace("/rest/v1/", "");
    if (req.method !== "GET") writes.push({ path, body: await req.text() });
    if (path === "restaurant_candidates") {
      if (!queueExists) return json({ code: "42P01", message: "relation does not exist" }, 404);
      return json(req.method === "POST" ? [{ id: "c1" }] : []);
    }
    if (path === "restaurants") return json([{ id: "r1", name: "Lucca", google_place_id: "have" }]);
    if (path === "automation_job_runs" && req.method === "POST") return json({ id: "run1" });
    return json([]);
  }) as typeof fetch;
  // deno-lint-ignore no-explicit-any
  (Deno as any).serve = (h: typeof handler) => { handler = h; };
  try {
    await import("../restaurant-discovery/index.ts");
    const call = (bearer: string) =>
      handler!(new Request("https://fn.test", {
        method: "POST",
        headers: { Authorization: `Bearer ${bearer}` },
        body: JSON.stringify({ maxRequests: 6 }),
      }));

    assert.equal((await call(env.SUPABASE_SERVICE_ROLE_KEY)).status, 500);
    assert.equal(placesCalls, 0, "no paid request before the queue is known to exist");

    queueExists = true;
    writes.length = 0;
    const res = await call(env.SUPABASE_SERVICE_ROLE_KEY);
    const body = await res.json();
    assert.equal(res.status, 200);
    assert.equal(placesCalls, 6);
    assert.equal(body.requests, 6);
    assert.equal(body.added, 1);
    assert.deepEqual([...new Set(writes.map((w) => w.path))].filter((p) => !p.startsWith("rpc/")).sort(), [
      "automation_job_runs",
      "restaurant_candidates",
    ]);
    const queued = JSON.parse(writes.find((w) => w.path === "restaurant_candidates")!.body);
    assert.deepEqual(queued.map((r: { google_place_id: string }) => r.google_place_id), ["fresh"]);
  } finally {
    globalThis.fetch = realFetch;
    // deno-lint-ignore no-explicit-any
    (Deno as any).serve = realServe;
  }
});
