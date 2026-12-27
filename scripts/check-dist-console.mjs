#!/usr/bin/env node
/**
 * Fails when a production chunk in dist/static still calls console.* from app
 * code.
 *
 * CLAUDE.md says console.* is stripped in production, and for a long time it
 * wasn't: the drop list sat under `build.esbuild` in vite.config.ts, which is
 * not a Vite option, so it was ignored without a warning and every
 * console.log shipped (34 chunks, EventCard among them, on the 2026-09-25
 * build). It now sits at the top level. This is the check that says so.
 *
 * What counts:
 *   - A call, `console.<name>(`. esbuild's `drop: ['console']` removes calls;
 *     a reference such as `const fn = console.warn` survives by design, and
 *     src/lib/logger.ts relies on one. Flagging references would make this
 *     check impossible to pass without touching the logger.
 *   - From app code. Each hit is mapped back through the chunk's sourcemap
 *     (the production build writes hidden ones), and only a hit whose original
 *     file is outside node_modules fails. A dependency's own console calls are
 *     not ours to strip: esbuild's `drop` runs on our modules, not on
 *     pre-bundled dependencies.
 *
 * Where the map is: next to the chunk after a plain `vite build`, or under
 * .sourcemaps/<same path> after `npm run build`, whose strip-sourcemaps step
 * moves maps out of the publish directory (WEB-CI-039). A map whose `file`
 * names a different chunk is not used.
 *
 * A hit at a position no mapping segment covers is classed the same way as a
 * chunk with no map (WEB-CI-040).
 *
 * A chunk with no map in either place is checked by name instead: anything
 * not named vendor-* is treated as app code, so a missing map can't hide a
 * hit. Classifying more chunks as dependency-only by name is not safe:
 * pdf-generator-*.js looks like one and carries src/lib/pdf-generator.ts.
 *
 * Usage: npm run build && node scripts/check-dist-console.mjs [outDir]
 */
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';

// Optional first argument: a build output directory other than dist/.
const STATIC = path.resolve(process.argv[2] ?? 'dist', 'static');
// Vite writes to one folder per release under it (WEB-OPS-048).
const releases = existsSync(STATIC)
  ? readdirSync(STATIC, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name)
  : [];
