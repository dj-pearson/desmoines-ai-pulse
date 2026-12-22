/**
 * Runs the Deploy step of deploy-edge-functions.yml against a stub CLI
 * (WEB-CI-041).
 *
 *   node scripts/__tests__/deploy-edge-functions-workflow.test.mjs
 *
 * Supabase CLI 3.0.0 (2026-11-02) refuses any hosted change from a run with
 * no terminal unless it is given --yes. The workflow installed `latest` and
 * passed no --yes, so every push to main from that day failed every function
 * with "Confirmation required ... Re-run with --yes" and deployed nothing.
 *
 * This suite takes the step's real shell script out of the workflow file and
 * runs it with a `supabase` on PATH that behaves like CLI 3.5.0 did when
 * probed: without --yes it prints that message and exits 1. So it checks what
 * the step does, not how it is spelled:
 *   - every planned function reaches the CLI with consent and the project ref
 *   - one function failing still fails the step, and the others still deploy
 *   - the pre-fix script fails against the same stub (counter-assertion)
 *   - the CLI version is pinned, not `latest`
 */
import { readFileSync, writeFileSync, mkdtempSync, mkdirSync, chmodSync, rmSync } from 'node:fs';
import { join, dirname, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const WORKFLOW = join(ROOT, '.github', 'workflows', 'deploy-edge-functions.yml');
const REF = 'abcdefghijklmnopqrst';

let bad = 0;
const ck = (name, ok, detail = '') => {
  console.log((ok ? '  ok    ' : '  FAIL  ') + name + (ok || !detail ? '' : '\n        ' + detail));
  if (!ok) bad++;
};

if (spawnSync('bash', ['--version']).status !== 0) {
  console.error('[deploy-workflow] bash is required to run the workflow step (Git Bash on Windows) - refusing to pass.');
  process.exit(1);
}

const text = readFileSync(WORKFLOW, 'utf8');
const lines = text.split(/\r?\n/);

/** The `run: |` block of the step named `name`, de-indented. */
function stepScript(name) {
  const start = lines.findIndex((l) => l.trim() === `- name: ${name}`);
  if (start < 0) return null;
  const stepIndent = lines[start].indexOf('-');
  let i = start + 1;
  while (i < lines.length && !/^\s*run: \|\s*$/.test(lines[i])) {
    if (lines[i].trim().startsWith('- ') && lines[i].indexOf('-') <= stepIndent) return null;
    i++;
  }
  const runIndent = lines[i].indexOf('run:');
  const body = [];
  for (i++; i < lines.length; i++) {
    const l = lines[i];
    if (l.trim() !== '' && l.search(/\S/) <= runIndent) break;
    body.push(l);
  }
  const pad = Math.min(...body.filter((l) => l.trim()).map((l) => l.search(/\S/)));
  return body.map((l) => l.slice(pad)).join('\n');
}

const script = stepScript('Deploy');
ck('the workflow has a Deploy step with a run script', !!script);
if (!script) process.exit(1);

// A stub shaped like CLI 3.5.0's answer, recorded 2026-12-06 from
// `supabase functions deploy hello --remote=<ref> --agent no </dev/null`.
const STUB = `#!/usr/bin/env bash
echo "$*" >> "$STUB_LOG"
fn="$3"
case " $* " in
  *" --yes "*) ;;
  *) echo "Confirmation required: Deploy 1 Function (target: project x). This run can't ask because stdout is not a terminal. Nothing was changed."
     echo "Re-run with --yes to confirm."
     exit 1 ;;
esac
if [ -n "\${STUB_FAIL:-}" ] && [ "$fn" = "$STUB_FAIL" ]; then echo "bundle failed"; exit 1; fi
exit 0
`;

function run(body, fns, fail = '') {
  const dir = mkdtempSync(join(tmpdir(), 'deploy-wf-'));
  try {
    mkdirBin(dir);
    writeFileSync(join(dir, 'final.txt'), fns.map((f) => f + '\n').join(''));
    const log = join(dir, 'calls.log');
    writeFileSync(log, '');
    const sh = body.replaceAll('${{ steps.plan.outputs.ref }}', REF);
    writeFileSync(join(dir, 'step.sh'), sh);
    const r = spawnSync('bash', [join(dir, 'step.sh')], {
      cwd: dir,
      encoding: 'utf8',
      env: { ...process.env, PATH: join(dir, 'bin') + ':' + process.env.PATH, STUB_LOG: log, STUB_FAIL: fail, GITHUB_OUTPUT: join(dir, 'output') },
    });
    const calls = readFileSync(log, 'utf8').split('\n').filter(Boolean);
    const output = readFileSync(join(dir, 'output'), 'utf8');
    return { status: r.status, out: (r.stdout || '') + (r.stderr || ''), calls, output };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function mkdirBin(dir) {
  // The step's awk reads supabase/config.toml from cwd; an empty one is enough.
  mkdirSync(join(dir, 'supabase'));
  writeFileSync(join(dir, 'supabase', 'config.toml'), '');
  mkdirSync(join(dir, 'bin'));
  writeFileSync(join(dir, 'bin', 'supabase'), STUB);
  chmodSync(join(dir, 'bin', 'supabase'), 0o755);
}

const fns = ['og-image', 'version-check', 'stripe-webhook'];

const good = run(script, fns);
ck('all three functions deploy and the step exits 0', good.status === 0, `exit ${good.status}\n${good.out}`);
ck('the CLI is called once per function', good.calls.length === fns.length, JSON.stringify(good.calls));
ck(
  'each call names its function, the project ref and --yes',
  fns.every((f, i) => {
    const a = (good.calls[i] || '').split(' ');
    return a[0] === 'functions' && a[1] === 'deploy' && a[2] === f && a.includes('--yes') && a.some((x) => x === `--remote=${REF}` || x === REF);
  }),
  JSON.stringify(good.calls),
);

const oneBad = run(script, fns, 'version-check');
ck('one function failing turns the step red', oneBad.status === 1, `exit ${oneBad.status}\n${oneBad.out}`);
ck('the functions after the failure are still attempted', oneBad.calls.length === fns.length, JSON.stringify(oneBad.calls));
ck(
  'the probe is told what shipped, and the issue what did not (WEB-OPS-037)',
  good.output === `deployed=${fns.join(' ')}\nfailed=\n` && oneBad.output === 'deployed=og-image stripe-webhook\nfailed=version-check\n',
  good.output + oneBad.output,
);
ck('the failure count is reported', /1 function\(s\) failed to deploy/.test(oneBad.out), oneBad.out);

// Counter-assertion: the step as it was before WEB-CI-041 fails on the same
// stub, every function, which is what CI showed from 2026-11-02.
const before = script
  .replace(/ --yes(?=;)/, '')
  .replace(/--remote="\$\{\{ steps\.plan\.outputs\.ref \}\}"/, '--project-ref "${{ steps.plan.outputs.ref }}"');
ck('the counter-assertion really removed --yes', before !== script && !/deploy[^\n]*--yes/.test(before));
const old = run(before, fns);
ck('the pre-fix step fails against CLI 3 behaviour', old.status === 1, `exit ${old.status}`);
ck('and reports all three as failed', /3 function\(s\) failed to deploy/.test(old.out), old.out);

const pin = text.match(/uses: supabase\/setup-cli@\S+\s*\n\s*with:\s*\n\s*version:\s*(\S+)/);
ck('setup-cli is given a version', !!pin);
ck('the CLI version is pinned to x.y.z, not latest', !!pin && /^\d+\.\d+\.\d+$/.test(pin[1]), pin ? pin[1] : '');

console.log(bad ? `\n${bad} FAILED` : '\nall passed');
process.exit(bad ? 1 : 0);
