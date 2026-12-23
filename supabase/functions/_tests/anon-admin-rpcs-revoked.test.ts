// Run with:
//   deno test --allow-read --allow-net --allow-env --allow-sys supabase/functions/_tests/anon-admin-rpcs-revoked.test.ts
//
// WEB-SEC-114: the merge, moderation and maintenance functions were executable
// with the public key. 20261224180010 revokes that. The real migration runs in
// PGlite over stand-ins that have the real signatures and Supabase's default
// grants; the last two tests keep later migrations and the clients honest.

import { strict as assert } from "node:assert";
import * as pglite from "npm:@electric-sql/pglite@0.3.15";

interface PGlite {
  exec(sql: string): Promise<unknown>;
  query<T>(sql: string, params?: unknown[]): Promise<{ rows: T[] }>;
}
const PGlite = (pglite as unknown as { PGlite: new () => PGlite }).PGlite;

const REPO = new URL("../../../", import.meta.url);
const MIGRATIONS = new URL("supabase/migrations/", REPO);
const FILE = "20261224180010_revoke_anon_admin_and_ops_rpcs.sql";

const sql = await Deno.readTextFile(new URL(FILE, MIGRATIONS));
const [admin, server] = [...sql.matchAll(/ARRAY ARRAY\[([\s\S]*?)\]\n/g)]
  .map((m) => [...m[1].matchAll(/'(public\.[^']+)'/g)].map((s) => s[1]));
const nameOf = (sig: string) => sig.replace(/^public\./, "").replace(/\(.*$/, "");

Deno.test("anon loses every one, admins keep theirs, the service role keeps all", async () => {
  assert.equal(admin.length, 5);
  assert.equal(server.length, 14);
  const db = new PGlite();
  await db.exec(`
    CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;
    ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT EXECUTE ON FUNCTIONS TO anon, authenticated, service_role;
  `);
  for (const sig of [...admin, ...server, "public.increment_event_view(uuid)"]) {
    await db.exec(`CREATE FUNCTION ${sig} RETURNS void LANGUAGE sql SECURITY DEFINER AS 'SELECT 1'`.replace("RETURNS void", "RETURNS integer"));
  }
  const can = async (role: string, sig: string) =>
    (await db.query<{ ok: boolean }>("SELECT has_function_privilege($1, $2, 'EXECUTE') AS ok", [role, sig])).rows[0].ok;
  for (const sig of [...admin, ...server]) assert.equal(await can("anon", sig), true, `${sig}: the hole should reproduce`);

  await db.exec(sql);
  await db.exec(sql); // rerunnable: it may be pasted into production before the push
  for (const sig of [...admin, ...server]) {
    assert.equal(await can("anon", sig), false, sig);
    assert.equal(await can("service_role", sig), true, sig);
    assert.equal(await can("authenticated", sig), admin.includes(sig), sig);
  }
  assert.equal(await can("anon", "public.increment_event_view(uuid)"), true, "visitors still count views");
});

Deno.test("no later migration hands one back", async () => {
  const names = [...admin, ...server].map(nameOf);
  for await (const { name } of Deno.readDir(MIGRATIONS)) {
    if (!name.endsWith(".sql") || name <= FILE) continue;
    const later = (await Deno.readTextFile(new URL(name, MIGRATIONS))).replace(/--.*$/gm, "");
    assert.doesNotMatch(later, /GRANT[^;]*ALL FUNCTIONS IN SCHEMA public[^;]*\b(PUBLIC|anon)\b/i, name);
    for (const fn of names) {
      assert.doesNotMatch(later, new RegExp(`GRANT[^;]*\\b${fn}\\b[^;]*\\bTO\\b[^;]*\\b(PUBLIC|anon)\\b`, "i"), `${name}: ${fn}`);
      assert.doesNotMatch(later, new RegExp(`DROP FUNCTION[^;]*\\b${fn}\\b`, "i"), `${name} recreates ${fn}, which gets the default grants again`);
    }
  }
});

Deno.test("no browser or app code calls a server-only one", async () => {
  const walk = async function* (dir: URL): AsyncGenerator<URL> {
    for await (const e of Deno.readDir(dir)) {
      if (e.isDirectory) yield* walk(new URL(`${e.name}/`, dir));
      else if (/\.(tsx?|swift|kt)$/.test(e.name) && e.name !== "types.ts") yield new URL(e.name, dir);
    }
  };
  const call = new RegExp(`["'](${server.map(nameOf).join("|")})["']`);
  let read = 0;
  for (const dir of ["src/", "ios/DesMoinesInsider/", "android/app/src/main/"]) {
    for await (const file of walk(new URL(dir, REPO))) {
      read++;
      assert.doesNotMatch(await Deno.readTextFile(file), call, file.pathname);
    }
  }
  assert.ok(read > 500, `only ${read} files read`);
});
