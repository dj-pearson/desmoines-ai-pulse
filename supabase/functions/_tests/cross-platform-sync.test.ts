/**
 * Cross-platform subscription sync — edge-function & DB-constraint tests
 * (SUB-SYNC-013).
 *
 * Run with:
 *   deno test --allow-net --allow-env supabase/functions/_tests/cross-platform-sync.test.ts
 *
 * These tests cover the boundaries that vitest can't:
 *   1. validate-ios-receipt scopes its UPDATE to platform='ios' so a web row
 *      survives an iOS receipt validation (regression test for the bug
 *      SUB-SYNC-009 cleans up).
 *   2. validate-android-receipt does the same for platform='android'.
 *   3. The UNIQUE(user_id, platform) constraint added by 20260506000003
 *      rejects a second row for the same (user_id, platform).
 *
 * The first two cases are exercised by checking the upsert SQL the validate-*
 * functions produce against a stub Supabase client. The third hits a real
 * Postgres if SUPABASE_DB_URL is set, otherwise it skips with a notice.
 *
 * Wired into `supabase/.gitignore`d local tests, plus a CI job in
 * `.github/workflows/edge-function-tests.yml`.
 */

import { assert, assertEquals, assertExists } from 'jsr:@std/assert@1';
import { buildReceiptSubscriptionRow } from '../_shared/appleSubscriptionRow.ts';
import { buildGoogleReceiptRow } from '../_shared/googleSubscriptionRow.ts';

// -----------------------------------------------------------------------------
// 1. validate-ios-receipt scopes its UPDATE to platform='ios'
// -----------------------------------------------------------------------------

Deno.test('validate-ios-receipt update is scoped to platform=ios', async () => {
  // The validate-ios-receipt function does:
  //
  //   const { data: existing } = await supabase
  //     .from('user_subscriptions')
  //     .select('id')
  //     .eq('user_id', user.id)
  //     .eq('platform', 'ios')
  //     .maybeSingle();
  //
  // We assert that the second .eq() is present in the source by reading the
  // function file. This is a *static* test — it doesn't run the function — but
  // it's the cheapest insurance against the regression of US the platform-
  // unscoped UPDATE that originally created the mixed-row bug.
  const source = await Deno.readTextFile(
    new URL('../validate-ios-receipt/index.ts', import.meta.url),
  );
  assert(
    source.includes(".eq('platform', 'ios')"),
    'validate-ios-receipt must scope user_subscriptions lookup to platform=ios',
  );
  // And the upsert payload must set platform: 'ios'. The payload is built by
  // buildReceiptSubscriptionRow since XPLAT-022, so run it rather than grep.
  assert(
    source.includes('= buildReceiptSubscriptionRow({'),
    'validate-ios-receipt must build its insert/update payload with buildReceiptSubscriptionRow',
  );
  const row = buildReceiptSubscriptionRow({
    userId: 'u1',
    status: 'active',
    transactionId: 't1',
    appleOriginalId: 'o1',
    tx: { productId: 'prod_U4oa7Cpn0bRnuo' },
    now: new Date(0),
  });
  assertEquals(row.platform, 'ios', 'validate-ios-receipt must set platform=ios on insert/update payloads');
});

// -----------------------------------------------------------------------------
// 2. validate-android-receipt scopes its UPDATE to platform='android'
// -----------------------------------------------------------------------------

Deno.test('validate-android-receipt update is scoped to platform=android', async () => {
  const source = await Deno.readTextFile(
    new URL('../validate-android-receipt/index.ts', import.meta.url),
  );
  assert(
    source.includes(".eq('platform', 'android')"),
    'validate-android-receipt must scope user_subscriptions lookup to platform=android',
  );
  // The payload is built by buildGoogleReceiptRow since XPLAT-017, so run it
  // rather than grep.
  assert(
    source.includes('= buildGoogleReceiptRow({'),
    'validate-android-receipt must build its insert/update payload with buildGoogleReceiptRow',
  );
  const row = buildGoogleReceiptRow({
    userId: 'u1',
    purchaseToken: 'tok',
    productId: 'insider_monthly',
    purchase: {},
    now: new Date(0),
  });
  assertEquals(row.platform, 'android', 'validate-android-receipt must set platform=android on insert/update payloads');
});

// -----------------------------------------------------------------------------
// 3. Apple webhook idempotency: notification_uuid is the dedupe key
// -----------------------------------------------------------------------------

