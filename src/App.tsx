import { LucideSprite } from "@/components/ui/icon-sprite.generated";
import { ErrorBoundary } from "@/components/ui/error-boundary";
import { RouteErrorBoundary } from "@/components/ui/route-error-boundary";
import { SiteLayout } from "@/components/layout/SiteLayout";
import { BrowserRouter, Routes, Route, Navigate } from "react-router-dom";
import { ROUTER_FUTURE } from "@/lib/routerFuture";
import { lazy, Suspense, useState, useEffect, useRef, useCallback, ComponentType } from "react";
import { sessionStore } from "@/lib/safeStorage";
import { lazyOrNothing } from "@/lib/lazyOrNothing";
import { useFocusOnRouteChange } from "@/hooks/useFocusOnRouteChange";
import { usePageTracking } from "@/hooks/usePageTracking";
import { useLocation, useNavigationType } from "react-router-dom";
const KeyboardShortcutsModal = lazyWithRetry(() =>
  import("@/components/KeyboardShortcutsModal").then((m) => ({ default: m.KeyboardShortcutsModal })),
);
// Headless and lazy (WEB-PERF-066): the shortcut table stays out of the entry
// chunk. lazyOrNothing, not lazyWithRetry: a failed fetch should cost the
// shortcuts for one page view, not reload the page.
const KeyboardShortcutListener = lazy(
  lazyOrNothing(() => import("@/components/KeyboardShortcutListener")),
);
import { ProtectedRoute } from "@/components/ProtectedRoute";
import BottomNav from "@/components/BottomNav";
import { AuthProvider } from "@/contexts/AuthContext";
import { GuestFavoriteMigrator } from "@/components/GuestFavoriteMigrator";
import { ReferralCapture } from "@/components/ReferralCapture";
import { PrerenderSignal } from "@/components/PrerenderSignal";
import { GlobalUpgradeModal } from "@/components/GlobalUpgradeModal";
import { AccessibilityProvider } from "@/contexts/AccessibilityContext";
import { AccessibilityWidget } from "@/components/AccessibilityWidget";
import { SessionManager } from "@/components/auth/SessionManager";
import { OfflineBanner } from "@/components/OfflineBanner";

const CHUNK_RELOAD_COOLDOWN_MS = 60_000;

/**
 * Wrapper around React.lazy that retries once on chunk load failure,
 * then does a hard page reload to pick up the latest deployment.
 * Prevents "Loading..." forever when Cloudflare purges old JS chunks.
 */
function lazyWithRetry(
  importFn: () => Promise<{ default: ComponentType<any> }>
) {
  return lazy(() =>
    importFn().catch((error) => {
      // The flag holds when we last reloaded for a stale chunk. It used to be
      // a bare "1" that was removed only by a second failure, so after one
      // successful recovery the next stale chunk in the same tab skipped the
      // reload and went straight to the error card. A timestamp allows one
      // reload per minute: enough to recover after every deploy, never a loop
      // (clearing it on any successful import would be one, since chunks that
      // did load would keep resetting it while the broken one kept failing).
      const lastReload = Number(sessionStore.getString("chunk_reload")) || 0;
      if (Date.now() - lastReload > CHUNK_RELOAD_COOLDOWN_MS) {
        sessionStore.setString("chunk_reload", String(Date.now()));
        window.location.reload();
        return new Promise(() => {}); // never resolves; reload will take over
      }
      throw error; // let the error boundary handle it
    })
  );
}

// Lazy load pages for better mobile performance
const Toaster = lazyWithRetry(() =>
  import("@/components/ui/toaster").then((m) => ({ default: m.Toaster })),
);
const Sonner = lazyWithRetry(() =>
  import("@/components/ui/sonner").then((m) => ({ default: m.Toaster })),
);

