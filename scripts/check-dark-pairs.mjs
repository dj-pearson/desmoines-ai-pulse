#!/usr/bin/env node
/**
 * WEB-UX-082 AC4. A light-only color class with no dark: pair.
 *
 * main.tsx starts ThemeProvider with defaultTheme="system", so every phone in
 * dark mode gets the dark tokens. A hardcoded text-gray-900 does not follow
 * them: the deep dive measured restaurant detail's h2s at 1.07:1 (#111827 on
 * #0a0f1f) and the /restaurants search text at 1.05:1 (light foreground on a
 * forced bg-white). WEB-UX-091 fixed the pages it scanned. Nothing stopped the
 * next one, because a gray that is fine in light mode passes review, lint and
 * the light-only axe pass alike.
 *
 * WHAT COUNTS. In public src (src/components and src/pages, minus staff
 * screens and the shadcn primitives), an unprefixed class token
 *   text-gray-700 | text-gray-800 | text-gray-900   with no dark:text-* beside it
 *   bg-white                                        with no dark:bg-* beside it
 * "Beside it" means in the same className attribute (every string in it, so a
 * cn("bg-white", "dark:bg-card") pair counts) or, outside a className, the
 * same string literal (variant maps, class constants). Prefixed tokens like
 * hover:bg-white are not counted; bg-white/10 is not bg-white.
 *
 * A forced-light surface (a white card that stays white in both themes, with
 * dark text on it) is a legitimate design and is still counted: it is the one
 * shape this check cannot tell from the bug, and the fix is a one-token pair
 * (dark:bg-white is a pair too). Use text-foreground / bg-card where the
 * element should follow the theme.
 *
 * SO THIS IS A RATCHET. The deep dive counted 49 such strings; none of the
 * pages the dark axe block scans fails today. A file may lose findings
 * freely. It may not gain one, and a file with none may not acquire its first.
 *
 * Offline. Parses with the TypeScript compiler, so a class named in a comment
 * is never counted.
 *
 *   node scripts/check-dark-pairs.mjs           # check
 *   node scripts/check-dark-pairs.mjs --list    # print every offender
 *   node scripts/check-dark-pairs.mjs --write   # re-baseline (only ever downward)
 */
import { readFileSync, writeFileSync, existsSync, readdirSync } from 'node:fs';
import { join, dirname, resolve, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const ROOTS = ['src/components', 'src/pages'].map((p) => join(ROOT, p));
const BASELINE = join(ROOT, '.github', 'dark-pairs-baseline.json');
const WRITE = process.argv.includes('--write');
const LIST = process.argv.includes('--list');

/** Staff screens (same split as check-raw-img), shadcn primitives, tests. */
const EXCLUDE =
  /[\\/](admin|cms|crm|advertising|ui)[\\/]|[\\/]pages[\\/](Admin|CMS|Campaign)|Manager\.tsx$|__tests__|\.test\.tsx$/;

const LIGHT_TEXT = /^text-gray-(700|800|900)$/;
const LIGHT_BG = /^bg-white$/;
const DARK_TEXT = /^dark:(?:[\w-]+:)*text-/;
const DARK_BG = /^dark:(?:[\w-]+:)*bg-/;

function walk(dir, out = []) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) walk(full, out);
    else if (entry.name.endsWith('.tsx') && !EXCLUDE.test(full)) out.push(full);
  }
  return out;
}

