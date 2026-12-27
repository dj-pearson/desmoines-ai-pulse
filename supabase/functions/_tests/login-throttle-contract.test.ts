/**
 * Login throttle contract (WEB-SEC-027 and WEB-SEC-028).
 *
 * Three throttles guarded sign-in and two of them answered to the attacker:
 *
 *   failed_auth_attempts   INSERT policy WITH CHECK (true). Five anonymous
 *                          PostgREST calls naming a victim disabled that
 *                          address's login AND signup for fifteen minutes.
 *   check-login-attempt    record_failure inserted a row for any address, and
 *                          the email-keyed lock fired at ten from anywhere, so
 *                          ten POSTs locked a chosen victim out. record_success
 *                          deleted every row for an address, so a brute-forcer
 *                          reset their own counter between batches.
 *
 * Most are source-level assertions rather than live calls, because the thing
 * that must not come back is a code path, and there is no database here to
 * point a live call at. Each one names the specific line that was the bug.
 */

import { assert, assertEquals, assertFalse } from 'jsr:@std/assert@1';
import { decideLockout, LOCKOUT_WINDOW_MS, type LoginAttempt } from '../_shared/loginThrottle.ts';

const REPO = new URL('../../../', import.meta.url);
const read = (rel: string) => Deno.readTextFile(new URL(rel, REPO));

const FN = 'supabase/functions/check-login-attempt/index.ts';
const MIGRATION = 'supabase/migrations/20260902000007_single_login_throttle.sql';

