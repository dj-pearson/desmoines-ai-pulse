// Run with:
//   deno test --allow-read --allow-net --allow-env --allow-sys supabase/functions/_tests/admin-second-step.test.ts
//
// WEB-AUTH-013: the second step has to hold in the database and in every edge
// function that resolves an admin, not only in the browser.
//
// 1. PGlite: a small Supabase-shaped database with the policy shapes the repo
//    has, the real migrations, then queries as aal1 and aal2 sessions. Opens
//    by reproducing the hole.
// 2. The session list and sign-out answer only for the caller.
// 3. Every edge function that resolves an admin asks mfaAssuranceSatisfied,
//    and no later migration reads user_roles inline in a policy.

import { strict as assert } from "node:assert";
import * as pglite from "npm:@electric-sql/pglite@0.3.15";

interface PGlite {
  exec(sql: string): Promise<unknown>;
  query<T = Record<string, unknown>>(sql: string, params?: unknown[]): Promise<{ rows: T[] }>;
}
const PGlite = (pglite as unknown as { PGlite: new () => PGlite }).PGlite;

const MIGRATIONS = new URL("../../migrations/", import.meta.url);
const FUNCTIONS = new URL("../", import.meta.url);
const GATE = "20261228082010_admin_checks_require_second_step.sql";
const SESSIONS = "20261228082110_my_signed_in_sessions.sql";
const sql = (name: string) => Deno.readTextFile(new URL(name, MIGRATIONS));

const ENROLLED = "00000000-0000-0000-0000-0000000000a1"; // admin, verified factor
const ENROLLING = "00000000-0000-0000-0000-0000000000a2"; // admin, unfinished factor
const PLAIN = "00000000-0000-0000-0000-0000000000a3"; // admin, no factor
const MEMBER = "00000000-0000-0000-0000-0000000000b1"; // not an admin, verified factor
const LEGACY = "00000000-0000-0000-0000-0000000000a4"; // admin on the profile only, verified factor

const uuid = (n: number) => `10000000-0000-0000-0000-${String(n).padStart(12, "0")}`;

