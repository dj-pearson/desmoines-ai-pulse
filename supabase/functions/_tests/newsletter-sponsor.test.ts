// Run with:
//   deno test --allow-read --allow-net --allow-env --allow-sys supabase/functions/_tests/newsletter-sponsor.test.ts
//
// LEAP-001: the weekly digest's presenting-sponsor slot. The two migrations run
// in PGlite with the real pricing trigger; the digest handler runs against that
// database through a stubbed PostgREST. No request leaves the process.

import { strict as assert } from "node:assert";
import * as pglite from "npm:@electric-sql/pglite@0.3.15";
import {
  claimSponsorIssue,
  digestIssueDate,
  pickSponsor,
  readSponsor,
  renderSponsor,
  type RpcClient,
  type SponsorRow,
} from "../_shared/newsletterSponsor.ts";
import { addDays } from "../_shared/campaignDates.ts";

interface PGlite {
  exec(sql: string): Promise<unknown>;
  query<T = Record<string, unknown>>(sql: string, params?: unknown[]): Promise<{ rows: T[] }>;
}
const PGlite = (pglite as unknown as { PGlite: new () => PGlite }).PGlite;

const REPO = new URL("../../../", import.meta.url);
const read = (f: string) => Deno.readTextFile(new URL(f, REPO));
const migration = (f: string) => read(`supabase/migrations/${f}`);

/** The tables these migrations touch, with the live pricing function's behaviour. */
async function db(): Promise<PGlite> {
  const pg = new PGlite();
  await pg.exec(`
    CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role BYPASSRLS;
    CREATE SCHEMA auth;
    CREATE FUNCTION auth.role() RETURNS text LANGUAGE sql AS $$ SELECT current_setting('test.role', true) $$;
    CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql AS $$ SELECT nullif(current_setting('test.uid', true), '')::uuid $$;
    CREATE FUNCTION public.is_admin() RETURNS boolean LANGUAGE sql AS 'SELECT false';
    CREATE TYPE public.placement_type AS ENUM ('top_banner', 'featured_spot', 'below_fold', 'sponsored_listing');
    CREATE TABLE public.ad_rate_card (
      placement_type text NOT NULL UNIQUE, base_daily_rate numeric(10,2) NOT NULL, min_days int, max_days int,
      min_lead_time_days int, discount_7_day numeric, discount_14_day numeric, discount_30_day numeric,
      is_active boolean DEFAULT true,
      CONSTRAINT ad_rate_card_placement_type_check CHECK (placement_type IN ('top_banner', 'sponsored_listing')));
    INSERT INTO public.ad_rate_card (placement_type, base_daily_rate) VALUES ('top_banner', 10);
    CREATE TABLE public.campaigns (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(), status text NOT NULL DEFAULT 'draft', start_date date, end_date date,
      user_id uuid, name text, original_campaign_id uuid, traffic_tier text, renewal_eligible boolean, updated_at timestamptz);
    CREATE TABLE public.campaign_placements (
      campaign_id uuid REFERENCES public.campaigns, placement_type public.placement_type,
      daily_cost numeric, days_count int, total_cost numeric);
    CREATE TABLE public.campaign_creatives (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(), campaign_id uuid REFERENCES public.campaigns,
      placement_type public.placement_type, is_approved boolean, title text, description text, image_url text,
      link_url text, cta_text text, reviewed_at timestamptz, created_at timestamptz DEFAULT now());
    CREATE TABLE public.newsletter_campaigns (id uuid PRIMARY KEY);
    CREATE TABLE public.ad_clicks (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(), impression_id uuid, campaign_id uuid NOT NULL REFERENCES public.campaigns,
      creative_id uuid NOT NULL REFERENCES public.campaign_creatives, client_event_id uuid UNIQUE, date date NOT NULL DEFAULT current_date);
    CREATE TABLE public.newsletter_subscribers (email text PRIMARY KEY, status text, confirmed_at timestamptz);
    CREATE TABLE public.email_suppressions (email text PRIMARY KEY);
    CREATE FUNCTION public.calculate_campaign_pricing(p_placement_type public.placement_type, p_days_count integer)
    RETURNS TABLE (daily_price numeric, total_price numeric, base_price numeric, traffic_multiplier numeric, demand_multiplier numeric)
    LANGUAGE plpgsql AS $$
    DECLARE v numeric;
    BEGIN
      CASE p_placement_type WHEN 'top_banner' THEN v := 10; WHEN 'featured_spot' THEN v := 5; WHEN 'below_fold' THEN v := 5; END CASE;
      RETURN QUERY SELECT v, v * p_days_count, v, 1.00, 1.00;
    END $$;
  `);
  await pg.exec(await migration("20260928000001_campaign_pricing_trigger_enum_arg.sql"));
  await pg.exec(`CREATE TRIGGER t BEFORE INSERT OR UPDATE ON public.campaign_placements
    FOR EACH ROW EXECUTE FUNCTION public.enforce_campaign_placement_pricing()`);
  await pg.exec(await migration("20261221180010_newsletter_sponsor_placement_enum.sql"));
  const slot = await migration("20261221180011_newsletter_sponsor_issues.sql");
  await pg.exec(slot);
  await pg.exec(slot); // safe to run twice
  await pg.exec(await migration("20261223120010_newsletter_sponsor_offer.sql"));
  const clicks = await migration("20261224120010_newsletter_sponsor_clicks.sql");
  await pg.exec(clicks);
  await pg.exec(clicks);
  return pg;
}

