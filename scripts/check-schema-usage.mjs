#!/usr/bin/env node
/**
 * Static audit for Supabase queries that reference a table, column, or RPC
 * which does not exist in the generated schema.
 *
 * WHY THIS EXISTS (WEB-QA-017)
 * PostgREST resolves table/column/function names at request time, so a query
 * naming something that isn't there is not a TypeScript error under this repo's
 * config — the Supabase client types accept a plain string for `.select()`, and
 * hooks routinely cast with `as unknown as` to silence the rest. The failure is
 * invisible: the request 400s with 42703 ("column does not exist"), the hook
 * falls into its catch, and the UI renders its empty state. Nobody sees a bug;
 * the feature simply never worked.
 *
 * This is not hypothetical. A single stale column (`archived_at` in
 * EVENT_LIST_COLUMNS, which lives on archived_events and never on events) took
 * the production homepage's entire events feed to zero rows, and stayed
 * undiagnosed because the error object was logged un-expanded. A subsequent
 * audit of every call site found 14 missing tables, ~30 missing RPCs, and a
 * dozen missing columns — whole modules (CRM, billing, session management,
 * trip-plan persistence) written against a schema that was never deployed.
 *
 * The generated types are the source of truth. If a name is absent there, the
 * query cannot succeed against the database those types were generated from.
 *
 * Deliberately conservative — it reports only what it can prove:
 *   - `.select('*')` and template-literal / variable selects are skipped
 *     (no literal column list to check).
 *   - Embedded resource syntax (`author:profiles(name)`) is parsed for the
 *     relation name but its inner columns are not walked.
 *   - Only `.from()` / `.rpc()` reached on a recognisable supabase client are
 *     considered, so `.from()` on storage buckets and other builders is ignored.
 *
 * Known-pending migrations can be allowlisted below so that code which is
 * correct-but-not-yet-deployed does not block CI.
 *
 * RATCHET: the existing violations are too numerous to fix in one pass, and
 * several need a product decision (write the missing migration, or delete the
 * dead UI?). So this runs as a ratchet, matching the strictNullChecks approach
 * already used in this repo: known findings are frozen in schema-baseline.json
 * and only NEW ones fail the build. Burn the baseline down over time; it must
 * never grow.
 *
 * Usage:
 *   node scripts/check-schema-usage.mjs            # ratchet against baseline
 *   node scripts/check-schema-usage.mjs --all      # report everything, ignore baseline
 *   node scripts/check-schema-usage.mjs --update   # re-freeze the baseline
 *   node scripts/check-schema-usage.mjs --json     # machine-readable
 * Exits 1 if any un-baselined reference is found, or if the baseline holds an
 * entry the scan no longer produces (WEB-QA-047).
 */

