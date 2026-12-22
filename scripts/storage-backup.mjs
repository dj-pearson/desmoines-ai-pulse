#!/usr/bin/env node
/**
 * Off-platform copy of the Supabase storage buckets (WEB-OPS-031).
 *
 *   node scripts/storage-backup.mjs measure   # count and size, downloads nothing
 *   node scripts/storage-backup.mjs backup    # copy files the bucket lacks
 *   node scripts/storage-backup.mjs drill     # decrypt a sample of the newest copy
 *   node scripts/storage-backup.mjs restore   # write every file under RESTORE_DIR
 *
 * restore takes the newest copy, or STORAGE_BACKUP=2026-12-21T08-23-00Z. After a
 * deletion use one from before it: a later copy no longer lists the files.
 *
 * Every bucket is copied, private ones included. The list comes from
 * storage.objects over SUPABASE_DB_URL; the files come from the Storage API with
 * a service key. The first copy needs FIRST_COPY_OK=true, because it downloads
 * everything and Supabase bills egress: run `measure` first.
 *
 * THE REPO AND ITS LOGS ARE PUBLIC, and an object key can hold a user id. Keys
 * live only in the encrypted manifest. In the backup bucket a file is named by a
 * hash, and the log says bucket names, counts and sizes.
 *
 * The backup job can't decrypt anything, so it finds what is already stored by
 * that name. A copy older than REFRESH_DAYS is made again, so the bucket's
 * lifecycle rule (storage/, 75 days) removes a deleted file and never one that
 * a manifest still inside the 35-day window needs.
 */
import { createHash } from 'node:crypto';
import { copyFileSync, createReadStream, createWriteStream, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve, sep } from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { MAX_BACKUP_AGE_HOURS, S3, aws, backupTime, cli, decrypt, fail, mb, pgEnv, psqlJson, report, run, s3, upload } from './db-backup.mjs';

export const REQUIRED_ENV = {
  measure: ['SUPABASE_DB_URL', ...S3],
  backup: ['SUPABASE_DB_URL', 'SUPABASE_URL', 'SUPABASE_SERVICE_ROLE_KEY', ...S3, 'BACKUP_AGE_RECIPIENT'],
  drill: [...S3, 'BACKUP_AGE_IDENTITY'],
  restore: [...S3, 'BACKUP_AGE_IDENTITY', 'RESTORE_DIR'],
};

const OBJECTS = 'storage/objects/';
const MANIFESTS = 'storage/manifests/';
export const REFRESH_DAYS = 35;
const BATCH_FILES = 200;
const BATCH_BYTES = 1024 ** 3;
const DOWNLOADS_AT_ONCE = 8;
const DRILL_FILES_PER_BUCKET = 3;

/** Changes when the file does, says nothing about it, and is the same on every run. */
export const storedName = (o) =>
  `${createHash('sha256').update(JSON.stringify([o.bucket, o.key, o.etag, o.size])).digest('hex')}.age`;

export const objectUrl = (base, o) =>
  `${base.replace(/\/+$/, '')}/storage/v1/object/authenticated/${[o.bucket, ...o.key.split('/')].map(encodeURIComponent).join('/')}`;

/** A legacy service_role key is a JWT and goes in both headers; an sb_secret_ key is not one (see _shared/supabaseKeys.ts). */
export const authHeaders = (key) =>
  key.startsWith('sb_') ? { apikey: key } : { apikey: key, Authorization: `Bearer ${key}` };

/** Encrypted files are always larger than the original, so a smaller one is a broken upload. */
const isWhole = (o, stored) => stored != null && stored.size > (o.size ?? 0);

export function pending(objects, stored, now = Date.now()) {
  const refreshBefore = now - REFRESH_DAYS * 86_400_000;
  return objects.filter((o) => !isWhole(o, stored.get(o.name)) || stored.get(o.name).at < refreshBefore);
}

export function batches(objects) {
  const out = [];
  let bytes = Infinity;
  for (const o of objects) {
    if (bytes + (o.size ?? 0) > BATCH_BYTES || out.at(-1).length >= BATCH_FILES) {
      out.push([]);
      bytes = 0;
    }
    out.at(-1).push(o);
    bytes += o.size ?? 0;
  }
  return out;
}

const total = (objects) => objects.reduce((sum, o) => sum + (o.size ?? 0), 0);
const amount = (objects) => `${objects.length} files, ${mb(total(objects))}`;