/** True when a group of class strings has a light-only token with no dark: pair. */
export function isUnpaired(text) {
  const tokens = text.split(/[\s"'`{}$]+/).filter(Boolean);
  const lightText = tokens.some((t) => LIGHT_TEXT.test(t));
  const lightBg = tokens.some((t) => LIGHT_BG.test(t));
  if (lightText && !tokens.some((t) => DARK_TEXT.test(t))) return true;
  if (lightBg && !tokens.some((t) => DARK_BG.test(t))) return true;
  return false;
}

function literalText(node) {
  if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) return node.text;
  if (ts.isTemplateExpression(node)) {
    return [node.head.text, ...node.templateSpans.map((s) => s.literal.text)].join(' ');
  }
  return null;
}

/** Line numbers (1-based) of unpaired class groups in one source file. */
export function findUnpairedClasses(source, fileName = 'file.tsx') {
  const sf = ts.createSourceFile(fileName, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const lines = [];
  const lineOf = (node) => sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1;

  const collect = (node, out) => {
    const text = literalText(node);
    if (text !== null) out.push(text);
    if (ts.isTemplateExpression(node)) {
      for (const span of node.templateSpans) collect(span.expression, out);
      return;
    }
    ts.forEachChild(node, (c) => collect(c, out));
  };

  const visit = (node) => {
    if (ts.isJsxAttribute(node) && node.name.getText(sf) === 'className') {
      if (node.initializer) {
        const texts = [];
        collect(node.initializer, texts);
        if (isUnpaired(texts.join(' '))) lines.push(lineOf(node));
      }
      return;
    }
    const text = literalText(node);
    if (text !== null) {
      if (isUnpaired(text)) lines.push(lineOf(node));
      if (!ts.isTemplateExpression(node)) return;
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return lines;
}

function scan() {
  const found = {};
  for (const dir of ROOTS) {
    for (const file of walk(dir)) {
      const lines = findUnpairedClasses(readFileSync(file, 'utf8'), file);
      if (lines.length) found[relative(ROOT, file).replace(/\\/g, '/')] = lines;
    }
  }
  return found;
}

function main() {
  const found = scan();
  const counts = Object.fromEntries(
    Object.entries(found).sort(([a], [b]) => a.localeCompare(b)).map(([f, l]) => [f, l.length]),
  );
  const total = Object.values(counts).reduce((a, b) => a + b, 0);

  if (LIST) {
    for (const [file, lines] of Object.entries(found)) {
      for (const line of lines) console.log(`${file}:${line}`);
    }
  }

  const baseline = existsSync(BASELINE) ? JSON.parse(readFileSync(BASELINE, 'utf8')) : null;

  if (WRITE) {
    if (baseline && total > baseline.total) {
      console.error(`[dark-pairs] refusing to raise the baseline from ${baseline.total} to ${total}.`);
      process.exit(1);
    }
    const out = {
      _comment:
        'Public className strings with text-gray-700/800/900 or bg-white and no dark: pair, per file (WEB-UX-082). In dark mode (the OS default) these render dark-on-dark or white panels with light text. This list must only ever SHRINK - use text-foreground / text-muted-foreground / bg-card, or add the dark: pair.',
      generated: new Date().toISOString().slice(0, 10),
      total,
      files: counts,
    };
    writeFileSync(BASELINE, JSON.stringify(out, null, 2) + '\n');
    console.log(`[dark-pairs] baseline written: ${total} in ${Object.keys(counts).length} files.`);
    return;
  }

  if (!baseline) {
    console.error('[dark-pairs] no baseline; run with --write.');
    process.exit(1);
  }

  const grew = [];
  for (const [file, n] of Object.entries(counts)) {
    const allowed = baseline.files[file] ?? 0;
    if (n > allowed) grew.push({ file, n, allowed, lines: found[file] });
  }

  if (grew.length > 0) {
    console.error(`\n[dark-pairs] ${grew.length} file(s) gained a light-only color class with no dark: pair:\n`);
    for (const g of grew) {
      console.error(`  ${g.file}: ${g.n} (baseline ${g.allowed}) at line(s) ${g.lines.join(', ')}`);
    }
    console.error(
      '\nDark mode is the OS default here (defaultTheme="system"). text-gray-900 on the\n' +
        'dark background measured 1.07:1. Use text-foreground or text-muted-foreground\n' +
        '(bg-card for bg-white), or add the pair, e.g. "text-gray-900 dark:text-gray-100".\n' +
        'A surface that must stay white in both themes (a QR code) says so with dark:bg-white.\n',
    );
    process.exit(1);
  }

  const shrunk = total < baseline.total;
  console.log(
    `[dark-pairs] ${total} unpaired light-only class group(s) (baseline ${baseline.total}).` +
      (shrunk ? ' Lower than the baseline: run with --write to lock it in.' : ''),
  );
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
