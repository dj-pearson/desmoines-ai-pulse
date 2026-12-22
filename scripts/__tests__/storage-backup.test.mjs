/**
 * The off-platform copy of the storage buckets (WEB-OPS-031).
 *
 *   node scripts/__tests__/storage-backup.test.mjs
 *
 * Runs the real CLI against a local stand-in for the Storage API and stub psql,
 * age and aws commands that keep the backup bucket in a folder.
 */
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { delimiter, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { REFRESH_DAYS, REQUIRED_ENV, authHeaders, batches, storedName } from '../storage-backup.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const CLI = join(ROOT, 'scripts', 'storage-backup.mjs');
const USER = '7c9e6679-7425-40de-944b-e07fc1f90ae7';
const md5 = (s) => createHash('md5').update(s).digest('hex');
const object = (bucket, key, body) => ({ bucket, key, body, size: body.length, etag: `"${md5(body)}"` });
const FILES = [
  object('media', 'events/a b#1.jpg', 'public picture'),
  object('user-uploads', `${USER}/resume.pdf`, 'private file'),
  object('user-uploads', `${USER}/two.pdf`, 'another private file'),
];

let failures = 0;
const cases = [];
const test = (name, fn) => cases.push([name, fn]);

/** A Storage API that only answers its service key, and a backup bucket in a folder. */
async function world(files = FILES) {
  const dir = mkdtempSync(join(tmpdir(), 'storage-backup-test-'));
  const w = { dir, files: [...files], gone: new Set(), corrupt: new Set(), downloads: [] };
  const bucketIds = () => [...new Set(w.files.map((f) => f.bucket))];
  const server = createServer((req, res) => {
    const service = req.headers.apikey === 'service-secret';
    const reply = (status, body) => res.writeHead(status).end(typeof body === 'string' ? body : JSON.stringify(body));
    if (req.url === '/storage/v1/bucket') return reply(200, service ? bucketIds().map((id) => ({ id })) : []);
    const path = req.url.replace('/storage/v1/object/authenticated/', '').split('/').map(decodeURIComponent).join('/');
    const file = w.files.find((f) => `${f.bucket}/${f.key}` === path);
    if (!service || !file || w.gone.has(file.key)) return reply(400, { statusCode: '404', error: 'not_found', message: `Object ${path} not found` });
    w.downloads.push(path);
    return reply(200, w.corrupt.has(file.key) ? file.body.toUpperCase() : file.body);
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));

  const stub = (name, body) => {
    writeFileSync(join(dir, name), `#!/usr/bin/env bash\n${body}\n`);
    chmodSync(join(dir, name), 0o755);
  };
  mkdirSync(join(dir, 'bucket/storage/objects'), { recursive: true });
  mkdirSync(join(dir, 'bucket/storage/manifests'), { recursive: true });
  stub('psql', `cat "${dir}/source.json"`);
  // --recipient R --output OUT IN, or --decrypt --identity I --output OUT IN
  stub('age', 'if [ "$1" = --decrypt ]; then head -c1 "$6" | grep -q "~" || exit 1; tail -c +2 "$6" | tr A-Za-z N-ZA-Mn-za-m > "$5"; else { printf "~"; tr A-Za-z N-ZA-Mn-za-m < "$5"; } > "$4"; fi');
  writeFileSync(join(dir, 'aws'), `#!${process.execPath}
    const fs = require('node:fs'), path = require('node:path');
    const a = process.argv.slice(2), at = (n) => a[a.indexOf(n) + 1], B = ${JSON.stringify(join(dir, 'bucket'))};
    const local = (p) => p.startsWith('s3://') ? path.join(B, p.replace(/^s3:\\/\\/[^/]+\\//, '')) : p;
    if (a[0] === 's3') {
      const names = a.includes('--include') ? a.filter((_, i) => a[i - 1] === '--include') : fs.readdirSync(local(a[2]));
      fs.mkdirSync(local(a[3]), { recursive: true });
      for (const n of names) fs.copyFileSync(path.join(local(a[2]), n), path.join(local(a[3]), n));
    } else if (a[1] === 'put-object') fs.copyFileSync(at('--body'), path.join(B, at('--key')));
    else if (a[1] === 'get-object') fs.copyFileSync(path.join(B, at('--key')), a[a.indexOf('--key') + 2]);
    else if (a[1] === 'head-object') console.log(JSON.stringify({ ContentLength: fs.statSync(path.join(B, at('--key'))).size }));
    else {
      const p = at('--prefix');
      const rows = fs.readdirSync(path.join(B, p)).map((n) => { const s = fs.statSync(path.join(B, p, n)); return { Key: p + n, Size: s.size, At: s.mtime.toISOString() }; });
      console.log(JSON.stringify({ Contents: rows.length ? rows : null }));
    }`);
  chmodSync(join(dir, 'aws'), 0o755);

  w.stored = () => readdirSync(join(dir, 'bucket/storage/objects'));
  w.manifests = () => readdirSync(join(dir, 'bucket/storage/manifests'));
  w.age = (name, days) => {
    const then = new Date(Date.now() - days * 86_400_000);
    utimesSync(join(dir, 'bucket/storage/objects', name), then, then);
  };
  w.run = (mode, env = {}) => {
    w.downloads = [];
    writeFileSync(join(dir, 'source.json'), JSON.stringify({ buckets: bucketIds().map((id) => ({ id })), objects: w.files.map(({ body: _, ...o }) => o) }));
    const child = spawn(process.execPath, [CLI, mode], {
      env: {
        PATH: `${dir}${delimiter}${process.env.PATH}`, TMPDIR: dir,
        SUPABASE_DB_URL: 'postgresql://postgres:hunter2@pooler.example:5432/postgres',
        SUPABASE_URL: `http://127.0.0.1:${server.address().port}`, SUPABASE_SERVICE_ROLE_KEY: 'service-secret',
        BACKUP_S3_ENDPOINT: 'https://s3.example', BACKUP_S3_BUCKET: 'b', BACKUP_S3_ACCESS_KEY_ID: 'id', BACKUP_S3_SECRET_ACCESS_KEY: 'storage-secret',
        BACKUP_AGE_RECIPIENT: 'age1qqqq', BACKUP_AGE_IDENTITY: 'AGE-SECRET-KEY-X', RESTORE_DIR: join(dir, 'restored'), ...env,
      },
    });
    let log = '';
    child.stdout.on('data', (d) => (log += d));
    child.stderr.on('data', (d) => (log += d));
    return new Promise((r) => child.on('close', (code) => r({ code, log })));
  };
  w.close = () => {
    server.close();
    rmSync(dir, { recursive: true, force: true });
  };
  return w;
}
const FIRST = { FIRST_COPY_OK: 'true' };

test('a first copy waits for approval, says how big it is and downloads nothing', async (w) => {
  const r = await w.run('backup');
  assert.equal(r.code, 1);
  assert.match(r.log, /first copy hasn't been made.*3 files/);
  assert.deepEqual([w.downloads, w.stored(), w.manifests()], [[], [], []]);
  const m = await w.run('measure', { SUPABASE_SERVICE_ROLE_KEY: '' });
  assert.equal(m.code, 0, m.log);
  assert.match(m.log, /user-uploads: 2 files/);
  assert.deepEqual(w.downloads, []);
});

test('public and private files are stored encrypted, and come back byte for byte', async (w) => {
  const r = await w.run('backup', FIRST);
  assert.equal(r.code, 0, r.log);
  assert.equal(w.stored().length, 3);
  for (const n of w.stored()) assert.ok(!readFileSync(join(w.dir, 'bucket/storage/objects', n), 'utf8').includes('private file'));
  const d = await w.run('drill');
  assert.equal(d.code, 0, d.log);
  assert.match(d.log, /Storage drill passed.*3 files.*3 opened/);
  const back = await w.run('restore');
  assert.equal(back.code, 0, back.log);
  for (const f of FILES) assert.equal(readFileSync(join(w.dir, 'restored', f.bucket, f.key), 'utf8'), f.body);
  assert.match((await w.run('restore')).log, /not empty/);
});

test('no log line, stored name or leftover file carries an object key or a secret', async (w) => {
  w.corrupt.add(`${USER}/two.pdf`);
  w.gone.add(`${USER}/resume.pdf`);
  const logs = [];
  for (const mode of ['measure', 'backup', 'drill', 'restore']) logs.push((await w.run(mode, FIRST)).log);
  assert.match(logs[1], /user-uploads: content differs from its record \(1 files\)/);
  const visible = [...logs, ...w.stored(), ...w.manifests()].join('\n');
  for (const s of [USER, 'resume', 'two.pdf', 'a b#1', 'hunter2', 'service-secret', 'storage-secret']) assert.ok(!visible.includes(s), `visible: ${s}`);
  assert.ok(!readFileSync(join(w.dir, 'bucket/storage/manifests', w.manifests()[0]), 'utf8').includes(USER));
  assert.deepEqual(readdirSync(w.dir).filter((f) => f.startsWith('dmi-storage-')), []);
});

test('a later run fetches only new, changed, short or expiring files', async (w) => {
  await w.run('backup', FIRST);
  assert.equal((await w.run('backup')).code, 0);
  assert.deepEqual(w.downloads, []);
  w.files[0] = object('media', FILES[0].key, 'a new picture');
  w.files.push(object('media', 'new.jpg', 'new'));
  assert.equal((await w.run('backup')).code, 0);
  assert.deepEqual(w.downloads.sort(), ['media/events/a b#1.jpg', 'media/new.jpg']);
  w.age(storedName(FILES[1]), REFRESH_DAYS + 1);
  w.age(storedName(FILES[2]), REFRESH_DAYS - 1);
  assert.equal((await w.run('backup')).code, 0);
  assert.deepEqual(w.downloads, [`user-uploads/${FILES[1].key}`]);
  writeFileSync(join(w.dir, 'bucket/storage/objects', storedName(FILES[2])), '~');
  assert.equal((await w.run('backup')).code, 0);
  assert.deepEqual(w.downloads, [`user-uploads/${FILES[2].key}`]);
});

test('a key that cannot see every bucket is refused, not reported as missing files', async (w) => {
  const r = await w.run('backup', { ...FIRST, SUPABASE_SERVICE_ROLE_KEY: 'anon' });
  assert.equal(r.code, 1);
  assert.match(r.log, /can't see media, user-uploads/);
  assert.deepEqual(w.manifests(), []);
});

test('a record with no file is reported; a file that will not download fails the run but keeps the rest', async (w) => {
  w.gone.add(FILES[1].key);
  const r = await w.run('backup', FIRST);
  assert.equal(r.code, 0, r.log);
  assert.match(r.log, /no file behind them in Supabase: 1/);
  w.gone.clear();
  w.corrupt.add(FILES[1].key);
  const bad = await w.run('backup');
  assert.equal(bad.code, 1);
  assert.match(bad.log, /incomplete/);
  assert.ok(w.manifests().length > 0 && w.stored().length === 2);
});

test('the drill fails on a lost or damaged copy, and says Unavailable before there is one', async (w) => {
  const none = await w.run('drill');
  assert.equal(none.code, 0);
  assert.match(none.log, /Unavailable - no copy has been made yet/);
  await w.run('backup', FIRST);
  const path = join(w.dir, 'bucket/storage/objects', storedName(FILES[0]));
  const good = readFileSync(path);
  writeFileSync(path, '~nything else, long enough');
  assert.match((await w.run('drill')).log, /1 of 3 files don't match/);
  rmSync(path);
  const lost = await w.run('drill');
  assert.equal(lost.code, 1);
  assert.match(lost.log, /1 of 3 files .* absent/);
  writeFileSync(path, good);
  assert.equal((await w.run('drill')).code, 0);
  const old = '2020-01-01T00-00-00Z.json.age';
  for (const m of w.manifests()) writeFileSync(join(w.dir, 'bucket/storage/manifests', old), readFileSync(join(w.dir, 'bucket/storage/manifests', m)));
  assert.match((await w.run('drill', { STORAGE_BACKUP: old.replace('.json.age', '') })).log, /hours old/);
  assert.equal((await w.run('restore', { STORAGE_BACKUP: old.replace('.json.age', '') })).code, 0);
  assert.ok(existsSync(join(w.dir, 'restored/media')));
});

test('an empty listing or a missing secret stores nothing and is named', async (w) => {
  for (const name of REQUIRED_ENV.backup) assert.match((await w.run('backup', { ...FIRST, [name]: '' })).log, new RegExp(`Not set: ${name}\\.`));
  w.files = [];
  assert.match((await w.run('backup', FIRST)).log, /has no rows/);
  assert.deepEqual(w.manifests(), []);
});

test('batches stay under the size and count limits; a secret key is never sent as a bearer token', () => {
  const sizes = batches([...Array(450).fill({ size: 1 }), { size: 2 ** 30 }, { size: 5 }]).map((b) => b.length);
  assert.deepEqual(sizes, [200, 200, 50, 1, 1]);
  assert.deepEqual(batches([]), []);
  assert.deepEqual(authHeaders('sb_secret_x'), { apikey: 'sb_secret_x' });
  assert.equal(authHeaders('eyJ.a.b').Authorization, 'Bearer eyJ.a.b');
});

test('the workflows pass every variable, and only a person can approve the first copy', () => {
  const step = (file, name) => readFileSync(join(ROOT, '.github/workflows', file), 'utf8').split(/^ {6}- /m).find((s) => s.startsWith(`name: ${name}`));
  const copy = step('database-backup.yml', 'Copy or measure');
  for (const name of REQUIRED_ENV.backup) assert.match(copy, new RegExp(`^ +${name}: \\S`, 'm'), name);
  assert.match(copy, /FIRST_COPY_OK: \$\{\{ github\.event_name == 'workflow_dispatch' && inputs\.storage == 'copy' \}\}/);
  assert.ok(!copy.includes('BACKUP_AGE_IDENTITY'));
  const drill = step('database-restore-drill.yml', 'Open a sample');
  for (const name of REQUIRED_ENV.drill) assert.match(drill, new RegExp(`^ +${name}: \\S`, 'm'), name);
  assert.ok(!drill.includes('SUPABASE_'));
});

for (const [name, fn] of cases) {
  const w = await world();
  try {
    await fn(w);
    console.log(`  ok    ${name}`);
  } catch (err) {
    failures++;
    console.error(`  FAIL  ${name}\n        ${err.message}`);
  } finally {
    w.close();
  }
}
if (failures) {
  console.error(`\n${failures} failing`);
  process.exit(1);
}
console.log('\nAll passing');
