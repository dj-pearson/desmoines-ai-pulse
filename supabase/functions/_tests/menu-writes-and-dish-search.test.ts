// Run with:
//   deno test --allow-read --allow-net --allow-env --allow-sys supabase/functions/_tests/menu-writes-and-dish-search.test.ts
//
// The real migrations in PGlite:
//   * WEB-SEC-101 (20261228011010): only an admin writes menus from a client.
//   * search_dishes (20261228011110): whole words, one row per place, no price
//     from a menu past 180 days.

import { strict as assert } from "node:assert";
import * as pglite from "npm:@electric-sql/pglite@0.3.15";

interface PGlite {
  exec(sql: string): Promise<unknown>;
  query<T = Record<string, unknown>>(sql: string, params?: unknown[]): Promise<{ rows: T[] }>;
}
const PGlite = (pglite as unknown as { PGlite: new () => PGlite }).PGlite;
const migration = (file: string) =>
  Deno.readTextFile(new URL(`../../migrations/${file}`, import.meta.url));

const POLICIES = "20261228011010_menu_writes_admin_only.sql";
const DISHES = "20261228011110_search_dishes.sql";

async function db({ apply = [POLICIES, DISHES] } = {}): Promise<PGlite> {
  const pg = new PGlite();
  await pg.exec(`
    CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;
    CREATE SCHEMA auth;
    CREATE TABLE auth.current (admin boolean);
    INSERT INTO auth.current VALUES (false);
    CREATE FUNCTION auth.role() RETURNS text LANGUAGE sql AS 'SELECT current_user::text';
    CREATE FUNCTION auth.jwt() RETURNS jsonb LANGUAGE sql AS $$ SELECT '{"role":"authenticated"}'::jsonb $$;
    CREATE FUNCTION public.is_admin() RETURNS boolean LANGUAGE sql AS 'SELECT admin FROM auth.current';
    CREATE FUNCTION public.update_updated_at_column() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RETURN NEW; END $$;
    GRANT USAGE ON SCHEMA auth TO anon, authenticated;
    GRANT SELECT ON auth.current TO anon, authenticated;
    CREATE TABLE public.restaurants (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(), name text, slug text UNIQUE, status text, business_status text,
      is_merged boolean NOT NULL DEFAULT false, popularity_score numeric, seo_title text, ai_writeup text, search_vector tsvector
    );
  `);
  await pg.exec(await migration("20260317000001_create_restaurant_menus.sql"));
  for (const file of apply) await pg.exec(await migration(file));
  await pg.exec(`
    GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO authenticated;
    GRANT SELECT ON ALL TABLES IN SCHEMA public TO anon;
  `);
  return pg;
}

interface Place {
  slug: string;
  score?: number;
  status?: string;
  business_status?: string;
  merged?: boolean;
  menuAge?: number;
  items: [section: string, name: string, description: string | null, price: string | null][];
}

async function add(pg: PGlite, p: Place) {
  const { rows: [r] } = await pg.query<{ id: string }>(
    `INSERT INTO restaurants (name, slug, status, business_status, is_merged, popularity_score, seo_title)
     VALUES ($1, $1, $2, $3, $4, $5, 'seo') RETURNING id`,
    [p.slug, p.status ?? null, p.business_status ?? null, p.merged ?? false, p.score ?? null],
  );
  const { rows: [m] } = await pg.query<{ id: string }>(
    `INSERT INTO restaurant_menus (restaurant_id, captured_at) VALUES ($1, now() - make_interval(days => $2)) RETURNING id`,
    [r.id, p.menuAge ?? 3],
  );
  for (const [section, name, description, price] of p.items) {
    await pg.query(
      `INSERT INTO restaurant_menu_items (menu_id, section_name, item_name, item_description, price, price_numeric)
       VALUES ($1, $2, $3, $4, $5::text, nullif(regexp_replace(coalesce($5::text, ''), '[^0-9.]', '', 'g'), '')::numeric)`,
      [m.id, section, name, description, price],
    );
  }
  return { restaurant: r.id, menu: m.id };
}