async function database(): Promise<PGlite> {
  const db = new PGlite();
  await db.exec(`
    CREATE ROLE anon NOLOGIN; CREATE ROLE authenticated NOLOGIN; CREATE ROLE service_role NOLOGIN BYPASSRLS;
    CREATE SCHEMA auth;
    CREATE TABLE auth.users (id uuid PRIMARY KEY);
    CREATE TYPE auth.factor_status AS ENUM ('unverified', 'verified');
    CREATE TABLE auth.mfa_factors (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), user_id uuid, status auth.factor_status);
    CREATE TABLE auth.sessions (id uuid PRIMARY KEY, user_id uuid, created_at timestamptz, updated_at timestamptz,
      not_after timestamptz, refreshed_at timestamp, user_agent text, ip inet);
    CREATE FUNCTION auth.jwt() RETURNS jsonb LANGUAGE sql STABLE
      AS $$ SELECT COALESCE(NULLIF(current_setting('request.jwt.claims', true), ''), '{}')::jsonb $$;
    CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT (auth.jwt() ->> 'sub')::uuid $$;
    GRANT USAGE ON SCHEMA auth, public TO anon, authenticated, service_role;
    ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON TABLES TO anon, authenticated, service_role;
    ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON FUNCTIONS TO anon, authenticated, service_role;

    CREATE TYPE public.user_role AS ENUM ('user', 'moderator', 'admin', 'root_admin', 'sales');
    CREATE TABLE public.user_roles (user_id uuid, role user_role, UNIQUE (user_id, role));
    ALTER TABLE public.user_roles ENABLE ROW LEVEL SECURITY;
    CREATE POLICY own_role ON public.user_roles FOR SELECT USING (user_id = auth.uid());
    CREATE TABLE public.profiles (id uuid PRIMARY KEY, user_id uuid, user_role user_role DEFAULT 'user');
    CREATE FUNCTION public.is_admin_or_root() RETURNS boolean LANGUAGE sql SECURITY DEFINER
      AS $$ SELECT EXISTS (SELECT 1 FROM public.user_roles WHERE user_id = auth.uid() AND role IN ('admin', 'root_admin')) $$;
    CREATE FUNCTION public.is_admin_or_sales() RETURNS boolean LANGUAGE sql SECURITY DEFINER
      AS $$ SELECT EXISTS (SELECT 1 FROM public.user_roles WHERE user_id = auth.uid() AND role IN ('admin', 'root_admin', 'sales')) $$;

    INSERT INTO auth.users VALUES ('${ENROLLED}'), ('${ENROLLING}'), ('${PLAIN}'), ('${MEMBER}'), ('${LEGACY}');
    INSERT INTO auth.mfa_factors (user_id, status) VALUES ('${ENROLLED}', 'verified'), ('${ENROLLED}', 'unverified'),
      ('${ENROLLING}', 'unverified'), ('${MEMBER}', 'verified'), ('${LEGACY}', 'verified');
    INSERT INTO public.user_roles VALUES ('${ENROLLED}', 'root_admin'), ('${ENROLLED}', 'user'), ('${ENROLLING}', 'admin'), ('${PLAIN}', 'admin');
    INSERT INTO public.profiles VALUES ('${LEGACY}', '${LEGACY}', 'admin'), ('${MEMBER}', '${MEMBER}', 'user');
  `);
  // is_admin and user_has_role_or_higher as they are before this change.
  await db.exec(await sql("20260822000007_repair_is_admin_dead_column_branch.sql"));
  const old = (await sql("20250907151140_9bbcfe92-fee7-43d6-8de3-f57f684cfb53.sql"))
    .match(/CREATE OR REPLACE FUNCTION public\.user_has_role_or_higher[\s\S]*?\$func\$;/);
  assert.ok(old, "the migration that defines user_has_role_or_higher has moved");
  await db.exec(old[0]);

  // One real policy per shape found in supabase/migrations.
  for (const { table, policy, using } of SHAPES) {
    await db.exec(`
      CREATE TABLE public.${table} (id int, owner uuid);
      ALTER TABLE public.${table} ENABLE ROW LEVEL SECURITY;
      CREATE POLICY "${policy}" ON public.${table} FOR ALL USING (${using});
      INSERT INTO public.${table} VALUES (1, NULL), (2, '${ENROLLED}');`);
  }
  return db;
}

const ADMINS = "role IN ('admin', 'root_admin')";
const SHAPES = [
  {
    table: "ad_rate_card",
    policy: "Admins can manage rate card",
    using: `EXISTS (SELECT 1 FROM public.user_roles WHERE user_id = auth.uid() AND ${ADMINS})`,
  },
  {
    table: "deals",
    policy: "Admins can manage all deals",
    using: `EXISTS (SELECT 1 FROM user_roles ur WHERE ur.user_id = (SELECT auth.uid()) AND ur.${ADMINS})`,
  },
  {
    table: "social_media_automation_settings",
    policy: "Admin access only for automation settings",
    using: `auth.uid() IN (SELECT user_id FROM public.user_roles WHERE ${ADMINS})`,
  },
  {
    table: "role_definitions",
    policy: "Only root_admin can modify role definitions",
    using: "EXISTS (SELECT 1 FROM public.user_roles WHERE user_id = auth.uid() AND role = 'root_admin')",
  },
  // Not named in the migration: these follow from the helpers it replaces.
  { table: "t_helper", policy: "helper", using: "public.is_admin()" },
  { table: "t_level", policy: "level", using: "public.user_has_role_or_higher(auth.uid(), 'admin')" },
  {
    table: "t_owner_or_admin",
    policy: "owner or admin",
    using: "owner = auth.uid() OR public.user_has_role_or_higher(auth.uid(), 'admin')",
  },
];
const TABLES = SHAPES.map((s) => s.table);

async function as<T = Record<string, unknown>>(
  db: PGlite,
  claims: Record<string, unknown> | null,
  statement: string,
  params: unknown[] = [],
): Promise<T[]> {
  await db.exec("BEGIN");
  try {
    await db.query("SELECT set_config('request.jwt.claims', $1, true)", [claims ? JSON.stringify(claims) : ""]);
    await db.exec(`SET LOCAL ROLE ${claims ? "authenticated" : "anon"}`);
    const { rows } = await db.query<T>(statement, params);
    await db.exec("COMMIT");
    return rows;
  } catch (e) {
    await db.exec("ROLLBACK");
    throw e;
  }
}