import { readFileSync, writeFileSync, readdirSync, statSync, existsSync } from 'node:fs';
import { join, dirname, resolve, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { supabaseKeyHeaders } from './lib/supabaseKeyHeaders.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(__dirname, '..');
const SRC = join(ROOT, 'src');

/**
 * Roots to scan. `src/` was the original scope, but limiting it there let a
 * real bug through: scripts/generate-dynamic-sitemaps.ts queries public.guides,
 * a table that does not exist, and has been failing on every build. Because the
 * generator logs the error and continues, the stale sitemap it failed to
 * rewrite kept shipping — no stack trace, no red build (WEB-SEO-003).
 *
 * Build scripts and edge functions are exactly where a schema mismatch does
 * damage quietly: nobody is watching a browser console, and the failure path is
 * usually a log line next to a `continue`.
 */
const SCAN_ROOTS = [
  SRC,
  join(ROOT, 'scripts'),
  join(ROOT, 'supabase', 'functions'),
];
const TYPES = join(SRC, 'integrations', 'supabase', 'types.ts');
const BASELINE = join(ROOT, 'schema-baseline.json');
const EXTENSIONS = ['.ts', '.tsx', '.mjs'];

/**
 * References that are correct in code but await an unapplied migration.
 * Each entry MUST cite the migration that resolves it. Remove the entry once
 * that migration is applied to production — a stale allowlist silently
 * re-opens the exact bug class this script exists to catch.
 *
 * Omit `column` to allowlist a whole table that the migration creates. Use
 * `{ rpc: '<name>', migration: '...' }` for a function the migration defines -
 * an RPC lands in the generated types the same way a column does, and leaving
 * that case out pushed new functions into schema-baseline.json instead, a file
 * whose own header says it must only ever shrink.
 */
const PENDING_MIGRATIONS = [
  // The bulk corrections notify-event-changes has already reported. Until the
  // migration is applied it reports a burst on every run, as it did before.
  { table: 'event_change_bursts', migration: '20261228002010' },
  // The apps' push tokens. notify-event-changes reads them only when a push
  // secret is set, and a missing table costs the pushes and not the emails.
  { table: 'device_tokens', migration: '20261015000005' },
  // Per-status attendance counts without the attendee list, so the SELECT policy
  // on event_attendance can be restricted to a user's own rows (WEB-SEC-025).
  { rpc: 'event_attendance_tallies', migration: '20260827000002' },
  // The nightly Stripe reconciliation (WEB-BE-062). Until the migration is
  // applied each call is PGRST202 and subscription-reconcile records a FAILED
  // run (the candidate read throws), which is what the window should look like.
  { rpc: 'subscription_reconcile_candidates', migration: '20261122000020' },
  // Signed-out contact messages deleted with the account (WEB-LEGAL-015). Until
  // the migration is applied the call is PGRST202, which delete-user-account
  // reports as contact_submissions in tables_incomplete with complete:false.
  { rpc: 'delete_signed_out_contact_submissions', migration: '20261122000070' },
  { rpc: 'subscription_reconcile_backlog', migration: '20261122000020' },
  { rpc: 'apply_subscription_reconciliation', migration: '20261122000020' },
  { rpc: 'note_subscription_reconcile_check', migration: '20261122000020' },
  // The venue image that lets the crawler stop downloading a near-duplicate per
  // event (WEB-OPS-022). Until it exists, venueImage.ts's read 42703s on every
  // call and falls back to per-event images - the cost this module exists to
  // avoid. Migration 20260827000001 authored it and its own comment says these
  // two sites were parked in schema-baseline.json instead; that was the wrong
  // file, since the baseline is for references with no fix in flight.
  { table: 'known_venues', column: 'image_url', migration: '20260827000001' },
  // Tristate indoor/outdoor classification for weather-aware ranking
  // (WEB-FEAT-022), mirroring the attractions.is_indoor that already ships.
  // useEventIndoorFlags reads it in a SEPARATE request from the events list
  // precisely so this pending window cannot break a page: PostgREST fails the
  // whole query on 42703, so a not-yet-applied column in the list SELECT would
  // blank /events/today rather than just skip the reorder.
  { table: 'events', column: 'is_indoor', migration: '20260908000001' },
  // The article view counter (WEB-BE-056). What it replaces is a client
  // read-modify-write that RLS rejected for every anonymous reader, so
  // view_count has never moved; until this is applied the RPC 404s with
  // PGRST202, which is the same no-op. Fire-and-forget by construction -
  // recordArticleView attaches a rejection handler and returns, so the pending
  // window cannot affect the page the way a missing COLUMN in a SELECT would.
  { rpc: 'increment_article_view', migration: '20260919000010' },
  // Approval publishes (WEB-ADS-008). publish_submission maps a reviewed
  // submission into events; unpublish_submission takes the listing down while
  // an edit is re-reviewed. Both are PGRST202 until applied, and both callers
  // are built for that window: the admin button reports the failure and leaves
  // the submission PENDING rather than marking it approved with nothing
  // published, and the edit path logs and moves on.
  { rpc: 'publish_submission', migration: '20260920000001' },
  { rpc: 'unpublish_submission', migration: '20260920000001' },
  // The link back from a published listing to the submission it came from. Read
  // in a SEPARATE request from the submissions list, for the same reason
  // events.is_indoor above is: PostgREST fails the WHOLE query on 42703, so a
  // not-yet-applied column in the list SELECT would empty an organizer's
  // dashboard rather than just omit one link.
  { table: 'events', column: 'submission_id', migration: '20260920000001' },
  // Self-serve cancel / pause / resume / refund request (WEB-ADS-011 AC2).
  // NOTE FOR WHOEVER READS THIS LIST: these three are here for the record, not
  // because the scanner caught them. useCampaigns calls them through a
  // callCampaignRpc(fn, args) helper, so the name is a variable at the .rpc()
  // call site and this script cannot see it. The "landed" check below still
  // earns the entries: once the types carry these functions it will say so and
  // ask for them to be removed.
  { rpc: 'cancel_campaign', migration: '20260920000003' },
  { rpc: 'set_campaign_paused', migration: '20260920000003' },
  { rpc: 'request_campaign_refund', migration: '20260920000003' },
  // Site visits and page views for /advertise (WEB-ADS-012 AC2). PlatformMetrics
  // calls it alongside the GSC RPC and treats PGRST202 as "no sample", so the
  // pending window shows exactly what the page showed before.
  { rpc: 'get_site_audience_metrics', migration: '20261107000071' },
  { rpc: 'renew_campaign', migration: '20260920000004' },
  // The reminder email's one-click opt-out (WEB-FEAT-059), called by
  // src/lib/reminderOptOut.ts from /unsubscribe?reminder=. Until it is applied
  // the page shows its fixed "something went wrong" copy and the edge function
  // answers 503, so mailbox providers retry the one-click POST.
  { rpc: 'cancel_event_reminders_by_token', migration: '20261108000047' },
  // Whether the signed-in reader's own address is newsletter-unsubscribed, so
  // their event reminders won't be emailed (WEB-FEAT-065). Called by
  // src/lib/reminderEmailSuppression.ts, which answers false on PGRST202, so
  // the reminder card reads as it did before until this is applied.
  { rpc: 'my_reminder_emails_unsubscribed', migration: '20261108000081' },
  // The one-click "turn off saved-search alerts" link (WEB-FEAT-073),
  // called by src/lib/alertsOptOut.ts from /unsubscribe?alerts= and by
  // email-unsubscribe. Until it is applied the page shows its fixed "something
  // went wrong" copy and the edge function answers 503, so mailbox providers
  // retry the one-click POST.
  { rpc: 'disable_event_alerts_by_token', migration: '20261108000098' },
  // When stale restaurant hours were last re-read from Places (WEB-FEAT-079).
  // Only the stale-refresh query in bulk-update-restaurants reads it; apply the
  // migration before deploying that function or the refresh 42703s.
  { table: 'restaurants', column: 'hours_checked_at', migration: '20261108000099' },
  // Business listing claims (WEB-ADS-009). The table read is cast, so only the
  // RPC is visible to this scanner; both are listed so the "landed" check asks
  // for them back once the types carry them. useBusinessClaim treats a 42P01 on
  // the table as "no claim" rather than throwing, so a detail page still
  // renders in the pending window.
  { rpc: 'claim_listing', migration: '20260920000005' },
  { rpc: 'review_business_claim', migration: '20260920000005' },
  // WEB-ADS-047: an admin removes a verified owner with a reason. PGRST202 until
  // applied; the Revoke button reports the error and nothing changes.
  { rpc: 'revoke_business_claim', migration: '20261121000090' },
  // The owner's edit of a verified claim's listing (WEB-ADS-009 AC4), called by
  // useMyBusinessClaims on /business. ClaimedListingEditForm treats PGRST202 as
  // "editing opens once claims are switched on" rather than an error.
  { rpc: 'update_claimed_listing', migration: '20260920000005' },
  { table: 'business_claims', migration: '20260920000005' },
  // The Stripe customer remembered on the profile (WEB-ADS-014 AC6). Until it
  // exists the read 42703s, which create-campaign-checkout logs and falls back
  // from to the email lookup - the behaviour that shipped before this.
  { table: 'profiles', column: 'stripe_customer_id', migration: '20260920000006' },
  // Daily AI quotas and spend ceiling (NON_CORE_REVIEW_2026-09 WP1). guardAi
  // fails open on PGRST202 with a warning, so the four AI endpoints behave as
  // before in the pending window; AiSpendTile says the table is missing.
  { rpc: 'consume_ai_quota', migration: '20261001000001' },
  { rpc: 'settle_ai_usage', migration: '20261001000001' },
  { table: 'ai_usage_daily', migration: '20261001000001' },
  { table: 'ai_global_budget', migration: '20261001000001' },
  // Admin audit writes with the actor taken from auth.uid() (non-core review
  // WP5). src/lib/adminAudit.ts falls back to the direct insert on PGRST202,
  // so no audit row is lost before this is applied.
  { rpc: 'record_admin_audit', migration: '20261005000002' },
  // Email log and suppression list (NON_CORE_REVIEW_2026-09 WP2). sendEmail
  // treats a missing table as "not suppressed" / "not logged" and still sends,
  // so mail keeps flowing in the pending window.
  { table: 'email_suppressions', migration: '20261002000001' },
  { table: 'email_log', migration: '20261002000001' },
  // Notices the database writes for email (WP3). Only send-campaign-emails
  // reads them, and its cron (20261003000007) is ordered after the columns.
  { table: 'campaign_notifications', column: 'email_pending', migration: '20261003000003' },
  { table: 'campaign_notifications', column: 'emailed_at', migration: '20261003000003' },
  // What a checkout actually charged (NON_CORE_REVIEW WP6 item 3). Written by
  // stripe-webhook and verify-campaign-payment in a separate best-effort UPDATE
  // that logs PGRST204 until applied; AdminRefunds retries its list without
  // amount_paid_cents on 42703.
  { table: 'campaigns', column: 'amount_paid_cents', migration: '20261003000001' },
  { table: 'campaigns', column: 'amount_discount_cents', migration: '20261003000001' },
  { table: 'campaigns', column: 'promotion_code', migration: '20261003000001' },
  { table: 'user_subscriptions', column: 'amount_paid_cents', migration: '20261003000001' },
  { table: 'user_subscriptions', column: 'amount_discount_cents', migration: '20261003000001' },
  { table: 'user_subscriptions', column: 'promotion_code', migration: '20261003000001' },
  // Admin pause / resume / cancel (NON_CORE_REVIEW WP3). useAdminCampaigns
  // reports PGRST202 as "not switched on yet" rather than failing silently.
  { rpc: 'admin_set_campaign_status', migration: '20261003000005' },
  // Checked sponsored-listing link (WP3, D12). linkSponsoredListing falls back
  // to the direct insert on PGRST202, so /advertise works in the window.
  { rpc: 'link_sponsored_listing', migration: '20261003000006' },
  // Trip planner generation ledger (IOS-DD-TRIP-PLANNER-06). generate-itinerary
  // only reaches it after the trip_plans preflight passes, which it cannot
  // until the same migration has created trip_plans, so the pending window is
  // the one where the endpoint already refuses with trip_storage_unavailable.
  { table: 'trip_plan_generations', migration: '20261014000001' },
  // Which Apple environment an iOS row came from (WEB-SEC-051).
  // validate-ios-receipt writes it in its own best-effort UPDATE that logs
  // PGRST204 until applied, so the entitlement write never depends on it.
  { table: 'user_subscriptions', column: 'apple_environment', migration: '20261102000001' },
  // The For You RPC with is_sponsored / sponsored_until (WEB-PERF-052). The
  // pending window is safe: useForYouRail falls back to v1 plus the follow-up
  // events read on PGRST202 and stops asking for v2 for the session.
  { rpc: 'get_personalized_recommendations_v2', migration: '20261102000002' },
  // The public shared-plan page (WEB-SHARE-002). Until applied the call is
  // PGRST202 and /trips/shared/:code shows its "couldn't load" state with a
  // link to the planner; nothing else reads it.
  { rpc: 'get_shared_trip', migration: '20261220000010' },
  // "Copy this plan" on the shared-plan page (WEB-SHARE-004). Until applied
  // the call is PGRST202, the button reports "We couldn't copy this plan" and
  // nothing is written; the shared plan itself still reads.
  { rpc: 'copy_shared_trip', migration: '20261220000040' },
  // One-click marketing unsubscribe for members with no newsletter row
  // (WEB-ADS-035). email-unsubscribe's ?account= branch and /unsubscribe
  // (src/lib/tokenOptOut.ts) call it, and no email carries an ?account= link
  // until the sender slice, so the pending window answers 503 or the page's
  // fixed error copy to a request nobody sends.
  { rpc: 'marketing_unsubscribe_by_token', migration: '20261108000104' },
  // The sender half of WEB-ADS-035: sendNurtureEmail mints a member's token
  // through it. The pending window is safe because the call is non-fatal: it
  // errors, the email keeps the sign-in-or-mailto footer, and no ?account=
  // link is written until the function answers.
  { rpc: 'ensure_marketing_unsubscribe_token', migration: '20261108000104' },
  // One-click outreach opt-out for crm_leads prospects (AOS-PROSPECT-009).
  // email-unsubscribe's ?outreach= branch and /unsubscribe call it. No email
  // carries an ?outreach= link until ensure_outreach_unsubscribe_token below has
  // answered, and that needs the same migration, so the pending window answers
  // 503 or the page's fixed error copy to a request nobody sends.
  { rpc: 'outreach_unsubscribe_by_token', migration: '20261115000101' },
  // The sender half of AOS-PROSPECT-009: both outreach senders mint the lead's
  // token through it before each step and DO NOT SEND without one, so in the
  // pending window outreach is halted, not sent with a dead opt-out link.
  // Apply the migration before deploying agent-runner or agent-outreach.
  { rpc: 'ensure_outreach_unsubscribe_token', migration: '20261115000101' },
  // WEB-FEAT-102 / WEB-BE-064: the closure queue and the visitor report.
  // Until applied, the report control shows its retry error and the admin
  // queue shows "Could not load", never an empty queue.
  { table: 'restaurant_closure_reviews', migration: '20261121000010' },
  // WEB-BE-074: the recent-merges list reads what each merge copied and which
  // claims it moved, and the on-demand merge asks for the survivor rule. Until
  // applied, the list shows "Could not load recent merges" (42703) and the form
  // says the suggestion could not be loaded; merging itself still works.
  { table: 'content_merges', column: 'filled_columns', migration: '20261121000080' },
  { table: 'content_merges', column: 'moved_claims', migration: '20261121000080' },
  { rpc: 'suggest_merge_survivor', migration: '20261121000080' },
  // WEB-BE-064: bulk-update-restaurants' placeLookup mode orders by and stamps
  // this column. Until applied, that mode 42703s and the run is recorded as
  // failed; the hours refresh does not read it.
  { table: 'restaurants', column: 'place_lookup_checked_at', migration: '20261121000010' },
  { table: 'restaurants', column: 'promotion_hold_reason', migration: '20261121000010' },
  // WEB-BE-075: history is admin-read; content_changed_at is an optional
  // detail column (dropped and retried on 42703 until applied).
  { table: 'restaurant_changes', migration: '20261121000110' },
  { table: 'restaurants', column: 'content_changed_at', migration: '20261121000110' },
  // WEB-BE-077: optional detail columns, dropped and retried until applied.
  { table: 'restaurants', column: 'description_source', migration: '20261121000160' },
  { table: 'restaurants', column: 'geo_generated_at', migration: '20261121000160' },
  { rpc: 'report_restaurant_closed', migration: '20261121000030' },
  { rpc: 'resolve_closure_review', migration: '20261121000030' },
  // WEB-BE-069: restaurant field locks. ContentEditDialog reads locked_fields
  // in its own request (never in the admin list select) and calls the RPC after
  // a save has succeeded, so until the migration is applied the dialog says
  // "Field locks unavailable" and the save warns that the edit is unlocked;
  // neither blocks an edit. bulk-update-restaurants retries its selects
  // without the column.
  { table: 'restaurants', column: 'locked_fields', migration: '20261121000070' },
  { rpc: 'set_restaurant_field_locks', migration: '20261121000070' },
  // WEB-ADS-048: the owner's closed / reopened report. Until applied, the
  // control says it can't be sent yet and points to email (PGRST202).
  { rpc: 'report_owner_listing_status', migration: '20261121000150' },
  // WEB-FEAT-104: when a deal was created or last re-confirmed. The public
  // reads in useDeals.ts and DealManager's list retry without the column on
  // 42703, so the pending window costs the 90-day rule, not the deals.
  { table: 'deals', column: 'last_confirmed_at', migration: '20261121000100' },
  // WEB-BE-070: Google's review count, the rating's check date and who
  // supplied price_range. The detail page reads them as optional columns
  // (dropped and retried on 42703), the edge shell has a select tier without
  // them, and the admin Places insert and bulk-update-restaurants retry
  // without them, so the pending window costs the new facts and nothing else.
  { table: 'restaurants', column: 'google_review_count', migration: '20261121000130' },
  { table: 'restaurants', column: 'google_rating_checked_at', migration: '20261121000130' },
  { table: 'restaurants', column: 'price_range_source', migration: '20261121000130' },
  { table: 'restaurants', column: 'price_range_source_at', migration: '20261121000130' },
  // WEB-FEAT-103: hide in place of delete. Apply the migration before
  // deploying generate-sitemaps, regenerate-sitemaps and the three promotion
  // readers (social-daily-poster, social-media-manager, assemble-weekly-digest,
  // through applyPromotableRestaurantFilters), which filter on hidden_at and
  // would 42703 without it. Until then the admin Hide button
  // reports PGRST202 and changes nothing, and the detail page's removed-listing
  // lookup answers null, so it shows its ordinary not-found.
  { table: 'restaurants', column: 'hidden_at', migration: '20261121000140' },
  // WEB-FEAT-105: the booking-link worklist. Both are in production (anon read
  // 2026-12-22); types.ts has not been regenerated since.
  { table: 'restaurants', column: 'reservable', migration: '20260909000001' },
  { table: 'restaurants', column: 'reservation_url', migration: '20260909000001' },
  { rpc: 'hide_restaurant', migration: '20261121000140' },
  { rpc: 'unhide_restaurant', migration: '20261121000140' },
  { rpc: 'get_removed_restaurant', migration: '20261121000140' },
  // WEB-BE-076: the hub's default-sort search orders by text relevance through
  // this RPC, and falls back to the table (ordered by name) on PGRST202.
  { rpc: 'search_restaurants_by_relevance', migration: '20261121000170' },
  // WEB-ADS-042: sign-up and subscription source. The RPC call logs PGRST202
  // and moves on, the checkout's profile read falls back to no source, and the
  // webhook writes its columns in a separate UPDATE that only logs a failure.
  { rpc: 'record_signup_source', migration: '20261221150010' },
  { table: 'profiles', column: 'signup_utm_source', migration: '20261221150010' },
  { table: 'profiles', column: 'signup_utm_medium', migration: '20261221150010' },
  { table: 'profiles', column: 'signup_utm_campaign', migration: '20261221150010' },
  // The admin breakdown of the same labels. Until applied, the panel on the
  // funnel tab says the function is not installed instead of showing zeroes.
  { rpc: 'get_subscription_source_breakdown', migration: '20261222160010' },
  // WEB-SHARE-005: "Who's in?" polls. useSharePoll surfaces PGRST202 as
  // kind 'unavailable' until the migration is applied.
  { rpc: 'create_share_poll', migration: '20261220000020' },
  { rpc: 'get_share_poll', migration: '20261220000020' },
  { rpc: 'cast_share_poll_vote', migration: '20261220000020' },
  // WEB-SHARE-006: the plan summary on a trip poll. useSharePollTrip throws
  // on PGRST202 and the page shows the poll title alone, as before.
  { rpc: 'get_share_poll_trip', migration: '20261220000060' },
  // restaurants.business_status (20260919000009) was here. SEO-054 confirmed it
  // and hours_json in production on 2026-10-01 and added both to types.ts.
  // The review queue restaurant-discovery fills (WEB-BE-088). Until it is
  // applied the function's first read fails and it stops before any paid call.
  { table: 'restaurant_candidates', migration: '20261221080010' },
  // /admin/restaurant-candidates. Until it is applied each click is PGRST202:
  // the page says the migration is missing and nothing is written.
  { rpc: 'approve_restaurant_candidate', migration: '20261222150010' },
  { rpc: 'reject_restaurant_candidate', migration: '20261222150010' },
  { rpc: 'undo_restaurant_candidate_rejection', migration: '20261224170010' },
  // LEAP-001: the digest's sponsor slot. Until applied, the digest reads
  // PGRST202 as "no sponsor", and checkout never makes the claim, because no
  // campaign can hold a placement the enum doesn't have.
  { table: 'newsletter_sponsor_issues', migration: '20261221180011' },
  { rpc: 'claim_newsletter_sponsor_issue', migration: '20261221180011' },
  { rpc: 'newsletter_sponsor_for_issue', migration: '20261221180011' },
  // The digest's tracked sponsor link. Until applied it lands on the home page
  // and counts nothing.
  { rpc: 'newsletter_sponsor_click_target', migration: '20261224120010' },
  { table: 'ad_clicks', column: 'newsletter_campaign_id', migration: '20261224120010' },
  // /advertise reads PGRST202 as "not on sale" and shows nothing.
  { rpc: 'newsletter_sponsor_offer', migration: '20261223120010' },
  // Events past their end date (WEB-BE-080). Until it is applied the call is
  // PGRST202 and cleanup-old-events selects by start date, which is what the
  // purge function in force then deletes by.
  { rpc: 'stale_events', migration: '20261222140010' },
  // Approved venue organizers skip the queue (LEAP-003). Until it is applied
  // the call is PGRST202, which triage reads as "not an organizer". For the
  // record: publishChecked passes the name as an argument, so the scanner
  // cannot see the call.
  { rpc: 'publish_organizer_submission', migration: '20261223130010' },
  // Cancelled and postponed events (WEB-BE-082). Until it is applied each read
  // is a separate request that yields nothing (useEventStatuses) or is retried
  // without the column (useEventBySlug), and the scrapers skip the write.
  { table: 'events', column: 'event_status', migration: '20261223150010' },
  // Old dated event URLs (WEB-BE-082). The last lookup in useEventBySlug; until
  // it is applied the 42703 reads as "nothing moved" and the page is the same
  // not-found it was.
  { table: 'events', column: 'previous_days', migration: '20261224110010' },
];

const isPending = (table, column) =>
  PENDING_MIGRATIONS.some(
    (p) => p.table === table && (p.column === undefined || p.column === column),
  );

const isPendingRpc = (fn) => PENDING_MIGRATIONS.some((p) => p.rpc === fn);

// ---------------------------------------------------------------------------
// Schema extraction
// ---------------------------------------------------------------------------

/**
 * Parse the generated types by indentation. The file is machine-generated and
 * rigidly formatted: `public:` at 2 spaces, section keys at 4, entity names at
 * 6, `Row:` at 8, and column names at 10.
 */
function parseSchema() {
  const lines = readFileSync(TYPES, 'utf8').split('\n');

  const tables = new Map(); // name -> Set<column>
  const functions = new Set();
  // WEB-QA-034. An embed (`author:profiles(name)`) is resolved by PostgREST
  // through a FOREIGN KEY, and it answers one it cannot resolve with PGRST200
  // - failing the whole query, not just the embed. The generated types record
  // every FK the database has, so absence here is absence there.
  const relationships = new Map(); // table -> Set<referencedRelation>
  const fkColumns = new Map(); // table -> Set<column that IS a foreign key>
  const foreignKeyNames = new Set(); // every constraint name an embed may hint

  let section = null; // 'Tables' | 'Views' | 'Functions'
  let entity = null;
  let inRow = false;
  let seenPublic = false;

  for (const line of lines) {
    if (/^ {2}public: \{/.test(line)) {
      // The file declares `public` twice (Database, then the helper block).
      // Only the first carries the real definitions.
      if (seenPublic) break;
      seenPublic = true;
      continue;
    }
    if (!seenPublic) continue;

    const sectionMatch = /^ {4}(Tables|Views|Functions|Enums|CompositeTypes): \{/.exec(line);
    if (sectionMatch) {
      section = sectionMatch[1];
      entity = null;
      inRow = false;
      continue;
    }

    // `name: {` OR a bare `name:` whose body starts on the next line. The
    // codegen emits OVERLOADED functions as a union:
    //       get_active_ads:
    //         | { Args: ...; Returns: ... }
    //         | { Args: ...; Returns: ... }
    // so requiring ` {` on the same line made every overloaded function
    // invisible, and this script then reported it as "no such function in
    // the generated schema". get_active_ads, fuzzy_search_events,
    // fuzzy_search_restaurants and calculate_campaign_pricing were all
    // baselined that way while existing in production the whole time.
    // \s*$ also tolerates the trailing CR of a CRLF checkout.
    const entityMatch = /^ {6}(\w+):(?: \{| *\r?$)/.exec(line);
    if (entityMatch) {
      entity = entityMatch[1];
      inRow = false;
      if (section === 'Functions') functions.add(entity);
      // Views expose a Row just like tables and are queryable via .from().
      if ((section === 'Tables' || section === 'Views') && !tables.has(entity)) {
        tables.set(entity, new Set());
      }
      if ((section === 'Tables' || section === 'Views') && !relationships.has(entity)) {
        relationships.set(entity, new Set());
        fkColumns.set(entity, new Set());
      }
      continue;
    }

    if (section === 'Tables' || section === 'Views') {
      const ref = /^\s+referencedRelation: "(\w+)"/.exec(line);
      if (ref && entity && relationships.has(entity)) relationships.get(entity).add(ref[1]);
      const fk = /^\s+foreignKeyName: "([\w.]+)"/.exec(line);
      if (fk) foreignKeyNames.add(fk[1]);
      // PostgREST also accepts the FK COLUMN as an embed target, so the
      // columns side of a relationship is as load-bearing as the table side.
      const cols = /^\s+columns: \[([^\]]*)\]/.exec(line);
      if (cols && entity && fkColumns.has(entity)) {
        for (const c of cols[1].matchAll(/"(\w+)"/g)) fkColumns.get(entity).add(c[1]);
      }
      if (/^ {8}Row: \{/.test(line)) { inRow = true; continue; }
      if (inRow && /^ {8}\}/.test(line)) { inRow = false; continue; }
      if (inRow && entity) {
        const col = /^ {10}(\w+)\??:/.exec(line);
        if (col) tables.get(entity).add(col[1]);
      }
    }
  }

  return { tables, functions, relationships, fkColumns, foreignKeyNames };
}

// ---------------------------------------------------------------------------
// Source scanning
// ---------------------------------------------------------------------------

/**
 * Blank out comments while preserving line structure. Deleting a block comment
 * outright collapses its newlines and shifts every reported line number after
 * it, which points reviewers at unrelated code (an interface declaration, say,
 * instead of the query 60 lines below).
 */
function stripComments(src) {
  return src
    .replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, ' '))
    .replace(/(^|[^:])\/\/.*$/gm, (m, p1) => p1 + ' '.repeat(m.length - p1.length));
}

function walk(dir, out = []) {
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    const st = statSync(full);
    if (st.isDirectory()) {
      if (entry === 'node_modules' || entry === '__tests__') continue;
      walk(full, out);
    } else if (EXTENSIONS.some((e) => entry.endsWith(e))) {
      out.push(full);
    }
  }
  return out;
}