function perBucket(objects) {
  const groups = Map.groupBy(objects, (o) => o.bucket);
  return [...groups].map(([bucket, files]) => `${bucket}: ${amount(files)}`);
}

function listStored(prefix) {
  const json = s3('list-objects-v2', '--prefix', prefix, '--query', '{Contents: Contents[].{Key: Key, Size: Size, At: LastModified}}').trim();
  const rows = JSON.parse(json || '{}')?.Contents ?? [];
  return new Map(rows.map((r) => [r.Key.slice(prefix.length), { size: r.Size, at: Date.parse(r.At) }]));
}

function readSource() {
  const db = pgEnv(process.env.SUPABASE_DB_URL, 'SUPABASE_DB_URL');
  // row_security off: a role RLS applies to must error here, not list a subset.
  const source = psqlJson(
    db,
    `SET row_security = off; SELECT json_build_object(
       'buckets', (SELECT coalesce(json_agg(to_jsonb(b) ORDER BY b.id), '[]') FROM storage.buckets b),
       'objects', (SELECT coalesce(json_agg(json_build_object(
           'bucket', o.bucket_id, 'key', o.name, 'size', (o.metadata->>'size')::bigint,
           'etag', coalesce(o.metadata->>'eTag', o.updated_at::text),
           'type', o.metadata->>'mimetype', 'cache', o.metadata->>'cacheControl') ORDER BY o.bucket_id, o.name), '[]')
         FROM storage.objects o))`,
  );
  if (!source.objects.length) fail('storage.objects has no rows. Refusing to store an empty copy as the newest backup.');
  for (const o of source.objects) o.name = storedName(o);
  return source;
}

function measure() {
  const { objects } = readSource();
  const todo = pending(objects, listStored(OBJECTS));
  report([
    `Storage buckets hold ${amount(objects)}`,
    ...perBucket(objects),
    `The next copy would download ${amount(todo)} from Supabase`,
    ...(objects.some((o) => o.size == null) ? [`${objects.filter((o) => o.size == null).length} files have no recorded size, so the totals are a floor`] : []),
  ]);
}

/** Size, and content when the etag is a plain MD5 (a multipart upload's isn't). */
async function matches(file, o) {
  if (o.size != null && statSync(file).size !== o.size) return false;
  const md5 = o.etag.match(/^"?([0-9a-f]{32})"?$/)?.[1];
  if (!md5) return true;
  const hash = createHash('md5');
  for await (const chunk of createReadStream(file)) hash.update(chunk);
  return hash.digest('hex') === md5;
}

/** 'ok', 'missing' (a record with no file behind it) or a reason that is safe to print. */
async function download(o, file) {
  let reason;
  for (let attempt = 1; attempt <= 3; attempt++) {
    if (attempt > 1) await new Promise((r) => setTimeout(r, attempt * 1000));
    try {
      const res = await fetch(objectUrl(process.env.SUPABASE_URL, o), {
        headers: authHeaders(process.env.SUPABASE_SERVICE_ROLE_KEY.trim()),
        signal: AbortSignal.timeout(300_000),
      });
      if (res.ok) {
        await pipeline(res.body ? Readable.fromWeb(res.body) : Readable.from([]), createWriteStream(file));
        if (await matches(file, o)) return 'ok';
        reason = 'content differs from its record';
        continue;
      }
      // Storage answers a missing object with HTTP 400 and the real status in the body.
      const body = await res.json().catch(() => null);
      if (res.status === 404 || String(body?.statusCode) === '404') return 'missing';
      reason = `HTTP ${res.status}`;
    } catch (err) {
      reason = err?.name ?? 'error';
    }
  }
  return reason;
}

/** A key without service rights sees no buckets, and would report every private file as missing. */
async function checkKey(buckets) {
  const url = process.env.SUPABASE_URL.trim();
  if (!/^(https:\/\/|http:\/\/(localhost|127\.0\.0\.1)[:/])/.test(url)) fail('SUPABASE_URL must be an https URL.');
  const res = await fetch(`${url.replace(/\/+$/, '')}/storage/v1/bucket`, {
    headers: authHeaders(process.env.SUPABASE_SERVICE_ROLE_KEY.trim()),
    signal: AbortSignal.timeout(60_000),
  }).catch(() => null);
  if (!res?.ok) fail(`The Storage API refused the bucket list (${res ? `HTTP ${res.status}` : 'no answer'}). Check SUPABASE_SERVICE_ROLE_KEY.`);
  const seen = new Set((await res.json()).map((b) => b.id));
  const hidden = buckets.filter((b) => !seen.has(b.id)).map((b) => b.id);
  if (hidden.length) fail(`SUPABASE_SERVICE_ROLE_KEY can't see ${hidden.join(', ')}, so the copy would be partial. It needs a secret key, not a publishable one.`);
}

