/**
 * WEB-ADS-053 AC1 and AC3: create-campaign-checkout never hands out a Stripe
 * URL whose session id the campaign row does not hold, and never builds the
 * redirect from the request's Origin.
 */
import { strict as assert } from "node:assert";
import { settleCheckoutClaim } from "../_shared/checkoutClaim.ts";

const SESSION = "cs_test_123";

function fakeStripe(fail = false) {
  const expired: string[] = [];
  return {
    expired,
    expireSession: (id: string) => {
      expired.push(id);
      return fail ? Promise.reject(new Error("stripe down")) : Promise.resolve({ id, status: "expired" });
    },
  };
}

const quiet = () => {};

Deno.test("a recorded session is handed out and not expired", async () => {
  const stripe = fakeStripe();
  const outcome = await settleCheckoutClaim({
    claimError: null,
    claimedRows: [{ id: "camp-1" }],
    sessionId: SESSION,
    expireSession: stripe.expireSession,
    logError: quiet,
  });
  assert.equal(outcome, "recorded");
  assert.deepEqual(stripe.expired, []);
});

Deno.test("a failed claim write expires the session and reports failed", async () => {
  // The defect: the write errored, the function logged it and returned the
  // URL, and the webhook could never match the payment to the campaign.
  const stripe = fakeStripe();
  const outcome = await settleCheckoutClaim({
    claimError: { code: "08006", message: "connection failure" },
    claimedRows: null,
    sessionId: SESSION,
    expireSession: stripe.expireSession,
    logError: quiet,
  });
  assert.equal(outcome, "failed");
  assert.deepEqual(stripe.expired, [SESSION]);
});

Deno.test("an error wins over rows: a write that errored is not trusted", async () => {
  const stripe = fakeStripe();
  const outcome = await settleCheckoutClaim({
    claimError: new Error("timeout"),
    claimedRows: [{ id: "camp-1" }],
    sessionId: SESSION,
    expireSession: stripe.expireSession,
    logError: quiet,
  });
  assert.equal(outcome, "failed");
  assert.deepEqual(stripe.expired, [SESSION]);
});

Deno.test("a failed expire still reports failed, and is logged", async () => {
  const stripe = fakeStripe(true);
  const logged: string[] = [];
  const outcome = await settleCheckoutClaim({
    claimError: new Error("timeout"),
    claimedRows: null,
    sessionId: SESSION,
    expireSession: stripe.expireSession,
    logError: (message) => logged.push(message),
  });
  assert.equal(outcome, "failed");
  assert.ok(logged.some((m) => m.includes(SESSION)), `expire failure not logged: ${logged.join(" | ")}`);
});

Deno.test("losing the compare-and-set expires this session and reports lost", async () => {
  for (const rows of [[], null, undefined]) {
    const stripe = fakeStripe();
    const outcome = await settleCheckoutClaim({
      claimError: null,
      claimedRows: rows,
      sessionId: SESSION,
      expireSession: stripe.expireSession,
      logError: quiet,
    });
    assert.equal(outcome, "lost");
    assert.deepEqual(stripe.expired, [SESSION]);
  }
});

const SOURCE = new URL("../create-campaign-checkout/index.ts", import.meta.url);

/** The handler text from the claim's outcome to the success response. */
async function claimHandling(): Promise<string> {
  const src = await Deno.readTextFile(SOURCE);
  const start = src.indexOf("settleCheckoutClaim({");
  const end = src.indexOf("url: session.url");
  assert.ok(start > 0, "create-campaign-checkout no longer calls settleCheckoutClaim");
  assert.ok(end > start, "the session URL is returned before the claim is settled");
  return src.slice(start, end);
}

Deno.test("create-campaign-checkout answers 503 on a failed claim, before the URL", async () => {
  const block = await claimHandling();
  assert.match(block, /claimOutcome === "failed"[\s\S]*?status: 503/);
  assert.match(block, /claimOutcome === "lost"[\s\S]*?status: 409/);
  assert.match(block, /expireSession: \(id\) => stripe\.checkout\.sessions\.expire\(id\)/);
});

Deno.test("create-campaign-checkout builds redirects from getSiteUrl only", async () => {
  const src = await Deno.readTextFile(SOURCE);
  assert.match(src, /const siteUrl = getSiteUrl\(\);/);
  assert.doesNotMatch(src, /siteUrl\s*=.*headers\.get\(["']origin["']\)/);
});
