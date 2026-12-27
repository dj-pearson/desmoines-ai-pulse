/**
 * When check-login-attempt pauses sign-in, and for how long.
 *
 * Two rules, both keyed on the caller's IP, which comes from the request
 * headers and not from the body:
 *
 *   account   the same address failed ACCOUNT_MAX_ATTEMPTS times FROM THIS IP
 *   network   this IP failed IP_MAX_ATTEMPTS times across any addresses
 *
 * The network limit was 5, so five typos by one person at a library stopped
 * everybody there. It is now only a ceiling on guessing across many accounts.
 *
 * An address alone never locks (WEB-SEC-027): anyone could report five
 * failures for somebody else's address. For the same reason an unknown IP
 * locks nothing, since every such caller would share one bucket.
 */

/** One window for counting and for the countdown, so the two cannot disagree. */
export const LOCKOUT_WINDOW_MS = 15 * 60 * 1000;
export const ACCOUNT_MAX_ATTEMPTS = 5;
export const IP_MAX_ATTEMPTS = 30;

export type LockoutScope = 'account' | 'network';

export interface LoginAttempt {
  email: string;
  attempted_at: string;
}

export interface LockoutDecision {
  /** null = not locked. */
  scope: LockoutScope | null;
  /** Whole seconds until enough failures age out of the window. 0 when open. */
  lockoutSeconds: number;
  accountCount: number;
  ipCount: number;
}

/**
 * @param ipAttempts failures recorded for THIS caller's IP; empty when unknown.
 * @param email normalised address being signed in to.
 */
export function decideLockout(ipAttempts: LoginAttempt[], email: string, now: number): LockoutDecision {
  const recent = ipAttempts
    .map((a) => ({ email: a.email, at: new Date(a.attempted_at).getTime() }))
    .filter((a) => now - a.at < LOCKOUT_WINDOW_MS)
    .sort((a, b) => b.at - a.at);
  const forAccount = recent.filter((a) => a.email === email);

  // The lock lifts when the limit-th newest failure leaves the window, because
  // that is when the count drops below the limit.
  const secondsLeft = (rows: { at: number }[], limit: number): number =>
    rows.length < limit ? 0 : Math.ceil((rows[limit - 1].at + LOCKOUT_WINDOW_MS - now) / 1000);

  const account = secondsLeft(forAccount, ACCOUNT_MAX_ATTEMPTS);
  const network = secondsLeft(recent, IP_MAX_ATTEMPTS);
  const counts = { accountCount: forAccount.length, ipCount: recent.length };

  // Both at once: report the one that lasts longer, so the button does not come
  // back while the other rule still says no.
  if (network > 0 && network >= account) return { scope: 'network', lockoutSeconds: network, ...counts };
  if (account > 0) return { scope: 'account', lockoutSeconds: account, ...counts };
  return { scope: null, lockoutSeconds: 0, ...counts };
}