Deno.test('a stranger cannot lock out an address they do not own', async () => {
  const src = await read(FN);

  // The lock must not be reachable by naming an address in the request body.
  assertFalse(
    /const emailLocked = emailCount >= EMAIL_MAX_ATTEMPTS/.test(src),
    'the old email-keyed lock must be gone, not merely raised',
  );

  // What is left has to key on something the caller cannot choose.
  assert(/cf-connecting-ip/.test(src), 'the surviving key comes from the request headers');
  assert(
    /decideLockout\(\(ipRes\.data \?\? \[\]\) as LoginAttempt\[\], normalizedEmail, now\)/.test(src),
    'only rows read by client_ip may reach the decision',
  );
  assert(
    /\.select\('email, attempted_at'\)\s*\.eq\('client_ip', clientIp\)/.test(src),
    'and that read is keyed on the IP',
  );
  assert(/if \(decision\.scope\) \{/.test(src), 'only that decision may gate');
  assert(/clientIp !== 'unknown'\s*\?/.test(src), 'an unknown IP reads no rows, so it cannot lock');
  assertFalse(/allowed: false/.test(src.slice(0, src.indexOf('if (decision.scope)'))));
});

// --- the rules themselves --------------------------------------------------

const NOW = Date.UTC(2026, 0, 15, 12, 0, 0);
/** One failure `minutesAgo` before NOW. */
const failure = (email: string, minutesAgo: number): LoginAttempt => ({
  email,
  attempted_at: new Date(NOW - minutesAgo * 60_000).toISOString(),
});
const repeat = (n: number, make: (i: number) => LoginAttempt) => Array.from({ length: n }, (_, i) => make(i));

Deno.test('five failures for one address from one IP pause that address there', () => {
  const rows = repeat(5, (i) => failure('a@example.com', i));
  assertEquals(decideLockout(rows, 'a@example.com', NOW).scope, 'account');
  assertEquals(decideLockout(rows.slice(1), 'a@example.com', NOW).scope, null, 'four do not');
  assertEquals(decideLockout(rows, 'b@example.com', NOW).scope, null, 'the next person at the library is not affected');
});

Deno.test('five failures over five addresses on one IP pause nobody; thirty do', () => {
  const spread = (n: number) => repeat(n, (i) => failure(`p${i}@example.com`, i / 10));
  assertEquals(decideLockout(spread(5), 'p0@example.com', NOW).scope, null);
  assertEquals(decideLockout(spread(29), 'p0@example.com', NOW).scope, null);
  assertEquals(decideLockout(spread(30), 'new@example.com', NOW).scope, 'network');
});

Deno.test('an address alone never pauses anything', () => {
  // A hundred failures reported from other connections never reach the
  // decision: it is given this IP's rows only (asserted on the source above).
  assertEquals(decideLockout([], 'victim@example.com', NOW), {
    scope: null,
    lockoutSeconds: 0,
    accountCount: 0,
    ipCount: 0,
  });
});

Deno.test('the countdown is the time actually left', () => {
  for (const rows of [
    repeat(5, (i) => failure('a@example.com', 2 * i + 1)),
    repeat(9, (i) => failure('a@example.com', 1.5 * i)),
    repeat(31, (i) => failure(`p${i}@example.com`, i / 3)),
  ]) {
    const { scope, lockoutSeconds } = decideLockout(rows, 'a@example.com', NOW);
    assert(scope !== null && lockoutSeconds > 0 && lockoutSeconds * 1000 <= LOCKOUT_WINDOW_MS);
    // Open once it runs out, and still closed a second before.
    assertEquals(decideLockout(rows, 'a@example.com', NOW + lockoutSeconds * 1000).scope, null);
    assertEquals(decideLockout(rows, 'a@example.com', NOW + (lockoutSeconds - 1) * 1000).scope, scope);
  }
});

Deno.test('a lockout is logged under an event type the table accepts', async () => {
  const src = await read(FN);
  const constraint = await read('supabase/migrations/20261005000001_role_assignment_precedence.sql');
  const allowed = constraint.slice(constraint.indexOf('CHECK (event_type IN ('));
  const used = [...src.matchAll(/event_type: '([a-z_]+)'/g)].map((m) => m[1]);
  assert(used.length > 0);
  for (const t of used) assert(allowed.includes(`'${t}'`), `${t} is refused by the CHECK`);
});

Deno.test('the security email belongs to the account rule alone', async () => {
  const src = await read(FN);
  assert(/notifyOwner: crossedAccount,/.test(src));
  assert(/if \(!ctx\.notifyOwner\) return;/.test(src));
  assert(/LOCKOUT_EMAIL_GAP_MS/.test(src.slice(src.indexOf('if (!ctx.notifyOwner) return;'))), 'at most one a day');
  // The page can only be reached by the network rule if its calls get through.
  assert(/max: 4 \* IP_MAX_ATTEMPTS/.test(src), 'the endpoint limit must sit above the network rule');
});

Deno.test('clearing a lockout requires a session a correct password produced', async () => {
  const src = await read(FN);

  assert(/async function provesLogin\(/.test(src), 'the proof helper must exist');
  assert(
    /supabase\.auth\.getUser\(accessToken\)/.test(src),
    'the token must be verified against GoTrue, not merely parsed',
  );
  assert(
    /String\(data\.user\.email\)\.trim\(\)\.toLowerCase\(\) === email/.test(src),
    'a valid token for a DIFFERENT account must not clear this one',
  );
  assert(
    /const proved = await provesLogin\(supabase, accessToken, normalizedEmail\);/.test(src),
    'record_success must consult it',
  );

  // The unconditional delete is the bug; it must not survive in any form.
  assertFalse(
    /await supabase\.from\('login_attempts'\)\.delete\(\)\.eq\('email', normalizedEmail\);/.test(src),
    'record_success must never clear an address on the caller\'s say-so',
  );
});

Deno.test('an old client is still accepted, and cannot tell it was refused', async () => {
  const src = await read(FN);

  // Backward compatibility: shipped binaries send the old body and read the old
  // shape. Rejecting record_success with a 4xx would break them, and answering
  // differently when proof is missing would tell an attacker what to send.
  assert(
    /\['check', 'record_failure', 'record_success'\]\.includes\(action\)/.test(src),
    'all three actions must still be accepted',
  );
  const successBranch = src.slice(
    src.indexOf("if (action === 'record_success')"),
    src.indexOf("if (action === 'record_failure')"),
  );
  assert(successBranch.length > 0);
  assert(
    /status: 200/.test(successBranch),
    'the proved and unproved paths must both answer 200',
  );
  assertFalse(/status: 4\d\d/.test(successBranch), 'no new 4xx on a path old clients call');
  assert(
    /attemptsRemaining: EMAIL_MAX_ATTEMPTS/.test(successBranch),
    'the response field shipped clients read must keep its shape',
  );
});

Deno.test('the second, anonymous-writable throttle is closed', async () => {
  const sql = await read(MIGRATION);
  assert(
    /DROP POLICY IF EXISTS "System can insert failed auth attempts" ON public\.failed_auth_attempts;/.test(sql),
    'the WITH CHECK (true) insert policy must be dropped',
  );
  assert(
    /TO service_role/.test(sql),
    'only the service role may write it afterwards',
  );
  // The table and the RPC stay: old rows are still read by admin views, and
  // dropping either would be a destructive change in the same release.
  assertFalse(/DROP TABLE/.test(sql));
  assertFalse(/DROP FUNCTION/.test(sql));
});

Deno.test('the browser no longer drives any lockout', async () => {
  const hook = await read('src/hooks/useAuthSecurity.ts');

  assertFalse(
    /supabase\.rpc\('check_auth_rate_limit'/.test(hook),
    'the client must not call the throttle RPC',
  );
  assertFalse(
    /from\('failed_auth_attempts'\)/.test(hook),
    'the client must not write the throttle table',
  );

  // Account plan WP1 item 3: the hook's own per-browser limiter is gone too.
  // It counted successful presses, never un-blocked and froze its countdown.
  // The only lock /auth shows is the server's, read from check-login-attempt.
  // Comments stripped: the hook's header explains the limiter it replaced.
  const hookCode = hook.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
  assertFalse(/const checkRateLimit/.test(hookCode), 'no second, client-side limiter');
  assertFalse(/isBlocked/.test(hookCode), 'no client-side block state');

  const page = await read('src/pages/Auth.tsx');
  assert(/invoke<[^>]*>\("check-login-attempt"/.test(page), 'the countdown comes from the server lock');
});

Deno.test('AuthContext sends the proof it now needs', async () => {
  // WEB-PERF-063 moved the sign-in body out of the entry chunk into
  // src/lib/authActions.ts; AuthContext's login must still route through it.
  const provider = await read('src/contexts/AuthContext.tsx');
  assert(/m\.loginWithPassword\(email, password, captchaToken\)/.test(provider), 'login must call the moved implementation');
  const ctx = await read('src/lib/authActions.ts');
  assert(
    /checkServerLockout\(email, 'record_success', data\.session\?\.access_token\)/.test(ctx),
    'the success call must carry the token the server verifies',
  );
  assert(
    /accessToken\?: string,/.test(ctx),
    'checkServerLockout must accept it',
  );
  assert(
    /body: accessToken \? \{ email, action, accessToken \} : \{ email, action \}/.test(ctx),
    'and must not send an accessToken key when there is none',
  );
});
