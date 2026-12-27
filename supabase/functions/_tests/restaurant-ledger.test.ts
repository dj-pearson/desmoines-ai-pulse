// Run with:
//   deno test --allow-read --allow-net --allow-env --allow-sys supabase/functions/_tests/restaurant-ledger.test.ts
//
// restaurant_ledger (20261228012010) in PGlite, on top of the real lifecycle
// triggers that write the dates it reads. Every date is relative to the
// database clock, so the suite passes on any day.

import { strict as assert } from "node:assert";
import * as pglite from "npm:@electric-sql/pglite@0.3.15";

interface PGlite {
  exec(sql: string): Promise<unknown>;
  query<T = Record<string, unknown>>(sql: string, params?: unknown[]): Promise<{ rows: T[] }>;
}
const PGlite = (pglite as unknown as { PGlite: new () => PGlite }).PGlite;
const migration = (file: string) => Deno.readTextFile(new URL(`../../migrations/${file}`, import.meta.url));

const LEDGER = "20261228012010_restaurant_ledger.sql";
const TODAY = "(now() AT TIME ZONE 'America/Chicago')::date";

async function db({ scraped = true } = {}): Promise<PGlite> {
  const pg = new PGlite();
  await pg.exec(`
    CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;
    CREATE SCHEMA auth; CREATE SCHEMA extensions;
    CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql AS 'SELECT ''11111111-1111-1111-1111-111111111111''::uuid';
    CREATE FUNCTION public.is_admin() RETURNS boolean LANGUAGE sql AS 'SELECT true';
    CREATE FUNCTION extensions.digest(t text, alg text) RETURNS bytea LANGUAGE sql AS 'SELECT sha256(convert_to(t, ''UTF8''))';
    CREATE FUNCTION extensions.gen_random_bytes(n int) RETURNS bytea LANGUAGE sql AS 'SELECT sha256(convert_to(random()::text, ''UTF8''))';
    CREATE TABLE public.restaurants (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(), name text, slug text, cuisine text, city text, location text,
      latitude double precision, longitude double precision, is_merged boolean DEFAULT false,
      status text DEFAULT 'open' CHECK (status IN ('open', 'opening_soon', 'newly_opened', 'announced', 'closed')),
      business_status text, hours_json jsonb, opening_date date, opening_timeframe text, source_url text,
      google_place_id text, created_at timestamptz DEFAULT now()
    );
  `);
  if (scraped) {
    await pg.exec(`CREATE TABLE public.restaurant_openings (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(), name text NOT NULL, description text, location text, cuisine text,
      opening_date date, opening_timeframe text, status text, source_url text, created_at timestamptz DEFAULT now())`);
  }
  for (
    const f of [
      "20261121000010_restaurant_closure_reviews.sql",
      "20261121000020_restaurant_closed_flag_sync.sql",
      "20261121000030_restaurant_closure_reports.sql",
      "20261121000120_restaurant_opening_progress.sql",
      LEDGER,
      LEDGER, // a second run changes nothing
    ]
  ) await pg.exec(await migration(f));
  await pg.exec("GRANT SELECT ON ALL TABLES IN SCHEMA public TO anon");
  return pg;
}

interface Entry {
  name: string;
  kind: string;
  basis: string;
  /** Days from today: 5 is ahead, -5 is behind. */
  offset: number | null;
  timeframe: string | null;
  source_url: string | null;
  slug: string | null;
  city: string | null;
}
const ledger = async (pg: PGlite, args = "") =>
  (await pg.query<Entry>(
    `SELECT name, kind, date_basis AS basis, event_date - ${TODAY} AS "offset", expected_timeframe AS timeframe,
            source_url, slug, city FROM restaurant_ledger(${args})`,
  )).rows;
const brief = (rows: Entry[]) => rows.map((r) => `${r.kind}:${r.name}`);