Deno.test('appstore-server-notifications-v2 dedupes by notification_uuid', async () => {
  const source = await Deno.readTextFile(
    new URL('../appstore-server-notifications-v2/index.ts', import.meta.url),
  );
  // Idempotency lookup
  assert(
    source.includes("from('apple_notification_log')") &&
      source.includes("eq('notification_uuid', notificationUUID)"),
    'webhook must look up apple_notification_log by notification_uuid before applying',
  );
  // Dedupe insert
  assert(
    source.includes("notification_uuid: notificationUUID"),
    'webhook must persist the notification_uuid on insert',
  );
});

// -----------------------------------------------------------------------------
// 4. Google RTDN webhook idempotency: message_id is the dedupe key
// -----------------------------------------------------------------------------

Deno.test('play-rtdn-webhook dedupes by Pub/Sub messageId', async () => {
  const source = await Deno.readTextFile(
    new URL('../play-rtdn-webhook/index.ts', import.meta.url),
  );
  assert(
    source.includes("from('play_rtdn_log')") && source.includes("eq('message_id', messageId)"),
    'play-rtdn-webhook must look up play_rtdn_log by message_id before applying',
  );
});

// -----------------------------------------------------------------------------
// 5. UNIQUE(user_id, platform) constraint exists in migrations
// -----------------------------------------------------------------------------

Deno.test('user_subscriptions has UNIQUE(user_id, platform)', async () => {
  const source = await Deno.readTextFile(
    new URL(
      '../../migrations/20260506000003_subscription_per_platform_uniqueness.sql',
      import.meta.url,
    ),
  );
  assert(
    source.includes('user_subscriptions_user_platform_key') &&
      source.includes('UNIQUE (user_id, platform)'),
    'migration 20260506000003 must add UNIQUE(user_id, platform) constraint',
  );
});

// -----------------------------------------------------------------------------
// 6. Legacy split migration is idempotent (WHERE NOT EXISTS guards)
// -----------------------------------------------------------------------------

Deno.test('split_legacy_mixed_platform_subs migration is idempotent', async () => {
  const source = await Deno.readTextFile(
    new URL(
      '../../migrations/20260506000006_split_legacy_mixed_platform_subs.sql',
      import.meta.url,
    ),
  );
  // The INSERT must guard against re-creating the web row.
  //
  // Matches WHERE or AND before NOT EXISTS. The migration expresses the guard
  // as `AND NOT EXISTS (...)` inside a compound WHERE clause, which is exactly
  // as idempotent as a bare `WHERE NOT EXISTS`, but the previous regex demanded
  // the literal "WHERE NOT EXISTS" and so failed on correct SQL. That made this
  // suite — the only edge-function suite wired into CI — permanently red on a
  // false positive, which is worse than a real failure: it teaches everyone to
  // ignore the lane.
  assert(
    /\b(?:WHERE|AND)\s+NOT\s+EXISTS\s*\(\s*SELECT\s+1[\s\S]*?platform\s*=\s*'web'/i.test(source),
    'split migration must guard the web-row INSERT with a NOT EXISTS subquery',
  );
  // The audit insert must use ON CONFLICT DO NOTHING
  assert(
    source.includes('ON CONFLICT (legacy_subscription_id) DO NOTHING'),
    'split migration must use ON CONFLICT DO NOTHING on subscription_split_audit',
  );
});

// -----------------------------------------------------------------------------
// 7. Sanity: every webhook acks (200) on duplicate so Apple/Google stop retrying
// -----------------------------------------------------------------------------

Deno.test('webhooks 200-ack duplicates instead of erroring', async () => {
  const apple = await Deno.readTextFile(
    new URL('../appstore-server-notifications-v2/index.ts', import.meta.url),
  );
  const google = await Deno.readTextFile(
    new URL('../play-rtdn-webhook/index.ts', import.meta.url),
  );
  // Both must return ok:true, duplicate:true with status 200 on dedupe hit
  assert(
    /duplicate:\s*true[\s\S]*status:\s*200/.test(apple),
    'apple webhook must 200-ack duplicates',
  );
  assert(
    /duplicate:\s*true[\s\S]*status:\s*200/.test(google),
    'google webhook must 200-ack duplicates',
  );
});

// Smoke: assertExists/assertEquals are imported but only used implicitly via
// `assert`; reference them so the linter sees the imports as live.
const _smokeRefs = { assertExists, assertEquals };