const setRate = (pg: PGlite, rate: number) =>
  pg.query(`UPDATE public.ad_rate_card SET base_daily_rate = $1, is_active = true WHERE placement_type = 'newsletter_sponsor'`, [rate]);
const openDates = async (pg: PGlite, n = 4) =>
  (await pg.query<{ d: string }>(`SELECT d::text FROM public.newsletter_sponsor_open_dates($1) d`, [n])).rows.map((r) => r.d);
const setStatus = (pg: PGlite, id: string, status: string) =>
  pg.query(`UPDATE public.campaigns SET status = $2 WHERE id = $1`, [id, status]);

/** A draft for one issue, its placement written as an advertiser's browser would. */
async function draft(pg: PGlite, date: string, end = date): Promise<string> {
  const id = crypto.randomUUID();
  await pg.query(`INSERT INTO public.campaigns (id, start_date, end_date) VALUES ($1, $2, $3)`, [id, date, end]);
  await pg.query(
    `INSERT INTO public.campaign_placements VALUES ($1, 'newsletter_sponsor', 0.01, 30, 0.01)`, [id]);
  return id;
}

/** supabase-js's rpc(), answered by PGlite. */
const rpcClient = (pg: PGlite): RpcClient => ({
  async rpc(fn, args) {
    const keys = Object.keys(args);
    const list = keys.map((k, i) => `${k} => $${i + 1}`).join(", ");
    try {
      const { rows } = await pg.query<Record<string, unknown>>(`SELECT * FROM public.${fn}(${list})`, Object.values(args));
      return { data: fn.startsWith("claim_") ? rows[0][fn] : rows, error: null };
    } catch (e) {
      return { data: null, error: { message: (e as Error).message } };
    }
  },
});

Deno.test("nothing can be sold until the owner sets a rate", async () => {
  const pg = await db();
  const [date] = await openDates(pg);
  await assert.rejects(() => draft(pg, date), /not on sale/, "the pricing trigger refuses the placement");

  // Past the trigger (the service role is exempt), checkout still refuses.
  await pg.exec(`SELECT set_config('test.role', 'service_role', false)`);
  const refused = await claimSponsorIssue(rpcClient(pg), await draft(pg, date));
  assert.equal(refused?.status, 400);
  assert.equal(refused?.body.code, "NOT_ON_SALE");
  assert.equal((await pg.query(`SELECT 1 FROM public.newsletter_sponsor_issues`)).rows.length, 0);
});

