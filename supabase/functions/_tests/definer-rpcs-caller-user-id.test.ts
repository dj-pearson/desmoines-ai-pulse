// Run with:
//   deno test --allow-read --allow-net --allow-env --allow-sys supabase/functions/_tests/definer-rpcs-caller-user-id.test.ts
//
// WEB-SEC-097, slice 1: SECURITY DEFINER RPCs that take p_user_id from the
// caller and trust it. With the anon key, award_user_xp gave any account any
// number of points, get_user_weekly_digest_content returned anyone's RSVPs,
// user_owns_resource was an RLS-bypassing existence oracle over any table.
// 20261206000041 adds a caller check and a server-side points table to
// award_user_xp and revokes the rest from every client role.
//
// Layers:
//   1. PGlite: stand-ins with the real signatures get Supabase's default
//      grants, the real migration runs, then calls are made as anon and as a
//      signed-in user. Opens by reproducing the hole.
//   2. Final state: no later migration re-grants one or drops and recreates
//      one (a fresh CREATE gets the PUBLIC grant back).
//   3. Every award the web client sends is in the server's points table, and
//      no web, iOS or Android client calls a revoked function.

import { strict as assert } from "node:assert";
import * as pglite from "npm:@electric-sql/pglite@0.3.15";

interface PGlite {
  exec(sql: string): Promise<unknown>;
  query<T = Record<string, unknown>>(sql: string, params?: unknown[]): Promise<{ rows: T[] }>;
}
const PGlite = (pglite as unknown as { PGlite: new () => PGlite }).PGlite;

const MIGRATIONS = new URL("../../migrations/", import.meta.url);
const REPO = new URL("../../../", import.meta.url);
const FILE = "20261206000041_definer_rpcs_trust_no_caller_user_id.sql";
const AWARD = "public.award_user_xp(uuid,text,integer,text,uuid,jsonb)";

