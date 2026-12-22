// WEB-ADS-042: the campaign and paywall a sign-up and a checkout came from.
//   deno test --allow-read --allow-net --allow-env --allow-sys supabase/functions/_tests/signup-source.test.ts
import { strict as assert } from "node:assert";
import * as pglite from "npm:@electric-sql/pglite@0.3.15";
import {
  cleanLabel,
  recordSubscriptionSource,
  resolveSubscriptionSource,
  sourceKeySuffix,
  sourceMetadata,
} from "../_shared/signupSource.ts";

interface PGlite {
  exec(sql: string): Promise<unknown>;
  query<T = Record<string, unknown>>(sql: string, params?: unknown[]): Promise<{ rows: T[] }>;
}
const PGlite = (pglite as unknown as { PGlite: new () => PGlite }).PGlite;
const REPO = new URL("../../../", import.meta.url);
const MIGRATION = "supabase/migrations/20261221150010_signup_and_subscription_source.sql";
const read = (rel: string) => Deno.readTextFile(new URL(rel, REPO));

const HOSTILE = ["<script>", "a@b.com", "x'; drop table profiles", "=cmd()", "a\nb", "  ", 'q"', "\u202efb"];
const FINE = ["facebook", "fall-guide 2", "50%-off", "  ig  ", "x".repeat(150), "a/b|c+d.e:f"];

Deno.test("a label is trimmed, capped and refused when it is not a campaign tag", () => {
  for (const bad of [...HOSTILE, 7, null, {}, ["facebook"]]) assert.equal(cleanLabel(bad), null, String(bad));
  assert.equal(cleanLabel("  ig  "), "ig");
  assert.equal(cleanLabel("x".repeat(150))?.length, 100);
});

Deno.test("this visit's campaign wins, the account's is the fallback, and only labels pass", () => {
  const account = { utm_source: "facebook", utm_campaign: "fall" };
  assert.deepEqual(
    sourceMetadata(resolveSubscriptionSource(
      { from: "ad_free", utm_source: "digest", planId: "vip", unit_amount: 1, userId: "someone-else" },
      account,
    )),
    { utm_source: "digest", paywall_feature: "ad_free" },
  );
  assert.deepEqual(sourceMetadata(resolveSubscriptionSource({ from: "ad_free" }, account)), {
    ...account,
    paywall_feature: "ad_free",
  });
  assert.deepEqual(sourceMetadata(resolveSubscriptionSource("nonsense", undefined)), {});
  assert.deepEqual(sourceMetadata(resolveSubscriptionSource({ from: "ad_free&plan=x" }, null)), {});
});

Deno.test("two paywalls inside a minute get two idempotency keys; no source keeps the old key", async () => {
  const key = (from?: string) => sourceKeySuffix(resolveSubscriptionSource({ from }, null));
  assert.equal(await key(), "");
  assert.equal(await key("ad_free"), await key("ad_free"));
  assert.notEqual(await key("ad_free"), await key("trip_planner"));
});

Deno.test("the webhook writes the cleaned source, and a missing column does not fail the event", async () => {
  const calls: unknown[] = [];
  const writer = (error: { code: string; message: string } | null) => ({
    from: (table: string) => ({
      update: (row: unknown) => ({
        match: (match: unknown) => {
          calls.push({ table, row, match });
          return Promise.resolve({ error });
        },
      }),
    }),
  });
  const match = { user_id: "u", stripe_subscription_id: "sub_1" };
  const metadata = { utm_source: "facebook", utm_campaign: "<b>", paywall_feature: "ad_free", planId: "p" };
  await recordSubscriptionSource(writer(null), metadata, match);
  assert.deepEqual(calls, [{
    table: "user_subscriptions",
    row: { utm_source: "facebook", utm_medium: null, utm_campaign: null, paywall_feature: "ad_free" },
    match,
  }]);
  await recordSubscriptionSource(writer({ code: "PGRST204", message: "no column" }), metadata, match);
});

