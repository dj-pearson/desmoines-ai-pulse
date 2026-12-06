/**
 * What create-campaign-checkout does once Stripe has made a session and the
 * function has tried to record its id on the campaign (WEB-ADS-053 AC1).
 *
 * The id is the only thing that ties a payment back to a campaign:
 * stripe-webhook advances a campaign only where stripe_session_id equals the
 * paid session, and verify-campaign-payment reads the same column. So a session
 * whose id never reached the row is a URL that takes money for nothing. Before
 * this, a failed write was logged and the URL handed out anyway, and a
 * transient database error became a charged advertiser with a draft campaign.
 *
 * Three outcomes:
 *   recorded  the write matched the row; hand the URL out
 *   lost      the write matched nothing, because another request recorded its
 *             own session first (the compare-and-set on stripe_session_id)
 *   failed    the write errored; nobody knows whether the row has the id
 *
 * Both non-recorded outcomes expire the session before answering, so the only
 * payable URL is one the database knows. If the expire call itself fails, the
 * outcome does not change: the URL is still never returned, so nobody can pay
 * it, and Stripe lapses it at expires_at (30 minutes).
 */

export type CheckoutClaimOutcome = "recorded" | "lost" | "failed";

export interface CheckoutClaimInput {
  /** The error from the campaigns UPDATE, if any. */
  claimError: unknown;
  /** The rows the UPDATE matched (`.select("id")`). */
  claimedRows: readonly unknown[] | null | undefined;
  /** The session this request created. */
  sessionId: string;
  /** stripe.checkout.sessions.expire, or a fake in tests. */
  expireSession: (sessionId: string) => Promise<unknown>;
  /** Where a failed expire is reported; console.error in the function. */
  logError?: (message: string, detail: unknown) => void;
}

export async function settleCheckoutClaim(input: CheckoutClaimInput): Promise<CheckoutClaimOutcome> {
  const { claimError, claimedRows, sessionId, expireSession } = input;
  const logError = input.logError ?? ((message: string, detail: unknown) => console.error(message, detail));

  let outcome: CheckoutClaimOutcome;
  if (claimError) {
    outcome = "failed";
    logError("[create-campaign-checkout] could not record the checkout session:", claimError);
  } else if (!claimedRows || claimedRows.length === 0) {
    outcome = "lost";
  } else {
    return "recorded";
  }

  try {
    await expireSession(sessionId);
  } catch (expireError) {
    logError(`[create-campaign-checkout] could not expire unrecorded session ${sessionId}:`, expireError);
  }
  return outcome;
}
