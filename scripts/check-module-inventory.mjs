#!/usr/bin/env node
/**
 * The module program (docs/module-program/README.md) signs off modules one at a
 * time. A route, screen or edge function that belongs to no module would never
 * be audited and nobody would notice, so this fails when one is unassigned.
 *
 *   node scripts/check-module-inventory.mjs           check
 *   node scripts/check-module-inventory.mjs --list    print every assignment
 *   node scripts/check-module-inventory.mjs --status  write docs/module-program/STATUS.md
 */
import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const { modules } = JSON.parse(readFileSync(join(root, 'docs/module-program/modules.json'), 'utf8'));

/** Longest matching prefix wins; "=x" matches x exactly. */
export function owner(kind, name, mods = modules) {
  let best = null;
  for (const mod of mods) {
    for (const pattern of mod[kind] ?? []) {
      const exact = pattern.startsWith('=');
      const text = exact ? pattern.slice(1) : pattern;
      const hit = exact ? name === text : name.startsWith(text);
      const length = exact ? 1000 : text.length;
      if (hit && (!best || length > best.length)) best = { id: mod.id, length };
    }
  }
  return best?.id ?? null;
}

function surfaces() {
  const app = readFileSync(join(root, 'src/App.tsx'), 'utf8');
  const views = join(root, 'ios/DesMoinesInsider/Views');
  const screens = join(root, 'android/app/src/main/java/com/desmoines/aipulse/ui/screens');
  const iosNames = readdirSync(views, { withFileTypes: true }).flatMap((entry) =>
    entry.isDirectory()
      ? readdirSync(join(views, entry.name)).map((file) => `${entry.name}/${file}`)
      : [entry.name]);
  return {
    web: [...new Set([...app.matchAll(/path="([^"]+)"/g)].map((m) => m[1]))],
    ios: iosNames,
    android: readdirSync(screens).map((name) => name.replace(/(ViewModel)?\.kt$/, '')),
    edge: readdirSync(join(root, 'supabase/functions'), { withFileTypes: true })
      .filter((entry) => entry.isDirectory()).map((entry) => entry.name),
  };
}

const found = surfaces();
const unassigned = [];
const byModule = Object.fromEntries(modules.map((m) => [m.id, { web: [], ios: [], android: [], edge: [] }]));
for (const [kind, names] of Object.entries(found)) {
  if (names.length === 0) unassigned.push(`${kind}: found nothing to check, so the reader is broken`);
  for (const name of names) {
    const id = owner(kind, name);
    if (id) byModule[id][kind].push(name);
    else unassigned.push(`${kind}: ${name}`);
  }
}

if (process.argv.includes('--list')) console.log(JSON.stringify(byModule, null, 2));

if (process.argv.includes('--status')) {
  const status = JSON.parse(readFileSync(join(root, 'docs/module-program/status.json'), 'utf8'));
  const columns = ['web', 'ios', 'android', 'backend'];
  const cell = (mod, platform) => {
    if (!mod.platforms.includes(platform)) return '-';
    const s = status[mod.id]?.[platform];
    if (!s) return 'not started';
    const score = s.min_score === undefined ? '' : ` (${s.min_score}/5)`;
    return `${s.verdict}${score}`;
  };
  const rows = modules.map((mod) => `| ${mod.name} | ${columns.map((p) => cell(mod, p)).join(' | ')} |`);
  writeFileSync(join(root, 'docs/module-program/STATUS.md'), [
    '# Module status', '',
    'Generated from `status.json` by `node scripts/check-module-inventory.mjs --status`.',
    'The number is the lowest rubric score, because the gate is on the weakest dimension.', '',
    '| Module | Web | iOS | Android | Backend |', '|---|---|---|---|---|', ...rows, '',
  ].join('\n'));
}

if (unassigned.length > 0) {
  console.error('Not assigned to a module in docs/module-program/modules.json:');
  for (const line of unassigned) console.error(`  ${line}`);
  process.exit(1);
}
const total = Object.values(found).reduce((sum, names) => sum + names.length, 0);
console.log(`check-module-inventory: ${total} surfaces assigned across ${modules.length} modules`);
