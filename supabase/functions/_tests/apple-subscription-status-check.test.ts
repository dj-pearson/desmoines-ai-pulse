// Run with:
//   deno test --allow-read supabase/functions/_tests/apple-subscription-status-check.test.ts
//
// XPLAT-017 (iOS half): every status the two App Store writers can produce is
// accepted by user_subscriptions' real CHECK. Both wrote 'expired', which the
// CHECK refuses, so an expiry failed the whole write: the row kept saying
// 'active' with the old period end, and Restore on a lapsed subscription
// answered 500.
//
// The CHECK is read from the migration that defines it, not copied, so the
// test follows the table if a later change widens it.

import { strict as assert } from "node:assert";
import * as pglite from "npm:@electric-sql/pglite@0.3.15";
import {
  APPLE_HANDLED_NOTIFICATION_TYPES,
  appleNotificationTransition,
  appleReceiptState,
  buildNotificationPatch,
  buildReceiptSubscriptionRow,
} from "../_shared/appleSubscriptionRow.ts";

interface PGlite {
  exec(sql: string): Promise<unknown>;
  query<T = Record<string, unknown>>(sql: string, params?: unknown[]): Promise<{ rows: T[] }>;
}
const PGlite = (pglite as unknown as { PGlite: new () => PGlite }).PGlite;

const TABLE_MIGRATION = new URL(
  "../../migrations/20251126000000_add_newsletter_and_subscriptions.sql",
  import.meta.url,
);

const USER = "00000000-0000-0000-0000-0000000000a1";
const PLAN = "00000000-0000-0000-0000-0000000000f1";
const NOW = new Date(Date.UTC(2026, 11, 6, 12, 0, 0));
const DAY = 86_400_000;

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
      apple_transaction_id text, apple_original_transaction_id text, apple_product_id text,
      current_period_end timestamptz, cancel_at_period_end boolean DEFAULT false,
      canceled_at timestamptz, trial_start timestamptz, trial_end timestamptz,
      created_at timestamptz DEFAULT now(), updated_at timestamptz DEFAULT now()
    );
  `);
  return pg;
}

/** Insert one active iOS row, as the first validation would. */
async function seed(pg: PGlite): Promise<string> {
  const r = await pg.query<{ id: string }>(
    `INSERT INTO public.user_subscriptions (user_id, plan_id, status, platform, apple_original_transaction_id, current_period_end)
     VALUES ($1, $2, 'active', 'ios', '2000000100', $3) RETURNING id`,
    [USER, PLAN, new Date(NOW.getTime() - DAY).toISOString()],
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

const tx = {
  transactionId: "2000000222",
  productId: "prod_U4oa7Cpn0bRnuo",
  purchaseDate: NOW.getTime() - 30 * DAY,
  expiresDate: NOW.getTime() - 2 * DAY,
};

Deno.test("counter-check: the real CHECK refuses 'expired'", async () => {
  const pg = await db();
  const id = await seed(pg);
  await assert.rejects(
    () => update(pg, id, { status: "expired" }),
    /check constraint/,
    "the CHECK no longer refuses 'expired'; the rest of this suite proves nothing",
  );
});

Deno.test("every App Store notification writes a status the CHECK accepts", async () => {
  const subtypes = [undefined, "GRACE_PERIOD", "AUTO_RENEW_DISABLED", "AUTO_RENEW_ENABLED", "VOLUNTARY"];
  let written = 0;
  for (const type of [...APPLE_HANDLED_NOTIFICATION_TYPES, "PRICE_INCREASE"]) {
    for (const subtype of subtypes) {
      const pg = await db();
      const id = await seed(pg);
      const { nextStatus, cancelAtPeriodEnd } = appleNotificationTransition(type, subtype, {
        autoRenewStatus: 0,
      });
      const patch = buildNotificationPatch({
        tx,
        productId: tx.productId,
        nextStatus,
        cancelAtPeriodEnd,
        planId: PLAN,
        now: NOW,
      });
      await update(pg, id, patch); // throws on a CHECK violation
      // The period end travels with the status, so a refused status lost it too.
      assert.equal(
        (await row(pg, id)).current_period_end?.toISOString(),
        new Date(tx.expiresDate).toISOString(),
        `${type}/${subtype ?? "none"}`,
      );
      written++;
    }
  }
  assert.equal(written, (APPLE_HANDLED_NOTIFICATION_TYPES.length + 1) * subtypes.length);
});

Deno.test("EXPIRED and GRACE_PERIOD_EXPIRED end the row as canceled with canceled_at", async () => {
  for (const type of ["EXPIRED", "GRACE_PERIOD_EXPIRED"]) {
    const pg = await db();
    const id = await seed(pg);
    const { nextStatus, cancelAtPeriodEnd } = appleNotificationTransition(type, null, null);
    await update(
      pg,
      id,
      buildNotificationPatch({ tx, productId: tx.productId, nextStatus, cancelAtPeriodEnd, now: NOW }),
    );
    const after = await row(pg, id);
    assert.equal(after.status, "canceled", type);
    assert.equal(after.canceled_at?.toISOString(), NOW.toISOString(), type);
  }
});

Deno.test("validate-ios-receipt: an expired and a live receipt both write", async () => {
  for (const expiresDate of [NOW.getTime() - DAY, NOW.getTime() + 30 * DAY]) {
    const pg = await db();
    const id = await seed(pg);
    const rowToWrite = buildReceiptSubscriptionRow({
      userId: USER,
      status: appleReceiptState(expiresDate, NOW.getTime()),
      transactionId: tx.transactionId,
      appleOriginalId: "2000000100",
      tx: { ...tx, expiresDate },
      planId: PLAN,
      now: NOW,
    });
    await update(pg, id, rowToWrite);
    const after = await row(pg, id);
    const expired = expiresDate < NOW.getTime();
    assert.equal(after.status, expired ? "canceled" : "active");
    assert.equal(after.canceled_at === null, !expired);
  }
});
