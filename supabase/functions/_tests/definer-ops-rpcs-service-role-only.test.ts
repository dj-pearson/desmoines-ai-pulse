// Run with:
//   deno test --allow-read --allow-net --allow-env --allow-sys supabase/functions/_tests/definer-ops-rpcs-service-role-only.test.ts
//
// WEB-SEC-095: purge_old_events, the scraper and social dispatchers, the
// newsletter claim/reclaim pair and six other SECURITY DEFINER maintenance
// functions kept Postgres's default PUBLIC EXECUTE grant, so the anon key could
// delete every event (purge_old_events(-1200)) or fire paid jobs with the
// service-role key. 20261206000011 revokes them.
//
// Three layers:
//   1. PGlite: stand-in functions with the real signatures get Supabase's
//      default grants, the real migration runs, and has_function_privilege
//      decides. Opens by reproducing the hole.
//   2. Final state: no later migration GRANTs one of them back to PUBLIC, anon
//      or authenticated, grants ALL FUNCTIONS IN SCHEMA public, or DROPs and
//      recreates one (a fresh CREATE gets the PUBLIC grant again).
//   3. No web, iOS or Android client calls one of them.

import { strict as assert } from "node:assert";
import * as pglite from "npm:@electric-sql/pglite@0.3.15";

interface PGlite {
  exec(sql: string): Promise<unknown>;
  query<T = Record<string, unknown>>(sql: string, params?: unknown[]): Promise<{ rows: T[] }>;
}
const PGlite = (pglite as unknown as { PGlite: new () => PGlite }).PGlite;

const MIGRATIONS = new URL("../../migrations/", import.meta.url);
const REPO = new URL("../../../", import.meta.url);
const REVOKE_FILE = "20261206000011_revoke_public_definer_ops_rpcs.sql";

