// Run with:
//   deno test --allow-read --allow-net --allow-env --allow-sys supabase/functions/_tests/seatgeek-category.test.ts
//
// WEB-BE-083: a SeatGeek event's category comes from the type in its URL. The
// adapter and the owner's backfill script run over the same table, so a word
// added to one and not the other fails here.

import { strict as assert } from "node:assert";
import * as pglite from "npm:@electric-sql/pglite@0.3.15";
import { seatgeekUrlType, toAdapterEvent } from "../_shared/domain-adapters/seatgeek.ts";

interface PGlite {
  exec(sql: string): Promise<unknown>;
  query<T = Record<string, unknown>>(sql: string, params?: unknown[]): Promise<{ rows: T[] }>;
}
const PGlite = (pglite as unknown as { PGlite: new () => PGlite }).PGlite;

const page = (type: string) => `https://seatgeek.com/some-act-tickets/${type}/2099-01-09-7-pm/18603225`;
const atVenue = (type: string, slug = "des-moines-iowa-xbk-live-2099-01-09-7-pm") =>
  `https://seatgeek.com/some-act-tickets/${slug}/${type}/18603225`;

/** Every type in production's 733 SeatGeek URLs on 2026-12-22. */
const BY_TYPE: Record<string, string[]> = {
  Sports: [
    "auto-racing", "baseball", "basketball", "college-wrestling", "football", "minor-league-baseball",
    "minor-league-hockey", "nascar", "nascar-cup-series", "nba", "nba-g-league", "ncaa-basketball",
    "ncaa-football", "ncaa-soccer", "ncaa-womens-basketball", "oreilly-auto-parts-series", "rodeo", "sports",
    "womens-college-soccer", "womens-college-volleyball", "wrestling", "wwe",
  ],
  Music: ["classical", "concert", "music-festival", "orchestral", "vocal"],
  Arts: ["broadway", "cirque-du-soleil", "dance", "theater"],
  Comedy: ["comedy"],
  Family: ["family"],
  Entertainment: ["entertainment"],
};
const CASES: Array<[url: string, category: string]> = [
  ...Object.entries(BY_TYPE).flatMap(([category, types]) =>
    types.flatMap((t): Array<[string, string]> => [[page(t), category], [atVenue(t), category]])
  ),
  // The venue slug is not the type, whatever words it holds.
  [atVenue("concert", "des-moines-iowa-temple-theater-2099-01-09-7-pm"), "Music"],
  [atVenue("nba", "10-7-2026-ames-iowa-hilton-coliseum"), "Sports"],
  [`${page("dance")}?aid=1&next=/x/nba/`, "Arts"],
  // A word inside another word is not a match: "nbafest".
  [page("nbafest"), "Entertainment"],
];

const categoryOf = (url?: string, type?: string) =>
  toAdapterEvent({ title: "Some Act", datetime_local: "2099-01-09T19:00:00", url, type })?.category;

Deno.test("the adapter reads the category from the URL", () => {
  for (const [url, category] of CASES) assert.equal(categoryOf(url), category, url);
});

Deno.test("without a usable URL the API type decides, and an unknown one is Entertainment", () => {
  assert.equal(categoryOf(undefined, "minor_league_hockey"), "Sports");
  assert.equal(categoryOf("https://seatgeek.com/some-act-tickets/1", "classical_orchestral_instrumental"), "Music");
  assert.equal(categoryOf(page("entertainment"), "comedy"), "Comedy");
  assert.equal(categoryOf(page("entertainment"), "magic_show"), "Entertainment");
  assert.equal(categoryOf(), "Entertainment");
  assert.equal(seatgeekUrlType("https://example.com/a/nba/2099-01-09-7-pm/1"), null);
});

Deno.test("the backfill gives a stored row the category the adapter would", async () => {
  const db = new PGlite();
  await db.exec(`
    CREATE TABLE public.events (id serial PRIMARY KEY, title text, date timestamptz DEFAULT now(), category text, source_url text);
  `);
  const add = (title: string, category: string, url: string) =>
    db.query("INSERT INTO public.events (title, category, source_url) VALUES ($1, $2, $3)", [title, category, url]);
  for (const [url] of CASES) await add(url, "Entertainment", url);
  await add("admin set", "Community", page("nba"));
  await add("other site", "Entertainment", "https://example.com/a/nba/2099-01-09-7-pm/1");

  const script = await Deno.readTextFile(
    new URL("../../../scripts/web-be-083-backfill-seatgeek-categories.sql", import.meta.url),
  );
  const block = script.slice(script.indexOf("-- BEGIN;"), script.indexOf("-- COMMIT;"));
  await db.exec(script);
  const stored = () => db.query<{ title: string; category: string }>("SELECT title, category FROM public.events ORDER BY id");
  assert.ok((await stored()).rows.slice(0, CASES.length).every((r) => r.category === "Entertainment"), "a preview writes nothing");
  await db.exec(block.replace(/^-- /gm, "") + "COMMIT;");

  const got = Object.fromEntries((await stored()).rows.map((r) => [r.title, r.category]));
  assert.deepEqual(got, {
    ...Object.fromEntries(CASES),
    "admin set": "Community",
    "other site": "Entertainment",
  });
});