async function backup(tmp) {
  const recipient = process.env.BACKUP_AGE_RECIPIENT.trim();
  if (!/^age1[a-z0-9]+$/.test(recipient)) fail('BACKUP_AGE_RECIPIENT must be the PUBLIC age key, the one starting age1.');
  const { buckets, objects } = readSource();
  await checkKey(buckets);
  const todo = pending(objects, listStored(OBJECTS));
  if (process.env.FIRST_COPY_OK !== 'true' && listStored(MANIFESTS).size === 0) {
    fail(`The first copy hasn't been made. It would download ${amount(todo)} from Supabase, which counts as egress. ` +
      'To approve it, start Database Backup by hand with storage set to copy.');
  }

  const results = new Map();
  const uploaded = new Map();
  const dir = join(tmp, 'out');
  for (const batch of batches(todo)) {
    mkdirSync(dir);
    for (let i = 0; i < batch.length; i += DOWNLOADS_AT_ONCE) {
      await Promise.all(batch.slice(i, i + DOWNLOADS_AT_ONCE).map(async (o) => {
        const plain = join(tmp, o.name);
        const result = await download(o, plain);
        results.set(o.name, result);
        if (result === 'ok') {
          run('age', ['--recipient', recipient, '--output', join(dir, o.name), plain]);
          uploaded.set(o.name, statSync(join(dir, o.name)).size);
        }
        rmSync(plain, { force: true });
      }));
    }
    aws('s3', 'cp', dir, `s3://${process.env.BACKUP_S3_BUCKET}/${OBJECTS}`, '--recursive', '--only-show-errors');
    rmSync(dir, { recursive: true });
  }

  const stored = listStored(OBJECTS);
  const kept = objects.filter((o) => isWhole(o, stored.get(o.name)) && (!uploaded.has(o.name) || stored.get(o.name).size === uploaded.get(o.name)));
  const keptNames = new Set(kept.map((o) => o.name));
  const missing = objects.filter((o) => !keptNames.has(o.name) && results.get(o.name) === 'missing');
  // A refresh that failed still has its old copy, but that copy will expire.
  const failed = objects.filter((o) => results.has(o.name) && !['ok', 'missing'].includes(results.get(o.name)));
  const lost = objects.length - kept.length - missing.length - failed.filter((o) => !keptNames.has(o.name)).length;
  if (!kept.length) fail(`Nothing could be copied: ${objects.length} files listed, none stored.`);

  // Written even when some files failed: the ones that did arrive are findable only through it.
  const takenAt = new Date().toISOString();
  const file = join(tmp, 'manifest.json');
  writeFileSync(file, JSON.stringify({ version: 1, takenAt, buckets, objects: kept, notStored: objects.filter((o) => !keptNames.has(o.name)) }));
  run('age', ['--recipient', recipient, '--output', `${file}.age`, file]);
  rmSync(file);
  upload(`${file}.age`, `${MANIFESTS}${takenAt.replace(/\.\d+Z$/, 'Z').replaceAll(':', '-')}.json.age`);

  report([
    `Storage copy holds ${amount(kept)}; ${uploaded.size} copied in this run`,
    ...perBucket(kept),
    `Records with no file behind them in Supabase: ${missing.length}`,
  ]);
  const reasons = Map.groupBy(failed, (o) => `${o.bucket}: ${results.get(o.name)}`);
  const problems = [...reasons].map(([reason, files]) => `${reason} (${files.length} files)`);
  if (lost) problems.push(`${lost} files uploaded but absent or short in the backup bucket`);
  if (missing.length > Math.max(5, objects.length * 0.02)) problems.push(`${missing.length} of ${objects.length} files are missing from Supabase`);
  if (problems.length) fail(`The storage copy is incomplete:\n  ${problems.join('\n  ')}`);
}