if (releases.length > 1) {
  console.error(`X ${STATIC} holds ${releases.length} releases (${releases.join(', ')}), so which one to check is unclear.`);
  process.exit(1);
}
const ASSETS = path.join(STATIC, releases[0] ?? 'local');
// Written by scripts/strip-sourcemaps.mjs; keep the two in step.
const MOVED_ASSETS = path.resolve('.sourcemaps', path.relative(process.cwd(), ASSETS));
const movedMapsUsable = !path.relative(process.cwd(), ASSETS).startsWith('..');
const CALL = /\bconsole\s*\.\s*([A-Za-z_$][\w$]*)\s*\(/g;

if (!existsSync(ASSETS)) {
  console.error(`X ${ASSETS} does not exist. Run \`npm run build\` first.`);
  process.exit(1);
}

const B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
const B64_INDEX = new Map([...B64].map((c, i) => [c, i]));

/** Decode one mappings segment ("AAAA,CAAC") into integers. */
function decodeVlq(segment) {
  const out = [];
  let value = 0;
  let shift = 0;
  for (const ch of segment) {
    const digit = B64_INDEX.get(ch);
    if (digit === undefined) return out;
    value += (digit & 31) << shift;
    if (digit & 32) {
      shift += 5;
    } else {
      out.push(value & 1 ? -(value >>> 1) : value >>> 1);
      value = 0;
      shift = 0;
    }
  }
  return out;
}

/**
 * Per generated line, the sorted segments [generatedColumn, sourceIndex], with
 * sourceIndex null for a segment that maps to nothing. Only
 * what this check needs: which original file a generated column came from.
 */
function parseMappings(mappings) {
  const lines = [];
  let sourceIndex = 0;
  for (const line of mappings.split(';')) {
    const segments = [];
    let column = 0;
    for (const raw of line.split(',')) {
      if (!raw) continue;
      const fields = decodeVlq(raw);
      column += fields[0];
      if (fields.length >= 4) {
        sourceIndex += fields[1];
        segments.push([column, sourceIndex]);
      } else if (fields.length === 1) {
        // A one-field segment says "from here on, no source". Without it the
        // previous segment's source would stretch over generated code.
        segments.push([column, null]);
      }
    }
    lines.push(segments);
  }
  return lines;
}

/** The original source for a generated (line, column), or null. */
function sourceAt(map, lines, line, column) {
  const segments = lines[line];
  if (!segments || segments.length === 0) return null;
  let found = null;
  for (const [col, src] of segments) {
    if (col > column) break;
    found = src;
  }
  if (found === null) return null; // before the first segment, or in an unmapped one
  return map.sources[found] ?? null;
}

function lineAndColumn(text, index) {
  let line = 0;
  let last = -1;
  for (let i = text.indexOf('\n'); i !== -1 && i < index; i = text.indexOf('\n', i + 1)) {
    line += 1;
    last = i;
  }
  return { line, column: index - last - 1 };
}

/** The chunk's sourcemap, beside it or moved out of dist, or null. */
function loadMap(file) {
  const candidates = [path.join(ASSETS, `${file}.map`)];
  if (movedMapsUsable) candidates.push(path.join(MOVED_ASSETS, `${file}.map`));
  for (const mapPath of candidates) {
    if (!existsSync(mapPath)) continue;
    const map = JSON.parse(readFileSync(mapPath, 'utf8'));
    if (map.file && path.basename(map.file) !== file) continue;
    return map;
  }
  return null;
}

const failures = [];
let checked = 0;
let vendorHits = 0;

for (const file of readdirSync(ASSETS).filter((f) => f.endsWith('.js')).sort()) {
  const code = readFileSync(path.join(ASSETS, file), 'utf8');
  const hits = [...code.matchAll(CALL)];
  checked += 1;
  if (hits.length === 0) continue;

  const map = loadMap(file);
  if (!map) {
    if (!file.startsWith('vendor-')) {
      failures.push({ file, source: '(no sourcemap)', call: hits[0][0] });
    } else {
      vendorHits += hits.length;
    }
    continue;
  }

  const lines = parseMappings(map.mappings ?? '');
  for (const hit of hits) {
    const { line, column } = lineAndColumn(code, hit.index);
    const source = sourceAt(map, lines, line, column);
    if (source === null) {
      // No segment covers this position, so the map cannot say whose code it
      // is. Treat it as a chunk with no map is treated (WEB-CI-040): a call
      // placed before a chunk's first mapped segment used to pass as a
      // dependency's.
      if (file.startsWith('vendor-')) vendorHits += 1;
      else failures.push({ file, source: '(unmapped position)', call: `console.${hit[1]}(` });
    } else if (!source.includes('node_modules')) {
      failures.push({ file, source: source.replace(/^(\.\.\/)+/, ''), call: `console.${hit[1]}(` });
    } else {
      vendorHits += 1;
    }
  }
}

if (failures.length > 0) {
  console.error(`X ${failures.length} console call(s) from app code survived the production build:\n`);
  for (const f of failures.slice(0, 40)) {
    console.error(`  ${f.file}  ${f.call}  from ${f.source}`);
  }
  if (failures.length > 40) console.error(`  ... and ${failures.length - 40} more`);
  console.error(
    '\nvite.config.ts must set `esbuild: { drop: ["console", "debugger"] }` at the TOP level for production.' +
      '\nUnder `build` it is not a Vite option and is ignored.',
  );
  process.exit(1);
}

console.log(
  `OK ${checked} chunk(s) in ${path.relative(process.cwd(), ASSETS).startsWith('..') ? ASSETS : path.relative(process.cwd(), ASSETS)}, no console call from app code` +
    (vendorHits > 0 ? ` (${vendorHits} in dependencies, not ours to strip).` : '.'),
);