const Index = lazyWithRetry(() => import("./pages/Index"));
const Auth = lazyWithRetry(() => import("./pages/Auth"));
const AuthCallback = lazyWithRetry(() => import("./pages/AuthCallback"));
const AuthVerified = lazyWithRetry(() => import("./pages/AuthVerified"));
const ResetPassword = lazyWithRetry(() => import("./pages/ResetPassword"));
const Profile = lazyWithRetry(() => import("./pages/Profile"));
const ProfilePage = lazyWithRetry(() => import("./pages/ProfilePage"));
const UserDashboard = lazyWithRetry(() => import("./pages/UserDashboard"));
const NotFound = lazyWithRetry(() => import("./pages/NotFound"));
const Admin = lazyWithRetry(() => import("./pages/Admin"));
const Restaurants = lazyWithRetry(() => import("./pages/Restaurants"));
const Attractions = lazyWithRetry(() => import("./pages/Attractions"));
const Playgrounds = lazyWithRetry(() => import("./pages/Playgrounds"));
const EventDetails = lazyWithRetry(() => import("./pages/EventDetails"));
const NewRestaurants = lazyWithRetry(() => import("./pages/NewRestaurants"));
const RestaurantDetails = lazyWithRetry(() => import("./pages/RestaurantDetails"));
const AttractionDetails = lazyWithRetry(() => import("./pages/AttractionDetails"));
const PlaygroundDetails = lazyWithRetry(() => import("./pages/PlaygroundDetails"));
const EventsPage = lazyWithRetry(() => import("./pages/EventsPage"));
const Articles = lazyWithRetry(() => import("./pages/Articles"));
const ArticleDetails = lazyWithRetry(() => import("./pages/ArticleDetails"));
const AdminArticleEditor = lazyWithRetry(() => import("./pages/AdminArticleEditor"));
const CMSDashboard = lazyWithRetry(() => import("./pages/CMSDashboard"));
const Advertise = lazyWithRetry(() => import("./pages/Advertise"));
const AdvertiseSuccess = lazyWithRetry(() => import("./pages/AdvertiseSuccess"));
const AdvertiseCancel = lazyWithRetry(() => import("./pages/AdvertiseCancel"));
const WeekendPage = lazyWithRetry(() => import("./pages/WeekendPage"));
const NeighborhoodsPage = lazyWithRetry(() => import("./pages/NeighborhoodsPage"));
const NeighborhoodPage = lazyWithRetry(() => import("./pages/NeighborhoodPage"));
const IowaStateFairPage = lazyWithRetry(() => import("./pages/IowaStateFairPage"));
const CampaignDashboard = lazyWithRetry(() => import("./pages/CampaignDashboard"));
const CampaignDetail = lazyWithRetry(() => import("./pages/CampaignDetail"));
const UploadCreatives = lazyWithRetry(() => import("./pages/UploadCreatives"));
const AdminCampaigns = lazyWithRetry(() => import("./pages/AdminCampaigns"));
const AdminCampaignDetail = lazyWithRetry(() => import("./pages/AdminCampaignDetail"));
const CampaignAnalytics = lazyWithRetry(() => import("./pages/CampaignAnalytics"));
const TeamManagement = lazyWithRetry(() => import("./pages/TeamManagement"));
const Social = lazyWithRetry(() => import("./pages/Social"));
const Gamification = lazyWithRetry(() => import("./pages/Gamification"));
const Pricing = lazyWithRetry(() => import("./pages/Pricing"));
const SubscriptionSuccess = lazyWithRetry(() => import("./pages/SubscriptionSuccess"));
const SubscriptionPortal = lazyWithRetry(() => import("./pages/SubscriptionPortal"));
const AdminRefunds = lazyWithRetry(() => import("./pages/AdminRefunds"));
const BusinessPartnership = lazyWithRetry(() => import("./pages/BusinessPartnership"));
const BusinessHub = lazyWithRetry(() => import("./pages/BusinessHub"));
const ClaimListing = lazyWithRetry(() => import("./pages/ClaimListing"));
const GuidesPage = lazyWithRetry(() => import("./pages/GuidesPage"));
const MonthlyEventsPage = lazyWithRetry(() => import("./pages/MonthlyEventsPage"));
const EventsSegmentHandler = lazyWithRetry(() => import("./components/EventsSegmentHandler"));
const AdvancedSearchPage = lazyWithRetry(() => import("./components/AdvancedSearchPage"));
const SearchResults = lazyWithRetry(() => import("./pages/SearchResults"));

// SEO-focused time-sensitive pages
const EventsToday = lazyWithRetry(() => import("./pages/EventsToday"));
const EventsThisWeekend = lazyWithRetry(() => import("./pages/EventsThisWeekend"));
const EventsByLocation = lazyWithRetry(() => import("./pages/EventsByLocation"));
// SEO-043: one URL per annual event, outliving each year's dated URL.
const EventSeriesPage = lazyWithRetry(() => import("./pages/EventSeriesPage"));
const EventsNearMe = lazyWithRetry(() => import("./pages/EventsNearMe"));

// SEO hub pages - new category pages
const FreeEvents = lazyWithRetry(() => import("./pages/FreeEvents"));
const KidsEvents = lazyWithRetry(() => import("./pages/KidsEvents"));
const DateNightEvents = lazyWithRetry(() => import("./pages/DateNightEvents"));
const OpenNowRestaurants = lazyWithRetry(() => import("./pages/OpenNowRestaurants"));
const DietaryRestaurants = lazyWithRetry(() => import("./pages/DietaryRestaurants"));

// Lead magnet tools
const EventPromotionPlanner = lazyWithRetry(() => import("./pages/EventPromotionPlanner"));

// Hotels / Stay pages
const Hotels = lazyWithRetry(() => import("./pages/Hotels"));
const HotelDetails = lazyWithRetry(() => import("./pages/HotelDetails"));
const HotelsNearVenue = lazyWithRetry(() => import("./pages/HotelsNearVenue"));

// AI-powered features
const TripPlanner = lazyWithRetry(() => import("./pages/TripPlanner"));
// A trip plan shared by link, readable signed out (WEB-SHARE-002)
const SharedTrip = lazyWithRetry(() => import("./pages/SharedTrip"));
// "Who's in?" poll on an event or plan, votable signed out (WEB-SHARE-006)
const SharePoll = lazyWithRetry(() => import("./pages/SharePoll"));

// Curated itineraries
const ItinerariesPage = lazyWithRetry(() => import("./pages/Itineraries"));
const ItineraryDetail = lazyWithRetry(() => import("./pages/ItineraryDetail"));

// Deals & coupons
const DealsPage = lazyWithRetry(() => import("./pages/Deals"));

// Interactive discovery map
const DiscoverMap = lazyWithRetry(() => import("./pages/DiscoverMap"));

