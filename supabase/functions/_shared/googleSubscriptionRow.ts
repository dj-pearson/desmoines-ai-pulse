/**
 * The user_subscriptions writes the two Google Play writers make (XPLAT-017,
 * Android half): validate-android-receipt and play-rtdn-webhook.
 *
 * Both wrote status 'expired' (an expired purchase, SUBSCRIPTION_EXPIRED),
 * which user_subscriptions' CHECK refuses. The whole write failed with it, so
 * the period end, cancel flag and plan id travelling alongside were lost and
 * the row kept saying 'active'. Restore on a lapsed plan answered 500, and the
 * webhook logged the message as 'applied' and answered 200, so Pub/Sub never
 * redelivered it.
 *
 * Status now goes through storedStatusColumns(), so an expiry is stored as
 * 'canceled' with canceled_at, as the App Store writers do
 * (appleSubscriptionRow.ts). The state rules themselves are unchanged apart
 * from that.
 */

import {
  type ProviderSubscriptionState,
  storedStatusColumns,
} from './subscriptionStatus.ts';

/** The fields of a purchases.subscriptions.get response these writes read. */
export interface GooglePurchaseState {
  startTimeMillis?: string;
  expiryTimeMillis?: string;
  paymentState?: number; // 0=pending, 1=received, 2=free_trial, 3=pending_deferred
  cancelReason?: number | null; // 0=user, 1=system, 2=replaced, 3=developer
  orderId?: string;
}

function millisToIso(value: string | undefined): string | null {
  return value ? new Date(parseInt(value, 10)).toISOString() : null;
}

/**
 * What a verified purchase says the subscription is, before it is stored.
 * Moved unchanged from validate-android-receipt's resolveSubscriptionStatus.
 */
export function googleReceiptState(
  purchase: GooglePurchaseState,
  nowMs: number,
): ProviderSubscriptionState {
  const expiryMs = purchase.expiryTimeMillis ? parseInt(purchase.expiryTimeMillis, 10) : 0;

  if (expiryMs && expiryMs < nowMs) return 'expired';

  if (purchase.cancelReason !== undefined && purchase.cancelReason !== null) {
    // Cancelled but not yet expired: still entitled until the period end.
    if (expiryMs && expiryMs > nowMs) return 'canceled';
    return 'expired';
  }

  if (purchase.paymentState === 0) return 'past_due'; // payment pending
  if (purchase.paymentState === 2) return 'trialing'; // free trial
  return 'active';
}

export interface GoogleReceiptRowInput {
  userId: string;
  purchaseToken: string;
  productId: string;
  purchase: GooglePurchaseState;
  planId?: string | null;
  now: Date;
}

/** The row validate-android-receipt updates or inserts. */
export function buildGoogleReceiptRow(input: GoogleReceiptRowInput): Record<string, unknown> {
  const { purchase } = input;
  return {
    user_id: input.userId,
    ...storedStatusColumns(googleReceiptState(purchase, input.now.getTime()), input.now),
    google_purchase_token: input.purchaseToken,
    google_product_id: input.productId,
    google_order_id: purchase.orderId || null,
    platform: 'android',
    current_period_end: millisToIso(purchase.expiryTimeMillis),
    current_period_start: millisToIso(purchase.startTimeMillis),
    cancel_at_period_end: purchase.cancelReason !== undefined && purchase.cancelReason !== null,
    updated_at: input.now.toISOString(),
    ...(input.planId ? { plan_id: input.planId } : {}),
  };
}

/** RTDN subscriptionNotification.notificationType, by number. */
export const PLAY_NOTIFICATION_TYPES: Record<number, string> = {
  1: 'SUBSCRIPTION_RECOVERED',
  2: 'SUBSCRIPTION_RENEWED',
  3: 'SUBSCRIPTION_CANCELED',
  4: 'SUBSCRIPTION_PURCHASED',
  5: 'SUBSCRIPTION_ON_HOLD',
  6: 'SUBSCRIPTION_IN_GRACE_PERIOD',
  7: 'SUBSCRIPTION_RESTARTED',
  8: 'SUBSCRIPTION_PRICE_CHANGE_CONFIRMED',
  9: 'SUBSCRIPTION_DEFERRED',
  10: 'SUBSCRIPTION_PAUSED',
  11: 'SUBSCRIPTION_PAUSE_SCHEDULE_CHANGED',
  12: 'SUBSCRIPTION_REVOKED',
  13: 'SUBSCRIPTION_EXPIRED',
};

export interface PlayNotificationTransition {
  nextState: ProviderSubscriptionState | null;
  cancelAtPeriodEnd: boolean | null;
}

/**
 * What a notification type does to the row. null leaves that column alone.
 * Moved unchanged from play-rtdn-webhook's statusForNotificationType.
 */
export function playNotificationTransition(typeName: string): PlayNotificationTransition {
  switch (typeName) {
    case 'SUBSCRIPTION_PURCHASED':
    case 'SUBSCRIPTION_RENEWED':
    case 'SUBSCRIPTION_RECOVERED':
    case 'SUBSCRIPTION_RESTARTED':
      return { nextState: 'active', cancelAtPeriodEnd: false };
    case 'SUBSCRIPTION_CANCELED':
      // Still entitled until expiry, but will not renew.
      return { nextState: null, cancelAtPeriodEnd: true };
    case 'SUBSCRIPTION_ON_HOLD':
    case 'SUBSCRIPTION_IN_GRACE_PERIOD':
      return { nextState: 'past_due', cancelAtPeriodEnd: null };
    case 'SUBSCRIPTION_PAUSED':
      return { nextState: 'paused', cancelAtPeriodEnd: null };
    case 'SUBSCRIPTION_REVOKED':
      return { nextState: 'canceled', cancelAtPeriodEnd: true };
    case 'SUBSCRIPTION_EXPIRED':
      return { nextState: 'expired', cancelAtPeriodEnd: null };
    default:
      return { nextState: null, cancelAtPeriodEnd: null };
  }
}

export interface PlayNotificationPatchInput {
  transition: PlayNotificationTransition;
  /** null when the Play API fetch failed permanently; the transition still applies. */
  purchase: GooglePurchaseState | null;
  subscriptionId: string;
  planId?: string | null;
  now: Date;
}

/** The update play-rtdn-webhook applies to the matched row. */
export function buildPlayNotificationPatch(input: PlayNotificationPatchInput): Record<string, unknown> {
  const { transition, purchase } = input;
  const update: Record<string, unknown> = { updated_at: input.now.toISOString() };
  if (transition.nextState !== null) {
    Object.assign(update, storedStatusColumns(transition.nextState, input.now));
  }
  if (transition.cancelAtPeriodEnd !== null) update.cancel_at_period_end = transition.cancelAtPeriodEnd;
  const periodEnd = millisToIso(purchase?.expiryTimeMillis);
  if (periodEnd) update.current_period_end = periodEnd;
  if (purchase?.orderId) update.google_order_id = purchase.orderId;
  update.google_product_id = input.subscriptionId;
  if (input.planId) update.plan_id = input.planId;
  return update;
}
