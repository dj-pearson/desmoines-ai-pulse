// Run with:
//   deno test --allow-read supabase/functions/_shared/googleSubscriptionRow.test.ts
//
// XPLAT-017 (Android half). The Google Play writers wrote status 'expired',
// which user_subscriptions' CHECK refuses. These pin the mapping and that both
// writers build their write here; _tests/play-subscription-status-check.test.ts
// writes the result against the real CHECK.

import { assert, assertEquals, assertFalse } from "jsr:@std/assert@1";
import {
  buildGoogleReceiptRow,
  buildPlayNotificationPatch,
  googleReceiptState,
  PLAY_NOTIFICATION_TYPES,
  playNotificationTransition,
} from "./googleSubscriptionRow.ts";
import { isStoredSubscriptionStatus } from "./subscriptionStatus.ts";

const REPO = new URL("../../../", import.meta.url);
// Past dates on purpose: nothing here depends on the real clock.
const NOW = new Date(Date.UTC(2026, 10, 1, 12, 0, 0));
const DAY = 86_400_000;
const ms = (offsetDays: number) => String(NOW.getTime() + offsetDays * DAY);

// --- receipt state, unchanged apart from where it lives ---------------------

Deno.test("googleReceiptState keeps the old rules", () => {
  const now = NOW.getTime();
  assertEquals(googleReceiptState({ expiryTimeMillis: ms(-1) }, now), "expired");
  assertEquals(googleReceiptState({ expiryTimeMillis: ms(5), cancelReason: 0 }, now), "canceled");
  assertEquals(googleReceiptState({ cancelReason: 1 }, now), "expired");
  assertEquals(googleReceiptState({ expiryTimeMillis: ms(5), paymentState: 0 }, now), "past_due");
  assertEquals(googleReceiptState({ expiryTimeMillis: ms(5), paymentState: 2 }, now), "trialing");
  assertEquals(googleReceiptState({ expiryTimeMillis: ms(5), paymentState: 1 }, now), "active");
  // cancelReason null is "not cancelled", as Google's JSON can send it.
  assertEquals(googleReceiptState({ expiryTimeMillis: ms(5), cancelReason: null }, now), "active");
});

Deno.test("an expired receipt row is stored as canceled with canceled_at", () => {
  const row = buildGoogleReceiptRow({
    userId: "u1",
    purchaseToken: "tok",
    productId: "insider_monthly",
    purchase: { expiryTimeMillis: ms(-1), startTimeMillis: ms(-31), orderId: "GPA.1" },
    planId: "p1",
    now: NOW,
  });
  assertEquals(row.status, "canceled");
  assertEquals(row.canceled_at, NOW.toISOString());
  // The columns that travelled with the refused status are still written.
  assertEquals(row.current_period_end, new Date(Number(ms(-1))).toISOString());
  assertEquals(row.current_period_start, new Date(Number(ms(-31))).toISOString());
  assertEquals(row.google_order_id, "GPA.1");
  assertEquals(row.plan_id, "p1");
  assertEquals(row.platform, "android");
});

Deno.test("a live receipt row leaves canceled_at alone and omits a missing plan", () => {
  const row = buildGoogleReceiptRow({
    userId: "u1",
    purchaseToken: "tok",
    productId: "vip_monthly",
    purchase: { expiryTimeMillis: ms(20), paymentState: 1 },
    planId: null,
    now: NOW,
  });
  assertEquals(row.status, "active");
  assertFalse("canceled_at" in row);
  assertFalse("plan_id" in row);
  assertEquals(row.cancel_at_period_end, false);
  assertEquals(row.google_order_id, null);
});

// --- notifications ------------------------------------------------------------

Deno.test("every RTDN type patches with a stored status or none", () => {
  for (const type of [...Object.values(PLAY_NOTIFICATION_TYPES), "UNKNOWN_99"]) {
    const patch = buildPlayNotificationPatch({
      transition: playNotificationTransition(type),
      purchase: { expiryTimeMillis: ms(-1), orderId: "GPA.2" },
      subscriptionId: "insider_monthly",
      now: NOW,
    });
    if ("status" in patch) assert(isStoredSubscriptionStatus(patch.status), `${type}: ${patch.status}`);
  }
});

Deno.test("SUBSCRIPTION_EXPIRED is stored as canceled with canceled_at", () => {
  const transition = playNotificationTransition("SUBSCRIPTION_EXPIRED");
  assertEquals(transition.nextState, "expired");
  const patch = buildPlayNotificationPatch({
    transition,
    purchase: { expiryTimeMillis: ms(-1) },
    subscriptionId: "insider_monthly",
    planId: "p1",
    now: NOW,
  });
  assertEquals(patch.status, "canceled");
  assertEquals(patch.canceled_at, NOW.toISOString());
  assertEquals(patch.current_period_end, new Date(Number(ms(-1))).toISOString());
  assertEquals(patch.plan_id, "p1");
  assertFalse("cancel_at_period_end" in patch);
});

Deno.test("SUBSCRIPTION_CANCELED leaves status alone; a failed fetch still patches", () => {
  const patch = buildPlayNotificationPatch({
    transition: playNotificationTransition("SUBSCRIPTION_CANCELED"),
    purchase: null,
    subscriptionId: "insider_monthly",
    now: NOW,
  });
  assertFalse("status" in patch);
  assertFalse("canceled_at" in patch);
  assertFalse("current_period_end" in patch);
  assertEquals(patch.cancel_at_period_end, true);
  assertEquals(patch.google_product_id, "insider_monthly");
});

// --- contract: both Android writers build their write here --------------------

Deno.test("validate-android-receipt writes buildGoogleReceiptRow's row", async () => {
  const src = await Deno.readTextFile(new URL("supabase/functions/validate-android-receipt/index.ts", REPO));
  assert(src.includes("from '../_shared/googleSubscriptionRow.ts'"));
  assert(/const subscriptionData = buildGoogleReceiptRow\(\{/.test(src));
  assertFalse(/(=|:|return)\s*'expired'/.test(src), "the writer spells the refused status itself");
});

Deno.test("play-rtdn-webhook patches with buildPlayNotificationPatch and answers 500 on a failed update", async () => {
  const src = await Deno.readTextFile(new URL("supabase/functions/play-rtdn-webhook/index.ts", REPO));
  assert(src.includes("from '../_shared/googleSubscriptionRow.ts'"));
  assert(/const update = buildPlayNotificationPatch\(\{/.test(src));
  assertFalse(/(=|:|return)\s*'expired'/.test(src), "the writer spells the refused status itself");
  // The failed update returns before the log row, so Pub/Sub redelivers it
  // and the message is never recorded as 'applied'.
  const failed = src.indexOf("if (updErr) {");
  assert(failed > 0);
  const branch = src.slice(failed, src.indexOf("\n    }\n", failed));
  assert(/return new Response\([\s\S]*status: 500/.test(branch), "a failed update must answer 500");
  assert(failed < src.indexOf("Play RTDN applied"), "'applied' is logged only after the update succeeded");
  assert(failed < src.indexOf("await supabase.from('play_rtdn_log').insert({\n    message_id: messageId,\n    notification_type: typeName"));
});
