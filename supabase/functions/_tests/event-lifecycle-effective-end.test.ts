// Run with:
//   deno test --allow-read --allow-net --allow-env --allow-sys supabase/functions/_tests/event-lifecycle-effective-end.test.ts
//
// WEB-BE-080: hide and purge age an event from when it ends. Runs the real
// 20260612000013 and 20261222140010 migrations and the owner's un-hide script
// in PGlite. Every date is relative to CURRENT_DATE.

import { strict as assert } from "node:assert";
import * as pglite from "npm:@electric-sql/pglite@0.3.15";
import { END_DATE_RULE, keepsEndDate } from "../_shared/eventEndDateRule.ts";
import data from "../_shared/eventEndDateRule.json" with { type: "json" };
import { countStaleEvents, staleEventIds, type StaleEventsClient } from "../cleanup-old-events/staleEvents.ts";

interface PGlite {
  exec(sql: string): Promise<unknown>;
  query<T = Record<string, unknown>>(sql: string, params?: unknown[]): Promise<{ rows: T[] }>;
}
const PGlite = (pglite as unknown as { PGlite: new () => PGlite }).PGlite;

const REPO = new URL("../../../", import.meta.url);
const read = (rel: string) => Deno.readTextFile(new URL(rel, REPO));
const OLD = "supabase/migrations/20260612000013_event_lifecycle_functions.sql";
const NEW = "supabase/migrations/20261222140010_event_lifecycle_effective_end.sql";
const UNHIDE = "scripts/web-be-080-unhide-running-events.sql";

/** The database as production has it: old functions, both purge schedules. */
async function before(): Promise<PGlite> {
  const db = new PGlite();
  await db.exec(`
    CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;
    ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT EXECUTE ON FUNCTIONS TO anon, authenticated, service_role;
    CREATE SCHEMA auth;
    CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql AS 'SELECT NULL::uuid';
    CREATE FUNCTION public.is_admin() RETURNS boolean LANGUAGE sql AS 'SELECT false';
    CREATE TABLE public.events (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(), title text NOT NULL, source_url text,
      date timestamptz NOT NULL, end_date timestamptz, location text, venue text, category text,
      original_description text, is_hidden boolean NOT NULL DEFAULT false, hidden_at timestamptz,
      is_merged boolean NOT NULL DEFAULT false, archived_at timestamptz, submission_id uuid
    );
    -- pg_cron is not in PGlite; a fake extension row and job table stand in.
    CREATE SCHEMA cron;
    CREATE TABLE cron.job (jobname text PRIMARY KEY);
    CREATE FUNCTION cron.unschedule(j text) RETURNS boolean LANGUAGE sql AS 'DELETE FROM cron.job WHERE jobname = j; SELECT true';
    INSERT INTO cron.job VALUES ('monthly-event-purge'), ('event-lifecycle-cleanup');
    INSERT INTO pg_extension (oid, extname, extowner, extnamespace, extrelocatable, extversion)
      SELECT 99999, 'pg_cron', 10, oid, false, '1' FROM pg_namespace WHERE nspname = 'cron';
  `);
  for (const t of ["event_attendance", "event_photos", "event_reviews", "event_tips", "event_social_metrics"]) {
    await db.exec(`CREATE TABLE public.${t} (event_id uuid)`);
  }
  for (const t of ["content_metrics", "content_performance_metrics", "content_rating_aggregates", "trending_scores", "user_ratings"]) {
    await db.exec(`CREATE TABLE public.${t} (content_type text, content_id uuid)`);
  }
  await db.exec(await read(OLD));
  return db;
}

async function after(): Promise<PGlite> {
  const db = await before();
  await db.exec(await read(NEW));
  return db;
}

interface Row { title: string; start: number; end?: number; category?: string; description?: string }

/** start and end are days from today, negative for the past. */
async function add(db: PGlite, r: Row): Promise<void> {
  await db.query(
    `INSERT INTO public.events (title, date, end_date, category, original_description, venue)
     VALUES ($1, CURRENT_DATE + $2::int, CURRENT_DATE + $3::int, $4, $5, 'Venue')`,
    [r.title, r.start, r.end ?? null, r.category ?? "Arts", r.description ?? ""],
  );
}