Deno.test("one issue costs the rate, whatever the browser sent, and other prices do not move", async () => {
  const pg = await db();
  await setRate(pg, 150);
  const id = await draft(pg, (await openDates(pg))[0]);
  const { rows } = await pg.query(`SELECT days_count, total_cost::float AS total FROM public.campaign_placements WHERE campaign_id = $1`, [id]);
  assert.deepEqual(rows, [{ days_count: 1, total: 150 }]);

  const old = await pg.query(`SELECT daily_price::float AS d, total_price::float AS t FROM public.calculate_campaign_pricing('top_banner', 7)`);
  assert.deepEqual(old.rows, [{ d: 10, t: 70 }]);
});

Deno.test("a sold date is refused with the next open ones, and a released one is not", async () => {
  const pg = await db();
  const rpc = rpcClient(pg);
  await setRate(pg, 150);
  const [first, second] = await openDates(pg);
  const [a, b] = [await draft(pg, first), await draft(pg, first)];

  assert.equal(await claimSponsorIssue(rpc, a), null);
  assert.equal(await claimSponsorIssue(rpc, a), null, "the same campaign may retry its checkout");
  const taken = await claimSponsorIssue(rpc, b);
  assert.equal(taken?.status, 409);
  assert.equal(taken?.body.code, "ISSUE_DATE_TAKEN");
  assert.equal(taken?.body.nextOpenDates?.[0], second);

  // The database refuses a second holder even without the claim function.
  await assert.rejects(
    () => pg.query(`INSERT INTO public.newsletter_sponsor_issues (issue_date, campaign_id, held_until) VALUES ($1, $2, now())`, [first, b]),
    /duplicate key/,
  );

  // Hold over. Paid, or a bank debit still settling: still sold.
  await pg.exec(`UPDATE public.newsletter_sponsor_issues SET held_until = now() - interval '1 minute'`);
  for (const status of ["pending_payment", "pending_creative", "active", "paused"]) {
    await setStatus(pg, a, status);
    assert.equal((await claimSponsorIssue(rpc, b))?.body.code, "ISSUE_DATE_TAKEN", status);
  }
  // The checkout expired and the webhook put the campaign back to draft.
  await setStatus(pg, a, "draft");
  assert.equal(await claimSponsorIssue(rpc, b), null);
  assert.equal((await claimSponsorIssue(rpc, a))?.body.code, "ISSUE_DATE_TAKEN");
});

Deno.test("a cancelled campaign keeps the date while its Stripe session can still be paid", async () => {
  const pg = await db();
  const rpc = rpcClient(pg);
  await setRate(pg, 150);
  const [first] = await openDates(pg);
  const [a, b] = [await draft(pg, first), await draft(pg, first)];
  await claimSponsorIssue(rpc, a);
  await setStatus(pg, a, "cancelled");
  assert.equal((await claimSponsorIssue(rpc, b))?.body.code, "ISSUE_DATE_TAKEN");
});

Deno.test("only one upcoming Tuesday is an issue, and moving a draft frees its old date", async () => {
  const pg = await db();
  const rpc = rpcClient(pg);
  await setRate(pg, 150);
  const [first, second] = await openDates(pg);
  for (const [start, end] of [[addDays(first, 1), addDays(first, 1)], [first, second], [addDays(first, -28), addDays(first, -28)]]) {
    const refused = await claimSponsorIssue(rpc, await draft(pg, start, end));
    assert.equal(refused?.body.code, "NOT_AN_ISSUE_DATE", `${start}..${end}`);
    assert.equal(refused?.body.nextOpenDates?.[0], first);
  }
  const a = await draft(pg, first);
  await claimSponsorIssue(rpc, a);
  await pg.query(`UPDATE public.campaigns SET start_date = $2, end_date = $2 WHERE id = $1`, [a, second]);
  assert.equal(await claimSponsorIssue(rpc, a), null);
  assert.equal((await openDates(pg))[0], first);

  const down: RpcClient = { rpc: () => Promise.resolve({ data: null, error: { message: "timeout" } }) };
  assert.equal((await claimSponsorIssue(down, a))?.status, 503, "an unreadable answer opens no checkout");
});