const visible = async (db: PGlite, claims: Record<string, unknown> | null, table: string) =>
  (await as<{ n: number }>(db, claims, `SELECT count(*)::int AS n FROM public.${table}`))[0].n;
const isAdmin = async (db: PGlite, claims: Record<string, unknown>) =>
  (await as<{ a: boolean }>(db, claims, "SELECT public.is_admin() AS a"))[0].a;

Deno.test("before the migration a password-only session reads every admin table (the hole)", async () => {
  const db = await database();
  for (const table of TABLES) assert.equal(await visible(db, { sub: ENROLLED, aal: "aal1" }, table), 2, table);
});

Deno.test("is_admin(): aal1 with a factor is false, aal2 is true, no factor is true", async () => {
  const db = await database();
  await db.exec(await sql(GATE));
  assert.equal(await isAdmin(db, { sub: ENROLLED, aal: "aal1" }), false);
  assert.equal(await isAdmin(db, { sub: ENROLLED }), false, "a token with no aal claim is not aal2");
  assert.equal(await isAdmin(db, { sub: ENROLLED, aal: "aal2" }), true);
  assert.equal(await isAdmin(db, { sub: ENROLLING, aal: "aal1" }), true, "an unfinished enrolment is not a factor");
  assert.equal(await isAdmin(db, { sub: PLAIN, aal: "aal1" }), true);
  assert.equal(await isAdmin(db, { sub: LEGACY, aal: "aal1" }), false, "the profile grant is held to it too");
  assert.equal(await isAdmin(db, { sub: LEGACY, aal: "aal2" }), true);
  assert.equal(await isAdmin(db, { sub: MEMBER, aal: "aal2" }), false);
});

Deno.test("every policy shape refuses the password-only session and admits the finished one", async () => {
  const db = await database();
  await db.exec(await sql(GATE));
  await db.exec(await sql(GATE)); // twice: a re-run must not wrap a policy again
  for (const table of TABLES) {
    const own = table === "t_owner_or_admin" ? 1 : 0;
    assert.equal(await visible(db, { sub: ENROLLED, aal: "aal1" }, table), own, `${table} aal1`);
    assert.equal(await visible(db, { sub: ENROLLED, aal: "aal2" }, table), 2, `${table} aal2`);
    assert.equal(await visible(db, { sub: MEMBER, aal: "aal2" }, table), 0, `${table} non-admin`);
    assert.equal(await visible(db, null, table), 0, `${table} anon`);
    await assert.rejects(
      () => as(db, { sub: ENROLLED, aal: "aal1" }, `INSERT INTO public.${table} VALUES (3, NULL)`),
      /row-level security/,
      `${table} write`,
    );
  }
  // An admin with no factor, except where only root_admin ever got in.
  for (const table of TABLES) {
    assert.equal(await visible(db, { sub: PLAIN, aal: "aal1" }, table), table === "role_definitions" ? 0 : 2, table);
  }
});

/** 'table:policy' entries of the migration's five lists, by what each block writes. */
async function namedPolicies(): Promise<Array<{ table: string; policy: string; block: string }>> {
  const text = await sql(GATE);
  return [...text.matchAll(/DO \$((?:using|check|both)_\w+)\$([\s\S]*?)\$\1\$;/g)].flatMap(([, block, body]) =>
    [...body.matchAll(/^ {4}'([^':]+):([^']+)',?$/gm)].map(([, table, policy]) => ({ table, policy, block }))
  );
}

