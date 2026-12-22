/**
 * The routes src/App.tsx declares with a page of their own, as patterns.
 *
 * WEB-SEO-076. The edge middleware serves the SPA shell for any path, and a
 * path no explicit route claims falls to the pSEO catch-alls (/:seg1,
 * /:seg1/:seg2, /things-to-do/*, /nightlife/*, /guide/:location) or to "*".
 * Both render NotFound unless a published pseo_pages row exists, but only
 * after JavaScript runs, so a crawler that runs none was given the homepage
 * at 200 with a self-canonical. The middleware needs to know which paths are
 * real pages without running React, and this list is how.
 *
 * Excluded on purpose: the routes rendered by PseoRoutePage (listed below as
 * PSEO_ROUTE_PATTERNS) and path="*". functions/__tests__/middleware-unknown-path
 * parses App.tsx and fails when this list and the file disagree in either
 * direction, so a new route cannot start answering 404 to crawlers unnoticed.
 */
export const APP_ROUTE_PATTERNS: readonly string[] = [
  "/auth", "/auth/callback", "/admin", "/admin/content", "/admin/ai", "/admin/tools",
  "/admin/analytics-dashboard", "/admin/oauth/callback", "/admin/seo", "/admin/security",
  "/admin/system", "/admin/autonomy", "/admin/inbox", "/admin/approvals", "/admin/agents",
  "/admin/agent-audit", "/admin/support-kb", "/admin/support-tickets", "/admin/support",
  "/admin/lifecycle", "/admin/crm", "/admin/media", "/admin/menus", "/admin/hotels",
  "/admin/attractions", "/admin/playgrounds", "/admin/social", "/admin/email", "/admin/deals",
  "/admin/guides", "/admin/itineraries", "/admin/meeting-venues", "/admin/venue-pages", "/admin/trails", "/admin/teams", "/admin/partnerships",
  "/admin/feedback", "/admin/trending", "/admin/event-submissions", "/admin/business-claims",
  "/admin/closure-reviews", "/admin/restaurant-candidates", "/admin/articles/new", "/admin/articles/edit/:id", "/admin/cms",
  "/admin/campaigns", "/admin/campaigns/:campaignId", "/admin/refunds",
  "/tools/event-promotion-planner", "/affiliate-disclosure", "/cookie-policy", "/dmca",
  "/acceptable-use", "/advertising-policies", "/dpa", "/unsubscribe", "/newsletter/confirm",
  "/dashboard", "/support", "/csat", "/", "/auth/verified", "/auth/reset-password", "/profile",
  "/my-events", "/restaurants", "/restaurants/open-now", "/restaurants/new", "/restaurants/dietary",
  "/restaurants/dietary/:diet", "/attractions", "/playgrounds", "/events", "/events/today",
  "/events/this-weekend", "/events/near-me", "/events/free", "/events/kids", "/events/date-night",
  "/events/west-des-moines", "/events/ankeny", "/events/urbandale", "/events/johnston",
  "/events/altoona", "/events/clive", "/events/windsor-heights", "/events/waukee",
  "/events/series/:slug", "/events/:slug", "/articles", "/articles/:slug", "/restaurants/:slug",
  "/attractions/:slug", "/playgrounds/:slug", "/stay", "/stay/:slug", "/stay/near/:slug",
  "/advertise", "/advertise/success", "/advertise/cancel", "/campaigns", "/campaigns/:campaignId",
  "/campaigns/:campaignId/creatives", "/campaigns/:campaignId/analytics", "/campaigns/team",
  "/weekend", "/neighborhoods", "/neighborhoods/:neighborhood", "/iowa-state-fair", "/social",
  "/gamification", "/pricing", "/subscription/success", "/subscription", "/business-partnership",
  "/business", "/business/claim/:type/:id", "/search", "/search/advanced", "/guides", "/real-time",
  "/trip-planner", "/itineraries", "/itineraries/:slug", "/deals", "/map", "/submit-event",
  "/privacy-policy", "/terms", "/accessibility", "/account/delete", "/contact", "/about",
  "/best-of", "/best-of/:category", "/whats-new", "/getting-around", "/visitors-guide",
  "/group-travel", "/guides/:slug", "/music", "/music/venues/:slug", "/sports", "/sports/:slug",
  "/outdoors", "/outdoors/:slug", "/breweries", "/things-to-do", "/trips/shared/:code",
  "/in/:code",
];

/** The routes App.tsx hands to PseoRoutePage: a page only when a published row exists. */
export const PSEO_ROUTE_PATTERNS: readonly string[] = [
  "/guide/:location", "/things-to-do/:seg1", "/things-to-do/:seg1/:seg2",
  "/nightlife/:seg1", "/nightlife/:seg1/:seg2", "/:seg1/:seg2", "/:seg1",
];

function segmentsOf(path: string): string[] {
  return path.split("/").filter(Boolean);
}

const COMPILED = APP_ROUTE_PATTERNS.map(segmentsOf);

/**
 * True when an explicit App.tsx route matches the path. A ":param" segment
 * matches any one segment; static segments compare case-insensitively, as
 * React Router does by default.
 */
export function matchesAppRoute(pathname: string): boolean {
  const segs = segmentsOf(pathname);
  if (segs.length === 0) return true;
  return COMPILED.some(
    (pattern) =>
      pattern.length === segs.length &&
      pattern.every((p, i) => p.startsWith(":") || p.toLowerCase() === segs[i].toLowerCase()),
  );
}