/** Decrypts `objects` into `out`/<bucket>/<key> and checks each one. The drill and a real recovery both run exactly this. */
async function fetchFiles(objects, out, tmp) {
  let bad = 0;
  const dir = join(tmp, 'in');
  for (const batch of batches(objects)) {
    aws('s3', 'cp', `s3://${process.env.BACKUP_S3_BUCKET}/${OBJECTS}`, dir, '--recursive', '--only-show-errors', '--exclude', '*',
      ...batch.flatMap((o) => ['--include', o.name]));
    for (const o of batch) {
      const target = resolve(out, o.bucket, o.key);
      if (!target.startsWith(resolve(out) + sep)) fail('The manifest names a file outside the restore folder.');
      const plain = join(tmp, 'plain');
      decrypt(tmp, join(dir, o.name), plain, `${OBJECTS}${o.name}`);
      if (!(await matches(plain, o))) bad++;
      mkdirSync(dirname(target), { recursive: true });
      copyFileSync(plain, target); // RESTORE_DIR may be another disk, where a rename fails
      rmSync(plain);
    }
    rmSync(dir, { recursive: true });
  }
  if (bad) fail(`${bad} of ${objects.length} files don't match their record after decryption.`);
}

function readManifest(tmp) {
  const manifests = [...listStored(MANIFESTS).keys()].sort();
  const wanted = process.env.STORAGE_BACKUP?.trim();
  if (wanted && !manifests.includes(`${wanted}.json.age`)) fail(`STORAGE_BACKUP isn't in the bucket. The oldest is ${manifests[0]}, the newest ${manifests.at(-1)}.`);
  const newest = wanted ? `${wanted}.json.age` : manifests.at(-1);
  if (!newest) return null;
  const at = newest.replace(/\.json\.age$/, '');
  const file = join(tmp, 'manifest.json');
  s3('get-object', '--key', MANIFESTS + newest, `${file}.age`);
  decrypt(tmp, `${file}.age`, file, MANIFESTS + newest);
  const manifest = JSON.parse(readFileSync(file, 'utf8'));
  const stored = listStored(OBJECTS);
  const gone = manifest.objects.filter((o) => !isWhole(o, stored.get(o.name)));
  return { at, ageHours: (Date.now() - backupTime(at)) / 3_600_000, gone, ...manifest };
}

async function drill(tmp) {
  const copy = readManifest(tmp);
  if (!copy) {
    // The daily job is already red about this, and a red drill would say the database doesn't restore.
    report(['Storage files: Unavailable - no copy has been made yet']);
    return;
  }
  if (copy.ageHours > MAX_BACKUP_AGE_HOURS) fail(`The newest storage copy is ${copy.at}, ${Math.round(copy.ageHours)} hours old (limit ${MAX_BACKUP_AGE_HOURS}).`);
  if (copy.gone.length) fail(`${copy.gone.length} of ${copy.objects.length} files in ${copy.at} are absent or short in the backup bucket.`);
  const sample = [...Map.groupBy(copy.objects, (o) => o.bucket).values()].flatMap((files) =>
    files.map((o) => [Math.random(), o]).sort((a, b) => a[0] - b[0]).slice(0, DRILL_FILES_PER_BUCKET).map(([, o]) => o),
  );
  await fetchFiles(sample, join(tmp, 'out'), tmp);
  report([`Storage drill passed on ${new Date().toISOString().slice(0, 10)}: ${copy.at} lists ${amount(copy.objects)}, all present; ${sample.length} opened and matched`]);
}

async function restore(tmp) {
  const out = resolve(process.env.RESTORE_DIR);
  if (existsSync(out) && readdirSync(out).length) fail('RESTORE_DIR is not empty. The restore only writes to an empty folder.');
  const copy = readManifest(tmp) ?? fail('No storage copy in the bucket.');
  const gone = new Set(copy.gone);
  const files = copy.objects.filter((o) => !gone.has(o));
  await fetchFiles(files, out, tmp);
  report([`Restored ${amount(files)} from ${copy.at}`, ...perBucket(files)]);
  if (gone.size) fail(`${gone.size} files in the manifest are no longer in the backup bucket and were not restored.`);
}

const MODES = { measure, backup, drill, restore };
async function main(mode) {
  if (!Object.hasOwn(MODES, mode ?? '')) fail('Usage: node scripts/storage-backup.mjs <measure|backup|drill|restore>');
  const missing = REQUIRED_ENV[mode].filter((name) => !process.env[name]?.trim());
  if (missing.length) fail(`Not set: ${missing.join(', ')}. Nothing was copied. See docs/PRODUCTION_RUNBOOK.md 4.2.`);
  const tmp = mkdtempSync(join(tmpdir(), 'dmi-storage-'));
  try {
    await MODES[mode](tmp);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}

cli(import.meta, main);