Deno.test("every policy the migration names ends up behind the second step", async () => {
  const named = await namedPolicies();
  assert.equal(named.length, 92);
  const db = await database();
  const lookup = `EXISTS (SELECT 1 FROM public.user_roles WHERE user_id = auth.uid() AND ${ADMINS})`;
  for (const { table, policy, block } of named) {
    const half = {
      using: `FOR SELECT USING (${lookup})`,
      check: `FOR INSERT WITH CHECK (${lookup})`,
      both: `FOR ALL USING (${lookup}) WITH CHECK (${lookup})`,
    }[block.split("_")[0]];
    await db.exec(`
      CREATE TABLE IF NOT EXISTS public.${table} (id int, owner uuid);
      DROP POLICY IF EXISTS "${policy}" ON public.${table};
      CREATE POLICY "${policy}" ON public.${table} ${half};`);
  }
  await db.exec(await sql(GATE));
  const { rows } = await db.query<{ t: string; p: string; body: string }>(
    "SELECT tablename AS t, policyname AS p, concat(qual, with_check) AS body FROM pg_policies WHERE schemaname = current_schema()",
  );
  const after = new Map(rows.map((r) => [`${r.t}:${r.p}`, r.body]));
  for (const { table, policy } of named) {
    assert.match(after.get(`${table}:${policy}`) ?? "", /is_admin\(\)|session_owes_second_step\(\)/, `${table}: ${policy}`);
  }
});

Deno.test("a live policy with another way in is left alone", async () => {
  const db = await database();
  await db.exec(`
    CREATE TABLE public.trails (id int, owner uuid);
    CREATE POLICY "Admin update" ON public.trails FOR UPDATE
      USING (owner = auth.uid() OR EXISTS (SELECT 1 FROM public.user_roles WHERE user_id = auth.uid() AND ${ADMINS}));`);
  await db.exec(await sql(GATE));
  const { rows } = await db.query<{ qual: string }>("SELECT qual FROM pg_policies WHERE tablename = 'trails'");
  assert.match(rows[0].qual, /owner = auth\.uid\(\)/, "the owner keeps their access");
});

Deno.test("user_has_role_or_higher holds the caller to it, not a question about someone else", async () => {
  const db = await database();
  await db.exec(await sql(GATE));
  const ask = async (claims: Record<string, unknown>, who: string, role: string) =>
    (await as<{ a: boolean }>(db, claims, "SELECT public.user_has_role_or_higher($1::uuid, $2::user_role) AS a", [who, role]))[0].a;
  assert.equal(await ask({ sub: ENROLLED, aal: "aal1" }, ENROLLED, "admin"), false);
  assert.equal(await ask({ sub: ENROLLED, aal: "aal1" }, ENROLLED, "user"), true, "still a user");
  assert.equal(await ask({ sub: ENROLLED, aal: "aal2" }, ENROLLED, "root_admin"), true);
  assert.equal(await ask({ sub: MEMBER, aal: "aal1" }, PLAIN, "admin"), true);
});

Deno.test("list_my_sessions and revoke_my_session reach only the caller's sessions", async () => {
  const db = await database();
  await db.exec(await sql(GATE));
  await db.exec(await sql(SESSIONS));
  await db.exec(`INSERT INTO auth.sessions (id, user_id, created_at, refreshed_at, not_after, user_agent, ip) VALUES
    ('${uuid(1)}', '${PLAIN}', '2026-01-01T10:00:00Z', NULL, NULL, 'this browser', '10.0.0.1'),
    ('${uuid(2)}', '${PLAIN}', '2026-01-02T10:00:00Z', '2026-01-05 10:00:00', NULL, 'a phone', '10.0.0.2'),
    ('${uuid(3)}', '${PLAIN}', '2026-01-02T10:00:00Z', NULL, '2026-01-03T10:00:00Z', 'expired', NULL),
    ('${uuid(4)}', '${MEMBER}', '2026-01-02T10:00:00Z', NULL, NULL, 'someone else', NULL)`);
  const me = { sub: PLAIN, aal: "aal1", session_id: uuid(1) };
  type Row = { session_id: string; user_agent: string; is_current: boolean; last_active_at: Date };
  const list = () => as<Row>(db, me, "SELECT * FROM public.list_my_sessions()");

  const before = await list();
  assert.deepEqual(before.map((s) => [s.session_id, s.is_current]), [[uuid(1), true], [uuid(2), false]]);
  assert.equal(before[1].last_active_at.toISOString(), "2026-01-05T10:00:00.000Z");
  assert.ok(!("ip" in before[0]), "no IP address in the response");

  const revoke = async (id: string) =>
    (await as<{ r: boolean }>(db, me, "SELECT public.revoke_my_session($1::uuid) AS r", [id]))[0].r;
  assert.equal(await revoke(uuid(4)), false, "someone else's session");
  const { rows } = await db.query("SELECT 1 FROM auth.sessions WHERE id = $1", [uuid(4)]);
  assert.equal(rows.length, 1, "and it is still there");
  await assert.rejects(() => revoke(uuid(1)), /current_session/);
  assert.equal(await revoke(uuid(2)), true);
  assert.equal((await list()).length, 1);

  await assert.rejects(() => as(db, null, "SELECT * FROM public.list_my_sessions()"), /permission denied/);
  await assert.rejects(
    () => as(db, { sub: MEMBER, aal: "aal1", session_id: uuid(4) }, "SELECT * FROM public.list_my_sessions()"),
    /second_step_required/,
  );
});