Deno.test("the browser cannot reserve an issue or read who holds one", async () => {
  const pg = await db();
  const id = crypto.randomUUID();
  for (const role of ["anon", "authenticated"]) {
    await pg.exec(`SET ROLE ${role}`);
    await assert.rejects(() => pg.query(`SELECT public.claim_newsletter_sponsor_issue($1)`, [id]), /permission denied/);
    await assert.rejects(() => pg.query(`SELECT * FROM public.newsletter_sponsor_for_issue(current_date)`), /permission denied/);
    await assert.rejects(
      () => pg.query(`INSERT INTO public.newsletter_sponsor_issues VALUES (current_date, $1, now())`, [id]), /permission denied/);
    // It can still be quoted.
    await pg.query(`SELECT * FROM public.calculate_campaign_pricing('top_banner', 1)`);
    await pg.exec(`RESET ROLE`);
  }
});

interface Offer { issue_price: number; subscribers: number | null; issues: { date: string; open: boolean }[] }
/** Read as the signed-out browser reads it. */
async function offer(pg: PGlite): Promise<Offer | null> {
  await pg.exec(`SET ROLE anon`);
  try {
    return (await pg.query<{ o: Offer | null }>(`SELECT public.newsletter_sponsor_offer() AS o`)).rows[0].o;
  } finally {
    await pg.exec(`RESET ROLE`);
  }
}

Deno.test("the page is offered nothing until the slot is on sale, then every Tuesday with its state", async () => {
  const pg = await db();
  assert.equal(await offer(pg), null, "inactive rate");
  await setRate(pg, 150);
  await pg.exec(`UPDATE public.ad_rate_card SET is_active = false WHERE placement_type = 'newsletter_sponsor'`);
  assert.equal(await offer(pg), null, "switched off again with a price left on it");

  await setRate(pg, 150);
  const [first, second] = await openDates(pg);
  await claimSponsorIssue(rpcClient(pg), await draft(pg, first));
  const on = await offer(pg);
  assert.equal(on?.issue_price, 150);
  assert.deepEqual(on?.issues.slice(0, 2), [{ date: first, open: false }, { date: second, open: true }]);
  assert.ok(on!.issues.length >= 25 && on!.issues.every((i) => new Date(`${i.date}T00:00:00Z`).getUTCDay() === 2));
});

Deno.test("the subscriber count is confirmed, mailable readers, and null when it can't be read", async () => {
  const pg = await db();
  await setRate(pg, 150);
  assert.equal((await offer(pg))?.subscribers, 0, "a measured zero is a zero");
  await pg.exec(`
    INSERT INTO public.newsletter_subscribers VALUES
      ('a@x.test', 'active', now()), ('B@x.test', 'active', now()), ('old@x.test', 'active', NULL),
      ('p@x.test', 'pending', NULL), ('gone@x.test', 'unsubscribed', now()), ('c@x.test', 'active', now());
    INSERT INTO public.email_suppressions VALUES ('b@x.test')`);
  assert.equal((await offer(pg))?.subscribers, 2);
  await pg.exec(`DROP TABLE public.newsletter_subscribers`);
  const blind = await offer(pg);
  assert.equal(blind?.subscribers, null);
  assert.equal(blind?.issue_price, 150, "the slot is still for sale");
});

