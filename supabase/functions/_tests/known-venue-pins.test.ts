// Run with:
//   deno test --allow-read --allow-net --allow-env --allow-sys supabase/functions/_tests/known-venue-pins.test.ts
//
// WEB-BE-083: the seeded known_venues pins, corrected. Runs the real seeds, the
// three corrections and the owner's repair script in PGlite.

import { strict as assert } from "node:assert";
import * as pglite from "npm:@electric-sql/pglite@0.3.15";

interface PGlite {
  exec(sql: string): Promise<unknown>;
  query<T = Record<string, unknown>>(sql: string, params?: unknown[]): Promise<{ rows: T[] }>;
}
const PGlite = (pglite as unknown as { PGlite: new () => PGlite }).PGlite;

const REPO = new URL("../../../", import.meta.url);
const read = (rel: string) => Deno.readTextFile(new URL(rel, REPO));
const PINS = [
  "supabase/migrations/20261223160010_known_venues_correct_seed_pins.sql",
  "supabase/migrations/20261224160010_known_venues_correct_remaining_seeds.sql",
];

type Pin = [number, number];

/** OpenStreetMap pins. The first thirteen are also what public.venues holds. */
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
  "Wells Fargo Arena": [41.5925082, -93.6210723],
  "Knapp Center": [41.6047781, -93.6522633],
  "The Ingersoll": [41.5866376, -93.6674153],
  "Des Moines Art Center": [41.583942, -93.6811866],
  "Firetrucker Brewery": [41.7299333, -93.6098343],
  "Big Grove Brewery": [41.5864433, -93.6392446],
  "Exile Brewing Company": [41.5830167, -93.6370216],
  "Jester Park Nature Center": [41.7827534, -93.7912393],
  "Scottish Rite Consistory": [41.5909128, -93.6252883],
  "Varsity Cinema": [41.6007718, -93.6505907],
  "Horizon Events Center": [41.6123893, -93.758674],
  "Lauridsen Amphitheater": [41.5713642, -93.6475067],
  "Clive Public Library": [41.6092791, -93.7758319],
  "West Des Moines Public Library": [41.5659923, -93.7591338],
  "Confluence Brewing Company": [41.5683881, -93.6324033],
  "The Brenton Arboretum": [41.6622946, -93.9885848],
  "Pappajohn Sculpture Park": [41.5850834, -93.6354864],
  "Western Gateway Park": [41.585315, -93.6351894],
  "Anne and Bill Riley Stage": [41.5946341, -93.5530285],
  "Susan Knapp Amphitheater": [41.5963725, -93.54961],
  "Paws & Pints": [41.5564052, -93.7021814],
  "HiFi Brew Lounge": [41.5874142, -93.6137827],
  "Downtown Farmers' Market": [41.585053, -93.6207083],
  "Des Moines Biergarten": [41.5713642, -93.6475067],
  "Iowa Distilling Company": [41.4832666, -93.761906],
  "Middlebrook Mercantile": [41.4833035, -93.7562566],
  "Skate South": [41.5117649, -93.5980131],
};

async function correct(db: PGlite): Promise<void> {
  for (const file of PINS) await db.exec(await read(file));
}

/** Everything up to, not including, the two seed-pin corrections. */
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
      date timestamptz NOT NULL, latitude numeric, longitude numeric, venue_id uuid, location text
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

Deno.test("forty seeded pins move to the building and no other row changes", async () => {
  const db = await seeded();
  const before = await pins(db);
  await correct(db);
  assert.deepEqual(await pins(db), { ...before, ...CORRECTED });
  for (const name of Object.keys(CORRECTED)) assert.notDeepEqual(before[name], CORRECTED[name], name);
});

Deno.test("a pin an admin already moved is left alone", async () => {
  const db = await seeded();
  await db.exec("UPDATE public.known_venues SET latitude = 41.58 WHERE name = 'Hoyt Sherman Place'");
  await correct(db);
  assert.deepEqual((await pins(db))["Hoyt Sherman Place"], [41.58, -93.6433]);
});