const lineOf = (src, index) => src.slice(0, index).split('\n').length;

/**
 * Split a PostgREST select list on top-level commas, discarding embedded
 * resource bodies but remembering that an entry HAD one:
 *   `id, author:profiles(name), title`
 *     -> [{text:'id'}, {text:'author:profiles', embed:true}, {text:'title'}]
 *
 * The embed flag matters: the parens are consumed here, so `columnOf` can no
 * longer tell `author:profiles(name)` (a relation) from `author:profiles` (an
 * aliased column) on its own. Losing that distinction reports every embedded
 * resource as a missing column.
 */
function splitSelect(select) {
  const parts = [];
  let depth = 0;
  let current = '';
  let embed = false;
  for (const ch of select) {
    if (ch === '(') { depth++; embed = true; continue; }
    if (ch === ')') { depth--; continue; }
    if (ch === ',' && depth === 0) { parts.push({ text: current, embed }); current = ''; embed = false; continue; }
    if (depth === 0) current += ch;
  }
  parts.push({ text: current, embed });
  return parts
    .map((p) => ({ text: p.text.trim(), embed: p.embed }))
    .filter((p) => p.text);
}

/**
 * Extract the bare column name from one select entry, or null if this entry
 * cannot be statically checked (embed, wildcard, json path, cast, aggregate).
 */