Deno.test("a sponsor renews onto the next open Tuesday, and other campaigns renew as before", async () => {
  const pg = await db();
  const rpc = rpcClient(pg);
  await setRate(pg, 150);
  const user = crypto.randomUUID();
  await pg.query(`SELECT set_config('test.uid', $1, false)`, [user]);
  const [first, second, third] = await openDates(pg);
  const ran = await draft(pg, first);
  await claimSponsorIssue(rpc, ran);
  await pg.query(`UPDATE public.campaigns SET user_id = $2, status = 'active' WHERE id = $1`, [ran, user]);
  await claimSponsorIssue(rpc, await draft(pg, second)); // sold to somebody else

  const renew = async (id: string) => {
    const newId = (await pg.query<{ id: string }>(`SELECT public.renew_campaign($1) AS id`, [id])).rows[0].id;
    return (await pg.query<{ id: string; s: string; e: string; total: number }>(
      `SELECT c.id, c.start_date::text s, c.end_date::text e, p.total_cost::float total
         FROM public.campaigns c JOIN public.campaign_placements p ON p.campaign_id = c.id WHERE c.id = $1`, [newId])).rows[0];
  };
  const copy = await renew(ran);
  assert.deepEqual([copy.s, copy.e, copy.total], [third, third, 150]);
  assert.equal(await claimSponsorIssue(rpc, copy.id), null, "checkout accepts the date");

  const banner = crypto.randomUUID();
  await pg.query(`INSERT INTO public.campaigns (id, user_id, status, start_date, end_date) VALUES ($1, $2, 'active', $3, $4)`,
    [banner, user, first, addDays(first, 6)]);
  await pg.query(`INSERT INTO public.campaign_placements (campaign_id, placement_type) VALUES ($1, 'top_banner')`, [banner]);
  const week = await renew(banner);
  assert.deepEqual([week.s, week.e, week.total], [addDays(first, 7), addDays(first, 13), 70]);

  await pg.exec(`UPDATE public.ad_rate_card SET is_active = false WHERE placement_type = 'newsletter_sponsor'`);
  await assert.rejects(() => renew(ran), /not on sale right now/);
});