Deno.test("wrong street addresses are replaced, and an admin's address is left alone", async () => {
  const db = await seeded();
  const addresses = async () =>
    Object.fromEntries(
      (await db.query<{ name: string; a: string }>(
        "SELECT name, concat_ws(', ', address, city, state, zip) AS a FROM public.known_venues",
      )).rows.map((r) => [r.name, r.a]),
    );
  await db.exec("UPDATE public.known_venues SET address = '1 Rink Way' WHERE name = 'Skate South'");
  const before = await addresses();
  await correct(db);
  const after: Record<string, string> = {
    ...before,
    "Wells Fargo Arena": "233 Center St, Des Moines, IA, 50309",
    "Knapp Center": "2525 Forest Ave, Des Moines, IA, 50311",
    "Paws & Pints": "6218 Willowmere Dr, Des Moines, IA, 50321",
    "Susan Knapp Amphitheater": "3000 E Grand Ave, Des Moines, IA, 50317",
    "Des Moines Biergarten": "2201 George Flagg Pkwy, Des Moines, IA, 50321",
    "Middlebrook Mercantile": "4125 Cumming Ave, Cumming, IA, 50061",
  };
  assert.deepEqual(await addresses(), after);
  assert.equal(after["Skate South"], "1 Rink Way, Des Moines, IA, 50321");
  await correct(db);
  assert.deepEqual(await addresses(), after, "a replay is a no-op");
});

Deno.test("the repair script moves upcoming events off every corrected seed pin", async () => {
  const db = await seeded();
  const seeds = await pins(db);
  await correct(db);

  const add = (title: string, venue: string, pin: Pin | [null, null], days = 30, location = "Des Moines, IA") =>
    db.query(
      `INSERT INTO public.events (title, venue, latitude, longitude, date, location) VALUES ($1, $2, $3, $4, now() + make_interval(days => $5), $6)`,
      [title, venue, pin[0], pin[1], days, location],
    );
  for (const name of Object.keys(CORRECTED)) await add(name, name, seeds[name]);
  await add("no pin", "Vibrant Music Hall", [null, null]);
  await add("source gave its own pin", "Vibrant Music Hall", [41.5801, -93.8566]);
  await add("already happened", "Vibrant Music Hall", seeds["Vibrant Music Hall"], -30);
  await add("on that pin, other venue", "Somewhere Else", seeds["Vibrant Music Hall"]);
  const arena = "730 3rd St, Des Moines, IA, 50309";
  await add("arena, seed address", "Wells Fargo Arena", seeds["Wells Fargo Arena"], 30, arena);
  await add("arena, own pin", "Wells Fargo Arena", [41.5926, -93.6211], 30, arena);
  await add("expo center", "EMC Expo Center", [41.5917724, -93.6224828], 30, arena);
  await add("arena, typed address", "Wells Fargo Arena", seeds["Wells Fargo Arena"], 30, "Casey's Center, 3rd St");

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
    "arena, seed address": CORRECTED["Wells Fargo Arena"],
    "arena, own pin": [41.5926, -93.6211],
    "expo center": [41.5917724, -93.6224828],
    "arena, typed address": CORRECTED["Wells Fargo Arena"],
  };
  assert.deepEqual(await at(), expected);
  const locations = await db.query<{ title: string; location: string }>(
    "SELECT title, location FROM public.events WHERE location <> 'Des Moines, IA' ORDER BY title",
  );
  assert.deepEqual(locations.rows.map((r) => [r.title, r.location]), [
    ["arena, own pin", "233 Center St, Des Moines, IA, 50309"],
    ["arena, seed address", "233 Center St, Des Moines, IA, 50309"],
    ["arena, typed address", "Casey's Center, 3rd St"],
    ["expo center", arena],
  ]);

  const saved = () => db.query("SELECT count(*)::int AS n FROM public._backup_web_be_083_event_pins");
  assert.deepEqual((await saved()).rows, [{ n: 44 }]);
  await runScript();
  assert.deepEqual((await saved()).rows, [{ n: 44 }], "a second run finds nothing");
});
