#!/usr/bin/env node
/**
 * Offline checks for dedupeShareTags (WEB-SEO-074).
 *
 *   node scripts/__tests__/share-tags.test.mjs
 *
 * The shell's og:image sat before every page's own, and crawlers take the
 * first, so every shared restaurant, event and article showed the generic card.
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dedupeShareTags } from '../lazy-preload-patterns.mjs';

const SHELL = [
  '<meta property="og:type" content="website">',
  '<meta property="og:image" content="https://desmoinesinsider.com/og-default.png">',
  '<meta property="og:image:width" content="1200">',
  '<meta name="twitter:image" content="https://desmoinesinsider.com/og-default.png">',
  '<meta property="og:site_name" content="Des Moines Insider">',
].join('');

const page = (helmet) => `<html><head>${SHELL}${helmet}</head><body><div id="root"></div></body></html>`;
const count = (html, re) => (html.match(re) || []).length;
const OG_IMAGE = /property="og:image"/g;

let passed = 0;
function test(name, fn) {
  fn();
  passed++;
  console.log(`  ok  ${name}`);
}

test('a page that sets its own image keeps only its own', () => {
  const [out, dropped] = dedupeShareTags(
    page(
      '<meta data-rh="true" property="og:type" content="restaurant">' +
        '<meta data-rh="true" property="og:image" content="https://desmoinesinsider.com/og-image?type=restaurant&amp;id=1">' +
        '<meta data-rh="true" property="og:image:width" content="1200">' +
        '<meta data-rh="true" name="twitter:image" content="https://desmoinesinsider.com/og-image?type=restaurant&amp;id=1">',
    ),
  );
  assert.equal(dropped, 4);
  assert.equal(count(out, OG_IMAGE), 1);
  assert.ok(out.includes('og-image?type=restaurant'));
  assert.ok(!out.includes('og-default.png'));
  assert.equal(count(out, /property="og:type"/g), 1);
  assert.ok(out.includes('content="restaurant"'));
});

test('a page that sets nothing keeps the fallback card (ShareMeta pages)', () => {
  const [out, dropped] = dedupeShareTags(page('<meta data-rh="true" property="og:title" content="x">'));
  assert.equal(dropped, 0);
  assert.equal(count(out, OG_IMAGE), 1);
  assert.ok(out.includes('og-default.png'));
});

test('only the keys the page owns are dropped', () => {
  const [out, dropped] = dedupeShareTags(
    page('<meta data-rh="true" property="og:image" content="https://x/own.png">'),
  );
  assert.equal(dropped, 1);
  assert.equal(count(out, /property="og:type"/g), 1, 'og:type fallback kept');
  assert.equal(count(out, /name="twitter:image"/g), 1, 'twitter:image fallback kept');
  assert.equal(count(out, /og:image:width/g), 1, 'width fallback kept');
});

test('non-share tags and the body are untouched', () => {
  const [out] = dedupeShareTags(page('<meta data-rh="true" property="og:image" content="https://x/own.png">'));
  assert.ok(out.includes('og:site_name'));
  assert.ok(out.endsWith('<body><div id="root"></div></body></html>'));
});

test('a tag in the body is never touched', () => {
  const html = `<html><head><meta data-rh="true" property="og:image" content="a"></head><body><meta property="og:image" content="b"></body></html>`;
  const [out, dropped] = dedupeShareTags(html);
  assert.equal(dropped, 0);
  assert.equal(out, html);
});

test('the shipped shell still carries the fallbacks this relies on', () => {
  const shell = readFileSync('index.html', 'utf8');
  for (const re of [/<meta\s+property="og:image"/, /<meta property="og:type"/, /<meta\s+name="twitter:image"/]) {
    assert.match(shell, re);
  }
});

test('prerender applies it before writing', () => {
  const src = readFileSync('scripts/prerender.mjs', 'utf8');
  assert.ok(src.includes('dedupeShareTags(deLeaflet)'));
});

console.log(`\n${passed} passed`);
