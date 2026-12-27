/**
 * The uptime check notices a JavaScript file that is really the homepage.
 *
 *   node scripts/__tests__/live-site-assets.test.mjs
 *
 * In December 2026 a missing chunk was answered with index.html at 200 and
 * cached for a year, for some requests only: those with an Origin header.
 */
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { assetTags, checkAssets, chunkNames } from '../check-live-site.mjs';
import { staticHtmlPassthroughs } from '../prerender-output.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const SITE = 'https://site.invalid';
const HTML = '<!DOCTYPE html><html></html>';

let failures = 0;
async function test(name, fn) {
  try {
    await fn();
    console.log(`  ok    ${name}`);
  } catch (err) {
    failures++;
    console.error(`  FAIL  ${name}\n        ${err.message}`);
  }
}

const HOME =
  '<script type="module" crossorigin src="/assets/index-AAAAAAAA.js"></script>' +
  '<link rel="modulepreload" crossorigin href="/assets/vendor-react-BBBBBBBB.js">' +
  '<link rel="stylesheet" href="/assets/index-CCCCCCCC.css"><link rel="icon" href="/favicon.ico">';
const ENTRY =
  'const __vite__mapDeps=(i,m=__vite__mapDeps,d=(m.f||(m.f=["assets/SEOHead-DDDDDDDD.js","assets/Map-EEEEEEEE.css"])))=>i;' +
  'import"./vendor-react-BBBBBBBB.js";import("./Events_-F-_FFFFF.js")';
const FILES = {
  '/assets/index-AAAAAAAA.js': ENTRY,
  '/assets/vendor-react-BBBBBBBB.js': 'export{}',
  '/assets/index-CCCCCCCC.css': '\n  body{}',
  '/assets/SEOHead-DDDDDDDD.js': 'export{}',
  '/assets/Map-EEEEEEEE.css': '',
  '/assets/Events_-F-_FFFFF.js': 'export{}',
};

const realFetch = globalThis.fetch;
/** Serves FILES, letting `answer` replace any response, and records the requests. */
async function run(pages, answer = () => undefined) {
  const seen = [];
  let open = 0;
  let most = 0;
  globalThis.fetch = async (url, { headers = {} } = {}) => {
    const path = new URL(url).pathname;
    seen.push({ path, origin: headers.origin });
    most = Math.max(most, ++open);
    await new Promise((r) => setTimeout(r, 1));
    open--;
    return answer(path, headers.origin) ?? (path in FILES ? new Response(FILES[path]) : new Response(HTML, { status: 404 }));
  };
  try {
    const count = await checkAssets(SITE, pages).catch((err) => err);
    return { count, seen, most };
  } finally {
    globalThis.fetch = realFetch;
  }
}

await test('a healthy site passes, every file is asked for both ways, at most 10 at a time', async () => {
  const { count, seen, most } = await run([HOME, HOME]);
  assert.equal(count, Object.keys(FILES).length);
  for (const path of Object.keys(FILES)) {
    const asked = seen.filter((r) => r.path === path).map((r) => r.origin);
    assert.ok(asked.includes(undefined) && asked.includes(SITE), `${path}: ${asked}`);
  }
  assert.ok(most <= 10, `${most} at once`);
});

await test('HTML served only when Origin is sent fails and names the file', async () => {
  const { count } = await run([HOME], (path, origin) =>
    path === '/assets/SEOHead-DDDDDDDD.js' && origin ? new Response(HTML) : undefined,
  );
  assert.match(String(count), /\/assets\/SEOHead-DDDDDDDD\.js is an HTML page, not the file when asked with an Origin header/);
  assert.doesNotMatch(String(count), /vendor-react/);
});

await test('a file that answers 503 fails', async () => {
  const { count } = await run([HOME], (path) => (path.endsWith('.css') ? new Response('', { status: 503 }) : undefined));
  assert.match(String(count), /index-CCCCCCCC\.css returned HTTP 503/);
});

await test('a missing file that answers 200 fails', async () => {
  const { count } = await run([HOME], (path) => (path.includes('/missing-') ? new Response(HTML) : undefined));
  assert.match(String(count), /\/assets\/missing-\w+\.js, which does not exist, returned HTTP 200 instead of 404/);
});

await test('finding no file to check is a failure, not a pass', async () => {
  const { count } = await run(['<h1>Hello</h1>']);
  assert.match(String(count), /none was checked/);
});

await test('only JavaScript and CSS under /assets are read from the tags and the entry', () => {
  assert.deepEqual(assetTags(HOME).map((t) => [t.path, t.entry]), [
    ['/assets/index-AAAAAAAA.js', true],
    ['/assets/vendor-react-BBBBBBBB.js', false],
    ['/assets/index-CCCCCCCC.css', false],
  ]);
  assert.deepEqual(chunkNames('"/robots.txt","jspdf.js","./A-12345678.js"'), ['/assets/A-12345678.js']);
});

await test('the 404 page is in /assets and nowhere above it, and no page walker takes it for a route', () => {
  const page = readFileSync(join(ROOT, 'public/assets/404.html'), 'utf8');
  assert.match(page, /<meta name="robots" content="noindex">/);
  assert.ok(!existsSync(join(ROOT, 'public/404.html')), 'public/404.html turns off the single-page-app fallback');
  assert.ok(staticHtmlPassthroughs(join(ROOT, 'public')).has('assets/404.html'));
});

if (failures) {
  console.error(`\n[live-site-assets] ${failures} failure(s).`);
  process.exit(1);
}
console.log('\n[live-site-assets] all passed.');
