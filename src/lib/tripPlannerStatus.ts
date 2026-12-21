/**
 * Whether the AI itinerary planner can run (plan-stay WP1 item 4).
 *
 * `trip_plans`, `trip_plan_items`, `get_trip_itinerary` and
 * `generate_trip_share_code` were missing from production (migration
 * 20251126000001 was ledgered as applied and produced nothing). The D1
 * migration 20261014000001 re-created them and generate-itinerary was
 * redeployed against it, so the planner is back on. If storage goes missing
 * again, generate-itinerary refuses with trip_storage_unavailable before it
 * charges a generation; set this back to false to hide the UI too.
 */
export const AI_PLANNER_AVAILABLE = true;

/**
 * Whether a trip can be shared by link. Share publishes the plan and hands out
 * /trips/shared/:code (src/pages/SharedTrip.tsx), which reads it signed out
 * through the get_shared_trip RPC (migration 20261220000010, WEB-SHARE-002).
 * trip_plans' own SELECT policies stay owner-only. Until that migration is
 * applied the page shows "We couldn't load this plan"; set this back to false
 * to hide the button if the read path goes missing.
 */
export const TRIP_SHARE_AVAILABLE = true;

/** The one line shown in place of the AI planner while it is paused. */
export const AI_PLANNER_PAUSED_MESSAGE =
  "AI itineraries are paused while we fix saving; the date planner below works.";
