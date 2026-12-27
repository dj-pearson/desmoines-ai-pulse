/**
 * A missing build file is never cached; a real one is not touched.
 *
 *   npx tsx functions/__tests__/middleware-asset-miss.test.mjs
 *
 * public/_headers puts a year of immutable caching and a script content type
 * on everything under /assets/, a miss included. That is how Cloudflare came to
 * serve the homepage as a script chunk (2026-12-27).
 */
const { onRequest } = await import('../_middleware.ts');

let bad = 0;
const ck = (n, c) => { console.log((c ? '  ok    ' : '  FAIL  ') + n); if (!c) bad++; };

const YEAR = 'public, max-age=31536000, immutable';
const ask = async (path, answer) => {
  let nexts = 0;
  const response = await onRequest({
    request: new Request(`https://desmoinesinsider.com${path}`),
    env: {},
    next: async () => { nexts++; return answer; },
  });
  return { response, nexts };
};

console.log('a miss');
for (const path of ['/assets/x-abc123.js', '/assets/x-abc123.css', '/assets/x']) {
  const miss = new Response('<!doctype html><p>File not found.</p>', {
    status: 404,
    headers: { 'Content-Type': 'text/javascript; charset=utf-8', 'Cache-Control': YEAR },
  });
  const { response, nexts } = await ask(path, miss);
  ck(`${path} stays a 404`, response.status === 404);
  ck(`${path} is no-store`, response.headers.get('cache-control') === 'no-store');
  ck(`${path} is plain text`, response.headers.get('content-type') === 'text/plain; charset=utf-8');
  ck(`${path} has no HTML in it`, !(await response.text()).includes('<'));
  ck(`${path} asked Pages once`, nexts === 1);
}

console.log('\na file that exists');
for (const status of [200, 304, 206]) {
  const answer = new Response(status === 304 ? null : 'export default 1', { status, headers: { 'Cache-Control': YEAR } });
  const { response } = await ask('/assets/x-abc123.js', answer);
  ck(`a ${status} is the very response Pages gave`, response === answer);
}

console.log(bad ? `\n${bad} FAILED` : '\nall passed');
process.exit(bad ? 1 : 0);
