/**
 * What an App Store transaction writes to user_subscriptions, as pure builders
 * shared by validate-ios-receipt and appstore-server-notifications-v2.
 *
 * XPLAT-022: the web trial guard (trialEligibility.ts, read by
 * create-subscription-checkout) counts rows with trial_start set, on any
 * platform. No iOS writer set trial_start, so a member could take the App
 * Store free trial, cancel, and then take the 7-day web trial as well.
 *
 * Apple marks a transaction bought under an offer with `offerType`:
 *   1 introductory, 2 promotional, 3 offer code, 4 win-back.
 * An introductory offer can be a free trial, pay-as-you-go or pay-up-front;
 * `offerDiscountType` says which (App Store Server API 1.10+). Only a free
 * trial is a trial, the same rule PaywallView applies when it shows "7-day
 * free trial" (`introductoryOffer.paymentMode == .freeTrial`). An older
 * payload without offerDiscountType is read as a free trial: that is the only
 * introductory offer this app has configured, and recording a discount as a
 * trial costs one web trial, while missing a trial gives a second free week.
 *
 * A paid transaction contributes no trial columns, so a renewal leaves
 * trial_start and trial_end as they are: erasing them would erase the record
 * the guard reads.
 *
 * The builders exist so a test runs the exact object each function writes
 * instead of reading its source text.
 */

export interface AppleTrialSource {
  offerType?: number | null;
  offerDiscountType?: string | null;
  /** Milliseconds since epoch. */
  purchaseDate?: number | null;
  /** Milliseconds since epoch. */
  expiresDate?: number | null;
}

export interface AppleTrialColumns {
  trial_start?: string;
  trial_end?: string;
}

export const APPLE_OFFER_TYPE_INTRODUCTORY = 1;

function isFiniteMs(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

/** True when the transaction was bought under an introductory free trial. */
export function isAppleFreeTrial(tx: AppleTrialSource | null | undefined): boolean {
  if (!tx || tx.offerType !== APPLE_OFFER_TYPE_INTRODUCTORY) return false;
  const discount = tx.offerDiscountType;
  return discount == null || discount === 'FREE_TRIAL';
}

/**
 * Trial columns to spread into a user_subscriptions write. Empty for anything
 * that is not a free trial, or that has no purchaseDate to anchor it.
 */
export function appleTrialColumns(tx: AppleTrialSource | null | undefined): AppleTrialColumns {
  if (!tx || !isAppleFreeTrial(tx) || !isFiniteMs(tx.purchaseDate)) return {};
  const columns: AppleTrialColumns = { trial_start: new Date(tx.purchaseDate).toISOString() };
  if (isFiniteMs(tx.expiresDate)) columns.trial_end = new Date(tx.expiresDate).toISOString();
  return columns;
}

// ---------------------------------------------------------------------------
// validate-ios-receipt
// ---------------------------------------------------------------------------

export interface AppleReceiptTransaction extends AppleTrialSource {
  productId: string;
}

export interface ReceiptRowInput {
  userId: string;
  status: string;
  /** The transaction id the client sent and Apple confirmed. */
  transactionId: string;
  /** Apple's originalTransactionId, never the client's. */
  appleOriginalId: string;
  tx: AppleReceiptTransaction;
  planId?: string | null;
  now: Date;
}

/** The user_subscriptions row validate-ios-receipt inserts or updates. */
export function buildReceiptSubscriptionRow(input: ReceiptRowInput): Record<string, unknown> {
  const { tx } = input;
  return {
    user_id: input.userId,
    status: input.status,
    apple_transaction_id: input.transactionId,
    apple_original_transaction_id: input.appleOriginalId,
    apple_product_id: tx.productId,
    platform: 'ios',
    current_period_end: isFiniteMs(tx.expiresDate) && tx.expiresDate
      ? new Date(tx.expiresDate).toISOString()
      : null,
    updated_at: input.now.toISOString(),
    ...(input.planId ? { plan_id: input.planId } : {}),
    ...appleTrialColumns(tx),
  };
}

// ---------------------------------------------------------------------------
// appstore-server-notifications-v2
// ---------------------------------------------------------------------------

export interface NotificationTransaction extends AppleTrialSource {
  transactionId?: string;
}

export interface NotificationPatchInput {
  tx: NotificationTransaction | null;
  productId: string | null;
  /** null leaves status as it is. */
  nextStatus: string | null;
  /** null leaves cancel_at_period_end as it is. */
  cancelAtPeriodEnd: boolean | null;
  planId?: string | null;
  now: Date;
}

/** The patch appstore-server-notifications-v2 applies to every matching iOS row. */
export function buildNotificationPatch(input: NotificationPatchInput): Record<string, unknown> {
  const { tx } = input;
  const update: Record<string, unknown> = { updated_at: input.now.toISOString() };
  if (input.nextStatus !== null) update.status = input.nextStatus;
  if (input.cancelAtPeriodEnd !== null) update.cancel_at_period_end = input.cancelAtPeriodEnd;
  if (isFiniteMs(tx?.expiresDate) && tx?.expiresDate) {
    update.current_period_end = new Date(tx.expiresDate).toISOString();
  }
  if (tx?.transactionId) update.apple_transaction_id = tx.transactionId;
  if (input.productId) update.apple_product_id = input.productId;
  if (input.planId) update.plan_id = input.planId;
  return { ...update, ...appleTrialColumns(tx) };
}