const SIGNATURES = [
  "public.purge_old_events(integer)",
  "public.trigger_due_scraping_jobs()",
  "public.run_scraping_jobs()",
  "public.run_scraping_jobs_simple()",
  "public.run_social_media_automation()",
  "public.run_social_media_publishing()",
  "public.claim_scheduled_newsletter_campaigns(integer)",
  "public.reclaim_stuck_newsletter_campaigns(integer)",
  "public.optimize_database_performance()",
  "public.cleanup_security_logs()",
  "public.cleanup_old_security_logs()",
  "public.process_campaign_lifecycle()",
  "public.regenerate_all_recurring_instances()",
];
const NAMES = SIGNATURES.map((s) => s.replace(/^public\./, "").replace(/\(.*$/, ""));

const revokeSql = () => Deno.readTextFile(new URL(REVOKE_FILE, MIGRATIONS));

// Supabase gives anon, authenticated and service_role EXECUTE on every new
// function in public, on top of Postgres's own PUBLIC grant.
async function supabaseLikeDb(): Promise<PGlite> {
  const db = new PGlite();
  await db.exec(`
    CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;
    GRANT USAGE ON SCHEMA public TO anon, authenticated, service_role;
    ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT EXECUTE ON FUNCTIONS TO anon, authenticated, service_role;
  `);
  for (const sig of SIGNATURES) {
    const name = sig.replace(/\(.*$/, "");
    if (name === "public.purge_old_events") {
      // The real signature and return type, so the migration's CREATE OR
      // REPLACE is checked against what production has.
      await db.exec(
        `CREATE FUNCTION ${name}(retention_months integer DEFAULT 6) RETURNS jsonb
           LANGUAGE sql SECURITY DEFINER AS 'SELECT ''{}''::jsonb';`,
      );
      continue;
    }
    const args = sig.includes("(integer)") ? "p integer DEFAULT 1" : "";
    await db.exec(
      `CREATE FUNCTION ${name}(${args}) RETURNS integer LANGUAGE sql SECURITY DEFINER AS 'SELECT 1';`,
    );
  }
  return db;
}

async function canExecute(db: PGlite, role: string, sig: string): Promise<boolean> {
  const { rows } = await db.query<{ ok: boolean }>(
    "SELECT has_function_privilege($1, $2, 'EXECUTE') AS ok",
    [role, sig],
  );
  return rows[0].ok;
}

Deno.test("before the migration, anon and authenticated can execute every one (the hole)", async () => {
  const db = await supabaseLikeDb();
  for (const sig of SIGNATURES) {
    assert.equal(await canExecute(db, "anon", sig), true, `${sig} should start anon-executable`);
    assert.equal(await canExecute(db, "authenticated", sig), true, sig);
  }
});

Deno.test("after the migration, only service_role and postgres can execute them", async () => {
  const db = await supabaseLikeDb();
  await db.exec(await revokeSql());
  // A role that is only a member of PUBLIC: proves the PUBLIC grant went too,
  // not just the anon and authenticated grants.
  await db.exec("CREATE ROLE nobody_special;");
  for (const sig of SIGNATURES) {
    assert.equal(await canExecute(db, "anon", sig), false, `anon can still execute ${sig}`);
    assert.equal(await canExecute(db, "authenticated", sig), false, `authenticated can still execute ${sig}`);
    assert.equal(await canExecute(db, "nobody_special", sig), false, `PUBLIC can still execute ${sig}`);
    assert.equal(await canExecute(db, "service_role", sig), true, `${sig} must stay callable by service_role`);
    assert.equal(await canExecute(db, "postgres", sig), true, `${sig} must stay callable by pg_cron as postgres`);
  }
});

Deno.test("purge_old_events refuses a retention under one month and keeps its grants", async () => {
  const db = await supabaseLikeDb();
  await db.exec(await revokeSql());
  for (const bad of [-1200, 0]) {
    await assert.rejects(
      () => db.query("SELECT public.purge_old_events($1)", [bad]),
      (e: Error) => /retention_months must be at least 1/.test(e.message),
      `purge_old_events(${bad}) must raise before it deletes anything`,
    );
  }
  await assert.rejects(() => db.query("SELECT public.purge_old_events(NULL)"), /at least 1/);
  // CREATE OR REPLACE must not have handed the grant back.
  assert.equal(await canExecute(db, "anon", "public.purge_old_events(integer)"), false);
  const { rows } = await db.query<{ definer: boolean; returns: string }>(
    `SELECT prosecdef AS definer, pg_get_function_result(oid) AS returns
       FROM pg_proc WHERE oid = 'public.purge_old_events(integer)'::regprocedure`,
  );
  assert.equal(rows[0].returns, "jsonb", "return type must stay jsonb for the cron caller");
  assert.equal(rows[0].definer, true);
});

Deno.test("the migration does not create purge_old_events where it is absent", async () => {
  const db = new PGlite();
  await db.exec("CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;");
  await db.exec(await revokeSql());
  const { rows } = await db.query<{ r: string | null }>(
    "SELECT to_regprocedure('public.purge_old_events(integer)')::text AS r",
  );
  assert.equal(rows[0].r, null, "a fresh CREATE would carry the PUBLIC grant again");
});

Deno.test("no later migration hands EXECUTE back or recreates one of them", async () => {
  const files: string[] = [];
  for await (const e of Deno.readDir(MIGRATIONS)) if (e.name.endsWith(".sql")) files.push(e.name);
  files.sort();
  assert.ok(files.includes(REVOKE_FILE), `${REVOKE_FILE} is missing`);
  const later = files.filter((f) => f > REVOKE_FILE);
  const problems: string[] = [];
  const nameAlt = NAMES.join("|");
  const regrant = new RegExp(
    `GRANT\\s+(EXECUTE|ALL)[^;]*ON\\s+FUNCTION\\s+(public\\.)?(${nameAlt})\\b[^;]*\\bTO\\b[^;]*\\b(PUBLIC|anon|authenticated)\\b`,
    "i",
  );
  const allFunctions = /GRANT\s+(EXECUTE|ALL)[^;]*ON\s+ALL\s+FUNCTIONS\s+IN\s+SCHEMA\s+public[^;]*\bTO\b[^;]*\b(PUBLIC|anon|authenticated)\b/i;
  const drop = new RegExp(`DROP\\s+FUNCTION\\s+(IF\\s+EXISTS\\s+)?(public\\.)?(${nameAlt})\\b`, "i");
  for (const f of later) {
    const sql = (await Deno.readTextFile(new URL(f, MIGRATIONS))).replace(/--.*$/gm, "");
    if (regrant.test(sql)) problems.push(`${f}: re-grants EXECUTE to a client role`);
    if (allFunctions.test(sql)) problems.push(`${f}: grants ALL FUNCTIONS IN SCHEMA public to a client role`);
    if (drop.test(sql)) problems.push(`${f}: drops one; a recreate needs its own REVOKE ... FROM PUBLIC, anon, authenticated`);
  }
  assert.deepEqual(problems, []);
});

Deno.test("the final-state scan fires on a re-grant (counter-test)", () => {
  const nameAlt = NAMES.join("|");
  const regrant = new RegExp(
    `GRANT\\s+(EXECUTE|ALL)[^;]*ON\\s+FUNCTION\\s+(public\\.)?(${nameAlt})\\b[^;]*\\bTO\\b[^;]*\\b(PUBLIC|anon|authenticated)\\b`,
    "i",
  );
  assert.ok(regrant.test("GRANT EXECUTE ON FUNCTION public.purge_old_events(integer) TO anon;"));
  assert.ok(regrant.test("grant all on function run_scraping_jobs() to service_role, authenticated;"));
  assert.ok(!regrant.test("GRANT EXECUTE ON FUNCTION public.purge_old_events(integer) TO service_role;"));
});

Deno.test("every listed function has a guarded revoke in the migration source", async () => {
  const sql = await revokeSql();
  for (const sig of SIGNATURES) assert.ok(sql.includes(`'${sig}'`), `${sig} is not in the revoke list`);
  assert.match(sql, /REVOKE EXECUTE ON FUNCTION %s FROM PUBLIC, anon, authenticated/);
  assert.match(sql, /to_regprocedure\(sig\) IS NOT NULL/);
});

Deno.test("no web, iOS or Android client calls one of them", async () => {
  const codeOnly = (src: string) =>
    src.replace(/\/\*[\s\S]*?\*\//g, "").split("\n").map((l) => l.replace(/(^|[^:])\/\/.*$/, "$1")).join("\n");
  const pattern = new RegExp(`["'](${NAMES.join("|")})["']`);
  const hits: string[] = [];
  const walk = async (dir: URL) => {
    for await (const e of Deno.readDir(dir)) {
      if (e.name === "node_modules" || e.name === "__tests__" || e.name.startsWith(".")) continue;
      const child = new URL(e.name + (e.isDirectory ? "/" : ""), dir);
      if (e.isDirectory) await walk(child);
      else if (/\.(tsx?|swift|kt)$/.test(e.name) && !e.name.endsWith("types.ts") && !/\.test\.tsx?$/.test(e.name)) {
        if (pattern.test(codeOnly(await Deno.readTextFile(child)))) hits.push(child.pathname);
      }
    }
  };
  for (const r of ["src", "ios", "android"]) {
    try {
      await walk(new URL(r + "/", REPO));
    } catch (e) {
      if (!(e instanceof Deno.errors.NotFound)) throw e;
    }
  }
  assert.deepEqual(hits, [], "a client call would be denied after the revoke; give that function an is_admin() check instead");
});