// Revoked from every client role. Return types here are stand-ins; only the
// argument list has to match for the grant statements.
const REVOKED: Array<[string, string]> = [
  ["public.update_user_gamification(uuid)", "p_user_id uuid"],
  ["public.check_calendar_conflicts(uuid,timestamptz,timestamptz)", "p_user_id uuid, a timestamptz, b timestamptz"],
  ["public.generate_smart_suggestions(uuid)", "p_user_id uuid"],
  ["public.get_user_weekly_digest_content(uuid)", "p_user_id uuid"],
  ["public.get_weekly_digest_recipients()", ""],
  ["public.log_admin_action(uuid,text,text,text,text,jsonb,jsonb)", "a uuid, b text, c text, d text DEFAULT NULL, e text DEFAULT NULL, f jsonb DEFAULT NULL, g jsonb DEFAULT NULL"],
  ["public.user_owns_resource(uuid,text,uuid,text)", "a uuid, b text, c uuid, d text DEFAULT 'user_id'"],
  ["public.user_has_permission(uuid,text)", "a uuid, b text"],
  ["public.user_meets_role_level(uuid,integer)", "a uuid, b integer"],
  ["public.clone_event(uuid,date,text)", "a uuid, b date DEFAULT NULL, c text DEFAULT NULL"],
];
const REVOKED_NAMES = REVOKED.map(([s]) => s.replace(/^public\./, "").replace(/\(.*$/, ""));

const ME = "00000000-0000-0000-0000-00000000000a";
const OTHER = "00000000-0000-0000-0000-00000000000b";

const migrationSql = () => Deno.readTextFile(new URL(FILE, MIGRATIONS));

async function supabaseLikeDb(): Promise<PGlite> {
  const db = new PGlite();
  await db.exec(`
    CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;
    GRANT USAGE ON SCHEMA public TO anon, authenticated, service_role;
    ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT EXECUTE ON FUNCTIONS TO anon, authenticated, service_role;
    CREATE SCHEMA auth;
    GRANT USAGE ON SCHEMA auth TO anon, authenticated, service_role;
    CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE
      AS $$ SELECT nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
    CREATE FUNCTION auth.role() RETURNS text LANGUAGE sql STABLE
      AS $$ SELECT nullif(current_setting('request.jwt.claim.role', true), '') $$;

    CREATE TABLE public.user_activities (
      id uuid DEFAULT gen_random_uuid() PRIMARY KEY, user_id uuid NOT NULL,
      activity_type text NOT NULL, content_type text, content_id uuid,
      points_earned integer NOT NULL DEFAULT 0, metadata jsonb DEFAULT '{}');
    CREATE TABLE public.gamification_refreshes (user_id uuid);
  `);
  // update_user_gamification records that it ran, so the test can prove
  // award_user_xp still reaches it once clients lose EXECUTE on it.
  await db.exec(`
    CREATE FUNCTION public.update_user_gamification(p_user_id uuid) RETURNS void
      LANGUAGE sql SECURITY DEFINER SET search_path TO ''
      AS $$ INSERT INTO public.gamification_refreshes VALUES (p_user_id) $$;
    -- The 20250805010931 body: no caller check, no bound on points.
    CREATE FUNCTION public.award_user_xp(p_user_id uuid, p_activity_type text, p_points integer,
      p_content_type text DEFAULT NULL, p_content_id uuid DEFAULT NULL, p_metadata jsonb DEFAULT '{}')
      RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path TO '' AS $$
      BEGIN
        INSERT INTO public.user_activities (user_id, activity_type, content_type, content_id, points_earned, metadata)
        VALUES (p_user_id, p_activity_type, p_content_type, p_content_id, p_points, p_metadata);
        PERFORM public.update_user_gamification(p_user_id);
      END $$;
  `);
  for (const [sig, args] of REVOKED) {
    if (sig.startsWith("public.update_user_gamification")) continue;
    const name = sig.replace(/\(.*$/, "");
    await db.exec(`CREATE FUNCTION ${name}(${args}) RETURNS integer LANGUAGE sql SECURITY DEFINER AS 'SELECT 1';`);
  }
  return db;
}

async function canExecute(db: PGlite, role: string, sig: string): Promise<boolean> {
  const { rows } = await db.query<{ ok: boolean }>("SELECT has_function_privilege($1, $2, 'EXECUTE') AS ok", [role, sig]);
  return rows[0].ok;
}

// Runs `sql` as a PostgREST request would: SET ROLE plus the JWT claims.
async function as(db: PGlite, role: string, sub: string | null, sql: string, params: unknown[] = []) {
  await db.exec("BEGIN");
  try {
    await db.query("SELECT set_config('request.jwt.claim.role', $1, true), set_config('request.jwt.claim.sub', $2, true)", [
      role,
      sub ?? "",
    ]);
    await db.exec(`SET LOCAL ROLE ${role}`);
    const res = await db.query(sql, params);
    await db.exec("COMMIT");
    return res;
  } catch (e) {
    await db.exec("ROLLBACK");
    throw e;
  }
}

const awardSql = "SELECT public.award_user_xp($1::uuid, $2, $3)";

Deno.test("before the migration, anon awards a million points to someone else (the hole)", async () => {
  const db = await supabaseLikeDb();
  await as(db, "anon", null, awardSql, [OTHER, "x", 1_000_000]);
  const { rows } = await db.query<{ n: number }>("SELECT sum(points_earned)::int AS n FROM public.user_activities WHERE user_id = $1", [OTHER]);
  assert.equal(rows[0].n, 1_000_000);
  for (const [sig] of REVOKED) assert.equal(await canExecute(db, "anon", sig), true, `${sig} should start anon-executable`);
});

Deno.test("after the migration, anon cannot call award_user_xp at all", async () => {
  const db = await supabaseLikeDb();
  await db.exec(await migrationSql());
  await assert.rejects(() => as(db, "anon", null, awardSql, [OTHER, "x", 1_000_000]), /permission denied/);
  assert.equal(await canExecute(db, "anon", AWARD), false);
  await db.exec("CREATE ROLE nobody_special;");
  assert.equal(await canExecute(db, "nobody_special", AWARD), false, "PUBLIC still holds EXECUTE");
});

Deno.test("a signed-in user cannot award XP to another account", async () => {
  const db = await supabaseLikeDb();
  await db.exec(await migrationSql());
  await assert.rejects(
    () => as(db, "authenticated", ME, awardSql, [OTHER, "favorite_event", 10]),
    (e: Error & { code?: string }) => e.code === "42501" && /signed-in user/.test(e.message),
  );
  const { rows } = await db.query<{ n: number }>("SELECT count(*)::int AS n FROM public.user_activities");
  assert.equal(rows[0].n, 0);
});

Deno.test("a signed-in user cannot pick their own point value", async () => {
  const db = await supabaseLikeDb();
  await db.exec(await migrationSql());
  for (const [type, pts] of [["favorite_event", 1_000_000], ["favorite_event", -10], ["made_up", 10], ["favorite_event", null]] as const) {
    await assert.rejects(
      () => as(db, "authenticated", ME, awardSql, [ME, type, pts]),
      (e: Error & { code?: string }) => e.code === "22023",
      `${type}/${pts} must be refused`,
    );
  }
});

Deno.test("the web client's own award still works and still refreshes reputation", async () => {
  const db = await supabaseLikeDb();
  await db.exec(await migrationSql());
  await as(db, "authenticated", ME, awardSql, [ME, "favorite_event", 10]);
  await as(db, "authenticated", ME, awardSql, [ME, "demo_activity", 25]);
  const { rows } = await db.query<{ n: number }>("SELECT sum(points_earned)::int AS n FROM public.user_activities WHERE user_id = $1", [ME]);
  assert.equal(rows[0].n, 35);
  // update_user_gamification is revoked from authenticated, and award_user_xp
  // still reaches it because it runs as the owner.
  assert.equal(await canExecute(db, "authenticated", "public.update_user_gamification(uuid)"), false);
  const refreshed = await db.query<{ n: number }>("SELECT count(*)::int AS n FROM public.gamification_refreshes WHERE user_id = $1", [ME]);
  assert.equal(refreshed.rows[0].n, 2);
});

Deno.test("the service role can award any user, within the points table", async () => {
  const db = await supabaseLikeDb();
  await db.exec(await migrationSql());
  await as(db, "service_role", null, awardSql, [OTHER, "write_review", 50]);
  await assert.rejects(() => as(db, "service_role", null, awardSql, [OTHER, "write_review", 5000]), /not worth/);
});

Deno.test("the other nine are revoked from PUBLIC, anon and authenticated, kept for service_role", async () => {
  const db = await supabaseLikeDb();
  await db.exec(await migrationSql());
  await db.exec("CREATE ROLE nobody_special;");
  for (const [sig] of REVOKED) {
    for (const role of ["anon", "authenticated", "nobody_special"]) {
      assert.equal(await canExecute(db, role, sig), false, `${role} can still execute ${sig}`);
    }
    assert.equal(await canExecute(db, "service_role", sig), true, `${sig} must stay callable by service_role`);
    assert.equal(await canExecute(db, "postgres", sig), true, sig);
  }
  await assert.rejects(
    () => as(db, "authenticated", ME, "SELECT public.user_owns_resource($1::uuid, 'campaigns', $1::uuid)", [OTHER]),
    /permission denied/,
  );
});

Deno.test("the migration creates nothing where the functions are absent", async () => {
  const db = new PGlite();
  await db.exec("CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;");
  await db.exec(await migrationSql());
  const { rows } = await db.query<{ r: string | null }>(`SELECT to_regprocedure('${AWARD}')::text AS r`);
  assert.equal(rows[0].r, null, "a fresh CREATE would carry the PUBLIC grant again");
});

const ALL_NAMES = ["award_user_xp", ...REVOKED_NAMES];
const regrant = new RegExp(
  `GRANT\\s+(EXECUTE|ALL)[^;]*ON\\s+FUNCTION\\s+(public\\.)?(${ALL_NAMES.join("|")})\\b[^;]*\\bTO\\b[^;]*\\b(PUBLIC|anon)\\b`,
  "i",
);
const regrantAuthenticated = new RegExp(
  `GRANT\\s+(EXECUTE|ALL)[^;]*ON\\s+FUNCTION\\s+(public\\.)?(${REVOKED_NAMES.join("|")})\\b[^;]*\\bTO\\b[^;]*\\bauthenticated\\b`,
  "i",
);

Deno.test("no later migration hands EXECUTE back or recreates one of them", async () => {
  const files: string[] = [];
  for await (const e of Deno.readDir(MIGRATIONS)) if (e.name.endsWith(".sql")) files.push(e.name);
  files.sort();
  assert.ok(files.includes(FILE), `${FILE} is missing`);
  const drop = new RegExp(`DROP\\s+FUNCTION\\s+(IF\\s+EXISTS\\s+)?(public\\.)?(${ALL_NAMES.join("|")})\\b`, "i");
  const replaceAward = /CREATE\s+(OR\s+REPLACE\s+)?FUNCTION\s+(public\.)?award_user_xp\b/i;
  const problems: string[] = [];
  for (const f of files.filter((f) => f > FILE)) {
    const sql = (await Deno.readTextFile(new URL(f, MIGRATIONS))).replace(/--.*$/gm, "");
    if (regrant.test(sql) || regrantAuthenticated.test(sql)) problems.push(`${f}: re-grants EXECUTE to a client role`);
    if (drop.test(sql)) problems.push(`${f}: drops one; a recreate needs its own REVOKE`);
    if (replaceAward.test(sql)) problems.push(`${f}: redefines award_user_xp; keep the caller check and points table`);
  }
  assert.deepEqual(problems, []);
});

Deno.test("the final-state scan fires on a re-grant (counter-test)", () => {
  assert.ok(regrant.test("GRANT EXECUTE ON FUNCTION public.award_user_xp(uuid,text,integer) TO anon;"));
  assert.ok(regrantAuthenticated.test("grant all on function user_owns_resource to service_role, authenticated;"));
  assert.ok(!regrant.test("GRANT EXECUTE ON FUNCTION public.award_user_xp(uuid,text,integer) TO authenticated;"));
  assert.ok(!regrantAuthenticated.test("GRANT EXECUTE ON FUNCTION public.clone_event(uuid,date,text) TO service_role;"));
});

Deno.test("every award the web client sends is in the server's points table", async () => {
  const sql = await migrationSql();
  const table = new Map<string, number>();
  for (const m of sql.matchAll(/\('([a-z_]+)',\s*(\d+)\)/g)) table.set(m[1], Number(m[2]));
  assert.ok(table.size >= 7, "points table not found in the migration");

  const sent: Array<[string, number, string]> = [];
  const favorites = await Deno.readTextFile(new URL("src/hooks/useFavorites.ts", REPO));
  for (const m of favorites.matchAll(/awardPoints\(\s*"([a-z_]+)",\s*(\d+)/g)) sent.push([m[1], Number(m[2]), "useFavorites.ts"]);
  const page = await Deno.readTextFile(new URL("src/pages/Gamification.tsx", REPO));
  for (const m of page.matchAll(/handleTestXP\('([a-z_]+)',\s*(\d+)\)/g)) sent.push([m[1], Number(m[2]), "Gamification.tsx"]);
  for (const m of page.matchAll(/type:\s*'([a-z_]+)',\s*\n\s*points:\s*(\d+)/g)) sent.push([m[1], Number(m[2]), "Gamification.tsx XP_ACTIVITIES"]);
  assert.ok(sent.length >= 3, `expected the web award call sites, found ${sent.length}`);
  for (const [type, pts, where] of sent) {
    assert.equal(table.get(type), pts, `${where} sends ${type}=${pts}, which award_user_xp would refuse`);
  }
});

Deno.test("no web, iOS or Android client calls a revoked function", async () => {
  const codeOnly = (src: string) =>
    src.replace(/\/\*[\s\S]*?\*\//g, "").split("\n").map((l) => l.replace(/(^|[^:])\/\/.*$/, "$1")).join("\n");
  const pattern = new RegExp(`["'](${REVOKED_NAMES.join("|")})["']`);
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
  assert.deepEqual(hits, [], "a client call would be denied after the revoke");
});