Deno.test("announced: a future day or season with a source; overtaken and unsourced ones are left out", async () => {
  const pg = await db();
  await pg.exec(`
    INSERT INTO restaurants (name, status, opening_date, opening_timeframe, source_url) VALUES
      ('later', 'announced', ${TODAY} + 40, NULL, 'https://news.example.org/a'),
      ('sooner', 'opening_soon', ${TODAY} + 5, NULL, 'https://news.example.org/b'),
      ('season', 'announced', NULL, 'Fall ' || extract(year FROM ${TODAY} + 366)::int, 'https://news.example.org/c'),
      ('passed day', 'opening_soon', ${TODAY} - 5, NULL, 'https://news.example.org/d'),
      ('passed season', 'announced', NULL, 'Summer 2024', 'https://news.example.org/e'),
      ('no year', 'announced', NULL, 'Coming soon', 'https://news.example.org/f'),
      ('no source', 'announced', ${TODAY} + 5, NULL, NULL),
      ('search page', 'announced', ${TODAY} + 5, NULL, 'https://www.google.com/search?q=new+restaurants'),
      ('script', 'announced', ${TODAY} + 5, NULL, 'javascript:alert(1)')`);
  const rows = await ledger(pg);
  assert.deepEqual(brief(rows), ["announced:sooner", "announced:later", "announced:season"]);
  assert.deepEqual(rows.map((r) => [r.basis, r.offset]), [["expected", 5], ["expected", 40], ["timeframe", null]]);
  assert.match(rows[2].timeframe ?? "", /^Fall \d{4}$/);
});

Deno.test("opened: the listed day, or the day Google first showed it open", async () => {
  const pg = await db();
  await pg.exec(`
    INSERT INTO restaurants (name, status, opening_date, google_place_id) VALUES
      ('dated', 'open', ${TODAY} - 3, NULL),
      ('today', 'newly_opened', ${TODAY}, NULL),
      ('years ago', 'open', ${TODAY} - 400, NULL),
      ('undated flag', 'newly_opened', NULL, NULL),
      ('seen by google', 'announced', NULL, 'PLACE1')`);
  await pg.exec(`UPDATE restaurants SET business_status = 'OPERATIONAL', hours_json = '{"weekdayDescriptions":["Mon: 11-9"]}'
                 WHERE name = 'seen by google'`);
  await pg.exec("UPDATE restaurants SET newly_opened_at = now() - interval '1 day' WHERE name = 'seen by google'");
  const rows = await ledger(pg);
  assert.deepEqual(rows.map((r) => [r.name, r.basis, r.offset]), [
    ["today", "opening_date", 0],
    ["seen by google", "google_open", -1],
    ["dated", "opening_date", -3],
  ]);
  assert.equal(rows[1].source_url, "https://www.google.com/maps/place/?q=place_id:PLACE1");
});

Deno.test("closed: the day it was recorded, by whom in kind only, and never the backfill's day", async () => {
  const pg = await db();
  await pg.exec(`
    INSERT INTO restaurants (name, google_place_id) VALUES ('google says', 'PLACE2'), ('person says', NULL), ('hidden', NULL), ('backfilled', NULL);
    INSERT INTO restaurants (name, status) VALUES ('always closed', 'closed');
    UPDATE restaurants SET business_status = 'CLOSED_PERMANENTLY' WHERE name = 'google says';
    UPDATE restaurants SET status = 'closed' WHERE name IN ('person says', 'hidden', 'backfilled');
    UPDATE restaurants SET is_merged = true WHERE name = 'hidden';
    UPDATE restaurants SET status_changed_by = 'places-backfill' WHERE name = 'backfilled';
    UPDATE restaurants SET status_changed_at = now() - interval '2 days' WHERE name = 'person says'`);
  const rows = await ledger(pg);
  assert.deepEqual(rows.map((r) => [r.name, r.kind, r.basis, r.offset]), [
    ["google says", "closed", "google_closed", 0],
    ["person says", "closed", "marked_closed", -2],
  ]);
  assert.match(rows[0].source_url ?? "", /place_id:PLACE2$/);
  assert.equal(rows[1].source_url, null);
  const all = await pg.query("SELECT * FROM restaurant_ledger()");
  assert.doesNotMatch(JSON.stringify(all.rows), /person:|11111111/, "who closed it is not published");

  // Reopened by a person: no longer a closing.
  await pg.exec("UPDATE restaurants SET status = 'open' WHERE name = 'person says'");
  assert.deepEqual(brief(await ledger(pg)), ["closed:google says"]);
});