const EXHIBIT: Row = { title: "Todd Hido Exhibit", start: -45, end: 40 };
const DAILY_RUN: Row = { title: "Holiday Pop-Up", start: -45, end: 5, description: "Recurring daily until January 4." };
const ONE_NIGHT: Row = { title: "Jazz Trio", start: -31 };
const BAD_SERIES: Row = {
  title: "Geeks Who Drink Trivia Night", start: -45, end: 700, category: "Entertainment",
  description: "Recurring weekly on Thursday until November 16, 2028.",
};
const RECENT: Row = { title: "Poetry Slam", start: -29 };

const titles = async (db: PGlite, where: string) =>
  (await db.query<{ title: string }>(`SELECT title FROM public.events WHERE ${where} ORDER BY title`)).rows.map((r) => r.title);

Deno.test("the bug: the start-date hide takes down an open exhibit", async () => {
  const db = await before();
  for (const r of [EXHIBIT, ONE_NIGHT]) await add(db, r);
  await db.query("SELECT public.hide_stale_events(30)");
  assert.deepEqual(await titles(db, "is_hidden"), ["Jazz Trio", "Todd Hido Exhibit"]);
});

Deno.test("hide keeps what is running, hides what is over, and never trusts a series end", async () => {
  const db = await after();
  for (const r of [EXHIBIT, DAILY_RUN, ONE_NIGHT, BAD_SERIES, RECENT]) await add(db, r);
  await add(db, { title: "Closed Exhibit", start: -90, end: -31 });
  await add(db, { title: "Just Closed Exhibit", start: -90, end: -29 });
  await add(db, { title: "End Before Start", start: -40, end: -60 });
  const { rows } = await db.query<{ r: Record<string, unknown> }>("SELECT public.hide_stale_events(30) AS r");
  assert.deepEqual(await titles(db, "is_hidden"), [
    "Closed Exhibit", "End Before Start", "Geeks Who Drink Trivia Night", "Jazz Trio",
  ]);
  assert.deepEqual(await titles(db, "NOT is_hidden"), ["Holiday Pop-Up", "Just Closed Exhibit", "Poetry Slam", "Todd Hido Exhibit"]);
  assert.equal(rows[0].r.events_hidden, 4);
  assert.deepEqual(Object.keys(rows[0].r).sort(), ["cutoff_date", "events_hidden", "hide_after_days", "status"]);
});

Deno.test("an admin restore still sticks", async () => {
  const db = await after();
  await add(db, ONE_NIGHT);
  await db.query("SELECT public.hide_stale_events(30)");
  await db.query("SELECT public.unhide_stale_event(id) FROM public.events");
  await db.query("SELECT public.hide_stale_events(30)");
  assert.deepEqual(await titles(db, "is_hidden"), []);
});

Deno.test("purge archives and deletes what ended 180 days ago, children included, and keeps an open exhibit", async () => {
  const db = await after();
  await add(db, { title: "Year-long Exhibition", start: -200, end: 160 });
  await add(db, { title: "Old Show", start: -181 });
  await add(db, { ...BAD_SERIES, start: -181 });
  await db.exec(`
    INSERT INTO public.event_attendance SELECT id FROM public.events;
    INSERT INTO public.user_ratings SELECT 'event', id FROM public.events;
    INSERT INTO public.user_ratings SELECT 'restaurant', id FROM public.events;
  `);
  const { rows } = await db.query<{ r: Record<string, unknown> }>("SELECT public.archive_and_purge_events(180) AS r");
  assert.equal(rows[0].r.events_deleted, 2);
  assert.equal(rows[0].r.events_archived, 2);
  assert.deepEqual(await titles(db, "true"), ["Year-long Exhibition"]);
  const archived = await db.query<{ title: string }>("SELECT title FROM public.event_archive ORDER BY title");
  assert.deepEqual(archived.rows.map((r) => r.title), ["Geeks Who Drink Trivia Night", "Old Show"]);
  const left = await db.query<{ a: number; e: number; r: number }>(`SELECT
    (SELECT count(*)::int FROM public.event_attendance) AS a,
    (SELECT count(*)::int FROM public.user_ratings WHERE content_type = 'event') AS e,
    (SELECT count(*)::int FROM public.user_ratings WHERE content_type = 'restaurant') AS r`);
  assert.deepEqual(left.rows[0], { a: 1, e: 1, r: 3 });
});

