// Run with:
//   deno test --allow-read supabase/functions/_tests/play-subscription-status-check.test.ts
//
// XPLAT-017 (Android half): every status the two Google Play writers can
// produce is accepted by user_subscriptions' real CHECK. Both wrote 'expired',
// which the CHECK refuses, so an expiry failed the whole write: the row kept
// saying 'active' with the old period end, Restore on a lapsed plan answered
// 500, and play-rtdn-webhook logged the message 'applied' anyway.
//
// The CHECK is read from the migration that defines it, not copied, so the
// test follows the table if a later change widens it.

import { strict as assert } from "node:assert";
import * as pglite from "npm:@electric-sql/pglite@0.3.15";
import {
  buildGoogleReceiptRow,
  buildPlayNotificationPatch,
  type GooglePurchaseState,
  PLAY_NOTIFICATION_TYPES,
  playNotificationTransition,
} from "../_shared/googleSubscriptionRow.ts";

interface PGlite {
  exec(sql: string): Promise<unknown>;
  query<T = Record<string, unknown>>(sql: string, params?: unknown[]): Promise<{ rows: T[] }>;
}
const PGlite = (pglite as unknown as { PGlite: new () => PGlite }).PGlite;

const TABLE_MIGRATION = new URL(
  "../../migrations/20251126000000_add_newsletter_and_subscriptions.sql",
  import.meta.url,
);

const USER = "00000000-0000-0000-0000-0000000000b1";
const PLAN = "00000000-0000-0000-0000-0000000000f2";
// Past dates on purpose: nothing here depends on the real clock.
const NOW = new Date(Date.UTC(2026, 10, 1, 12, 0, 0));
const DAY = 86_400_000;
const ms = (offsetDays: number) => String(NOW.getTime() + offsetDays * DAY);

async function statusCheck(): Promise<string> {
  const sql = await Deno.readTextFile(TABLE_MIGRATION);
  const table = sql.slice(sql.indexOf("CREATE TABLE IF NOT EXISTS public.user_subscriptions"));
  const match = table.match(/status TEXT DEFAULT 'active' (CHECK \(status IN \([^)]*\)\))/);
  assert.ok(match, "the user_subscriptions status CHECK was not found in its migration");
  return match[1];
}

async function db(): Promise<PGlite> {
  const pg = new PGlite();
  await pg.exec(`
    CREATE TABLE public.user_subscriptions (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      user_id uuid NOT NULL,
      plan_id uuid,
      status text DEFAULT 'active' ${await statusCheck()},
      platform text NOT NULL DEFAULT 'web',
      google_purchase_token text, google_product_id text, google_order_id text,
      current_period_start timestamptz, current_period_end timestamptz,
      cancel_at_period_end boolean DEFAULT false, canceled_at timestamptz,
      created_at timestamptz DEFAULT now(), updated_at timestamptz DEFAULT now()
    );
  `);
  return pg;
}

/** One active Android row, as the first validation would leave it. */
async function seed(pg: PGlite): Promise<string> {
  const r = await pg.query<{ id: string }>(
    `INSERT INTO public.user_subscriptions (user_id, plan_id, status, platform, google_purchase_token, current_period_end)
     VALUES ($1, $2, 'active', 'android', 'tok-1', $3) RETURNING id`,
    [USER, PLAN, new Date(NOW.getTime() + 3 * DAY).toISOString()],
  );
  return r.rows[0].id;
}

/** Apply a patch the way supabase-js .update(patch).eq('id', id) does. */
async function update(pg: PGlite, id: string, patch: Record<string, unknown>): Promise<void> {
  const cols = Object.keys(patch);
  const sets = cols.map((c, i) => `${c} = $${i + 2}`).join(", ");
  await pg.query(`UPDATE public.user_subscriptions SET ${sets} WHERE id = $1`, [
    id,
    ...cols.map((c) => patch[c]),
  ]);
}

async function row(pg: PGlite, id: string) {
  const r = await pg.query<{ status: string; canceled_at: Date | null; current_period_end: Date | null }>(
    "SELECT status, canceled_at, current_period_end FROM public.user_subscriptions WHERE id = $1",
    [id],
  );
  return r.rows[0];
}

Deno.test("counter-check: the real CHECK refuses 'expired'", async () => {
  const pg = await db();
  const id = await seed(pg);
  await assert.rejects(
    () => update(pg, id, { status: "expired" }),
    /check constraint/,
    "the CHECK no longer refuses 'expired'; the rest of this suite proves nothing",
  );
});

Deno.test("every Play notification type writes a status the CHECK accepts", async () => {
  const purchase: GooglePurchaseState = { expiryTimeMillis: ms(-1), orderId: "GPA.3" };
  const types = [...Object.values(PLAY_NOTIFICATION_TYPES), "UNKNOWN_99"];
  for (const type of types) {
    const pg = await db();
    const id = await seed(pg);
    const patch = buildPlayNotificationPatch({
      transition: playNotificationTransition(type),
      purchase,
      subscriptionId: "insider_monthly",
      planId: PLAN,
      now: NOW,
    });
    await update(pg, id, patch); // throws on a CHECK violation
    // The period end travels with the status, so a refused status lost it too.
    assert.equal(
      (await row(pg, id)).current_period_end?.toISOString(),
      new Date(Number(purchase.expiryTimeMillis)).toISOString(),
      type,
    );
  }
});

Deno.test("SUBSCRIPTION_EXPIRED ends the row as canceled with canceled_at", async () => {
  const pg = await db();
  const id = await seed(pg);
  await update(
    pg,
    id,
    buildPlayNotificationPatch({
      transition: playNotificationTransition("SUBSCRIPTION_EXPIRED"),
      purchase: { expiryTimeMillis: ms(-1) },
      subscriptionId: "insider_monthly",
      now: NOW,
    }),
  );
  const after = await row(pg, id);
  assert.equal(after.status, "canceled");
  assert.equal(after.canceled_at?.toISOString(), NOW.toISOString());
});

Deno.test("validate-android-receipt: every receipt state writes", async () => {
  const purchases: GooglePurchaseState[] = [
    { expiryTimeMillis: ms(-1) }, // expired
    { cancelReason: 1 }, // cancelled with no expiry: expired
    { expiryTimeMillis: ms(5), cancelReason: 0 }, // canceled, still entitled
    { expiryTimeMillis: ms(5), paymentState: 0 }, // past_due
    { expiryTimeMillis: ms(5), paymentState: 2 }, // trialing
    { expiryTimeMillis: ms(5), paymentState: 1 }, // active
  ];
  const stored: string[] = [];
  for (const purchase of purchases) {
    const pg = await db();
    const id = await seed(pg);
    await update(
      pg,
      id,
      buildGoogleReceiptRow({
        userId: USER,
        purchaseToken: "tok-1",
        productId: "insider_monthly",
        purchase,
        planId: PLAN,
        now: NOW,
      }),
    );
    stored.push((await row(pg, id)).status);
  }
  assert.deepEqual(stored, ["canceled", "canceled", "canceled", "past_due", "trialing", "active"]);
});
