#!/usr/bin/env node
/**
 * The apps record the same terms and privacy versions as the website.
 *
 * Every terms consent row names the version of the text it agreed to. The
 * website's copy is src/lib/policyVersions.ts; the iOS app (and Android, once
 * it has the file) keeps its own, because a binary cannot read the web's. Bump
 * one alone and accounts made in an app are recorded against a text they were
 * never shown.
 *
 *   node scripts/check-policy-versions.mjs [rootDir]
 */
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

const WEB = 'src/lib/policyVersions.ts';
const IOS = 'ios/DesMoinesInsider/Configuration/PolicyVersions.swift';
const ANDROID_ROOT = 'android/app/src/main/java';

const pick = (source, pattern) => source.match(pattern)?.[1] ?? null;

export const readWeb = (s) => ({
  terms: pick(s, /TERMS_VERSION\s*=\s*"([^"]+)"/),
  privacy: pick(s, /PRIVACY_VERSION\s*=\s*"([^"]+)"/),
});
export const readSwift = (s) => ({
  terms: pick(s, /\blet\s+terms(?:\s*:\s*String)?\s*=\s*"([^"]+)"/),
  privacy: pick(s, /\blet\s+privacy(?:\s*:\s*String)?\s*=\s*"([^"]+)"/),
});
/** TERMS, TERMS_VERSION, terms or termsVersion; the Kotlin file is not written yet. */
export const readKotlin = (s) => ({
  terms: pick(s, /\bval\s+terms(?:_?version)?(?:\s*:\s*String)?\s*=\s*"([^"]+)"/i),
  privacy: pick(s, /\bval\s+privacy(?:_?version)?(?:\s*:\s*String)?\s*=\s*"([^"]+)"/i),
});

/** Problems with one app's copy, as sentences. An unreadable value is one too. */
export function compare(web, app, file) {
  return ['terms', 'privacy'].flatMap((key) => {
    if (!app[key]) return [`${file}: could not read the ${key} version`];
    if (app[key] === web[key]) return [];
    return [`${file}: ${key} is ${app[key]}, the website's is ${web[key]}`];
  });
}

function findAndroid(root) {
  const dir = join(root, ANDROID_ROOT);
  if (!existsSync(dir)) return null;
  const hit = readdirSync(dir, { recursive: true }).find((f) => /(^|[\\/])PolicyVersions\.kt$/.test(String(f)));
  return hit ? join(ANDROID_ROOT, String(hit)) : null;
}

export function check(root) {
  const read = (file) => readFileSync(join(root, file), 'utf8');
  const web = readWeb(read(WEB));
  if (!web.terms || !web.privacy) return { web, android: null, problems: [`${WEB}: could not read both versions`] };
  const android = findAndroid(root);
  return {
    web,
    android,
    problems: [
      ...compare(web, readSwift(read(IOS)), IOS),
      ...(android ? compare(web, readKotlin(read(android)), android) : []),
    ],
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { web, android, problems } = check(process.argv[2] ?? process.cwd());
  if (problems.length) {
    console.error(`X Policy versions differ:\n  ${problems.join('\n  ')}\n  Bump every copy together with ${WEB}.`);
    process.exit(1);
  }
  console.log(
    `OK terms ${web.terms} and privacy ${web.privacy} match on web and iOS` +
      (android ? ' and Android.' : '. Android has no PolicyVersions.kt, so it was not checked.'),
  );
}
