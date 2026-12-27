// Run with:
//   deno test --allow-read --allow-net --allow-env --allow-sys supabase/functions/_tests/event-changes-migration.test.ts
//
// Migrations 20261228001110 and 20261228002010 in PGlite: which event updates are
// recorded, who can read the tables, and the opt-out link in the mail.

import { strict as assert } from "node:assert";
import * as pglite from "npm:@electric-sql/pglite@0.3.15";

interface PGlite {
  exec(sql: string): Promise<unknown>;
  query<T = Record<string, unknown>>(sql: string, params?: unknown[]): Promise<{ rows: T[] }>;
}
const PGlite = (pglite as unknown as { PGlite: new () => PGlite }).PGlite;

const MIGRATION = await Deno.readTextFile(
  new URL("../../migrations/20261228001110_event_changes.sql", import.meta.url),
);
const ANN = "00000000-0000-0000-0000-0000000000a1";
const SEARCH = "00000000-0000-0000-0000-0000000000b1";
const EVENT = "00000000-0000-0000-0000-0000000000e1";

const pg = new PGlite();
await pg.exec(`
  SET TimeZone = 'UTC';
  CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;
  CREATE SCHEMA auth;
  CREATE TABLE auth.users (id uuid PRIMARY KEY);
  INSERT INTO auth.users VALUES ('${ANN}');
  CREATE TABLE public.events (
    id uuid PRIMARY KEY, title text, date timestamptz, event_start_utc timestamptz, event_status text,
    is_hidden boolean, is_merged boolean, archived_at timestamptz
  );
  CREATE TABLE public.saved_searches (id uuid PRIMARY KEY, user_id uuid);
  INSERT INTO public.saved_searches VALUES ('${SEARCH}', '${ANN}');
  CREATE TABLE public.user_email_preferences (
    user_id uuid PRIMARY KEY, event_alerts_enabled boolean DEFAULT true,
    weekly_digest_enabled boolean DEFAULT true, updated_at timestamptz
  );
`);
await pg.exec(MIGRATION);
// It has to be safe to run twice.
await pg.exec(MIGRATION);
const BURSTS = await Deno.readTextFile(
  new URL("../../migrations/20261228002010_event_change_bursts.sql", import.meta.url),
);
await pg.exec(BURSTS);
await pg.exec(BURSTS);

/** A fresh event, one UPDATE, and what was recorded. */
async function recorded(set: string, start = "now() + interval '3 days'", extra = "NULL, false, false, NULL") {
  await pg.exec(`
    DELETE FROM public.events;
    INSERT INTO public.events VALUES ('${EVENT}', 'Jazz', ${start}, ${start}, ${extra});
    UPDATE public.events SET ${set};
  `);
  return (await pg.query<{ old_status: string; new_status: string; days: number }>(
    `SELECT old_status, new_status, round(extract(epoch FROM new_start - old_start) / 86400)::int AS days
     FROM public.event_changes`,
  )).rows;
}

Deno.test("a moved start and a new status are recorded", async () => {
  assert.deepEqual(await recorded("event_start_utc = event_start_utc + interval '1 day'"), [
    { old_status: "scheduled", new_status: "scheduled", days: 1 },
  ]);
  assert.deepEqual(await recorded("event_status = 'cancelled'"), [
    { old_status: "scheduled", new_status: "cancelled", days: 0 },
  ]);
  // Brought forward into the past: people still need to hear.
  assert.equal((await recorded("event_start_utc = now() - interval '1 day'")).length, 1);
});

Deno.test("nothing is recorded for other edits, unlisted rows or finished events", async () => {
  assert.equal((await recorded("title = 'Jazz Night'")).length, 0);
  // Nobody said anything before, and the source now says it is on.
  assert.equal((await recorded("event_status = 'scheduled'")).length, 0);
  // date alone moves nothing while event_start_utc is what readers use.
  assert.equal((await recorded("date = date + interval '1 day'")).length, 0);
  const move = "event_start_utc = event_start_utc + interval '1 day'";
  for (const row of ["NULL, true, false, NULL", "NULL, false, true, NULL", "NULL, false, false, now()"]) {
    assert.equal((await recorded(move, undefined, row)).length, 0, row);
  }
  assert.equal((await recorded(move, "now() - interval '9 days'")).length, 0);
});

Deno.test("visitors and members can read none of the tables nor run the trigger function", async () => {
  const { rows } = await pg.query<{ readable: boolean; rls: boolean }>(`
    SELECT has_table_privilege(r, c.oid, 'SELECT') AS readable, c.relrowsecurity AS rls
    FROM pg_class c, unnest(ARRAY['anon', 'authenticated']) r
    WHERE c.relname IN ('event_changes', 'event_change_notices', 'event_change_bursts')`);
  assert.equal(rows.length, 6);
  assert.ok(rows.every((r) => !r.readable && r.rls));
  const fn = await pg.query<{ ok: boolean }>(
    `SELECT has_function_privilege('authenticated', 'public.events_record_change()', 'EXECUTE') AS ok`,
  );
  assert.equal(fn.rows[0].ok, false);
  const service = await pg.query<{ ok: boolean }>(
    `SELECT has_table_privilege('service_role', 'public.event_change_notices', 'INSERT, UPDATE, DELETE') AS ok`,
  );
  assert.equal(service.rows[0].ok, true);
});

Deno.test("a member's own update is recorded although they cannot write the table", async () => {
  await recorded("title = 'x'");
  await pg.exec(`
    GRANT USAGE ON SCHEMA public TO authenticated;
    GRANT SELECT, UPDATE ON public.events TO authenticated;
    SET ROLE authenticated;
    UPDATE public.events SET event_status = 'postponed';
    RESET ROLE;
  `);
  assert.equal((await pg.query("SELECT 1 FROM public.event_changes")).rows.length, 1);
});

Deno.test("the opt-out takes the notice's id, still takes a saved search's, and refuses others", async () => {
  await recorded("title = 'x'");
  const { rows } = await pg.query<{ id: string }>(
    `INSERT INTO public.event_change_notices (user_id, event_id, change_key)
     VALUES ('${ANN}', '${EVENT}', 'cancelled|') RETURNING id`,
  );
  const off = async (token: string) =>
    (await pg.query(`SELECT * FROM public.disable_event_alerts_by_token($1)`, [token])).rows[0];

  assert.deepEqual(await off(crypto.randomUUID()), { success: false, already_disabled: false });
  assert.deepEqual(await off("not-a-uuid"), { success: false, already_disabled: false });
  assert.equal((await pg.query("SELECT 1 FROM public.user_email_preferences")).rows.length, 0);

  assert.deepEqual(await off(rows[0].id), { success: true, already_disabled: false });
  const prefs = await pg.query(
    "SELECT user_id, event_alerts_enabled, weekly_digest_enabled FROM public.user_email_preferences",
  );
  assert.deepEqual(prefs.rows, [{ user_id: ANN, event_alerts_enabled: false, weekly_digest_enabled: false }]);
  assert.deepEqual(await off(SEARCH), { success: true, already_disabled: true });
});
