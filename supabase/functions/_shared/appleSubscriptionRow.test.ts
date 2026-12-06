/**
 * XPLAT-022 (iOS half): an App Store free trial records trial_start/trial_end,
 * so the web trial guard sees it and does not hand out a second free week.
 *
 * Run: `deno test --allow-read supabase/functions/_shared/appleSubscriptionRow.test.ts`
 */
import { assert, assertEquals, assertFalse } from "jsr:@std/assert@1";
import {
  appleNotificationTransition,
  appleReceiptState,
  appleTrialColumns,
  buildNotificationPatch,
  buildReceiptSubscriptionRow,
  isAppleFreeTrial,
} from "./appleSubscriptionRow.ts";

const REPO = new URL("../../../", import.meta.url);
const PURCHASED = Date.UTC(2025, 11, 1, 15, 0, 0);
const EXPIRES = Date.UTC(2025, 11, 8, 15, 0, 0);
const NOW = new Date(Date.UTC(2025, 11, 1, 15, 0, 5));

const trialTx = {
  transactionId: "2000000111",
  productId: "prod_U4oa7Cpn0bRnuo",
  purchaseDate: PURCHASED,
  expiresDate: EXPIRES,
  offerType: 1,
  offerDiscountType: "FREE_TRIAL",
};

const paidTx = {
  transactionId: "2000000222",
  productId: "prod_U4oa7Cpn0bRnuo",
  purchaseDate: EXPIRES,
  expiresDate: Date.UTC(2026, 0, 8, 15, 0, 0),
};

Deno.test("an introductory free trial is a trial", () => {
  assert(isAppleFreeTrial(trialTx));
  assertEquals(appleTrialColumns(trialTx), {
    trial_start: "2025-12-01T15:00:00.000Z",
    trial_end: "2025-12-08T15:00:00.000Z",
  });
});

Deno.test("an introductory offer from a payload without offerDiscountType is read as a trial", () => {
  const { offerDiscountType: _omit, ...older } = trialTx;
  assert(isAppleFreeTrial(older));
  assertEquals(appleTrialColumns(older).trial_start, "2025-12-01T15:00:00.000Z");
});

Deno.test("a paid introductory discount is not a trial", () => {
  for (const discount of ["PAY_AS_YOU_GO", "PAY_UP_FRONT"]) {
    assertFalse(isAppleFreeTrial({ ...trialTx, offerDiscountType: discount }), discount);
    assertEquals(appleTrialColumns({ ...trialTx, offerDiscountType: discount }), {}, discount);
  }
});

Deno.test("promotional, offer-code and win-back offers are not the introductory trial", () => {
  for (const offerType of [2, 3, 4]) {
    assertEquals(appleTrialColumns({ ...trialTx, offerType }), {}, String(offerType));
  }
});

Deno.test("a trial with no purchaseDate writes nothing rather than a guessed start", () => {
  assertEquals(appleTrialColumns({ ...trialTx, purchaseDate: undefined }), {});
  assertEquals(appleTrialColumns(null), {});
});

// --- validate-ios-receipt ---------------------------------------------------

const receiptInput = {
  userId: "6f1c2d3e-4a5b-4c6d-8e7f-0123456789ab",
  status: "active" as const,
  transactionId: "2000000111",
  appleOriginalId: "2000000100",
  planId: "plan-insider",
  now: NOW,
};

Deno.test("validate-ios-receipt: a trial receipt sets trial_start and trial_end", () => {
  const row = buildReceiptSubscriptionRow({ ...receiptInput, tx: trialTx });
  assertEquals(row.trial_start, "2025-12-01T15:00:00.000Z");
  assertEquals(row.trial_end, "2025-12-08T15:00:00.000Z");
  assertEquals(row.platform, "ios");
});

Deno.test("validate-ios-receipt: a paid receipt leaves the trial columns out, so they are not overwritten", () => {
  const row = buildReceiptSubscriptionRow({ ...receiptInput, tx: paidTx });
  assertFalse("trial_start" in row);
  assertFalse("trial_end" in row);
});

Deno.test("validate-ios-receipt: the rest of the row is what the function wrote before", () => {
  assertEquals(buildReceiptSubscriptionRow({ ...receiptInput, tx: paidTx }), {
    user_id: receiptInput.userId,
    status: "active",
    apple_transaction_id: "2000000111",
    apple_original_transaction_id: "2000000100",
    apple_product_id: "prod_U4oa7Cpn0bRnuo",
    platform: "ios",
    current_period_end: "2026-01-08T15:00:00.000Z",
    updated_at: NOW.toISOString(),
    plan_id: "plan-insider",
  });
  const noPlan = buildReceiptSubscriptionRow({ ...receiptInput, planId: null, tx: { productId: "x" } });
  assertFalse("plan_id" in noPlan);
  assertEquals(noPlan.current_period_end, null);
});

// --- appstore-server-notifications-v2 --------------------------------------

Deno.test("notifications: SUBSCRIBED under a free trial sets trial_start and trial_end", () => {
  const patch = buildNotificationPatch({
    tx: trialTx,
    productId: trialTx.productId,
    nextStatus: "active",
    cancelAtPeriodEnd: false,
    planId: "plan-insider",
    now: NOW,
  });
  assertEquals(patch.trial_start, "2025-12-01T15:00:00.000Z");
  assertEquals(patch.trial_end, "2025-12-08T15:00:00.000Z");
});

Deno.test("notifications: DID_RENEW on a paid transaction leaves the trial record alone", () => {
  const patch = buildNotificationPatch({
    tx: paidTx,
    productId: paidTx.productId,
    nextStatus: "active",
    cancelAtPeriodEnd: false,
    planId: null,
    now: NOW,
  });
  assertFalse("trial_start" in patch);
  assertFalse("trial_end" in patch);
});