// Content hubs & visitor pages
const GettingAround = lazyWithRetry(() => import("./pages/GettingAround"));
const VisitorsGuide = lazyWithRetry(() => import("./pages/VisitorsGuide"));
const GroupTravel = lazyWithRetry(() => import("./pages/GroupTravel"));
const SeasonalGuide = lazyWithRetry(() => import("./pages/SeasonalGuide"));
const MusicHub = lazyWithRetry(() => import("./pages/MusicHub"));
const VenueDetail = lazyWithRetry(() => import("./pages/VenueDetail"));
const SportsHub = lazyWithRetry(() => import("./pages/SportsHub"));
const TeamDetail = lazyWithRetry(() => import("./pages/TeamDetail"));
const OutdoorsHub = lazyWithRetry(() => import("./pages/OutdoorsHub"));
const TrailDetail = lazyWithRetry(() => import("./pages/TrailDetail"));
const BreweryTrail = lazyWithRetry(() => import("./pages/BreweryTrail"));

// Affiliate disclosure
const AffiliateDisclosure = lazyWithRetry(() => import("./pages/AffiliateDisclosure"));

// pSEO 2.0 programmatic pages
const PseoRoutePage = lazyWithRetry(() => import("./pseo/pages/PseoRoutePage"));
const ThingsToDoHub = lazyWithRetry(() => import("./pages/ThingsToDoHub"));

// Event submission
const SubmitEvent = lazyWithRetry(() => import("./pages/SubmitEvent"));

// Legal pages (WEB-PERF-020 AC3). These were direct imports, on the reasoning
// that they are "small static content, must always be reachable". They are not
// small - 2,554 lines across the seven - and they are the least-visited routes
// on the site, so every first paint of the homepage was paying for the DMCA
// policy.
//
// "Must always be reachable" is what lazyWithRetry is for: a failed chunk load
// reloads once and then surfaces to the error boundary, which is the same
// treatment every other route already gets.
//
// Checked rather than assumed: /privacy-policy and /terms are in
// SITEMAP_ONLY_ROUTES, so they are sitemapped and NOT prerendered. The eager
// import was therefore buying nothing for crawlers either - those routes have
// always been client-rendered. It only cost every other page its first paint.
const PrivacyPolicy = lazyWithRetry(() => import("./pages/PrivacyPolicy"));
const Terms = lazyWithRetry(() => import("./pages/Terms"));
const AccessibilityStatement = lazyWithRetry(() => import("./pages/AccessibilityStatement"));
const CookiePolicy = lazyWithRetry(() => import("./pages/CookiePolicy"));
const DMCAPolicy = lazyWithRetry(() => import("./pages/DMCAPolicy"));
const AcceptableUsePolicy = lazyWithRetry(() => import("./pages/AcceptableUsePolicy"));
// Public, signed-out deletion instructions: the URL Google Play's Data safety
// form asks for (AND-OVH-012).
const AccountDeletion = lazyWithRetry(() => import("./pages/AccountDeletion"));
const AdvertisingPolicies = lazyWithRetry(() => import("./pages/AdvertisingPolicies"));
const DataProcessingAgreement = lazyWithRetry(() => import("./pages/DataProcessingAgreement"));

// Cookie consent (GDPR/CCPA opt-in banner) — lightweight, mount globally
import { CookieConsentGate } from "@/components/CookieConsentGate";

// Contact page
const Contact = lazyWithRetry(() => import("./pages/Contact"));
// About page (SEO-037): article bylines and the Organization author point here
const About = lazyWithRetry(() => import("./pages/About"));
const Support = lazyWithRetry(() => import("./pages/Support"));
const Csat = lazyWithRetry(() => import("./pages/Csat"));

// Public CAN-SPAM one-click unsubscribe
const Unsubscribe = lazyWithRetry(() => import("./pages/Unsubscribe"));
// Newsletter double opt-in landing (WEB-FEAT-019)
const NewsletterConfirm = lazyWithRetry(() => import("./pages/NewsletterConfirm"));

