#!/usr/bin/env node
/**
 * Off-platform database backup and the drill that restores it (WEB-OPS-031).
 *
 *   node scripts/db-backup.mjs backup   # dump, encrypt, upload
 *   node scripts/db-backup.mjs drill    # download newest, restore, compare
 *
 * backup: SUPABASE_DB_URL (session pooler, port 5432), BACKUP_S3_* and
 *   BACKUP_AGE_RECIPIENT, the public half of the age key.
 * drill: BACKUP_S3_*, BACKUP_AGE_IDENTITY (the private half) and RESTORE_DB_URL,
 *   an EMPTY scratch database. BACKUP_KEY picks an older backup, e.g.
 *   db/2026-12-21T08-17-00Z. Any Supabase or non-empty target is refused.
 *
 * Needs pg_dump/pg_restore/psql no older than the source (PG_BIN_DIR if they
 * aren't on PATH), age and the AWS CLI. Node built-ins only, so the workflows
 * hand the credentials to no npm package.
 *
 * THE REPO AND ITS LOGS ARE PUBLIC. Nothing here prints a row, a connection
 * string or an account count, and pg_restore's own output is never echoed: a
 * failed COPY quotes the row it failed on. See restoreErrors().
 */
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { appendFileSync, createReadStream, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

export const S3 = ['BACKUP_S3_ENDPOINT', 'BACKUP_S3_BUCKET', 'BACKUP_S3_ACCESS_KEY_ID', 'BACKUP_S3_SECRET_ACCESS_KEY'];
export const REQUIRED_ENV = {
  backup: ['SUPABASE_DB_URL', ...S3, 'BACKUP_AGE_RECIPIENT'],
  drill: [...S3, 'BACKUP_AGE_IDENTITY', 'RESTORE_DB_URL'],
};

/** Counted at dump time and again after the restore. */
export const COUNTED = ['public.events', 'public.restaurants', 'public.profiles', 'public.user_subscriptions', 'auth.users'];
/** Zero is a real answer for subscriptions; for the rest it means the dump saw nothing. */
const MAY_BE_EMPTY = new Set(['public.user_subscriptions']);
/** The only counts the site already shows, so the only ones the log may. */
const PUBLIC_COUNTS = new Set(['public.events', 'public.restaurants']);
/** Unreadable tables are skipped in these platform-owned schemas, except the ones named here. */
const PLATFORM_SCHEMAS = ['auth', 'storage', 'supabase_migrations'];
const NEVER_SKIP = ['auth.users', 'auth.identities', 'storage.buckets', 'storage.objects'];
/** Platform internals a new project brings with it. Every other schema is dumped, new ones included. */
const SKIPPED_SCHEMAS =
  '^(pg_.*|information_schema|_analytics|_realtime|_supavisor|etl|extensions|pgbouncer|realtime|supabase_functions|' +
  'cron|dbdev|graphql|graphql_public|net|pgmq.*|pgsodium.*|pgtle|repack|tiger.*|topology|vault)$';
export const MAX_BACKUP_AGE_HOURS = 48;

export class BackupError extends Error {}
export const fail = (message) => {
  throw new BackupError(message);
};

export const missingEnv = (mode, env) => REQUIRED_ENV[mode].filter((name) => !env[name]?.trim());

/**
 * libpq settings from a connection URI. Parsed here because libpq's own errors
 * quote pieces of a malformed URI, and an unescaped `#` or `/` in the password
 * makes those pieces the password.
 */
export function pgEnv(uri, name) {
  let u;
  try {
    u = new URL(uri.trim());
  } catch {
    fail(`${name} isn't a valid URI. Percent-encode special characters in the password.`);
  }
  if (!/^postgres(ql)?:$/.test(u.protocol) || !u.username || !/^[\w.-]+$/.test(u.hostname) || u.pathname.length < 2) {
    fail(`${name} must look like postgresql://user:password@host:5432/database, with the password percent-encoded.`);
  }
  if (u.port === '6543') {
    fail(`${name} points at the transaction pooler (port 6543), which pg_dump can't use. Take the Session pooler URI (port 5432).`);
  }
  const local = ['localhost', '127.0.0.1'].includes(u.hostname);
  return {
    PGHOST: u.hostname,
    PGPORT: u.port || '5432',
    PGUSER: decodeURIComponent(u.username),
    PGPASSWORD: decodeURIComponent(u.password),
    PGDATABASE: decodeURIComponent(u.pathname.slice(1)),
    PGSSLMODE: u.searchParams.get('sslmode') ?? (local ? 'prefer' : 'require'),
    PGCONNECT_TIMEOUT: '30',
  };
}

/** Restored counts against the ones recorded before the dump. Rows move while a dump starts, so 2%, or 5 rows. */
export function countProblems(expected, restored) {
  const problems = [];
  for (const name of COUNTED) {
    const [want, got] = [expected[name], restored[name]];
    if (want == null || got == null) problems.push(`${name}: not counted`);
    else if (want > 0 && got === 0) problems.push(`${name}: restored empty`);
    else if (Math.abs(got - want) > Math.max(5, want * 0.02)) {
      problems.push(`${name}: off by ${((Math.abs(got - want) / Math.max(want, 1)) * 100).toFixed(1)}%`);
    }
  }
  return problems;
}

/**
 * pg_restore's failures, safe to print: the archive entry, plus the first
 * error line unless the entry carries data, whose errors can quote the value
 * that failed. DETAIL, CONTEXT and "Command was" lines are always dropped.
 */
export function restoreErrors(stderr) {
  const errors = [];
  let entry = 'unknown entry';
  for (const line of stderr.split('\n')) {
    const toc = line.match(/from TOC entry [\d; ]+(.*)$/);
    if (toc) entry = toc[1];
    const error = line.match(/^pg_restore: error: (.*)$/)?.[1];
    if (!error) continue;
    // COPY failures name their table here and print no TOC line.
    const copy = error.match(/^COPY failed for table "([^"]*)"/)?.[1];
    if (copy || /COPY/.test(error) || /^(TABLE DATA|SEQUENCE SET|BLOBS?)\b/.test(entry)) {
      errors.push(`${copy ? `TABLE DATA ${copy}` : entry}: data failed to load (message withheld, it can quote rows)`);
    } else errors.push(`${entry}: ${error}`);
  }
  return errors;
}