Deno.test("notifications: null status and cancel flag are left unchanged, as before", () => {
  assertEquals(
    buildNotificationPatch({
      tx: null,
      productId: null,
      nextStatus: null,
      cancelAtPeriodEnd: null,
      now: NOW,
    }),
    { updated_at: NOW.toISOString() },
  );
});

// --- XPLAT-017: an expiry is stored as canceled, never 'expired' -----------

Deno.test("receipt state: expired once expiresDate has passed, active before", () => {
  assertEquals(appleReceiptState(NOW.getTime() - 1, NOW.getTime()), "expired");
  assertEquals(appleReceiptState(NOW.getTime() + 1, NOW.getTime()), "active");
  assertEquals(appleReceiptState(undefined, NOW.getTime()), "active");
});

Deno.test("validate-ios-receipt: an expired receipt writes canceled with canceled_at", () => {
  const row = buildReceiptSubscriptionRow({ ...receiptInput, status: "expired", tx: paidTx });
  assertEquals(row.status, "canceled");
  assertEquals(row.canceled_at, NOW.toISOString());
});

Deno.test("validate-ios-receipt: an active receipt leaves canceled_at alone", () => {
  assertFalse("canceled_at" in buildReceiptSubscriptionRow({ ...receiptInput, tx: paidTx }));
});

Deno.test("notifications: the transition table is what the webhook applied before, expiry aside", () => {
  const cases: Array<[string, string | undefined, { autoRenewStatus: number } | null, unknown]> = [
    ["SUBSCRIBED", undefined, null, { nextStatus: "active", cancelAtPeriodEnd: false }],
    ["DID_RENEW", undefined, null, { nextStatus: "active", cancelAtPeriodEnd: false }],
    ["DID_CHANGE_RENEWAL_STATUS", "AUTO_RENEW_DISABLED", null, { nextStatus: null, cancelAtPeriodEnd: true }],
    ["DID_CHANGE_RENEWAL_STATUS", "AUTO_RENEW_ENABLED", null, { nextStatus: null, cancelAtPeriodEnd: false }],
    ["DID_CHANGE_RENEWAL_STATUS", undefined, { autoRenewStatus: 0 }, { nextStatus: null, cancelAtPeriodEnd: true }],
    ["DID_CHANGE_RENEWAL_STATUS", undefined, null, { nextStatus: null, cancelAtPeriodEnd: null }],
    ["DID_FAIL_TO_RENEW", "GRACE_PERIOD", null, { nextStatus: "active", cancelAtPeriodEnd: null }],
    ["DID_FAIL_TO_RENEW", undefined, null, { nextStatus: "past_due", cancelAtPeriodEnd: null }],
    ["EXPIRED", "VOLUNTARY", null, { nextStatus: "expired", cancelAtPeriodEnd: null }],
    ["GRACE_PERIOD_EXPIRED", undefined, null, { nextStatus: "expired", cancelAtPeriodEnd: null }],
    ["REFUND", undefined, null, { nextStatus: "canceled", cancelAtPeriodEnd: true }],
    ["REVOKE", undefined, null, { nextStatus: "canceled", cancelAtPeriodEnd: true }],
    ["PRICE_INCREASE", undefined, null, { nextStatus: null, cancelAtPeriodEnd: null }],
  ];
  for (const [type, subtype, renewal, expected] of cases) {
    assertEquals(appleNotificationTransition(type, subtype, renewal), expected, `${type}/${subtype}`);
  }
});

Deno.test("notifications: EXPIRED patches canceled + canceled_at, never 'expired'", () => {
  const patch = buildNotificationPatch({
    tx: paidTx,
    productId: paidTx.productId,
    nextStatus: "expired",
    cancelAtPeriodEnd: null,
    now: NOW,
  });
  assertEquals(patch.status, "canceled");
  assertEquals(patch.canceled_at, NOW.toISOString());
});

Deno.test("appstore-server-notifications-v2 answers 500 on a failed update, so Apple retries", async () => {
  const src = await Deno.readTextFile(
    new URL("supabase/functions/appstore-server-notifications-v2/index.ts", REPO),
  );
  assert(/if \(updateError\) \{\s*return new Response\([^)]*\), \{\s*status: 500/.test(src));
  // The retry must not be swallowed as a duplicate of the 'error' log row.
  assert(src.includes("existingLog && existingLog.status !== 'error'"));
  assert(src.includes("onConflict: 'notification_uuid'"));
  // And no writer spells the refused status itself.
  assertFalse(/=\s*'expired'/.test(src));
  const receipt = await Deno.readTextFile(new URL("supabase/functions/validate-ios-receipt/index.ts", REPO));
  assertFalse(/=\s*'expired'/.test(receipt));
});

// --- contract: both iOS writers build their write with these builders ------

for (const [fn, builder] of [
  ["validate-ios-receipt", "buildReceiptSubscriptionRow"],
  ["appstore-server-notifications-v2", "buildNotificationPatch"],
] as const) {
  Deno.test(`${fn} writes the row ${builder} returns`, async () => {
    const src = await Deno.readTextFile(new URL(`supabase/functions/${fn}/index.ts`, REPO));
    assert(
      new RegExp(`import \\{ ${builder} \\} from '../_shared/appleSubscriptionRow.ts';`).test(src),
      `${fn} must import ${builder}`,
    );
    assert(new RegExp(`= ${builder}\\(\\{`).test(src), `${fn} must call ${builder}`);
    // The decoded transaction has to reach the builder, or it cannot see offerType.
    assert(/tx: txInfo,/.test(src), `${fn} must pass the decoded transaction`);
    assert(/offerType\?: number;/.test(src), `${fn} must declare offerType on its transaction type`);
  });
}