Deno.test("checkout reserves the issue before it touches Stripe", async () => {
  const src = await read("supabase/functions/create-campaign-checkout/index.ts");
  const at = src.indexOf("await claimSponsorIssue(supabase, campaignId)");
  assert.ok(at > 0 && at < src.indexOf("new Stripe("), "the claim comes first");
  assert.match(src, /=== NEWSLETTER_SPONSOR,\s*\);\s*if \(sponsorsNewsletter\) \{\s*const refusal = await claimSponsorIssue\(/);
  assert.match(src.slice(at, at + 200), /if \(refusal\) \{\s*return new Response/);
  // A changed price is answered with a replacement campaign for the same date,
  // so the refused one must not keep holding it.
  const changed = src.slice(src.indexOf("> 0.01) {"), src.indexOf('error: "PRICE_CHANGED"'));
  assert.match(changed, /if \(sponsorsNewsletter && !campaign\.stripe_session_id\)[\s\S]*newsletter_sponsor_issues"\)\s*\.delete\(\)\s*\.eq\("campaign_id", campaignId\)/);
});

Deno.test("the issue date is the digest cron's weekday, for late and early runs too", async () => {
  // The digest is scheduled for this weekday; the table's CHECK names it as well.
  const cron = (await migration("20260612000018_weekly_digest_cron.sql")).match(/'0 14 \* \* (\d)'/);
  assert.equal(cron?.[1], "2");
  const at = (day: string) => digestIssueDate(new Date(`${day}T14:00:00Z`));
  assert.equal(at("2024-01-02"), "2024-01-02");
  assert.equal(at("2024-01-07"), "2024-01-02", "a Sunday retry still owes Tuesday's sponsor");
  assert.equal(at("2024-01-08"), "2024-01-09", "a Monday send replaces Tuesday's");
  assert.equal(digestIssueDate(new Date("2024-01-10T03:00:00Z")), "2024-01-09", "Tuesday evening in Des Moines");
});

const ROW: SponsorRow = {
  campaign_id: "c1", campaign_status: "pending_review", sent_in: null, creative_id: "k1", title: "Beer <b>& Co</b>",
  description: "Two for one on Friday.", image_url: "https://cdn.example/logo.png", link_url: "https://beer.example/?a=1&b=2", cta_text: null,
};

Deno.test("only a paid, approved, linkable sponsor renders", async () => {
  for (const s of ["draft", "pending_payment", "cancelled", "refunded"]) {
    assert.equal(pickSponsor({ ...ROW, campaign_status: s }).state, "none", s);
  }
  assert.equal(pickSponsor(null).state, "none");
  assert.equal(pickSponsor({ ...ROW, sent_in: "n1" }).state, "none", "already ran");
  for (const bad of [{ campaign_status: "paused" }, { creative_id: null }, { title: " " }, { link_url: "javascript:alert(1)" }]) {
    const pick = pickSponsor({ ...ROW, ...bad });
    assert.equal(pick.state, "blocked", JSON.stringify(bad));
    assert.deepEqual(renderSponsor(pick, "https://site.test", "https://db.test"), { html: "", text: "" });
  }
  const { html, text } = renderSponsor(pickSponsor(ROW), "https://site.test", "https://db.test/");
  for (const body of [html, text]) {
    assert.ok(body.includes("https://db.test/functions/v1/track-ad-event?sponsor=c1"), "the link is the counted one");
    assert.ok(!body.includes("beer.example"), "and no copy of it goes straight to the advertiser");
  }
  assert.match(html, /<a href="https:\/\/site\.test\/advertising-policies"[^>]*>Sponsored<\/a>/);
  assert.ok(html.includes("Beer &lt;b&gt;&amp; Co&lt;/b&gt;") && !html.includes("<b>"), "the advertiser's copy is escaped");
  assert.match(text, /^Sponsored /);

  const missing: RpcClient = { rpc: () => Promise.resolve({ data: null, error: { code: "PGRST202", message: "no function" } }) };
  assert.equal((await readSponsor(missing)).state, "none", "before the migration there is no sponsor");
});

// The esm.sh supabase-js client opens no socket, but its auth client starts a
// timer, so the sanitizers are off for this one.
Deno.test({
  name: "the digest carries one labelled block above the first section, or none",
  sanitizeOps: false,
  sanitizeResources: false,
  fn: async () => {
    const pg = await db();
    await setRate(pg, 150);
    const issue = digestIssueDate();
    const campaign = await draft(pg, issue);
    await pg.query(`INSERT INTO public.newsletter_sponsor_issues VALUES ($1, $2, now(), NULL, now())`, [issue, campaign]);

    const env = { SUPABASE_URL: "http://db.test", SUPABASE_SERVICE_ROLE_KEY: "service-test", ADMIN_ALERT_EMAIL: "" };
    const before = new Map(Object.keys(env).map((k) => [k, Deno.env.get(k)]));
    for (const [k, v] of Object.entries(env)) Deno.env.set(k, v);
    const realFetch = globalThis.fetch;
    const realServe = Deno.serve;
    let handler: ((req: Request) => Promise<Response>) | null = null;
    let sent: string[] = [];
    const json = (body: unknown, headers: Record<string, string> = {}) =>
      new Response(JSON.stringify(body), { headers: { "content-type": "application/json", ...headers } });
    globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
      const req = new Request(input, init);
      const path = new URL(req.url).pathname.replace("/rest/v1/", "");
      if (path === "rpc/newsletter_sponsor_for_issue") {
        return json((await rpcClient(pg).rpc("newsletter_sponsor_for_issue", await req.json())).data);
      }
      if (path === "events") return json([{ id: "e1", title: "Jazz Night", date: new Date().toISOString() }]);
      if (path === "newsletter_subscribers") return new Response(null, { headers: { "content-range": "*/12" } });
      if (path === "newsletter_campaigns" && req.method === "POST") {
        sent.push((await req.json()).body_html);
        const id = crypto.randomUUID();
        await pg.query(`INSERT INTO public.newsletter_campaigns VALUES ($1)`, [id]);
        return json({ id });
      }
      if (path === "newsletter_sponsor_issues" && req.method === "PATCH") {
        await pg.query(`UPDATE public.newsletter_sponsor_issues SET newsletter_campaign_id = $1 WHERE campaign_id = $2`, [
          (await req.json()).newsletter_campaign_id, new URL(req.url).searchParams.get("campaign_id")!.replace("eq.", "")]);
        return new Response(null, { status: 204 });
      }
      return json([]);
    }) as typeof fetch;
    // deno-lint-ignore no-explicit-any
    (Deno as any).serve = (h: typeof handler) => { handler = h; };
    try {
      // Computed, so deno test does not type-check the handler: its client
      // type does not check against the real supabase-js declarations.
      await import(new URL("supabase/functions/assemble-weekly-digest/index.ts", REPO).href);
      const assemble = async () => {
        sent = [];
        const res = await handler!(new Request("https://fn.test", {
          method: "POST", headers: { Authorization: "Bearer service-test" }, body: "{}" }));
        assert.equal(res.status, 200, await res.text());
        assert.equal(sent.length, 1, "the issue goes out either way");
        return sent[0];
      };
      const labels = (html: string) => html.split(">Sponsored<").length - 1;

      assert.equal(labels(await assemble()), 0, "an unpaid reservation is not a sponsor");
      await setStatus(pg, campaign, "pending_creative");
      await pg.query(
        `INSERT INTO public.campaign_creatives (campaign_id, placement_type, is_approved, title, link_url, image_url)
         VALUES ($1, 'newsletter_sponsor', false, 'Local Brewery', 'https://beer.example', 'https://cdn.example/l.png')`, [campaign]);
      assert.equal(labels(await assemble()), 0, "an unreviewed creative blocks the block, not the issue");

      await pg.exec(`UPDATE public.campaign_creatives SET is_approved = true`);
      const html = await assemble();
      assert.equal(labels(html), 1);
      assert.ok(html.includes("Local Brewery") && html.indexOf(">Sponsored<") < html.indexOf("Upcoming events"));
      assert.equal(labels(await assemble()), 0, "one paid issue runs once");
    } finally {
      globalThis.fetch = realFetch;
      // deno-lint-ignore no-explicit-any
      (Deno as any).serve = realServe;
      for (const [k, v] of before) {
        if (v === undefined) Deno.env.delete(k);
        else Deno.env.set(k, v);
      }
    }
  },
});

const PHONE = "Mozilla/5.0 (iPhone; CPU iPhone OS 17_1 like Mac OS X) AppleWebKit/605.1.15 Version/17.1 Mobile/15E148 Safari/604.1";

Deno.test({
  name: "the digest link counts an anonymous click and goes only to the campaign's approved address",
  sanitizeOps: false,
  sanitizeResources: false,
  fn: async () => {
    const pg = await db();
    await setRate(pg, 150);
    const [issue] = await openDates(pg);
    const campaign = await draft(pg, issue);
    await pg.query(`INSERT INTO public.newsletter_sponsor_issues VALUES ($1, $2, now(), NULL, now())`, [issue, campaign]);
    const { rows: [creative] } = await pg.query<{ id: string }>(
      `INSERT INTO public.campaign_creatives (campaign_id, placement_type, is_approved, title, link_url)
       VALUES ($1, 'newsletter_sponsor', true, 'Local Brewery', 'https://beer.example/?a=1&b=2') RETURNING id`, [campaign]);

    const env = { SUPABASE_URL: "http://db.test", SUPABASE_SERVICE_ROLE_KEY: "service-test", SITE_URL: "https://site.test" };
    const before = new Map(Object.keys(env).map((k) => [k, Deno.env.get(k)]));
    for (const [k, v] of Object.entries(env)) Deno.env.set(k, v);
    const realFetch = globalThis.fetch;
    const realServe = Deno.serve;
    let handler: ((req: Request) => Promise<Response>) | null = null;
    let insertFails = false;
    globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
      const req = new Request(input, init);
      const path = new URL(req.url).pathname.replace("/rest/v1/", "");
      if (path === "rpc/newsletter_sponsor_click_target") {
        const { data, error } = await rpcClient(pg).rpc("newsletter_sponsor_click_target", await req.json());
        return Response.json(error ?? data, { status: error ? 400 : 200 });
      }
      if (path === "ad_clicks" && !insertFails) {
        const row = await req.json();
        const cols = Object.keys(row);
        await pg.query(`INSERT INTO public.ad_clicks (${cols}) VALUES (${cols.map((_, i) => `$${i + 1}`)})`, Object.values(row));
        return new Response(null, { status: 201 });
      }
      return Response.json({ message: "down" }, { status: 500 });
    }) as typeof fetch;
    // deno-lint-ignore no-explicit-any
    (Deno as any).serve = (h: typeof handler) => { handler = h; };
    try {
      await import(new URL("supabase/functions/track-ad-event/index.ts", REPO).href);
      const click = async (query: string, init: RequestInit = {}) => {
        const res = await handler!(new Request(`https://fn.test/track-ad-event?${query}`, { headers: { "user-agent": PHONE }, ...init }));
        assert.equal(res.status, 302, query);
        return res.headers.get("location");
      };
      const stored = async () =>
        (await pg.query(`SELECT campaign_id, creative_id, newsletter_campaign_id, date::text FROM public.ad_clicks`)).rows;
      const home = "https://site.test";
      const advertiser = "https://beer.example/?a=1&b=2";

      // Reserved, not paid for, not sent.
      assert.equal(await click(`sponsor=${campaign}`), home);

      const digest = crypto.randomUUID();
      await pg.query(`INSERT INTO public.newsletter_campaigns VALUES ($1)`, [digest]);
      await pg.query(`UPDATE public.newsletter_sponsor_issues SET newsletter_campaign_id = $1`, [digest]);
      await setStatus(pg, campaign, "completed");
      assert.equal(await click(`sponsor=${campaign}&url=https://evil.test&to=//evil.test`), advertiser, "the request can't choose the address");
      const row = { campaign_id: campaign, creative_id: creative.id, newsletter_campaign_id: digest, date: issue };
      assert.deepEqual(await stored(), [row], "counted against the issue, and never before its date");

      for (const query of ["sponsor=https://evil.test", "sponsor=", `sponsor=${crypto.randomUUID()}`]) {
        assert.equal(await click(query), home, query);
      }
      // Checkers and crawlers get the address and are not counted.
      assert.equal(await click(`sponsor=${campaign}`, { method: "HEAD" }), advertiser);
      assert.equal(await click(`sponsor=${campaign}`, { headers: { "user-agent": "curl/8.4.0" } }), advertiser);
      assert.equal((await stored()).length, 1);

      insertFails = true;
      assert.equal(await click(`sponsor=${campaign}`), advertiser, "a counter that is down does not stop the reader");
      insertFails = false;

      // Edited after it ran: back in review, so the new address is not followed.
      await pg.exec(`UPDATE public.campaign_creatives SET link_url = 'https://swapped.test', is_approved = false`);
      assert.equal(await click(`sponsor=${campaign}`), home);
      assert.equal((await stored()).length, 1);

      const get = await handler!(new Request("https://fn.test/track-ad-event", { headers: { "user-agent": PHONE } }));
      assert.equal(get.status, 405, "a GET without a sponsor is still refused");
    } finally {
      globalThis.fetch = realFetch;
      // deno-lint-ignore no-explicit-any
      (Deno as any).serve = realServe;
      for (const [k, v] of before) {
        if (v === undefined) Deno.env.delete(k);
        else Deno.env.set(k, v);
      }
    }
    // A mail client sends no bearer, so the gateway must let the GET through.
    assert.match(await read("supabase/config.toml"), /\[functions\.track-ad-event\]\nverify_jwt = false/);
    await pg.exec(`SET ROLE anon`);
    await assert.rejects(() => pg.query(`SELECT * FROM public.newsletter_sponsor_click_target($1)`, [campaign]), /permission denied/);
  },
});