// Admin sub-pages
const AdminContent = lazyWithRetry(() => import("./pages/AdminContent"));
const AdminMenus = lazyWithRetry(() => import("./pages/AdminMenus"));
const AdminAI = lazyWithRetry(() => import("./pages/AdminAI"));
const AdminTools = lazyWithRetry(() => import("./pages/AdminTools"));
const AdminAnalyticsPage = lazyWithRetry(() => import("./pages/AdminAnalyticsPage"));
const AdminGscCallback = lazyWithRetry(() => import("./pages/AdminGscCallback"));
// The Search Console OAuth callback above has been routed since March; the page
// that shows what the connection produced never was. See WEB-SEO-014.
const SEODashboard = lazyWithRetry(() => import("./pages/SEODashboard"));
const AdminSecurity = lazyWithRetry(() => import("./pages/AdminSecurity"));
const AdminSystem = lazyWithRetry(() => import("./pages/AdminSystem"));
const AdminAutonomy = lazyWithRetry(() => import("./pages/AdminAutonomy"));
const AdminInbox = lazyWithRetry(() => import("./pages/AdminInbox"));
const AdminApprovals = lazyWithRetry(() => import("./pages/AdminApprovals"));
const AdminAgents = lazyWithRetry(() => import("./pages/AdminAgents"));
const AdminAuditLog = lazyWithRetry(() => import("./pages/AdminAuditLog"));
const AdminSupportKb = lazyWithRetry(() => import("./pages/AdminSupportKb"));
const AdminSupportTickets = lazyWithRetry(() => import("./pages/AdminSupportTickets"));
const AdminSupport = lazyWithRetry(() => import("./pages/AdminSupport"));
const AdminLifecycle = lazyWithRetry(() => import("./pages/AdminLifecycle"));
const AdminCrm = lazyWithRetry(() => import("./pages/AdminCrm"));
const AdminMedia = lazyWithRetry(() => import("./pages/AdminMedia"));
// Admin Backend Overhaul (PRD: feat/admin-backend-overhaul) — stubs until each
// story fleshes the dedicated page out. See AdminPlaceholder for the shell.
const AdminHotels = lazyWithRetry(() => import("./pages/AdminHotels"));
const AdminAttractions = lazyWithRetry(() => import("./pages/AdminAttractions"));
const AdminPlaygrounds = lazyWithRetry(() => import("./pages/AdminPlaygrounds"));
const AdminSocial = lazyWithRetry(() => import("./pages/AdminSocial"));
const AdminEmail = lazyWithRetry(() => import("./pages/AdminEmail"));
const AdminDeals = lazyWithRetry(() => import("./pages/AdminDeals"));
const AdminGuides = lazyWithRetry(() => import("./pages/AdminGuides"));
const AdminVenuePages = lazyWithRetry(() => import("./pages/AdminVenuePages"));
const AdminTrails = lazyWithRetry(() => import("./pages/AdminTrails"));
const AdminTeams = lazyWithRetry(() => import("./pages/AdminTeams"));
const AdminItineraries = lazyWithRetry(() => import("./pages/AdminItineraries"));
const AdminMeetingVenues = lazyWithRetry(() => import("./pages/AdminMeetingVenues"));
const AdminPartnerships = lazyWithRetry(() => import("./pages/AdminPartnerships"));
const AdminFeedback = lazyWithRetry(() => import("./pages/AdminFeedback"));
const AdminTrending = lazyWithRetry(() => import("./pages/AdminTrending"));
const AdminEventSubmissions = lazyWithRetry(
  () => import("./pages/AdminEventSubmissions"),
);
const AdminClosureReviews = lazyWithRetry(
  () => import("./pages/AdminClosureReviews"),
);
const AdminRestaurantCandidates = lazyWithRetry(
  () => import("./pages/AdminRestaurantCandidates"),
);
const AdminBusinessClaims = lazyWithRetry(
  () => import("./pages/AdminBusinessClaims"),
);
const BestOf = lazyWithRetry(() => import("./pages/BestOf"));
const BestOfCategory = lazyWithRetry(() => import("./pages/BestOfCategory"));
const WhatsNew = lazyWithRetry(() => import("./pages/WhatsNew"));

// Maximum number of remembered scroll positions (bounds the map over a long
// session; anything older than the last 50 pages isn't worth restoring).
const MAX_REMEMBERED_SCROLL_POSITIONS = 50;

// Scroll management on route changes. An SPA route change is not a page load,
// so the browser's own scroll restoration never kicks in.
//
// Forward navigation starts at the top of the new page. Going *back* restores
// where you were, so returning to a long list doesn't dump you at the top of it
// and make you scroll all the way down again.
//
// Keyed on pathname only: state that lives in the query string (the selected
// tab, filters) must never cause a scroll jump.
function ScrollRestoration() {
  const { pathname } = useLocation();
  const navigationType = useNavigationType();
  const positionsRef = useRef<Map<string, number>>(new Map());
  const currentPathRef = useRef(pathname);

  // Continuously remember where the user is on the current page.
  useEffect(() => {
    const handleScroll = () => {
      const positions = positionsRef.current;
      if (
        positions.size >= MAX_REMEMBERED_SCROLL_POSITIONS &&
        !positions.has(currentPathRef.current)
      ) {
        const oldest = positions.keys().next().value;
        if (oldest !== undefined) positions.delete(oldest);
      }
      positions.set(currentPathRef.current, window.scrollY);
    };
    window.addEventListener('scroll', handleScroll, { passive: true });
    return () => window.removeEventListener('scroll', handleScroll);
  }, []);

  useEffect(() => {
    currentPathRef.current = pathname;
    const saved =
      navigationType === 'POP' ? positionsRef.current.get(pathname) : undefined;

    if (saved === undefined) {
      window.scrollTo({ top: 0, behavior: 'instant' as ScrollBehavior });
      return;
    }

    // The page we're returning to may still be fetching, so the document can be
    // too short to reach `saved` on the first frame. Re-apply a few times, and
    // bail out the moment the user takes over so we never fight their input.
    let cancelled = false;
    const cancel = () => {
      cancelled = true;
    };
    const interactionEvents = ['wheel', 'touchstart', 'keydown', 'mousedown'];
    interactionEvents.forEach((event) =>
      window.addEventListener(event, cancel, { once: true, passive: true })
    );

    const restore = () => {
      if (cancelled) return;
      window.scrollTo({ top: saved, behavior: 'instant' as ScrollBehavior });
    };

    restore();
    const frame = requestAnimationFrame(restore);
    const timers = [setTimeout(restore, 120), setTimeout(restore, 400)];

    return () => {
      cancelled = true;
      cancelAnimationFrame(frame);
      timers.forEach(clearTimeout);
      interactionEvents.forEach((event) =>
        window.removeEventListener(event, cancel)
      );
    };
  }, [pathname, navigationType]);

  return null;
}

