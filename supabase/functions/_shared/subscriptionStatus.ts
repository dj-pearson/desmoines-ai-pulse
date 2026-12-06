/**
 * The statuses user_subscriptions can hold, and how a store's state becomes one
 * of them (XPLAT-017).
 *
 * user_subscriptions.status has had one CHECK since the table was created
 * (20251126000000_add_newsletter_and_subscriptions.sql):
 *   CHECK (status IN ('active', 'canceled', 'past_due', 'trialing', 'paused'))
 * No migration has widened it. Writers that wrote 'expired' had the whole
 * UPDATE rejected (23514), so the period end, cancel flag and plan id that
 * travelled with it were lost too and the row kept saying 'active'.
 *
 * 'expired' is a real store state (Apple EXPIRED / GRACE_PERIOD_EXPIRED, a
 * receipt whose expiresDate has passed, Google SUBSCRIPTION_EXPIRED). It is
 * stored as 'canceled' with canceled_at set: the subscription has ended and
 * will not bill again, which is what every reader of 'canceled' assumes, and
 * canceled_at is what the win-back policy (subscription-lifecycle/policy.ts)
 * needs before it will consider the member. Entitlement does not depend on it:
 * subscription_row_entitled() grants nothing for 'canceled'.
 *
 * No constraint changes and no existing row is rewritten; this only stops new
 * writes from being refused.
 */

export const STORED_SUBSCRIPTION_STATUSES = [
  'active',
  'canceled',
  'past_due',
  'trialing',
  'paused',
] as const;

export type StoredSubscriptionStatus = typeof STORED_SUBSCRIPTION_STATUSES[number];

/** What a store can report. Everything but 'expired' is stored as itself. */
export type ProviderSubscriptionState = StoredSubscriptionStatus | 'expired';

export interface StoredStatusColumns {
  status: StoredSubscriptionStatus;
  canceled_at?: string;
}

export function isStoredSubscriptionStatus(value: unknown): value is StoredSubscriptionStatus {
  return typeof value === 'string' &&
    (STORED_SUBSCRIPTION_STATUSES as readonly string[]).includes(value);
}

/**
 * The status columns to spread into a user_subscriptions write. 'expired'
 * becomes 'canceled' with canceled_at = now; every other state passes through
 * and leaves canceled_at alone.
 */
export function storedStatusColumns(
  state: ProviderSubscriptionState,
  now: Date,
): StoredStatusColumns {
  if (state === 'expired') return { status: 'canceled', canceled_at: now.toISOString() };
  return { status: state };
}
