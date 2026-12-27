/**
 * An approved submission's end time reaches events.end_date, on the first
 * approval and on every one after it.
 *
 *   deno test --allow-read supabase/functions/_tests/publish-submission-end-date.test.ts
 *
 * publish_submission wrote event_end_utc and never end_date, which is what the
 * hub, the event page and both apps read, so a 10 AM to 6 PM fair was treated
 * as over at noon. The function is re-created whole each time it changes, so
 * this reads the newest copy: a later one built from an older file would lose
 * the column again without any error.
 */
import { strict as assert } from 'node:assert';

const DIR = new URL('../../migrations/', import.meta.url);

async function newestDefinition(): Promise<string> {
  const files = [...Deno.readDirSync(DIR)].map((f) => f.name).filter((n) => n.endsWith('.sql')).sort();
  let found = '';
  for (const file of files) {
    const sql = (await Deno.readTextFile(new URL(file, DIR))).replace(/^\s*--[^\n]*$/gm, '');
    const body = /CREATE OR REPLACE FUNCTION public\.publish_submission\([\s\S]*?\n\$\$;/.exec(sql)?.[0];
    if (body) found = body;
  }
  return found;
}

Deno.test('the newest publish_submission writes end_date when it inserts and when it updates', async () => {
  const body = await newestDefinition();
  const [insert, update] = body.split(/ON CONFLICT[^\n]*/);
  assert.ok(insert && update, 'publish_submission was not found, or no longer has an ON CONFLICT branch');
  assert.match(insert, /INSERT INTO public\.events \([^)]*\bend_date\b[^)]*\)/);
  assert.match(insert, /v_end_local AT TIME ZONE 'America\/Chicago',/);
  assert.match(update, /\bend_date = EXCLUDED\.end_date\b/);
});

Deno.test('an end that is not after a given start is the next day', async () => {
  const body = await newestDefinition();
  assert.match(
    body,
    /IF coalesce\(nullif\(s\.start_time::text, ''\), ''\) <> '' AND v_end_local <= v_start_local THEN\s+v_end_local := v_end_local \+ interval '1 day';/,
  );
});