Deno.test("checkout sends the source to Stripe and the webhook stores it", async () => {
  const checkout = await read("supabase/functions/create-subscription-checkout/index.ts");
  assert.equal(checkout.match(/metadata: \{\s*\.\.\.labels,\s*userId: user\.id,/g)?.length, 2);
  assert.match(checkout, /await sourceKeySuffix\(source\)/);
  assert.match(await read("supabase/functions/stripe-webhook/index.ts"), /await recordSubscriptionSource\(supabase, session\.metadata/);
});

const ID = (n: number) => `00000000-0000-0000-0000-00000000000${n}`;

async function database(): Promise<PGlite> {
  const pg = new PGlite();
  await pg.exec(`
    CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;
    CREATE SCHEMA auth;
    CREATE TABLE auth.users (id uuid PRIMARY KEY, raw_user_meta_data jsonb, created_at timestamptz DEFAULT now());
    CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql AS $$ SELECT nullif(current_setting('test.uid', true), '')::uuid $$;
    GRANT USAGE ON SCHEMA auth TO authenticated;
    CREATE TABLE public.profiles (user_id uuid PRIMARY KEY, first_name text);
    CREATE TABLE public.user_subscriptions (user_id uuid, stripe_subscription_id text);
    GRANT SELECT, INSERT, UPDATE ON public.profiles TO authenticated;
    INSERT INTO auth.users VALUES ('${ID(9)}', '{"signup_source":{"utm_source":"early"}}');
    INSERT INTO public.profiles VALUES ('${ID(9)}');
  `);
  await pg.exec(await read(MIGRATION));
  return pg;
}

Deno.test("a sign-up's source lands on its profile, once, and only cleaned", async () => {
  const pg = await database();
  const source = async (id: string) =>
    (await pg.query<{ s: string | null; v: string | null }>(
      "SELECT signup_utm_source AS s, signup_via AS v FROM public.profiles WHERE user_id = $1", [id])).rows[0];
  const signUp = async (id: string, meta: unknown, created = "now()") => {
    await pg.query(`INSERT INTO auth.users VALUES ($1, $2, ${created})`, [id, JSON.stringify(meta)]);
    await pg.query("INSERT INTO public.profiles (user_id) VALUES ($1)", [id]);
  };
  const as = async (id: string, sql: string) => {
    await pg.exec(`SELECT set_config('test.uid', '${id}', false); SET ROLE authenticated;`);
    try {
      return (await pg.query<{ r: string }>(sql)).rows[0]?.r;
    } finally {
      await pg.exec("RESET ROLE");
    }
  };
  const record = (src: unknown) => `SELECT public.record_signup_source('${JSON.stringify(src)}'::jsonb) AS r`;

  assert.equal((await source(ID(9))).s, "early", "backfilled");

  // Email: from the metadata.
  await signUp(ID(1), { signup_source: { utm_source: "facebook", via: "ad_free" } });
  assert.deepEqual(await source(ID(1)), { s: "facebook", v: "ad_free" });
  assert.equal(await as(ID(1), record({ utm_source: "other" })), "not_recorded");
  await as(ID(1), `UPDATE public.profiles SET signup_utm_source = 'forged', first_name = 'Ada' WHERE user_id = '${ID(1)}'`);
  assert.equal((await source(ID(1))).s, "facebook", "a member cannot rewrite it");

  // Metadata that is hostile, or not an object at all, never blocks the row.
  await signUp(ID(2), { signup_source: { utm_source: "<script>" } });
  await signUp(ID(3), { signup_source: "facebook" });
  assert.equal((await source(ID(2))).s, null);

  // Google: through the RPC, inside a day of signing up.
  assert.equal(await as(ID(3), record({ utm_source: "instagram" })), "recorded");
  assert.equal((await source(ID(3))).s, "instagram");
  await signUp(ID(4), {}, "now() - interval '2 days'");
  assert.equal(await as(ID(4), record({ utm_source: "late" })), "account_too_old");
  await pg.exec("SET ROLE anon");
  await assert.rejects(() => pg.query(record({ utm_source: "x" })), /permission denied/);
  await pg.exec("RESET ROLE");

  // One rule in two languages.
  for (const value of [...HOSTILE, ...FINE]) {
    const { rows } = await pg.query<{ v: string | null }>("SELECT public.clean_source_label($1) AS v", [value]);
    assert.equal(rows[0].v, cleanLabel(value), JSON.stringify(value));
  }
});

const BREAKDOWN = "supabase/migrations/20261222160010_subscription_source_breakdown_rpc.sql";

Deno.test("the admin breakdown groups web checkouts by paywall and source, for an admin only", async () => {
  const pg = await database();
  await pg.exec(`
    ALTER TABLE public.user_subscriptions
      ADD COLUMN platform text NOT NULL DEFAULT 'web', ADD COLUMN status text,
      ADD COLUMN created_at timestamptz DEFAULT now();
    CREATE FUNCTION public.is_admin() RETURNS boolean LANGUAGE sql STABLE
      AS $$ SELECT current_setting('test.admin', true) = 'yes' $$;
    INSERT INTO public.user_subscriptions
      (stripe_subscription_id, platform, status, created_at, utm_source, paywall_feature) VALUES
      ('sub_1', 'web', 'active',   now(), 'Facebook', 'ad_free'),
      ('sub_2', 'web', 'trialing', now(), 'facebook', 'ad_free'),
      ('sub_3', 'web', 'canceled', now(), NULL, 'trip_planner'),
      ('sub_4', 'web', 'active',   now(), NULL, NULL),
      ('sub_5', 'web', NULL,       now(), NULL, NULL),
      ('sub_6', 'web', 'active',   now() - interval '60 days', 'digest', NULL),
      (NULL,    'ios', 'active',   now(), NULL, NULL),
      (NULL,    'web', 'active',   now(), NULL, NULL);
  `);
  await pg.exec(await read(BREAKDOWN));

  const breakdown = async (args: string) =>
    (await pg.query<{ r: Record<string, unknown> }>(
      `SELECT public.get_subscription_source_breakdown(${args}) AS r`)).rows[0].r;

  await pg.exec("SET ROLE anon");
  await assert.rejects(() => breakdown(""), /permission denied for function/);
  await pg.exec("RESET ROLE; SET ROLE authenticated");
  await assert.rejects(() => breakdown(""), /admin only/);

  await pg.exec("SELECT set_config('test.admin', 'yes', false)");
  assert.deepEqual(await breakdown(""), {
    days: 30,
    checkouts: 5,
    active: 2,
    by_feature: [
      { label: "ad_free", checkouts: 2, active: 1 },
      { label: null, checkouts: 2, active: 1 },
      { label: "trip_planner", checkouts: 1, active: 0 },
    ],
    by_source: [
      { label: null, checkouts: 3, active: 1 },
      { label: "facebook", checkouts: 2, active: 1 },
    ],
  });

  const wide = await breakdown("90");
  assert.equal(wide.checkouts, 6, "the 60-day-old row is inside 90 days");
  assert.equal((await breakdown("100000")).days, 365);

  await pg.exec("RESET ROLE; DELETE FROM public.user_subscriptions; SET ROLE authenticated");
  assert.deepEqual(await breakdown("30"), { days: 30, checkouts: 0, active: 0, by_feature: [], by_source: [] });
});
