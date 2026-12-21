/**
 * The database backup and its restore drill (WEB-OPS-031).
 *
 *   node scripts/__tests__/db-backup.test.mjs
 *
 * Runs the real CLI against stub psql, pg_dump, pg_restore, age and aws
 * commands: what reaches storage, what reaches the (public) log, and that every
 * failure is one.
 */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { REQUIRED_ENV, countProblems, newestBackup, pgEnv, restoreErrors } from '../db-backup.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const CLI = join(ROOT, 'scripts', 'db-backup.mjs');
const workflow = (name) => readFileSync(join(ROOT, '.github', 'workflows', name), 'utf8');
/** YAML with its comments gone, so a comment can't satisfy or fail a check. */
const code = (text) => text.replace(/(^|\s)#.*$/gm, '$1');

let failures = 0;
function test(name, fn) {
  try {
    fn();
    console.log(`  ok    ${name}`);
  } catch (err) {
    failures++;
    console.error(`  FAIL  ${name}\n        ${err.message}`);
  }
}

const COUNTS = { 'public.events': 5000, 'public.restaurants': 900, 'public.profiles': 7331, 'public.user_subscriptions': 0, 'auth.users': 7331 };
const SECRETS = {
  SUPABASE_DB_URL: 'postgresql://postgres.ref:hunter2%23@pooler.example:5432/postgres',
  BACKUP_S3_ENDPOINT: 'https://s3.example',
  BACKUP_S3_BUCKET: 'bucket',
  BACKUP_S3_ACCESS_KEY_ID: 'id',
  BACKUP_S3_SECRET_ACCESS_KEY: 'storage-secret',
  BACKUP_AGE_RECIPIENT: 'age1qqqq',
};

/** Runs `backup` with stub tools; `aws` keeps what it is sent in <dir>/bucket-*. */
function runBackup({ env = SECRETS, counts = COUNTS, pgDump = 'exit 0', unreadable = '[]' } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'db-backup-test-'));
  const stub = (name, body) => {
    writeFileSync(join(dir, name), `#!/usr/bin/env bash\n${body}\n`);
    chmodSync(join(dir, name), 0o755);
  };
  const countCases = Object.entries(counts).map(([t, n]) => `*"count(*) FROM ${t}"*) echo ${n};;`).join('\n');
  stub('psql', `case "$*" in
    ${countCases}
    *to_regclass*) echo t;;
    *"json_agg(nspname"*) echo '["auth","public"]';;
    *json_build_array*) echo '${unreadable}';;
    *pg_extension*) echo '[]';;
    *pg_roles*) echo '["postgres"]';;
    *server_version*) echo 17.4;;
    *) echo 9;;
  esac`);
  stub('pg_dump', `for a in "$@"; do case "$a" in --file=*) echo "PLAINTEXT someone@example.com" > "\${a#--file=}";; esac; done\n${pgDump}`);
  stub('pg_restore', Object.keys(counts).map((t) => `echo "1; 0 1 TABLE DATA ${t.replace('.', ' ')} postgres"`).join('\n'));
  // --recipient R --output OUT IN
  stub('age', 'echo "ENCRYPTED for $2" > "$4"');
  stub('aws', `key=$(echo "$*" | sed -n 's/.*--key \\([^ ]*\\).*/\\1/p' | tr / _)
  body=$(echo "$*" | sed -n 's/.*--body \\([^ ]*\\).*/\\1/p')
  case "$2" in
    put-object) cp "$body" "${dir}/bucket-$key"; echo '{}';;
    head-object) echo "{\\"ContentLength\\": $(wc -c < "${dir}/bucket-$key")}";;
  esac`);
  const r = spawnSync(process.execPath, [CLI, 'backup'], {
    encoding: 'utf8',
    env: { PATH: `${dir}${delimiter}${process.env.PATH}`, TMPDIR: dir, GITHUB_STEP_SUMMARY: join(dir, 'summary'), ...env },
  });
  const files = readdirSync(dir);
  const stored = files.filter((f) => f.startsWith('bucket-')).map((f) => readFileSync(join(dir, f), 'utf8'));
  const summary = existsSync(join(dir, 'summary')) ? readFileSync(join(dir, 'summary'), 'utf8') : '';
  rmSync(dir, { recursive: true, force: true });
  return { code: r.status, log: r.stdout + r.stderr + summary, stored, leftovers: files.filter((f) => f.startsWith('dmi-backup-')) };
}

test('a good run stores only encrypted files and leaves nothing on disk', () => {
  const r = runBackup();
  assert.equal(r.code, 0, r.log);
  assert.equal(r.stored.length, 2);
  for (const file of r.stored) assert.match(file, /^ENCRYPTED for age1qqqq/);
  assert.deepEqual(r.leftovers, []);
});

test('the log carries no credential, row or account count', () => {
  const { log } = runBackup();
  assert.match(log, /Backup stored/);
  for (const secret of ['hunter2', 'storage-secret', 'someone@example.com', '7331']) assert.ok(!log.includes(secret), `log contains ${secret}`);
});

test('a missing secret fails the run and is named', () => {
  for (const name of REQUIRED_ENV.backup) {
    const r = runBackup({ env: { ...SECRETS, [name]: '' } });
    assert.equal(r.code, 1);
    assert.match(r.log, new RegExp(`Not set: ${name}\\.`));
    assert.equal(r.stored.length, 0);
  }
});