const KeyboardShortcutsProvider = ({ children }: { children: React.ReactNode }) => {
  const [showShortcutsModal, setShowShortcutsModal] = useState(false);

  // Enable focus management on route changes for accessibility
  useFocusOnRouteChange("main-content", true);

  // Track page views for analytics dashboard
  usePageTracking();

  const showHelp = useCallback(() => setShowShortcutsModal(true), []);

  return (
    <div>
      {children}
      <Suspense fallback={null}>
        <KeyboardShortcutListener onShowHelp={showHelp} />
      </Suspense>
      {/* WEB-PERF-020 AC3: mounted only while open, so its chunk is fetched the
          first time someone presses "?" rather than by every visitor. */}
      {showShortcutsModal && (
        <Suspense fallback={null}>
          <KeyboardShortcutsModal open onOpenChange={setShowShortcutsModal} />
        </Suspense>
      )}
    </div>
  );
};

const App = () => (
  <AccessibilityProvider>
  {/* Defines the <symbol> set every <SpriteIcon /> references. Rendered
      once, before anything that uses it (WEB-PERF-023). */}
  <LucideSprite />
    {/* No app-root TooltipProvider. Every consumer of ui/tooltip already
        wraps itself in one - AIDisclosureBadge, PremiumBadge,
        RecommendationBadge, MenuUrlManager and sidebar (which needs its own
        anyway, for delayDuration={0}) - so this one was redundant, and it
        was the only thing pulling the Radix tooltip and its floating-ui
        popper into the render-blocking entry chunk. WEB-PERF-020. */}
    <BrowserRouter future={ROUTER_FUTURE}>
      <ScrollRestoration />
      <AuthProvider>
        <SessionManager />
        <GuestFavoriteMigrator />
        <ReferralCapture />
        {/* Publishes data-queries-settled on <html> for scripts/prerender.mjs.
            Renders nothing and does no work in a browser beyond one attribute. */}
        <PrerenderSignal />
        <GlobalUpgradeModal />
        <OfflineBanner />
        <ErrorBoundary>
          <KeyboardShortcutsProvider>
            {/* Both toasters are lazy. Neither draws anything until a toast
                fires, and between them they were 58 KB of the entry chunk -
                sonner 32.7 KB and @radix-ui/react-toast 25.4 KB, measured
                (WEB-PERF-020).

                SAFE FOR THE SHADCN ONE BY CONSTRUCTION: use-toast keeps its
                state in a module-level `memoryState` and useToast() seeds from
                it on mount, so a toast dispatched before this mounts is still
                rendered when it does.

                SONNER IS SAFE ONLY WHILE NOTHING ON THE CRITICAL PATH IMPORTS
                IT, and that had already stopped being true. This comment used to
                assert it flatly; the build disagreed - sonner was back in the
                entry chunk, put there by one static import in
                useGuestFavoriteMigration, which GuestFavoriteMigrator mounts at
                the root a few lines above. Making a component lazy does not keep
                its library out of the entry if anything eager still imports the
                library. That import is now dynamic, worth 9.2 KB gz.
                  The check is `grep -l sonner dist/assets/index-*.js` after a
                  build, not reading this comment. A root-mounted headless
                  component is the easy way to reintroduce it.
                Its toast() otherwise lives in the sonner module, so any page that
                raises one has already loaded sonner; and handleError does not
                toast at all today (see showErrorToUser). Suspense fallback is
                null: a toaster that has not arrived should render nothing, not a
                placeholder. */}
            <Suspense fallback={null}>
              <Toaster />
              <Sonner />
            </Suspense>
            <AccessibilityWidget />
            <RouteErrorBoundary>
            <Routes>
            {/* WEB-UX-041: the header and footer are rendered by SiteLayout,
                outside <main>, so they are the page's banner and contentinfo
                landmarks. chrome="none" is every route that rendered neither
                before the move (admin, auth, the bare legal and newsletter
                pages); chrome="header" is the three that had a header and no
                footer. A page that needs a different footer calls
                useSiteFooter(). */}
            <Route element={<SiteLayout chrome="none" />}>
              <Route path="/auth" element={<Auth />} />
              <Route path="/auth/callback" element={<AuthCallback />} />
              <Route path="/admin" element={<ProtectedRoute requireAdmin><Admin /></ProtectedRoute>} />
              <Route path="/admin/content" element={<ProtectedRoute requireAdmin><AdminContent /></ProtectedRoute>} />
              <Route path="/admin/ai" element={<ProtectedRoute requireAdmin><AdminAI /></ProtectedRoute>} />
              <Route path="/admin/tools" element={<ProtectedRoute requireAdmin><AdminTools /></ProtectedRoute>} />
              <Route path="/admin/analytics-dashboard" element={<ProtectedRoute requireAdmin><AdminAnalyticsPage /></ProtectedRoute>} />
              <Route path="/admin/oauth/callback" element={<ProtectedRoute requireAdmin><AdminGscCallback /></ProtectedRoute>} />
              <Route path="/admin/seo" element={<ProtectedRoute requireAdmin><SEODashboard /></ProtectedRoute>} />
              <Route path="/admin/security" element={<ProtectedRoute requireAdmin><AdminSecurity /></ProtectedRoute>} />
              <Route path="/admin/system" element={<ProtectedRoute requireAdmin><AdminSystem /></ProtectedRoute>} />
              <Route path="/admin/autonomy" element={<ProtectedRoute requireAdmin><AdminAutonomy /></ProtectedRoute>} />
              <Route path="/admin/inbox" element={<ProtectedRoute requireAdmin><AdminInbox /></ProtectedRoute>} />
              <Route path="/admin/approvals" element={<ProtectedRoute requireAdmin><AdminApprovals /></ProtectedRoute>} />
              <Route path="/admin/agents" element={<ProtectedRoute requireAdmin><AdminAgents /></ProtectedRoute>} />
              <Route path="/admin/agent-audit" element={<ProtectedRoute requireAdmin><AdminAuditLog /></ProtectedRoute>} />
              <Route path="/admin/support-kb" element={<ProtectedRoute requireAdmin><AdminSupportKb /></ProtectedRoute>} />
              <Route path="/admin/support-tickets" element={<ProtectedRoute requireAdmin><AdminSupportTickets /></ProtectedRoute>} />
              <Route path="/admin/support" element={<ProtectedRoute requireAdmin><AdminSupport /></ProtectedRoute>} />
              <Route path="/admin/lifecycle" element={<ProtectedRoute requireAdmin><AdminLifecycle /></ProtectedRoute>} />
              <Route path="/admin/crm" element={<ProtectedRoute requireAdmin><AdminCrm /></ProtectedRoute>} />
              <Route path="/admin/media" element={<ProtectedRoute requireAdmin><AdminMedia /></ProtectedRoute>} />
              <Route path="/admin/menus" element={<ProtectedRoute requireAdmin><AdminMenus /></ProtectedRoute>} />
              {/* Admin Backend Overhaul routes — stubs until each story replaces the page */}
              <Route path="/admin/hotels" element={<ProtectedRoute requireAdmin><AdminHotels /></ProtectedRoute>} />
              <Route path="/admin/attractions" element={<ProtectedRoute requireAdmin><AdminAttractions /></ProtectedRoute>} />
              <Route path="/admin/playgrounds" element={<ProtectedRoute requireAdmin><AdminPlaygrounds /></ProtectedRoute>} />
              <Route path="/admin/social" element={<ProtectedRoute requireAdmin><AdminSocial /></ProtectedRoute>} />
              <Route path="/admin/email" element={<ProtectedRoute requireAdmin><AdminEmail /></ProtectedRoute>} />
              <Route path="/admin/deals" element={<ProtectedRoute requireAdmin><AdminDeals /></ProtectedRoute>} />
              <Route path="/admin/guides" element={<ProtectedRoute requireAdmin><AdminGuides /></ProtectedRoute>} />
              <Route path="/admin/venue-pages" element={<ProtectedRoute requireAdmin><AdminVenuePages /></ProtectedRoute>} />
              <Route path="/admin/trails" element={<ProtectedRoute requireAdmin><AdminTrails /></ProtectedRoute>} />
              <Route path="/admin/teams" element={<ProtectedRoute requireAdmin><AdminTeams /></ProtectedRoute>} />
              <Route path="/admin/itineraries" element={<ProtectedRoute requireAdmin><AdminItineraries /></ProtectedRoute>} />
              <Route path="/admin/meeting-venues" element={<ProtectedRoute requireAdmin><AdminMeetingVenues /></ProtectedRoute>} />
              <Route path="/admin/partnerships" element={<ProtectedRoute requireAdmin><AdminPartnerships /></ProtectedRoute>} />
              <Route path="/admin/feedback" element={<ProtectedRoute requireAdmin><AdminFeedback /></ProtectedRoute>} />
              <Route path="/admin/trending" element={<ProtectedRoute requireAdmin><AdminTrending /></ProtectedRoute>} />
              <Route path="/admin/event-submissions" element={<ProtectedRoute requireAdmin><AdminEventSubmissions /></ProtectedRoute>} />
              <Route path="/admin/business-claims" element={<ProtectedRoute requireAdmin><AdminBusinessClaims /></ProtectedRoute>} />
              <Route path="/admin/closure-reviews" element={<ProtectedRoute requireAdmin><AdminClosureReviews /></ProtectedRoute>} />
              <Route path="/admin/restaurant-candidates" element={<ProtectedRoute requireAdmin><AdminRestaurantCandidates /></ProtectedRoute>} />
              <Route
                path="/admin/articles/new"
                element={<ProtectedRoute requireAdmin><AdminArticleEditor /></ProtectedRoute>}
              />
              <Route
                path="/admin/articles/edit/:id"
                element={<ProtectedRoute requireAdmin><AdminArticleEditor /></ProtectedRoute>}
              />
              <Route
                path="/admin/cms"
                element={<ProtectedRoute requireAdmin><CMSDashboard /></ProtectedRoute>}
              />
              <Route path="/admin/campaigns" element={<ProtectedRoute requireAdmin><AdminCampaigns /></ProtectedRoute>} />
              <Route path="/admin/campaigns/:campaignId" element={<ProtectedRoute requireAdmin><AdminCampaignDetail /></ProtectedRoute>} />
              <Route path="/admin/refunds" element={<ProtectedRoute requireAdmin><AdminRefunds /></ProtectedRoute>} />
              {/* Lead magnet tools */}
              <Route path="/tools/event-promotion-planner" element={<EventPromotionPlanner />} />
              {/* Affiliate disclosure */}
              <Route path="/affiliate-disclosure" element={<AffiliateDisclosure />} />
              <Route path="/cookie-policy" element={<CookiePolicy />} />
              <Route path="/dmca" element={<DMCAPolicy />} />
              <Route path="/acceptable-use" element={<AcceptableUsePolicy />} />
              {/* WEB-ADS-014: three advertiser surfaces linked here and it was not a route. */}
              <Route path="/advertising-policies" element={<AdvertisingPolicies />} />
              <Route path="/dpa" element={<DataProcessingAgreement />} />
              {/* One-click newsletter unsubscribe (CAN-SPAM §5(a)(5)) */}
              <Route path="/unsubscribe" element={<Unsubscribe />} />
              {/* Newsletter double opt-in confirmation (WEB-FEAT-019) */}
              <Route path="/newsletter/confirm" element={<NewsletterConfirm />} />
            </Route>
            <Route element={<SiteLayout chrome="header" />}>
              <Route path="/dashboard" element={<ProtectedRoute><UserDashboard /></ProtectedRoute>} />
              <Route path="/support" element={<Support />} />
              <Route path="/csat" element={<Csat />} />
            </Route>
            <Route element={<SiteLayout />}>
              <Route path="/" element={<Index />} />
              <Route path="/auth/verified" element={<AuthVerified />} />
              <Route path="/auth/reset-password" element={<ResetPassword />} />
              <Route path="/profile" element={<ProtectedRoute><Profile /></ProtectedRoute>} />
              <Route path="/my-events" element={<ProfilePage />} />
              <Route path="/restaurants" element={<Restaurants />} />
              {/* Restaurant SEO hub pages */}
              <Route path="/restaurants/open-now" element={<OpenNowRestaurants />} />
              <Route path="/restaurants/new" element={<NewRestaurants />} />
              <Route path="/restaurants/dietary" element={<DietaryRestaurants />} />
              {/* Eat & Drink pass 2 WP4.13: one self-canonical path per diet. */}
              <Route path="/restaurants/dietary/:diet" element={<DietaryRestaurants />} />
              <Route path="/attractions" element={<Attractions />} />
              <Route path="/playgrounds" element={<Playgrounds />} />
              <Route path="/events" element={<EventsPage />} />
              {/* Time-sensitive SEO pages */}
              <Route path="/events/today" element={<EventsToday />} />
              <Route
                path="/events/this-weekend"
                element={<EventsThisWeekend />}
              />
              {/* Location-based discovery */}
              <Route path="/events/near-me" element={<EventsNearMe />} />
              {/* Category SEO hub pages */}
              <Route path="/events/free" element={<FreeEvents />} />
              <Route path="/events/kids" element={<KidsEvents />} />
              <Route path="/events/date-night" element={<DateNightEvents />} />
              {/* Location-based event pages */}
              <Route
                path="/events/west-des-moines"
                element={<EventsByLocation />}
              />
              <Route path="/events/ankeny" element={<EventsByLocation />} />
              <Route path="/events/urbandale" element={<EventsByLocation />} />
              <Route path="/events/johnston" element={<EventsByLocation />} />
              <Route path="/events/altoona" element={<EventsByLocation />} />
              <Route path="/events/clive" element={<EventsByLocation />} />
              <Route
                path="/events/windsor-heights"
                element={<EventsByLocation />}
              />
              <Route path="/events/waukee" element={<EventsByLocation />} />
              <Route path="/events/series/:slug" element={<EventSeriesPage />} />
              <Route path="/events/:slug" element={<EventsSegmentHandler />} />
              <Route path="/articles" element={<Articles />} />
              <Route path="/articles/:slug" element={<ArticleDetails />} />
              <Route path="/restaurants/:slug" element={<RestaurantDetails />} />
              <Route path="/attractions/:slug" element={<AttractionDetails />} />
              <Route path="/playgrounds/:slug" element={<PlaygroundDetails />} />
              {/* Hotels / Stay pages */}
              <Route path="/stay" element={<Hotels />} />
              <Route path="/stay/:slug" element={<HotelDetails />} />
              {/* SEO-045: hotels near one venue, by straight-line distance. */}
              <Route path="/stay/near/:slug" element={<HotelsNearVenue />} />
              <Route path="/advertise" element={<Advertise />} />
              <Route path="/advertise/success" element={<AdvertiseSuccess />} />
              <Route path="/advertise/cancel" element={<AdvertiseCancel />} />
              <Route path="/campaigns" element={<ProtectedRoute><CampaignDashboard /></ProtectedRoute>} />
              <Route path="/campaigns/:campaignId" element={<ProtectedRoute><CampaignDetail /></ProtectedRoute>} />
              <Route path="/campaigns/:campaignId/creatives" element={<ProtectedRoute><UploadCreatives /></ProtectedRoute>} />
              <Route path="/campaigns/:campaignId/analytics" element={<ProtectedRoute><CampaignAnalytics /></ProtectedRoute>} />
              <Route path="/campaigns/team" element={<ProtectedRoute><TeamManagement /></ProtectedRoute>} />
              <Route path="/weekend" element={<WeekendPage />} />
              <Route path="/neighborhoods" element={<NeighborhoodsPage />} />
              <Route
                path="/neighborhoods/:neighborhood"
                element={<NeighborhoodPage />}
              />
              <Route path="/iowa-state-fair" element={<IowaStateFairPage />} />
              <Route path="/social" element={<Social />} />
              <Route path="/gamification" element={<Gamification />} />
              <Route path="/pricing" element={<Pricing />} />
              <Route path="/subscription/success" element={<SubscriptionSuccess />} />
              <Route path="/subscription" element={<ProtectedRoute><SubscriptionPortal /></ProtectedRoute>} />
              <Route
                path="/business-partnership"
                element={<BusinessPartnership />}
              />
              <Route path="/business" element={<BusinessHub />} />
              <Route path="/business/claim/:type/:id" element={<ClaimListing />} />
              <Route path="/search" element={<SearchResults />} />
              <Route path="/search/advanced" element={<AdvancedSearchPage />} />
              <Route path="/guides" element={<GuidesPage />} />
              {/* Eat & Drink pass 2 WP4.7: /real-time was a second "what's open"
                  page with no status filter and two dead buttons. It goes to
                  open-now; public/_redirects 301s it too. Keep for >= 1 release. */}
              <Route path="/real-time" element={<Navigate to="/restaurants/open-now" replace />} />
              {/* AI-powered features */}
              <Route path="/trip-planner" element={<TripPlanner />} />
              <Route path="/trips/shared/:code" element={<SharedTrip />} />
              <Route path="/in/:code" element={<SharePoll />} />
              {/* Curated itineraries */}
              <Route path="/itineraries" element={<ItinerariesPage />} />
              <Route path="/itineraries/:slug" element={<ItineraryDetail />} />
              {/* Deals & coupons */}
              <Route path="/deals" element={<DealsPage />} />
              {/* Discovery map */}
              <Route path="/map" element={<DiscoverMap />} />
              {/* Event submission */}
              <Route path="/submit-event" element={<SubmitEvent />} />
              {/* Legal pages */}
              <Route path="/privacy-policy" element={<PrivacyPolicy />} />
              <Route path="/terms" element={<Terms />} />
              <Route path="/accessibility" element={<AccessibilityStatement />} />
              <Route path="/account/delete" element={<AccountDeletion />} />
              {/* Contact page */}
              <Route path="/contact" element={<Contact />} />
              <Route path="/about" element={<About />} />
              {/* Community voting */}
              <Route path="/best-of" element={<BestOf />} />
              <Route path="/best-of/:category" element={<BestOfCategory />} />
              {/* Scene updates feed */}
              <Route path="/whats-new" element={<WhatsNew />} />
              {/* Visitor & planner pages */}
              <Route path="/getting-around" element={<GettingAround />} />
              <Route path="/visitors-guide" element={<VisitorsGuide />} />
              <Route path="/group-travel" element={<GroupTravel />} />
              <Route path="/guides/:slug" element={<SeasonalGuide />} />
              {/* Content hubs */}
              <Route path="/music" element={<MusicHub />} />
              <Route path="/music/venues/:slug" element={<VenueDetail />} />
              <Route path="/sports" element={<SportsHub />} />
              <Route path="/sports/:slug" element={<TeamDetail />} />
              <Route path="/outdoors" element={<OutdoorsHub />} />
              <Route path="/outdoors/:slug" element={<TrailDetail />} />
              <Route path="/breweries" element={<BreweryTrail />} />
              {/* pSEO 2.0 programmatic pages — catch-all before 404 */}
              <Route path="/things-to-do" element={<ThingsToDoHub />} />
              <Route path="/guide/:location" element={<PseoRoutePage />} />
              <Route path="/things-to-do/:seg1" element={<PseoRoutePage />} />
              <Route path="/things-to-do/:seg1/:seg2" element={<PseoRoutePage />} />
              <Route path="/nightlife/:seg1" element={<PseoRoutePage />} />
              <Route path="/nightlife/:seg1/:seg2" element={<PseoRoutePage />} />
              {/* Generic pSEO catch-all for category/location combos like
                  /brunch/east-village, /italian/valley-junction, /asian/ankeny.
                  React Router v6 ranks static segments higher than dynamic ones,
                  so existing routes (e.g. /restaurants/:slug) still match first. */}
              <Route path="/:seg1/:seg2" element={<PseoRoutePage />} />
              <Route path="/:seg1" element={<PseoRoutePage />} />
              {/* ADD ALL CUSTOM ROUTES ABOVE THE CATCH-ALL "*" ROUTE */}
              <Route path="*" element={<NotFound />} />
            </Route>
          </Routes>
          </RouteErrorBoundary>
          <CookieConsentGate />
          <BottomNav />
        </KeyboardShortcutsProvider>
      </ErrorBoundary>
      </AuthProvider>
    </BrowserRouter>
  </AccessibilityProvider>
);

export default App;