/**
 * PostgREST aggregate keywords are valid in a select list but are not columns.
 * `select=count` on any table returns a row count, so flagging it as a missing
 * column is wrong (it is a common shape for health-check probes).
 */
const AGGREGATES = new Set(['count', 'sum', 'avg', 'min', 'max']);

function columnOf({ text: entry, embed }) {
  if (embed) return null;                    // embedded resource, not a column
  if (entry === '*') return null;
  if (AGGREGATES.has(entry)) return null;    // aggregate, not a column
  if (entry.includes('->')) return null;     // json path into a jsonb column
  if (entry.includes('!')) return null;      // explicit relationship hint
  // alias:column  ->  column
  const aliased = entry.includes(':') ? entry.slice(entry.indexOf(':') + 1) : entry;
  const bare = aliased.split('::')[0].trim(); // strip ::type cast
  return /^\w+$/.test(bare) ? bare : null;
}

/**
 * Top-level keys of the object literal a write call is given, with the offset
 * of each so a finding can point at the right line.
 *
 * WHY THIS EXISTS (WEB-QUAL-015). Everything else in this file reads
 * `.select()` lists and filter arguments. Nothing read the object passed to
 * `.insert()` / `.update()` / `.upsert()`, so a write naming a column the table
 * does not have was invisible here - and PostgREST rejects the WHOLE statement
 * with PGRST204, not just the offending key, so the real columns beside it are
 * discarded too. Nine such writes were found by a dependency bump rather than
 * by this script: articles.review_status took the content queue's entire
 * publish with it, and event_checkins.check_in_method meant no check-in has
 * ever been recorded. None of them appeared in schema-baseline.json.
 *
 * Conservative in the same way as the rest of the file - it reports only what
 * it can prove:
 *   - a non-literal argument (`.insert(payload)`) yields nothing
 *   - a computed key (`[\`preferred_${c}s\`]:`) yields nothing for that entry
 *   - a spread (`...rest`) yields nothing for that entry; the literal keys
 *     beside it are still real claims and are still checked
 *   - only depth-1 keys count, so a nested `{ preference_confidence: { x: 1 } }`
 *     contributes `preference_confidence` and not `x`
 *   - an array of rows (`.insert([{...}, {...}])`) is walked at the object level
 *
 * @param {string} segment  the chained call region following one `.from()`
 * @returns {{key: string, at: number}[]}
 */
