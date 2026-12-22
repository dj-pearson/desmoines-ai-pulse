// Run with:
//   deno test --allow-read --allow-net --allow-env --allow-sys supabase/functions/_tests/known-venue-pins.test.ts
//
// WEB-BE-083: the seeded known_venues pins, corrected. Runs the real seeds, the
// two corrections and the owner's repair script in PGlite.

import { strict as assert } from "node:assert";
import * as pglite from "npm:@electric-sql/pglite@0.3.15";

interface PGlite {
  exec(sql: string): Promise<unknown>;
  query<T = Record<string, unknown>>(sql: string, params?: unknown[]): Promise<{ rows: T[] }>;
}
const PGlite = (pglite as unknown as { PGlite: new () => PGlite }).PGlite;

const REPO = new URL("../../../", import.meta.url);
const read = (rel: string) => Deno.readTextFile(new URL(rel, REPO));
const PINS = "supabase/migrations/20261223160010_known_venues_correct_seed_pins.sql";

type Pin = [number, number];

/** The pins public.venues holds for the same places (20261018000045). */
const CORRECTED: Record<string, Pin> = {
  "Val Air Ballroom": [41.5853367, -93.7064721],
  "Living History Farms": [41.623332, -93.7849694],
  "Vibrant Music Hall": [41.5803102, -93.8567176],
  "Water Works Park": [41.5689149, -93.6607467],
  "Iowa State Fairgrounds": [41.5954105, -93.5464497],
  "Prairie Meadows Casino & Hotel": [41.6550811, -93.4896999],
  "xBk Live": [41.5997929, -93.649295],
  "Des Moines Community Playhouse": [41.5927717, -93.673876],
  "Science Center of Iowa": [41.5827401, -93.6208481],
  "Civic Center of Greater Des Moines": [41.5871908, -93.620488],
  "Hoyt Sherman Place": [41.5889555, -93.6381497],
  "Greater Des Moines Botanical Garden": [41.5967526, -93.6139687],
  "Principal Park": [41.5802173, -93.6166144],
};

/** Everything up to, not including, the thirteen-pin correction. */
async function seeded(): Promise<PGlite> {
  const db = new PGlite();
  await db.exec(`
    CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;
    CREATE SCHEMA auth;
    CREATE TABLE auth.users (id uuid PRIMARY KEY);
    CREATE FUNCTION public.is_admin() RETURNS boolean LANGUAGE sql AS 'SELECT false';
    CREATE TABLE public.venues (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), name text, known_venue_id uuid);
    CREATE TABLE public.events (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(), title text NOT NULL, venue text,
      date timestamptz NOT NULL, latitude numeric, longitude numeric, venue_id uuid
    );
  `);
  for (const file of [
    "20260203000000_known_venues.sql",
    "20260203000001_add_more_known_venues.sql",
    "20260919000002_find_matching_venue_conservative.sql",
    "20261221050010_seatgeek_venue_aliases.sql",
    "20261222120010_known_venues_missing_upcoming.sql",
  ]) await db.exec(await read(`supabase/migrations/${file}`));
  return db;
}

async function pins(db: PGlite): Promise<Record<string, Pin>> {
  const { rows } = await db.query<{ name: string; latitude: number; longitude: number }>(
    "SELECT name, latitude, longitude FROM public.known_venues",
  );
  return Object.fromEntries(rows.map((r) => [r.name, [r.latitude, r.longitude]]));
}

Deno.test("thirteen seeded pins move to the building and no other row changes", async () => {
  const db = await seeded();
  const before = await pins(db);
  await db.exec(await read(PINS));
  assert.deepEqual(await pins(db), { ...before, ...CORRECTED });
  for (const name of Object.keys(CORRECTED)) assert.notDeepEqual(before[name], CORRECTED[name], name);
});

Deno.test("a pin an admin already moved is left alone", async () => {
  const db = await seeded();
  await db.exec("UPDATE public.known_venues SET latitude = 41.58 WHERE name = 'Hoyt Sherman Place'");
  await db.exec(await read(PINS));
  assert.deepEqual((await pins(db))["Hoyt Sherman Place"], [41.58, -93.6433]);
});

Deno.test("the repair script moves upcoming events off every corrected seed pin", async () => {
  const db = await seeded();
  const seeds = await pins(db);
  await db.exec(await read(PINS));

  const add = (title: string, venue: string, pin: Pin | [null, null], days = 30) =>
    db.query(
      `INSERT INTO public.events (title, venue, latitude, longitude, date) VALUES ($1, $2, $3, $4, now() + make_interval(days => $5))`,
      [title, venue, pin[0], pin[1], days],
    );
  for (const name of Object.keys(CORRECTED)) await add(name, name, seeds[name]);
  await add("no pin", "Vibrant Music Hall", [null, null]);
  await add("source gave its own pin", "Vibrant Music Hall", [41.5801, -93.8566]);
  await add("already happened", "Vibrant Music Hall", seeds["Vibrant Music Hall"], -30);
  await add("on that pin, other venue", "Somewhere Else", seeds["Vibrant Music Hall"]);

  // The REPAIR block ships commented out; run it as the owner would.
  const script = await read("scripts/web-be-083-repair-event-coordinates.sql");
  const block = script.slice(script.indexOf("-- BEGIN;"), script.indexOf("-- COMMIT;"));
  const runScript = async () => {
    await db.exec(script);
    await db.exec(block.replace(/^-- /gm, "") + "COMMIT;");
    await db.exec("DROP TABLE event_pin_repair");
  };
  await runScript();
  const at = async () =>
    Object.fromEntries(
      (await db.query<{ title: string; lat: number; lng: number }>(
        "SELECT title, latitude::float8 AS lat, longitude::float8 AS lng FROM public.events",
      )).rows.map((r) => [r.title, [r.lat, r.lng]]),
    );
  const expected = {
    ...CORRECTED,
    "no pin": CORRECTED["Vibrant Music Hall"],
    "source gave its own pin": [41.5801, -93.8566],
    "already happened": seeds["Vibrant Music Hall"],
    "on that pin, other venue": seeds["Vibrant Music Hall"],
  };
  assert.deepEqual(await at(), expected);

  const saved = () => db.query("SELECT count(*)::int AS n FROM public._backup_web_be_083_event_pins");
  assert.deepEqual((await saved()).rows, [{ n: 14 }]);
  await runScript();
  assert.deepEqual((await saved()).rows, [{ n: 14 }], "a second run finds nothing");
});