/** Resolves an admin without the shared gate that already asks. */
const RESOLVES_ADMIN =
  /\bisAdminUserId\(|\breadRoles\(|\.from\(\s*['"]user_roles['"]\s*\)|\.rpc\(\s*['"](?:is_admin\w*|user_has_role_or_higher|user_meets_role_level)['"]/;
const stripComments = (src: string) => src.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:])\/\/.*$/gm, "$1");

function unguarded(src: string): boolean {
  const code = stripComments(src);
  return RESOLVES_ADMIN.test(code) && !/mfaAssuranceSatisfied\(/.test(code);
}

Deno.test("every edge function that resolves an admin asks for the second step", async () => {
  // The matcher first, so an empty list below means something.
  assert.ok(unguarded("if (await isAdminUserId(supabase, id)) {}"));
  assert.ok(unguarded("supabase.from('user_roles').select('role') // mfaAssuranceSatisfied(x)"));
  assert.ok(!unguarded("mfaAssuranceSatisfied(t, u) && await isAdminUserId(supabase, id)"));
  assert.ok(!unguarded("await requireAdminOrApiKey(req, cors)"));

  const missing: string[] = [];
  let resolving = 0;
  for await (const dir of Deno.readDir(FUNCTIONS)) {
    if (!dir.isDirectory || dir.name.startsWith("_")) continue;
    for await (const file of Deno.readDir(new URL(`${dir.name}/`, FUNCTIONS))) {
      if (!file.isFile || !file.name.endsWith(".ts") || file.name.endsWith(".test.ts")) continue;
      const src = await Deno.readTextFile(new URL(`${dir.name}/${file.name}`, FUNCTIONS));
      if (RESOLVES_ADMIN.test(stripComments(src))) resolving++;
      if (unguarded(src)) missing.push(`${dir.name}/${file.name}`);
    }
  }
  assert.ok(resolving >= 6, `expected the known callers, found ${resolving}`);
  assert.deepEqual(missing, [], "use requireAdminOrApiKey, or check mfaAssuranceSatisfied(token, user) as well");
});

Deno.test("no later migration decides a policy from user_roles without the second step", async () => {
  const inline = /CREATE\s+POLICY[^;]*\buser_roles\b[^;]*;/gi;
  const offending = (text: string) =>
    (text.replace(/--[^\n]*/g, "").match(inline) ?? []).filter((p) =>
      !/session_owes_second_step/.test(p) && !/\bON\s+(?:public\.)?user_roles\b/i.test(p)
    );
  assert.equal(offending("CREATE POLICY x ON t USING (EXISTS (SELECT 1 FROM user_roles WHERE user_id = auth.uid()));").length, 1);
  assert.equal(offending("CREATE POLICY x ON t USING (public.is_admin());").length, 0);

  const found: string[] = [];
  for await (const file of Deno.readDir(MIGRATIONS)) {
    if (!file.name.endsWith(".sql") || file.name <= GATE) continue;
    if (offending(await sql(file.name)).length > 0) found.push(file.name);
  }
  assert.deepEqual(found, [], "use public.is_admin() in the policy");
});