test('a dump that fails, sees no rows or would be partial stores nothing', () => {
  for (const [options, reason] of [
    [{ pgDump: 'echo "pg_dump: error: boom" >&2; exit 1' }, /pg_dump.*exited 1.*boom/],
    [{ counts: { ...COUNTS, 'public.events': 0 } }, /public\.events has no rows/],
    [{ unreadable: '[["public","new_table"]]' }, /can't read public\.new_table/],
    [{ unreadable: '[["auth","users"]]' }, /can't read auth\.users/],
  ]) {
    const r = runBackup(options);
    assert.equal(r.code, 1);
    assert.match(r.log, reason);
    assert.equal(r.stored.length, 0);
  }
  const platform = runBackup({ unreadable: '[["storage","vector_indexes"]]' });
  assert.equal(platform.code, 0, platform.log);
  assert.match(platform.log, /not in the dump: storage\.vector_indexes/);
});

test('a malformed connection string is refused without quoting it', () => {
  for (const uri of ['postgresql://u:s3cret#x@h:5432/db', 'postgresql://u:12/s3cret@h:5432/db', 's3cret']) {
    assert.throws(() => pgEnv(uri, 'SUPABASE_DB_URL'), (e) => /SUPABASE_DB_URL/.test(e.message) && !e.message.includes('s3cret'));
  }
  assert.throws(() => pgEnv('postgresql://u:p@h:6543/db', 'X'), /Session pooler/);
  assert.equal(pgEnv('postgresql://u:p%40%23@h:5432/db', 'X').PGPASSWORD, 'p@#');
});

test('the drill rejects lost rows and accepts drift within tolerance', () => {
  assert.deepEqual(countProblems(COUNTS, { ...COUNTS, 'public.events': 5090, 'public.user_subscriptions': 3 }), []);
  assert.match(countProblems(COUNTS, { ...COUNTS, 'public.events': 4000 })[0], /public\.events: off by 20\.0%/);
  assert.match(countProblems({ ...COUNTS, 'public.user_subscriptions': 2 }, COUNTS)[0], /user_subscriptions: restored empty/);
  assert.match(countProblems({}, COUNTS)[0], /not counted/);
});

test('restore errors name the object and never the row', () => {
  const errors = restoreErrors(
    [
      'pg_restore: while PROCESSING TOC:',
      'pg_restore: from TOC entry 221; 1255 1 FUNCTION public f() postgres',
      'pg_restore: error: could not execute query: ERROR:  schema "net" does not exist',
      'Command was: CREATE FUNCTION ...',
      'pg_restore: error: COPY failed for table "profiles": ERROR:  invalid input: "someone@example.com"',
      'DETAIL:  Failing row contains (someone@example.com).',
    ].join('\n'),
  );
  assert.equal(errors.length, 2);
  assert.match(errors[0], /FUNCTION public f\(\) postgres: .*schema "net" does not exist/);
  assert.match(errors[1], /^TABLE DATA profiles: data failed to load/);
  assert.ok(!errors.join().includes('someone@example.com'));
});

test('the newest backup is the newest one whose manifest landed', () => {
  assert.equal(
    newestBackup([
      'db/2026-12-20T08-23-00Z/manifest.json.age',
      'db/2026-12-19T08-23-00Z/manifest.json.age',
      'db/2026-12-21T08-23-00Z/database.dump.age',
    ]),
    'db/2026-12-20T08-23-00Z',
  );
  assert.equal(newestBackup([]), null);
});

test('the drill refuses to restore into Supabase', () => {
  const env = { PATH: process.env.PATH, ...SECRETS, BACKUP_AGE_IDENTITY: 'x', RESTORE_DB_URL: 'postgresql://postgres:x@db.ref.supabase.co:5432/postgres' };
  const r = spawnSync(process.execPath, [CLI, 'drill'], { encoding: 'utf8', env });
  assert.equal(r.status, 1);
  assert.match(r.stderr, /points at Supabase/);
});

test('the workflows pass every variable the script requires and publish nothing', () => {
  for (const [file, mode] of [['database-backup.yml', 'backup'], ['database-restore-drill.yml', 'drill']]) {
    const yaml = code(workflow(file));
    for (const name of REQUIRED_ENV[mode]) assert.match(yaml, new RegExp(`^ +${name}: \\S`, 'm'), `${file} does not set ${name}`);
    assert.doesNotMatch(yaml, /upload-artifact|actions\/cache|set -x/);
    assert.match(yaml, /uses: \.\/\.github\/workflows\/run-alert\.yml/);
  }
  assert.ok(!code(workflow('database-backup.yml')).includes('BACKUP_AGE_IDENTITY'), 'the backup job must not hold the private key');
  assert.ok(!code(workflow('database-restore-drill.yml')).includes('SUPABASE_DB_URL'), 'the drill must not reach production');
  // agent-backup-verify finds the drill by file name.
  assert.match(readFileSync(join(ROOT, 'supabase/functions/_shared/restoreDrill.ts'), 'utf8'), /workflows\/database-restore-drill\.yml\/runs/);
});

if (failures) {
  console.error(`\n${failures} failing`);
  process.exit(1);
}
console.log('\nAll passing');