export function writeKeys(segment) {
  const out = [];
  for (const call of segment.matchAll(/\.(insert|update|upsert)\(\s*/g)) {
    let i = call.index + call[0].length;
    // An array of rows is unwrapped one level; anything that is not a literal
    // object or array of objects is skipped entirely.
    let arrayDepth = 0;
    if (segment[i] === '[') { arrayDepth = 1; i += 1; while (/\s/.test(segment[i])) i += 1; }
    if (segment[i] !== '{') continue;

    // Depth counted across ALL bracket kinds so a value like `f({a: 1})` or
    // `[x]` cannot be mistaken for the end of the row object.
    let depth = 0;
    let quote = null;
    // True only where the next token would be a key: after `{` and after a
    // depth-1 comma.
    let expectingKey = false;
    for (; i < segment.length; i += 1) {
      const ch = segment[i];
      if (quote) {
        if (ch === '\\') { i += 1; continue; }
        if (ch === quote) quote = null;
        continue;
      }
      // A QUOTED KEY MUST BE READ BEFORE STRING MODE SWALLOWS IT. `{ 'id': x }`
      // opens with a quote, so entering string mode first loses the key.
      if (depth === 1 && expectingKey && (ch === "'" || ch === '"')) {
        const quoted = /^['"](\w+)['"]\s*:/.exec(segment.slice(i));
        if (quoted) {
          out.push({ key: quoted[1], at: i });
          expectingKey = false;
          i += quoted[0].length - 1;
          continue;
        }
      }
      if (ch === "'" || ch === '"' || ch === '`') { quote = ch; continue; }
      if (ch === '{' || ch === '[' || ch === '(') {
        depth += 1;
        if (depth === 1 && ch === '{') expectingKey = true;
        continue;
      }
      if (ch === '}' || ch === ']' || ch === ')') {
        depth -= 1;
        if (depth === 0) {
          // End of this row object. Keep going for the next element of an
          // array of rows; otherwise this write is done.
          if (arrayDepth === 1) {
            let j = i + 1;
            while (/[\s,]/.test(segment[j])) j += 1;
            if (segment[j] === '{') { i = j - 1; expectingKey = false; continue; }
          }
          break;
        }
        continue;
      }
      if (depth !== 1) continue;

      // A KEY IS ONLY READ WHERE A KEY CAN BE: straight after the opening brace
      // or after a depth-1 comma. Scanning for `word:` anywhere at depth 1
      // reads VALUES as keys, which is not a small over-report - the first
      // draft of this turned 193 findings into 975, because
      //     .update({ status: "x", stripe_payment_intent_id: y as string })
      // contributed `string`, and
      //     .update({ source_url_broken: false, source_url_checked_at: nowIso })
      // contributed `false` and `nowIso`.
      if (ch === ',') { expectingKey = true; continue; }
      if (/\s/.test(ch)) continue;
      if (!expectingKey) continue;
      expectingKey = false;

      // `key:`, `'key':` or shorthand `key` followed by , or }
      const tail = segment.slice(i);
      const keyed = /^(?:(\w+)|['"](\w+)['"])\s*:/.exec(tail);
      if (keyed) {
        out.push({ key: keyed[1] ?? keyed[2], at: i });
        i += keyed[0].length - 1;
        continue;
      }
      const shorthand = /^(\w+)\s*(?=[,}])/.exec(tail);
      if (shorthand && !/^\d/.test(shorthand[1])) {
        out.push({ key: shorthand[1], at: i });
        i += shorthand[0].length - 1;
      }
    }
  }
  return out;
}

function scanFile(file, schema, findings) {
  const raw = readFileSync(file, 'utf8');
  const src = stripComments(raw);
  const rel = relative(ROOT, file).replace(/\\/g, '/');

  // --- RPCs -------------------------------------------------------------
  for (const m of src.matchAll(/\.rpc[<(]\s*[<(]?\s*['"`](\w+)['"`]/g)) {
    const fn = m[1];
    if (!schema.functions.has(fn) && !isPendingRpc(fn)) {
      findings.push({
        kind: 'rpc', file: rel, line: lineOf(src, m.index),
        name: fn, error: 'PGRST202 (function not found)',
        detail: `.rpc('${fn}') — no such function in the generated schema`,
      });
    }
  }

  // --- Tables and their chained columns ---------------------------------
  //
  // fromUnknownTable() COUNTS AS .from(). It is the untyped builder introduced
  // by WEB-CI-031 for relations the generated types do not know - which is
  // precisely the set this script exists to report. Matching only `.from(`
  // dropped 99 of 193 findings the moment those call sites were rewritten:
  // the queries did not get less dead, the inventory just stopped seeing them.
  for (const m of src.matchAll(/(?:\.from|\bfromUnknownTable)\(\s*['"`](\w+)['"`]\s*\)/g)) {
    const table = m[1];
    const line = lineOf(src, m.index);

    // `.from()` also exists on the storage client; only flag names we can
    // attribute to PostgREST.
    //
    // THE RECEIVER IS WHAT MATTERS, NOT THE LINE. This used to test whether
    // `.storage` appeared on the SAME line, and every real storage call in this
    // repo is formatted across two:
    //     const { error } = await supabase.storage
    //       .from("media")
    // so all of them were reported as missing tables. media, thumbnails and
    // videos are real buckets - `select id from storage.buckets` lists them -
    // and they accounted for five baseline entries with no defect behind them.
    //
    // Walking back over whitespace to the receiver is exact: it asks "is this
    // .from() called on .storage?" and cannot hide a genuine supabase.from(),
    // whose receiver is the client itself.
    const before = src.slice(0, m.index).trimEnd();
    if (before.endsWith('.storage')) continue;

    if (!schema.tables.has(table)) {
      if (isPending(table)) continue;
      findings.push({
        kind: 'table', file: rel, line,
        name: table, error: '42P01 / PGRST205 (relation does not exist)',
        detail: `.from('${table}') — no such table or view in the generated schema`,
      });
      continue; // columns are unverifiable without a table
    }

    const columns = schema.tables.get(table);

    // Inspect the chained call segment following this `.from()`. Bounded to
    // the next `.from(` or end of statement-ish region to avoid bleeding into
    // an adjacent query.
    //
    // THE BOUND ACCEPTS ANY `.from(`, NOT ONLY A QUOTED ONE. It used to require
    // a literal table name, so `.from(tableName)` — a variable — did not stop
    // the segment and this query absorbed the columns of every dynamic-table
    // query within 2000 characters after it. Two verified cases:
    //   firecrawl-scraper  `.from('competitors').select('id')` then, further
    //     down, an insert into `.from(tableName)`. competitor_id / title / venue
    //     were reported against competitors; they belong to competitor_content,
    //     which has them.
    //   generate-proposal  `.from("ad_price_list")` then
    //     `count(supabase, "profiles", q => q.eq("lifecycle_stage", ...))`.
    //     lifecycle_stage / status / date / archived_at were reported against
    //     ad_price_list; their real tables are profiles, newsletter_subscribers
    //     and events.
    //
    // Widening the terminator only ever SHRINKS a segment, so it cannot hide a
    // column belonging to this table: that chain ends before the next `.from(`
    // by definition, and PostgREST-js has no nested `.from()`.
    // A HELPER THAT TAKES THE CLIENT ALSO ENDS THE CHAIN. generate-proposal has
    //     count(supabase, "profiles", (q) => q.eq("lifecycle_stage", "active"))
    // after a `.from("ad_price_list")` query. There is no `.from(` inside it, so
    // the segment ran straight through and lifecycle_stage, status, date and
    // archived_at were all reported against ad_price_list. Their real tables are
    // profiles, newsletter_subscribers and events.
    //
    // `name(supabase,` is the signature of that shape and nothing else: a
    // PostgREST chain never passes the client to itself. Like the `.from(`
    // bound, this only ever shrinks a segment.
    const rest = src.slice(m.index + m[0].length);
    //
    // fromUnknownTable( ENDS A CHAIN TOO, for the same reason. When the
    // WEB-CI-031 rewrite turned 106 `.from()` calls into helper calls, the
    // segment after a KNOWN table stopped terminating at the next query and
    // absorbed its columns: useCrmDashboard reported status, due_date, name and
    // contact_count against crm_activities, which is a real table - they belong
    // to the crm_tasks and crm_segments queries below it.
    const stops = [
      rest.search(/\.from\(/),
      rest.search(/\bfromUnknownTable\(/),
      rest.search(/\b\w+\(\s*supabase\s*,/),
    ].filter((i) => i !== -1);
    const cut = stops.length > 0 ? Math.min(...stops) : -1;
    const segment = cut === -1 ? rest.slice(0, 2000) : rest.slice(0, Math.min(cut, 2000));

    /**
     * An embedded resource resolves through a FOREIGN KEY, and PostgREST
     * answers one it cannot resolve with PGRST200 - failing the WHOLE query,
     * not just the embed. So a join written against a relationship that does
     * not exist does not degrade the result, it empties it.
     *
     * Two things are checked and both are exact:
     *   - an explicit `!constraint_name` hint must name a constraint the
     *     generated types record
     *   - otherwise a relationship must exist in ONE of the two directions,
     *     because PostgREST embeds a child from its parent as readily as the
     *     reverse
     *
     * Conservative, like the rest of this file: an embed whose target is not a
     * known table is already reported by the table rule, and a self-embed is
     * skipped.
     */
    const reportEmbed = (fromTable, entry, at) => {
      // `alias:target!hint` -> target, hint
      const spec = entry.text.includes(':')
        ? entry.text.slice(entry.text.indexOf(':') + 1)
        : entry.text;
      const [targetRaw, hint] = spec.split('!');
      const target = targetRaw.trim();
      if (!target || target === fromTable) return;

      // A target that is not a relation may still be legal: PostgREST accepts
      // the FOREIGN KEY COLUMN as an embed target. So a column is fine when it
      // is a foreign key and a finding when it is not - which is the shape
      // `profiles:submitted_by(email)` had on content_queue, where the alias
      // reads like the table and `submitted_by` references auth.users, a
      // schema PostgREST does not expose.
      if (!schema.tables.has(target)) {
        const isFk = schema.fkColumns.get(fromTable)?.has(target);
        if (isFk) return;
        const isColumn = schema.tables.get(fromTable)?.has(target);
        findings.push({
          kind: 'embed', file: rel, line: lineOf(src, m.index + m[0].length + at),
          name: `${fromTable}->${target}`,
          error: 'PGRST200 (no such relationship, whole query fails)',
          detail: isColumn
            ? `.select() embeds through ${fromTable}.${target}, which is not a foreign key in the generated schema`
            : `.select() embeds '${target}' from ${fromTable}, and there is no such relation`,
        });
        return;
      }

      if (hint) {
        const name = hint.trim();
        // `inner` and `left` are join MODIFIERS, not constraint names.
        if (name === 'inner' || name === 'left') return;
        if (schema.foreignKeyNames.has(name)) return;
        findings.push({
          kind: 'embed', file: rel, line: lineOf(src, m.index + m[0].length + at),
          name: `${fromTable}!${name}`,
          error: 'PGRST200 (no such relationship, whole query fails)',
          detail: `.select() embeds ${target} through '${name}', which is not a foreign key in the generated schema`,
        });
        return;
      }

      const forward = schema.relationships.get(fromTable)?.has(target);
      const reverse = schema.relationships.get(target)?.has(fromTable);
      if (forward || reverse) return;
      findings.push({
        kind: 'embed', file: rel, line: lineOf(src, m.index + m[0].length + at),
        name: `${fromTable}->${target}`,
        error: 'PGRST200 (no such relationship, whole query fails)',
        detail: `.select() embeds ${target} from ${fromTable}, and no foreign key joins them in either direction`,
      });
    };

    const report = (col, at, api, error) => {
      if (columns.has(col)) return;
      if (isPending(table, col)) return;
      findings.push({
        kind: 'column', file: rel, line: lineOf(src, m.index + m[0].length + at),
        name: `${table}.${col}`, error,
        detail: `${api} references ${table}.${col}, which is not in the generated schema`,
      });
    };

    for (const s of segment.matchAll(/\.select\(\s*(['"`])([\s\S]*?)\1/g)) {
      for (const entry of splitSelect(s[2])) {
        const col = columnOf(entry);
        if (col) report(col, s.index, `.select('${entry.text}')`, '42703 (column does not exist)');
        if (entry.embed) reportEmbed(table, entry, s.index);
      }
    }

    for (const f of segment.matchAll(/\.(eq|neq|gt|gte|lt|lte|like|ilike|is|in|contains|order)\(\s*['"`](\w+)['"`]/g)) {
      report(f[2], f.index, `.${f[1]}('${f[2]}')`, '42703 (column does not exist)');
    }

    // Writes. PGRST204 rather than 42703: PostgREST reports an unknown column
    // on an insert/update as "column not found in schema cache", and it fails
    // the whole statement, so every real column in the same object is lost
    // with it (WEB-QUAL-015).
    for (const w of writeKeys(segment)) {
      report(w.key, w.at, `.insert/.update({ ${w.key}: ... })`, 'PGRST204 (column not found, whole write rejected)');
    }

    // --- profiles: id is the row PK, user_id is the auth.users FK ----------
    //
    // WEB-SEC-023 AC4. public.profiles has BOTH. `id` defaults to its own uuid
    // and has nothing to do with auth; `user_id` is what auth.uid() matches.
    // Keying by `id` with a user id is a query that type-checks, passes this
    // script's column check, and quietly returns zero rows — which on an
    // authorization path means a real admin is denied. Four sites did exactly
    // that, three of them role lookups: useSecurityContext, security/middleware,
    // _shared/securityLayers and parse-menu-upload.
    //
    // Prose in a doc could not have caught those. This can.
    if (table === 'profiles') {
      for (const f of segment.matchAll(
        /\.(eq|in)\(\s*['"`]id['"`]\s*,\s*([^)]+?)\s*\)/g
      )) {
        const arg = f[2];
        // `user_id` is deliberately first. The original pattern used \buser\b,
        // which cannot match inside "user_id" — `_` is a word character, so
        // there is no boundary after "user". That is exactly the form a DB row
        // hands you, and it let .eq("id", campaign.user_id) through twice in
        // useAdminCampaigns.ts: a lookup that type-checks, passes the column
        // check above, and returns nothing, so the admin campaign list rendered
        // blank owner emails. A rule that misses the most common spelling of
        // the thing it guards is not a rule.
        // PLURALS COUNT, and missing them is how this rule missed a live one.
        // saved-search-alerts did `.in("id", userIds)` where userIds comes from
        // saved_searches.user_id - auth user ids - so it matched zero profiles.
        // `\buserId\b` cannot match "userIds" (no boundary before the s) and
        // `\buser\b` cannot match "userIds" either, for the same reason the
        // comment above gives about "user_id". The rule had been widened once
        // for the singular and not for the collection, and `.in(...)` is
        // exactly where a collection appears.
        if (!/user_?ids?\b|\busers?\b|\buserIds?\b|\bauthUser\b|\bsession\b|auth\.uid|\.user\.id/i.test(arg)) continue;
        findings.push({
          kind: 'profiles-key', file: rel,
          line: lineOf(src, m.index + m[0].length + f.index),
          name: 'profiles.id',
          error: 'wrong key (silently returns zero rows)',
          detail:
            `.${f[1]}('id', ${arg}) on profiles — profiles.id is the row PK, not the ` +
            `auth user id. Use .${f[1]}('user_id', ${arg}), or call isAdminUserId() ` +
            `from supabase/functions/_shared/apiKeyAuth.ts if this is a role check.`,
        });
      }
    }
  }

  return findings;
}

// ---------------------------------------------------------------------------

/**
 * Baseline identity deliberately excludes the line number: moving a query
 * around a file must not surface it as a new violation, but changing WHICH
 * table/column/function it names must.
 */
const fingerprint = (f) => `${f.kind}|${f.file}|${f.name}`;

/**
 * WEB-QA-047: baseline entries the scan no longer produces. A stale entry is
 * not harmless bookkeeping. Its fingerprint is kind|file|name, so when a file
 * is deleted, or a hook stops calling an RPC, the entry keeps a pre-approved
 * slot for that exact reference: put `user_sessions` back into
 * useSessionTimeout.ts and the ratchet stays green. 21 such slots had built up
 * by 2026-11-08, for five deleted files and two hooks that had dropped calls.
 * Failing on them is what makes "this list must only ever SHRINK" hold without
 * anyone remembering to run --update after a deletion.
 */
export function staleBaselineEntries(baseline, findings) {
  const live = new Set(findings.map(fingerprint));
  return [...baseline].filter((entry) => !live.has(entry)).sort();
}

function loadBaseline() {
  try {
    return new Set(JSON.parse(readFileSync(BASELINE, 'utf8')).findings);
  } catch {
    return new Set();
  }
}

/**
 * WEB-QA-017: most findings here are not 193 independent decisions. A name is
 * "missing" from the generated types because the migration that defines it is
 * recorded in supabase_migrations.schema_migrations as applied and produced
 * nothing (see scripts/check-migration-drift.mjs). Naming the migration next to
 * the finding is the difference between a build-or-delete decision per call site
 * and one decision per migration.
 *
 * Reads the drift baseline only; no DB access, no extra failure mode. Returns a
 * Map of lowercased object name -> migration filename.
 */
function loadDriftAttribution() {
  const BASELINE = '.github/migration-drift-baseline.json';
  const MIGRATIONS = 'supabase/migrations';
  const attribution = new Map();
  let migrations;
  try {
    migrations = JSON.parse(readFileSync(BASELINE, 'utf8')).migrations ?? [];
  } catch {
    return attribution; // baseline absent is not an error - the checker still works
  }
  const stripComments = (sql) => sql.replace(/--[^\n]*/g, '').replace(/\/\*[\s\S]*?\*\//g, '');
  const NOT_A_NAME = new Set(['if', 'not', 'exists', 'only', 'public', 'for', 'is', 'as', 'temp', 'temporary', 'unlogged']);
  const PATTERNS = [
    /CREATE\s+(?:UNLOGGED\s+|GLOBAL\s+|LOCAL\s+)?TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?(?:public\s*\.\s*)?"?([a-zA-Z_][a-zA-Z0-9_]*)"?/gi,
    /CREATE\s+(?:OR\s+REPLACE\s+)?(?:MATERIALIZED\s+)?VIEW\s+(?:IF\s+NOT\s+EXISTS\s+)?(?:public\s*\.\s*)?"?([a-zA-Z_][a-zA-Z0-9_]*)"?/gi,
    /CREATE\s+(?:OR\s+REPLACE\s+)?FUNCTION\s+(?:public\s*\.\s*)?"?([a-zA-Z_][a-zA-Z0-9_]*)"?\s*\(/gi,
  ];
  for (const file of migrations) {
    let sql;
    try {
      sql = stripComments(readFileSync(join(MIGRATIONS, file), 'utf8'));
    } catch {
      continue; // migration deleted since the baseline was captured
    }
    for (const pattern of PATTERNS) {
      const re = new RegExp(pattern.source, 'gi');
      let m;
      while ((m = re.exec(sql)) !== null) {
        const name = m[1].toLowerCase();
        if (!NOT_A_NAME.has(name) && !attribution.has(name)) attribution.set(name, file);
      }
    }
  }
  return attribution;
}


// ---------------------------------------------------------------------------
// --probe: ask PostgREST instead of the generated types
// ---------------------------------------------------------------------------

/**
 * WHY THIS MODE EXISTS. Everything above compares code against
 * src/integrations/supabase/types.ts, and CLAUDE.md is explicit that the
 * generated types are not proof: favorites, ratings, reviews and advertisements
 * were all listed there and all four answer 42P01 in production. The error runs
 * in both directions - a table absent from the types can be perfectly real
 * (playgrounds and attractions are created by no tracked migration either) - so
 * the static pass can report a missing table that exists and stay silent about
 * one that does not.
 *
 * This mode probes EVERY referenced table and RPC, not just the ones the static
 * pass suspects, because the reverse error is the one nothing else can catch.
 *
 * It is read-only: `select=*&limit=0` returns no rows and still answers 42P01
 * when the relation is gone, and an RPC is POSTed with no arguments, which
 * distinguishes PGRST202 (no such function) from a 400 (it exists and wanted
 * arguments). Neither touches data.
 *
 * Needs VITE_SUPABASE_URL and VITE_SUPABASE_ANON_KEY in the environment. The
 * key is read, never printed.
 */
function collectReferences() {
  const tables = new Map();
  const rpcs = new Map();
  const add = (map, name, rel) => {
    if (!map.has(name)) map.set(name, new Set());
    map.get(name).add(rel);
  };

  for (const root of SCAN_ROOTS) {
    if (!existsSync(root)) continue;
    for (const file of walk(root)) {
      const src = stripComments(readFileSync(file, 'utf8'));
      const rel = relative(ROOT, file).replace(/\\/g, '/');
      for (const m of src.matchAll(/\.rpc[<(]\s*[<(]?\s*['"`](\w+)['"`]/g)) add(rpcs, m[1], rel);
      for (const m of src.matchAll(/\.from[<(]\s*[<(]?\s*['"`]([A-Za-z_][\w]*)['"`]/g)) {
        add(tables, m[1], rel);
      }
    }
  }
  return { tables, rpcs };
}

async function probe() {
  const url = process.env.VITE_SUPABASE_URL;
  const key = process.env.VITE_SUPABASE_ANON_KEY;
  if (!url || !key) {
    console.error(
      'check-schema-usage --probe needs VITE_SUPABASE_URL and VITE_SUPABASE_ANON_KEY\n' +
        'in the environment. They are read and never printed. See .env.example.',
    );
    process.exit(2);
  }
  const base = url.replace(/\/+$/, '');
  const headers = supabaseKeyHeaders(key);
  const schema = parseSchema();
  const { tables, rpcs } = collectReferences();

  const classify = (status, body) => {
    const code = body && typeof body === 'object' ? body.code : undefined;
    if (status >= 200 && status < 300) return 'exists';
    if (code === '42P01' || code === 'PGRST205') return 'MISSING';
    if (code === 'PGRST202') return 'MISSING';
    if (code === '42703') return 'exists (a column in the call is missing)';
    if (status === 401 || status === 403) return 'exists (RLS hid it; not a schema problem)';
    if (status === 400) return 'exists (rejected the empty call, which means it resolved)';
    return `unclear (HTTP ${status}${code ? `, ${code}` : ''})`;
  };

  const rows = [];
  for (const [table, files] of [...tables].sort()) {
    const res = await fetch(`${base}/rest/v1/${table}?select=*&limit=0`, { headers });
    const body = await res.json().catch(() => null);
    rows.push({
      kind: 'table',
      name: table,
      verdict: classify(res.status, body),
      inTypes: schema.tables.has(table),
      files: [...files].slice(0, 3),
    });
  }
  for (const [fn, files] of [...rpcs].sort()) {
    const res = await fetch(`${base}/rest/v1/rpc/${fn}`, {
      method: 'POST',
      headers: { ...headers, 'Content-Type': 'application/json' },
      body: '{}',
    });
    const body = await res.json().catch(() => null);
    rows.push({
      kind: 'rpc',
      name: fn,
      verdict: classify(res.status, body),
      inTypes: schema.functions.has(fn),
      files: [...files].slice(0, 3),
    });
  }

  if (process.argv.includes('--json')) {
    console.log(JSON.stringify({ probed: rows.length, rows }, null, 2));
    return;
  }

  const missing = rows.filter((r) => r.verdict === 'MISSING');
  // THE ROWS THAT MATTER MOST are the ones where the types and production
  // disagree: a reference the static pass calls fine that production 42P01s is
  // invisible to every other check in this repo.
  const lying = rows.filter((r) => r.inTypes && r.verdict === 'MISSING');
  const surprising = rows.filter((r) => !r.inTypes && r.verdict.startsWith('exists'));

  console.log(`\n[probe] ${rows.length} referenced object(s) against ${base}\n`);
  for (const r of rows) {
    const flag = r.verdict === 'MISSING' ? 'X' : ' ';
    console.log(
      `${flag} ${r.kind.padEnd(5)} ${r.name.padEnd(38)} ${r.verdict}` +
        (r.inTypes ? '' : '   [not in types.ts]'),
    );
  }
  console.log(`\n  missing in production      ${missing.length}`);
  console.log(`  in types.ts but MISSING    ${lying.length}${lying.length ? '  <- nothing else catches these' : ''}`);
  console.log(`  real but absent from types ${surprising.length}`);
  console.log('\nRe-generate types.ts before trusting the static pass again.\n');
}

function main() {
  if (process.argv.includes('--probe')) {
    return probe();
  }
  const asJson = process.argv.includes('--json');
  const showAll = process.argv.includes('--all');
  const update = process.argv.includes('--update');
  const schema = parseSchema();

  // THE HEADER OF PENDING_MIGRATIONS SAYS TO REMOVE AN ENTRY ONCE ITS MIGRATION
  // IS APPLIED, "a stale allowlist silently re-opens the exact bug class this
  // script exists to catch" - and nothing enforced it, so the rule held only as
  // long as somebody remembered. An entry whose object is now IN the generated
  // schema is suppressing a check that would otherwise pass, which is strictly
  // worse than no entry.
  const landed = PENDING_MIGRATIONS.filter((p) =>
    p.rpc
      ? schema.functions.has(p.rpc)
      : p.column
        ? schema.tables.get(p.table)?.has(p.column)
        : schema.tables.has(p.table),
  );
  if (landed.length) {
    console.error(
      `check-schema-usage: ${landed.length} PENDING_MIGRATIONS entr(ies) have landed in the ` +
      'generated schema and must be deleted from the list:',
    );
    for (const p of landed) {
      console.error(`  ${p.rpc ?? [p.table, p.column].filter(Boolean).join('.')}  (${p.migration})`);
    }
    console.error('  Each one now suppresses a check that would pass on its own.');
    process.exit(2);
  }

  if (schema.tables.size === 0) {
    console.error('check-schema-usage: parsed 0 tables from types.ts — the generated format likely changed.');
    process.exit(2);
  }

  const all = [];
  for (const root of SCAN_ROOTS) {
    if (!existsSync(root)) continue;
    for (const file of walk(root)) scanFile(file, schema, all);
  }

  if (update) {
    const fingerprints = [...new Set(all.map(fingerprint))].sort();
    writeFileSync(
      BASELINE,
      JSON.stringify(
        {
          $comment:
            'Known unresolvable Supabase references, frozen by scripts/check-schema-usage.mjs --update. ' +
            'This list must only ever SHRINK. Each entry is a feature that silently does nothing in production.',
          generated: all.length,
          findings: fingerprints,
        },
        null,
        2
      ) + '\n'
    );
    console.log(`check-schema-usage: baseline updated with ${fingerprints.length} known finding(s).`);
    process.exit(0);
  }

  const baseline = showAll ? new Set() : loadBaseline();
  const findings = all.filter((f) => !baseline.has(fingerprint(f)));
  const stale = showAll ? [] : staleBaselineEntries(baseline, all);

  if (asJson) {
    console.log(
      JSON.stringify({ findings, stale, total: all.length, baselined: all.length - findings.length }, null, 2)
    );
    process.exit(findings.length || stale.length ? 1 : 0);
  }

  if (stale.length) {
    console.error(
      `check-schema-usage: schema-baseline.json holds ${stale.length} entr${stale.length === 1 ? 'y' : 'ies'} ` +
      'the scan no longer finds (the file was deleted or the reference removed):'
    );
    for (const entry of stale) console.error(`  ${entry}`);
    console.error(
      'Each one would let that exact reference come back without failing this check. ' +
      'Run `npm run check-schema:update` and commit the smaller baseline.\n'
    );
  }

  console.log(
    `check-schema-usage: ${schema.tables.size} tables/views, ${schema.functions.size} functions in generated schema.`
  );
  if (!showAll && baseline.size) {
    console.log(`${all.length - findings.length} known finding(s) suppressed by schema-baseline.json.`);
  }
  console.log('');

  if (findings.length === 0) {
    console.log('No NEW unresolvable Supabase references found.');
    if (!showAll && baseline.size) {
      console.log(`Baseline still holds ${baseline.size} finding(s) — run with --all to see them.`);
    }
    process.exit(stale.length ? 1 : 0);
  }

  const drift = loadDriftAttribution();
  const driftOf = (f) => drift.get((f.kind === 'column' ? f.name.split('.')[0] : f.name).toLowerCase());

  for (const kind of ['table', 'rpc', 'column', 'profiles-key']) {
    const group = findings.filter((f) => f.kind === kind);
    if (!group.length) continue;
    const label = {
      table: 'MISSING TABLES',
      rpc: 'MISSING RPCs',
      column: 'MISSING COLUMNS',
      'profiles-key': 'WRONG KEY ON profiles',
    }[kind];
    console.log(`${label} (${group.length})`);
    for (const f of group.sort((a, b) => a.file.localeCompare(b.file) || a.line - b.line)) {
      console.log(`  ${f.file}:${f.line}`);
      console.log(`    ${f.detail}`);
      console.log(`    -> ${f.error}`);
      const from = driftOf(f);
      if (from) console.log(`    -> defined by ${from}, which is ledgered as applied and never ran`);
    }
    console.log('');
  }

  const tables = new Set(findings.filter((f) => f.kind === 'table').map((f) => f.name));
  const rpcs = new Set(findings.filter((f) => f.kind === 'rpc').map((f) => f.name));
  const cols = new Set(findings.filter((f) => f.kind === 'column').map((f) => f.name));
  const keys = findings.filter((f) => f.kind === 'profiles-key').length;
  const embeds = findings.filter((f) => f.kind === 'embed').length;
  console.log(
    `${findings.length} unresolvable reference(s): ` +
    `${tables.size} distinct table(s), ${rpcs.size} function(s), ${cols.size} column(s)` +
    `${embeds ? `, ${embeds} dead embed(s)` : ''}` +
    `${keys ? `, ${keys} wrong-key query(ies)` : ''}.`
  );
  const attributed = findings.filter((f) => driftOf(f));
  if (attributed.length) {
    const migrations = new Set(attributed.map((f) => driftOf(f)));
    console.log(
      `${attributed.length} of them share one cause: the ${migrations.size} migration(s) that define those ` +
      `objects are recorded in supabase_migrations.schema_migrations as applied and produced nothing. ` +
      `Run: npm run check-migration-drift:all. The decision is WEB-QA-018's, taken per migration.`
    );
  }
  console.log('Each one fails silently at runtime. See the header of this script.');
  process.exit(1);
}

// Only when run as a script. writeKeys() is imported by
// scripts/__tests__/schema-write-keys.test.mjs, and without this guard that
// import would run the whole check and process.exit() out of the test.
const invokedDirectly =
  process.argv[1] && resolve(process.argv[1]).endsWith('check-schema-usage.mjs');
if (invokedDirectly) main();