interface Dish {
  slug: string;
  item_name: string;
  price: string | null;
  aged: boolean;
  match_count: number | bigint;
  data: Record<string, unknown>;
}
const search = async (pg: PGlite, term: string | null, limit = 200) =>
  (await pg.query<Dish>(
    `SELECT restaurant_data->>'slug' AS slug, item_name, price, captured_at < now() - interval '180 days' AS aged,
            match_count, restaurant_data AS data FROM search_dishes($1, $2)`,
    [term, limit],
  )).rows;

const PHO: Place["items"] = [["Noodles", "Pho tai", "beef", "$13"], ["Noodles", "Pho ga", null, "$12"]];

Deno.test("a dish search matches whole words, not parts of them", async () => {
  const pg = await db();
  await add(pg, { slug: "a-dong", items: PHO });
  await add(pg, {
    slug: "steakhouse",
    score: 99,
    items: [["Drinks", "Phony Negroni", null, "$11"], ["Mains", "Chophouse Ribeye", null, "$50"], [
      "Drinks",
      "Euphonium",
      null,
      "$9",
    ], ["Mains", "Fish Taco", null, "$6"]],
  });
  assert.deepEqual((await search(pg, "pho")).map((r) => r.slug), ["a-dong"]);
  assert.deepEqual((await search(pg, "tacos")).map((r) => r.item_name), ["Fish Taco"]);
  // Counter-check: the old function does return the steakhouse for pho.
  const old = await pg.query<{ item_name: string }>("SELECT item_name FROM search_menu_items('pho')");
  assert.ok(old.rows.some((r) => r.item_name === "Phony Negroni"));

  for (const empty of ["", "the", "   ", null]) assert.deepEqual(await search(pg, empty), [], String(empty));
});

Deno.test("one row per place: a name match before a section or description one, then the lowest price", async () => {
  const pg = await db();
  await add(pg, { slug: "by-name", score: 1, items: PHO });
  await add(pg, { slug: "by-section", score: 50, items: [["Pho", "Number 12", null, "$10"]] });
  await add(pg, { slug: "by-description", score: 99, items: [["Soups", "House bowl", "our pho broth", "$8"]] });
  const rows = await search(pg, "pho");
  assert.deepEqual(rows.map((r) => r.slug), ["by-name", "by-section", "by-description"]);
  assert.equal(rows[0].item_name, "Pho ga");
  assert.equal(Number(rows[0].match_count), 2);
  for (const column of ["seo_title", "search_vector", "ai_writeup"]) {
    assert.ok(!(column in rows[0].data), `the list projection leaks ${column}`);
  }
});

Deno.test("a menu past 180 days keeps its date and loses its price", async () => {
  const pg = await db();
  await add(pg, { slug: "fresh", score: 2, menuAge: 180, items: PHO });
  await add(pg, { slug: "stale", score: 1, menuAge: 182, items: PHO });
  assert.deepEqual((await search(pg, "pho")).map((r) => [r.slug, r.price, r.aged]), [
    ["fresh", "$12", true],
    ["stale", null, true],
  ]);
});

Deno.test("merged and closed places, and menus that are not current, are left out", async () => {
  const pg = await db();
  await add(pg, { slug: "merged", merged: true, items: PHO });
  await add(pg, { slug: "shut", status: "closed", items: PHO });
  await add(pg, { slug: "gone", business_status: "CLOSED_PERMANENTLY", items: PHO });
  await add(pg, { slug: "break", business_status: "CLOSED_TEMPORARILY", items: PHO });
  const kept = await add(pg, { slug: "kept", items: PHO });
  assert.deepEqual((await search(pg, "pho")).map((r) => r.slug), ["kept"]);
  // A newer menu without it replaces the old one.
  await pg.query("INSERT INTO restaurant_menus (restaurant_id) VALUES ($1)", [kept.restaurant]);
  assert.deepEqual(await search(pg, "pho"), []);
});