Deno.test("what happened comes before what is coming, and the window and limit are held", async () => {
  const pg = await db();
  await pg.exec(`
    INSERT INTO restaurants (name, status, opening_date, source_url) VALUES
      ('soon', 'announced', ${TODAY} + 9, 'https://news.example.org/x'), ('old', 'open', ${TODAY} - 100, NULL), ('new', 'open', ${TODAY} - 2, NULL);
    INSERT INTO restaurants (name) VALUES ('gone');
    UPDATE restaurants SET status = 'closed' WHERE name = 'gone'`);
  assert.deepEqual(brief(await ledger(pg)), ["closed:gone", "opened:new", "opened:old", "announced:soon"]);
  assert.deepEqual(brief(await ledger(pg, "30")), ["closed:gone", "opened:new", "announced:soon"]);
  assert.equal((await ledger(pg, "365, 2")).length, 2);
  assert.equal((await ledger(pg, "365, 0")).length, 1);
  assert.equal((await ledger(pg, "NULL, NULL")).length, 4);
});

Deno.test("scraped announcements join with a source, once, and not when the place is already listed", async () => {
  const pg = await db();
  await pg.exec(`
    INSERT INTO restaurants (name, is_merged) VALUES ('Listed Diner', false), ('Hidden Diner', true);
    INSERT INTO restaurant_openings (name, status, location, opening_date, source_url, created_at) VALUES
      ('Scraped Tacos', 'opening_soon', '12 Main St, Ankeny, IA', ${TODAY} + 3, 'https://news.example.org/t', now()),
      ('scraped tacos ', 'opening_soon', 'elsewhere', ${TODAY} + 8, 'https://news.example.org/t2', now() - interval '9 days'),
      ('listed diner', 'announced', NULL, ${TODAY} + 3, 'https://news.example.org/l', now()),
      ('Hidden Diner', 'announced', NULL, ${TODAY} + 3, 'https://news.example.org/h', now()),
      ('No Source', 'newly_opened', NULL, ${TODAY} - 3, NULL, now())`);
  const rows = await ledger(pg);
  assert.deepEqual(rows.map((r) => [r.name, r.kind, r.offset, r.slug]), [["Scraped Tacos", "announced", 3, null]]);
});

Deno.test("it answers without the scraped table, and for a signed-out reader", async () => {
  const pg = await db({ scraped: false });
  await pg.exec(`INSERT INTO restaurants (name, slug, city, status, opening_date) VALUES ('a', 'a', 'Ankeny', 'open', ${TODAY} - 1)`);
  await pg.exec("SET ROLE anon");
  const [row] = await ledger(pg);
  assert.deepEqual([row.slug, row.city], ["a", "Ankeny"]);
});

Deno.test("a published season ends when its last month does", async () => {
  const pg = await db();
  const cases: [string | null, string | null][] = [
    ["Spring 2026", "2026-06-30"],
    ["late spring 2026", "2026-06-30"],
    ["Summer 2026", "2026-09-30"],
    ["Fall 2026", "2026-12-31"],
    ["early 2027", "2027-04-30"],
    ["mid-2027", "2027-08-31"],
    ["February 2028", "2028-02-29"],
    ["May 2027", "2027-05-31"],
    ["may open in 2027", "2027-12-31"],
    ["Q1 2027", "2027-03-31"],
    ["2027", "2027-12-31"],
    ["2026-2027", "2027-12-31"],
    ["Coming soon", null],
    [null, null],
  ];
  for (const [text, want] of cases) {
    const { rows } = await pg.query<{ d: string | null }>("SELECT restaurant_timeframe_end($1)::text AS d", [text]);
    assert.equal(rows[0].d, want, String(text));
  }
});
