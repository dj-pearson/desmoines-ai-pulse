/**
 * "Copy this plan" on /trips/shared/:code (WEB-SHARE-004).
 *
 * A signed-out friend is sent to /auth with a return path back to the shared
 * plan carrying ?copy=1, and the copy runs once they are back and signed in.
 * The return path keeps the rest of the query string, so a ?ref= (the
 * sharer's referral code) and utm_* tags are still there on return. They are
 * also already in storage by then: ReferralCapture stores ?ref= on the first
 * page view, before the visitor ever reaches /auth.
 */

/** Query flag on the shared-plan URL meaning "copy this once signed in". */
export const COPY_PARAM = "copy";

/** Query param on /trip-planner naming the trip to open. */
export const PLANNER_TRIP_PARAM = "trip";

const PLANNER_PATH = "/trip-planner";

/** The shared-plan path with ?copy=1 added and every other param kept. */
export function copyReturnPath(pathname: string, search: string): string {
  const params = new URLSearchParams(search);
  params.set(COPY_PARAM, "1");
  return `${pathname}?${params.toString()}`;
}

/** /auth, on the sign-up tab, returning to the shared plan to finish the copy. */
export function copyAuthHref(pathname: string, search: string): string {
  return `/auth?mode=signup&redirect=${encodeURIComponent(copyReturnPath(pathname, search))}`;
}

/** Whether this visit came back from /auth to finish a copy. */
export function wantsCopy(search: string): boolean {
  return new URLSearchParams(search).get(COPY_PARAM) === "1";
}

/** The search string with ?copy removed (so a reload cannot copy twice). */
export function withoutCopyParam(search: string): string {
  const params = new URLSearchParams(search);
  params.delete(COPY_PARAM);
  const rest = params.toString();
  return rest ? `?${rest}` : "";
}

/** Where the new copy opens. */
export function plannerPathForTrip(tripId: string): string {
  return `${PLANNER_PATH}?${PLANNER_TRIP_PARAM}=${encodeURIComponent(tripId)}`;
}