Deno.test("the limit is held between 1 and 200", async () => {
  const pg = await db();
  for (let i = 0; i < 3; i++) await add(pg, { slug: `p${i}`, items: PHO });
  assert.equal((await search(pg, "pho", 0)).length, 1);
  assert.equal((await search(pg, "pho", 2)).length, 2);
  await pg.exec(`
    INSERT INTO restaurants (slug) SELECT 'n' || g FROM generate_series(1, 250) g;
    INSERT INTO restaurant_menus (restaurant_id) SELECT id FROM restaurants WHERE slug LIKE 'n%';
    INSERT INTO restaurant_menu_items (menu_id, item_name)
      SELECT m.id, 'Pho' FROM restaurant_menus m JOIN restaurants r ON r.id = m.restaurant_id WHERE r.slug LIKE 'n%';
  `);
  assert.equal((await search(pg, "pho", 9999)).length, 200);
});

Deno.test("anyone can search dishes; only an admin can write a menu", async () => {
  const pg = await db();
  const { menu, restaurant } = await add(pg, { slug: "a-dong", items: PHO });
  await pg.exec("SET ROLE anon");
  assert.equal((await search(pg, "pho")).length, 1);

  await pg.exec("RESET ROLE; SET ROLE authenticated");
  const denied = /row-level security policy/;
  const item = () => pg.query("INSERT INTO restaurant_menu_items (menu_id, item_name) VALUES ($1, 'fake')", [menu]);
  const version = () => pg.query("INSERT INTO restaurant_menus (restaurant_id) VALUES ($1)", [restaurant]);
  await assert.rejects(item, denied);
  await assert.rejects(version, denied);
  const touched = async (sql: string) => (await pg.query(`${sql} RETURNING id`)).rows.length;
  assert.equal(await touched("UPDATE restaurant_menu_items SET price = '$1'"), 0);
  assert.equal(await touched("DELETE FROM restaurant_menu_items"), 0);
  assert.equal(await touched("UPDATE restaurant_menus SET is_current = true"), 0);
  assert.equal(await touched("DELETE FROM restaurant_menus"), 0);

  await pg.exec("RESET ROLE; UPDATE auth.current SET admin = true; SET ROLE authenticated");
  await item();
  await version();
  // Restore: the older version becomes current and the trigger unmarks the newer.
  assert.equal(await touched(`UPDATE restaurant_menus SET is_current = true WHERE id = '${menu}'`), 1);
  const current = await pg.query<{ id: string }>("SELECT id FROM restaurant_menus WHERE is_current");
  assert.deepEqual(current.rows.map((r) => r.id), [menu]);
  assert.equal(await touched("DELETE FROM restaurant_menu_items WHERE item_name = 'fake'"), 1);
  assert.equal(await touched(`DELETE FROM restaurant_menus WHERE id = '${menu}'`), 1);
});

Deno.test("counter-check: before the migration any signed-in account could publish a dish", async () => {
  const pg = await db({ apply: [] });
  const { menu } = await add(pg, { slug: "a-dong", items: PHO });
  await pg.exec("SET ROLE authenticated");
  await pg.query("INSERT INTO restaurant_menu_items (menu_id, item_name) VALUES ($1, 'fake')", [menu]);
});

Deno.test("no policy left on the menu tables reads the role claim, and a second run changes nothing", async () => {
  const pg = await db();
  await pg.exec(`
    CREATE TABLE public.accessibility_reports (id int);
    CREATE POLICY "Admins can view accessibility reports" ON public.accessibility_reports FOR SELECT
      USING (auth.jwt() ->> 'role' = 'admin');
  `);
  await pg.exec(await migration(POLICIES));
  await pg.exec(await migration(DISHES));
  const { rows } = await pg.query<{ tablename: string; cmd: string; expr: string; roles: string }>(`
    SELECT tablename, cmd, roles::text AS roles, coalesce(qual, '') || ' ' || coalesce(with_check, '') AS expr
    FROM pg_policies WHERE tablename IN ('restaurant_menus', 'restaurant_menu_items', 'accessibility_reports')`);
  assert.equal(rows.length, 10);
  for (const p of rows) assert.doesNotMatch(p.expr, /auth\.(role|jwt)\(/, `${p.tablename} ${p.cmd}`);
  for (const p of rows.filter((p) => p.cmd !== "SELECT")) {
    assert.match(p.expr, /is_admin\(\)/);
    assert.equal(p.roles, "{authenticated}");
  }
});