Deno.test("the SQL rule is the TypeScript rule, for every shared case and every word in the JSON", async () => {
  const db = await after();
  const cases = data.cases.map((c) => ({ span: c.spanDays, title: c.title, category: c.category, description: c.description }));
  for (const span of [14, 15, 120, 121]) {
    cases.push({ span, title: "Pop-Up", category: "Food", description: "" });
    for (const w of [...END_DATE_RULE.multiDayTitleWords, ...END_DATE_RULE.seriesTitleWeekdays, ...END_DATE_RULE.seriesWords]) {
      cases.push({ span, title: `The ${w} Night`, category: "Food", description: "" });
      cases.push({ span, title: "Pop-Up", category: "Food", description: `Runs ${w}s here` });
    }
    for (const c of END_DATE_RULE.multiDayCategories) cases.push({ span, title: "Pop-Up", category: c, description: "weekly" });
  }
  const { rows } = await db.query<{ i: number; kept: boolean }>(
    `SELECT (o - 1)::int AS i, public.event_effective_end(t0, t0 + make_interval(days => (c->>'span')::int),
              c->>'title', c->>'category', c->>'description') > t0 AS kept
     FROM (SELECT CURRENT_DATE::timestamptz AS t0) z, jsonb_array_elements($1::jsonb) WITH ORDINALITY AS x(c, o)`,
    [JSON.stringify(cases)],
  );
  assert.equal(rows.length, cases.length);
  const wrong = rows.filter((r) => {
    const c = cases[r.i];
    return r.kept !== keepsEndDate(c.span, c.title, c.category, c.description);
  }).map((r) => cases[r.i]);
  assert.deepEqual(wrong, [], "event_effective_end and eventEndDateRule.ts disagree; a rule change needs a new migration");
  assert.ok(rows.some((r) => r.kept) && rows.some((r) => !r.kept), "both outcomes are exercised");
});

Deno.test("monthly-event-purge is unscheduled and the archiving job is not", async () => {
  const db = await after();
  const jobs = () => db.query<{ jobname: string }>("SELECT jobname FROM cron.job");
  assert.deepEqual((await jobs()).rows, [{ jobname: "event-lifecycle-cleanup" }]);
  await db.exec(await read(NEW));
  assert.equal((await jobs()).rows.length, 1, "re-running the migration is a no-op");
});

Deno.test("anon could run all three lifecycle RPCs; now only admins and the service role can", async () => {
  const sigs = ["hide_stale_events(integer)", "archive_and_purge_events(integer)", "unhide_stale_event(uuid)"];
  const can = async (db: PGlite, role: string, sig: string) =>
    (await db.query<{ ok: boolean }>("SELECT has_function_privilege($1, 'public.' || $2, 'EXECUTE') AS ok", [role, sig])).rows[0].ok;
  const db = await before();
  for (const s of sigs) assert.equal(await can(db, "anon", s), true, `${s}: the hole should reproduce`);
  await db.exec(await read(NEW));
  for (const s of sigs) {
    assert.equal(await can(db, "anon", s), false, s);
    assert.equal(await can(db, "authenticated", s), true, s);
    assert.equal(await can(db, "service_role", s), true, s);
  }
  for (const s of ["stale_events(integer)", "event_effective_end(timestamptz,timestamptz,text,text,text)"]) {
    assert.equal(await can(db, "anon", s), false, s);
    assert.equal(await can(db, "authenticated", s), false, s);
    assert.equal(await can(db, "service_role", s), true, s);
  }
});