/** Newest finished backup. The manifest is uploaded last, so a run that died has none. */
export function newestBackup(keys) {
  return (
    keys
      .map((k) => k.match(/^(db\/\d{4}-\d\d-\d\dT\d\d-\d\d-\d\dZ)\/manifest\.json\.age$/)?.[1])
      .filter(Boolean)
      .sort()
      .pop() ?? null
  );
}
export const backupTime = (prefix) =>
  new Date(prefix.replace(/^db\//, '').replace(/T(\d\d)-(\d\d)-(\d\d)Z$/, 'T$1:$2:$3Z'));

const ident = (s) => `"${s.replaceAll('"', '""')}"`;
const literal = (s) => `'${s.replaceAll("'", "''")}'`;
const list = (names) => `ARRAY[${names.map(literal).join(',')}]::text[]`;
export const mb = (bytes) => `${(bytes / 1024 / 1024).toFixed(1)} MB`;

export function run(cmd, args, env = {}, { show = true } = {}) {
  const base = { PATH: process.env.PATH, HOME: process.env.HOME, LANG: 'C.UTF-8', LC_ALL: 'C.UTF-8' };
  const r = spawnSync(cmd, args, { encoding: 'utf8', maxBuffer: 256 * 1024 * 1024, env: { ...base, ...env } });
  if (r.error) fail(`${cmd} could not run: ${r.error.code}`);
  if (r.status !== 0 && show) fail(`${cmd} ${args[0]} exited ${r.status}: ${r.stderr.trim().split('\n').slice(0, 5).join(' | ')}`);
  return r;
}
const pg = (name) => (process.env.PG_BIN_DIR ? join(process.env.PG_BIN_DIR, name) : name);
const psql = (env, sql) =>
  run(pg('psql'), ['-XqAt', '-v', 'ON_ERROR_STOP=1', '-c', sql], env).stdout.trim();
export const psqlJson = (env, sql) => JSON.parse(psql(env, sql) || 'null');

/** The AWS CLI with only the backup bucket's credentials. */
export const aws = (...args) =>
  run('aws', [...args, '--endpoint-url', process.env.BACKUP_S3_ENDPOINT], {
    AWS_ACCESS_KEY_ID: process.env.BACKUP_S3_ACCESS_KEY_ID,
    AWS_SECRET_ACCESS_KEY: process.env.BACKUP_S3_SECRET_ACCESS_KEY,
    AWS_REGION: process.env.BACKUP_S3_REGION || 'auto',
    // R2 and B2 don't all accept the checksum header newer CLIs add on their own.
    AWS_REQUEST_CHECKSUM_CALCULATION: 'when_required',
    AWS_RESPONSE_CHECKSUM_VALIDATION: 'when_required',
    ...(process.env.AWS_CA_BUNDLE ? { AWS_CA_BUNDLE: process.env.AWS_CA_BUNDLE } : {}),
  }).stdout;
export const s3 = (...args) => aws('s3api', ...args, '--bucket', process.env.BACKUP_S3_BUCKET, '--output', 'json');

/** put-object is a single request, capped at 5 GB by S3; S3 itself rejects a larger one. */
export function upload(file, key) {
  s3('put-object', '--key', key, '--body', file);
  const stored = JSON.parse(s3('head-object', '--key', key)).ContentLength;
  if (stored !== statSync(file).size) fail(`${key} is ${stored} bytes in storage, expected ${statSync(file).size}`);
}

/** `label` is what the log may call the file. */
export function decrypt(tmp, from, to, label) {
  const identity = join(tmp, 'identity');
  writeFileSync(identity, `${process.env.BACKUP_AGE_IDENTITY.trim()}\n`, { mode: 0o600 });
  const r = run('age', ['--decrypt', '--identity', identity, '--output', to, from], {}, { show: false });
  if (r.status !== 0) fail(`${label} doesn't decrypt with BACKUP_AGE_IDENTITY.`);
}

async function sha256(file) {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(file)) hash.update(chunk);
  return hash.digest('hex');
}

/** Ordinary tables in these schemas that no extension owns. */
const tableRows = (schemas, kinds = "'r','p'") => `
  FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
  WHERE c.relkind IN (${kinds}) AND n.nspname = ANY(${list(schemas)})
    AND NOT EXISTS (SELECT 1 FROM pg_depend d WHERE d.classid = 'pg_class'::regclass AND d.objid = c.oid AND d.deptype = 'e')`;

function countRows(env) {
  const counts = {};
  for (const name of COUNTED) {
    if (psql(env, `SELECT to_regclass(${literal(name)}) IS NOT NULL`) !== 't') fail(`${name} doesn't exist in this database`);
    // row_security off: a role RLS applies to must error here, not count a subset.
    counts[name] = Number(psql(env, `SET row_security = off; SELECT count(*) FROM ${name}`));
  }
  return counts;
}

export function report(lines) {
  console.log(lines.join('\n'));
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${lines.map((l) => `- ${l}`).join('\n')}\n`);
}

async function backup(tmp) {
  const db = pgEnv(process.env.SUPABASE_DB_URL, 'SUPABASE_DB_URL');
  const recipient = process.env.BACKUP_AGE_RECIPIENT.trim();
  if (!/^age1[a-z0-9]+$/.test(recipient)) fail('BACKUP_AGE_RECIPIENT must be the PUBLIC age key, the one starting age1.');

  const schemas = psqlJson(db, `SELECT json_agg(nspname ORDER BY nspname) FROM pg_namespace WHERE nspname !~ ${literal(SKIPPED_SCHEMAS)}`);
  const unreadable = psqlJson(
    db,
    `SELECT coalesce(json_agg(json_build_array(n.nspname, c.relname)), '[]') ${tableRows(schemas, "'r','p','S'")}
       AND NOT has_table_privilege(c.oid, 'SELECT')`,
  );
  const blocking = unreadable.filter(([s, t]) => !PLATFORM_SCHEMAS.includes(s) || NEVER_SKIP.includes(`${s}.${t}`));
  if (blocking.length) fail(`The database role can't read ${blocking.map((n) => n.join('.')).join(', ')}, so the dump would be partial.`);

  const rowCounts = countRows(db);
  const empty = COUNTED.filter((n) => rowCounts[n] === 0 && !MAY_BE_EMPTY.has(n));
  if (empty.length) fail(`${empty.join(', ')} has no rows. Refusing to store an empty dump as the newest backup.`);

  const dump = join(tmp, 'database.dump');
  run(pg('pg_dump'), [
    '--format=custom',
    `--file=${dump}`,
    ...schemas.map((s) => `--schema=${ident(s)}`),
    ...unreadable.map(([s, t]) => `--exclude-table=${ident(s)}.${ident(t)}`),
  ], db);
  const toc = run(pg('pg_restore'), ['--list', dump]).stdout;
  const absent = COUNTED.filter((n) => !toc.includes(` TABLE DATA ${n.replace('.', ' ')} `));
  if (absent.length) fail(`The dump holds no data entry for ${absent.join(', ')}`);

  const takenAt = new Date().toISOString();
  const manifest = {
    version: 1,
    takenAt,
    serverVersion: psql(db, 'SHOW server_version'),
    schemas,
    skippedTables: unreadable.map((n) => n.join('.')),
    // Extensions and roles aren't in a --schema dump; the restore creates them first.
    extensions: psqlJson(
      db,
      `SELECT coalesce(json_agg(json_build_object('name', extname, 'schema', nspname) ORDER BY e.oid), '[]')
         FROM pg_extension e JOIN pg_namespace n ON n.oid = extnamespace WHERE extname <> 'plpgsql'`,
    ),
    roles: psqlJson(db, `SELECT json_agg(rolname) FROM pg_roles WHERE rolname !~ '^pg_'`),
    tableCount: Number(psql(db, `SELECT count(*) ${tableRows(schemas)}`)) -
      Number(psql(db, `SELECT count(*) ${tableRows(schemas)} AND NOT has_table_privilege(c.oid, 'SELECT')`)),
    rowCounts,
    dump: { bytes: statSync(dump).size, sha256: await sha256(dump) },
  };
  const manifestFile = join(tmp, 'manifest.json');
  writeFileSync(manifestFile, JSON.stringify(manifest));

  for (const file of [dump, manifestFile]) {
    run('age', ['--recipient', recipient, '--output', `${file}.age`, file]);
    rmSync(file);
  }
  const prefix = `db/${takenAt.replace(/\.\d+Z$/, 'Z').replaceAll(':', '-')}`;
  upload(`${dump}.age`, `${prefix}/database.dump.age`);
  upload(`${manifestFile}.age`, `${prefix}/manifest.json.age`);
  report([
    `Backup stored encrypted at ${prefix} (${mb(manifest.dump.bytes)}, ${manifest.tableCount} tables)`,
    `Schemas: ${schemas.join(', ')}`,
    `Platform tables this role can't read, so not in the dump: ${manifest.skippedTables.join(', ') || 'none'}`,
    'Storage bucket files are copied by the storage job, not by this one',
  ]);
}

/** Restores `dump` into the empty database `db`. The drill and a real recovery both run exactly this. */
function restore(db, dump, manifest, tmp) {
  const existing = Number(psql(db, `SELECT count(*) FROM pg_class c JOIN pg_namespace n ON n.oid = relnamespace
    WHERE relkind IN ('r','p') AND nspname !~ '^(pg_|information_schema)'`));
  if (existing) fail(`RESTORE_DB_URL already holds ${existing} tables. The restore only writes to an empty database.`);

  psql(db, manifest.roles.map((r) => `DO $$ BEGIN CREATE ROLE ${ident(r)} NOLOGIN; EXCEPTION WHEN duplicate_object THEN NULL; END $$;`).join('\n'));
  const made = new Set(['public']);
  const unavailable = [];
  for (const { name, schema } of manifest.extensions) {
    if (!/^pg_/.test(schema)) {
      psql(db, `CREATE SCHEMA IF NOT EXISTS ${ident(schema)}`);
      made.add(schema);
    }
    const r = run(pg('psql'), ['-Xq', '-v', 'ON_ERROR_STOP=1', '-c', `CREATE EXTENSION IF NOT EXISTS ${ident(name)} WITH SCHEMA ${ident(schema)} CASCADE`], db, { show: false });
    if (r.status !== 0) unavailable.push(name);
  }

  // The schemas made above are in the archive too, and creating one twice is an error.
  const toc = run(pg('pg_restore'), ['--list', dump]).stdout.split('\n');
  const listFile = join(tmp, 'restore.list');
  writeFileSync(listFile, toc.filter((l) => !made.has(l.match(/ SCHEMA - (\S+) /)?.[1])).join('\n'));
  const r = run(pg('pg_restore'), [`--dbname=${db.PGDATABASE}`, `--use-list=${listFile}`, dump], db, { show: false });
  const errors = restoreErrors(r.stderr);
  if (r.status !== 0 && !errors.length) errors.push(`pg_restore exited ${r.status}`);
  return { errors, unavailable };
}

async function drill(tmp) {
  const db = pgEnv(process.env.RESTORE_DB_URL, 'RESTORE_DB_URL');
  if (/supabase\.(co|com|net)$/.test(db.PGHOST)) fail('RESTORE_DB_URL points at Supabase. The restore only runs against a scratch database.');

  let prefix = process.env.BACKUP_KEY?.trim().replace(/\/$/, '');
  if (!prefix) {
    const listing = s3('list-objects-v2', '--prefix', 'db/', '--query', '{Contents: Contents[].{Key: Key}}').trim();
    prefix = newestBackup((JSON.parse(listing || '{}')?.Contents ?? []).map((o) => o.Key));
    if (!prefix) fail('No finished backup in the bucket.');
    const age = (Date.now() - backupTime(prefix)) / 3_600_000;
    if (age > MAX_BACKUP_AGE_HOURS) fail(`The newest backup is ${prefix}, ${Math.round(age)} hours old (limit ${MAX_BACKUP_AGE_HOURS}).`);
  }

  const fetchFile = (name) => {
    const out = join(tmp, name);
    s3('get-object', '--key', `${prefix}/${name}.age`, `${out}.age`);
    decrypt(tmp, `${out}.age`, out, `${prefix}/${name}.age`);
    return out;
  };
  const manifest = JSON.parse(readFileSync(fetchFile('manifest.json'), 'utf8'));
  const dump = fetchFile('database.dump');
  if ((await sha256(dump)) !== manifest.dump.sha256) fail(`${prefix}: the dump doesn't match the checksum in its manifest.`);

  const started = Date.now();
  const { errors, unavailable } = restore(db, dump, manifest, tmp);
  if (unavailable.length) console.log(`Extensions this server doesn't have: ${unavailable.join(', ')}`);
  if (errors.length) {
    fail(`${errors.length} object(s) in ${prefix} failed to restore:\n  ${errors.slice(0, 40).join('\n  ')}`);
  }
  const tables = Number(psql(db, `SELECT count(*) ${tableRows(manifest.schemas)}`));
  const restored = countRows(db);
  const problems = countProblems(manifest.rowCounts, restored);
  if (tables !== manifest.tableCount) problems.unshift(`${tables} tables restored, ${manifest.tableCount} expected`);
  if (problems.length) fail(`${prefix} restored, but doesn't match what was dumped:\n  ${problems.join('\n  ')}`);

  report([
    `Restore drill passed on ${new Date().toISOString().slice(0, 10)}: ${prefix} restored in ${Math.round((Date.now() - started) / 1000)}s`,
    `${tables} tables; ${COUNTED.map((n) => (PUBLIC_COUNTS.has(n) ? `${n} ${restored[n]} rows` : `${n} within tolerance`)).join(', ')}`,
  ]);
}

async function main(mode) {
  if (!REQUIRED_ENV[mode]) fail('Usage: node scripts/db-backup.mjs <backup|drill>');
  const missing = missingEnv(mode, process.env);
  if (missing.length) fail(`Not set: ${missing.join(', ')}. Nothing was ${mode === 'backup' ? 'backed up' : 'restored'}. See docs/PRODUCTION_RUNBOOK.md 4.2.`);
  const tmp = mkdtempSync(join(tmpdir(), 'dmi-backup-'));
  try {
    await (mode === 'backup' ? backup(tmp) : drill(tmp));
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}

/** Runs a mode and turns any failure into one safe line and exit code 1. */
export function cli(meta, start) {
  if (!process.argv[1] || meta.url !== pathToFileURL(process.argv[1]).href) return;
  start(process.argv[2]).catch((err) => {
    // An unexpected error may carry a value (JSON.parse quotes its input), so only its type is shown.
    const message = err instanceof BackupError ? err.message : `unexpected ${err?.name ?? 'error'} at ${err?.stack?.match(/[\w-]+\.mjs:\d+/)?.[0] ?? '?'}`;
    console.error(process.env.GITHUB_ACTIONS ? `::error::${message.replaceAll('\n', '%0A')}` : message);
    process.exit(1);
  });
}
cli(import.meta, main);