Deno.test("the un-hide script restores one row per running event and leaves the rest", async () => {
  const db = await after();
  const run = { end: 40, category: "Arts" };
  await add(db, { ...run, title: "Todd Hido Exhibit", start: -45 });
  await add(db, { ...run, title: "Todd Hido Exhibit", start: -44 });
  await add(db, { ...run, title: "Already Listed Exhibit", start: -45 });
  await add(db, { ...run, title: "Merged Exhibit", start: -45 });
  await add(db, { ...run, title: "Withdrawn Exhibit", start: -45 });
  await add(db, { ...run, title: "Listed Without A Venue Exhibit", start: -45 });
  await add(db, { title: "Closed Exhibit", start: -90, end: -40 });
  await add(db, BAD_SERIES);
  await db.exec(`
    UPDATE public.events SET is_hidden = true, hidden_at = date + interval '30 days 4 hours';
    UPDATE public.events SET is_merged = true WHERE title = 'Merged Exhibit';
    UPDATE public.events SET hidden_at = date + interval '3 days' WHERE title = 'Withdrawn Exhibit';
  `);
  await add(db, { ...run, title: "Already Listed Exhibit", start: -5 });
  await add(db, { ...run, title: "Listed Without A Venue Exhibit", start: -5 });
  await db.exec("UPDATE public.events SET venue = 'Des Moines, IA' WHERE title LIKE 'Listed Without%' AND NOT is_hidden");
  const script = await read(UNHIDE);
  const [preview, repair] = script.split(/^-- REPAIR -+$/m);
  assert.ok(!/^\s*(UPDATE|INSERT|DELETE|BEGIN|COMMIT)\b/im.test(script.replace(/--.*$/gm, "")), "the write must ship commented out");
  await db.exec(preview);
  const sql = repair.split("-- To reverse:")[0].replace(/^-- ?/gm, "").replace(/^Same psql.*$/m, "");
  await db.exec(sql);
  const shown = await db.query("SELECT title, (date::date - CURRENT_DATE) AS start, hidden_at FROM public.events WHERE NOT is_hidden ORDER BY title");
  assert.deepEqual(shown.rows, [
    { title: "Already Listed Exhibit", start: -5, hidden_at: null },
    { title: "Listed Without A Venue Exhibit", start: -5, hidden_at: null },
    { title: "Todd Hido Exhibit", start: -45, hidden_at: null },
  ]);
  await db.query("SELECT public.hide_stale_events(30)");
  assert.equal((await titles(db, "NOT is_hidden")).length, 3, "tonight's run must not hide them again");
  await db.exec("DROP VIEW web_be_080_candidates;" + preview);
  assert.equal((await db.query("SELECT 1 FROM web_be_080_candidates")).rows.length, 0, "a second preview finds nothing");
});

// ---------------------------------------------------------------------------
// The edge function deletes images before the purge, so its selection matters.
// ---------------------------------------------------------------------------
function fakeClient(rpc: { data?: unknown; count?: number; error?: { code?: string; message: string } }) {
  const calls: string[] = [];
  const chain = (label: string, result: unknown): unknown =>
    new Proxy({}, {
      get(_t, method: string) {
        if (method === "then") return (ok: (v: unknown) => unknown) => Promise.resolve(result).then(ok);
        return (...args: unknown[]) => {
          calls.push(`${label}.${method}(${args.map((a) => JSON.stringify(a)).join(",")})`);
          return chain(label, result);
        };
      },
    });
  const client = {
    rpc: (fn: string, args: unknown) => {
      calls.push(`rpc:${fn}(${JSON.stringify(args)})`);
      return chain("rpc", { data: null, count: null, error: null, ...rpc });
    },
    from: () => chain("events", { data: [{ id: "by-start-date" }], count: 9, error: null }),
  } as StaleEventsClient;
  return { client, calls };
}

Deno.test("image cleanup takes its ids from stale_events, not from the start date", async () => {
  const { client, calls } = fakeClient({ data: [{ id: "ended" }] });
  assert.deepEqual(await staleEventIds(client, 180, "2026-01-01"), { ids: ["ended"], error: null });
  assert.deepEqual(calls, ['rpc:stale_events({"p_older_than_days":180})', 'rpc.select("id")']);
});

Deno.test("before the migration it falls back to the start date the old purge uses", async () => {
  const { client, calls } = fakeClient({ error: { code: "PGRST202", message: "no function" } });
  assert.deepEqual((await staleEventIds(client, 180, "2026-01-01")).ids, ["by-start-date"]);
  assert.ok(calls.includes('events.lt("date","2026-01-01")'));
  assert.equal((await countStaleEvents(client, 30, "2026-01-01", true)).count, 9);
});

Deno.test("any other failure is an error, never a guess", async () => {
  const { client, calls } = fakeClient({ error: { code: "57014", message: "timeout" } });
  assert.equal((await staleEventIds(client, 180, "2026-01-01")).error?.message, "timeout");
  assert.equal((await countStaleEvents(client, 180, "2026-01-01", false)).count, null);
  assert.ok(!calls.some((c) => c.startsWith("events.")));
});

Deno.test("the dry run counts only rows the hide phase would touch", async () => {
  const { client, calls } = fakeClient({ count: 4 });
  assert.deepEqual(await countStaleEvents(client, 30, "2026-01-01", true), { count: 4, error: null });
  assert.ok(calls.includes('rpc.eq("is_hidden",false)') && calls.includes('rpc.is("hidden_at",null)'));
});

Deno.test("cleanup-old-events selects events only through staleEvents.ts", async () => {
  const src = await read("supabase/functions/cleanup-old-events/index.ts");
  assert.match(src, /await staleEventIds\(/);
  assert.doesNotMatch(src, /\.from\(['"]events['"]\)/);
});
