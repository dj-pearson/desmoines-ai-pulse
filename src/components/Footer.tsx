import { useState } from "react";
import { Heart, Utensils, Map, Crown, Facebook, Twitter, Instagram, PlusCircle, DollarSign } from "lucide-react";
import { Link, useLocation } from "react-router-dom";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { BRAND } from "@/lib/brandConfig";
import { OptimizedLogo } from "@/components/OptimizedLogo";
import { reopenConsentBanner } from "@/lib/cookieConsent";
import { SiteDirectory } from "@/components/seo/SiteDirectory";
import { SpriteIcon } from "@/components/ui/SpriteIcon";
import { PreferredSourceButton } from "@/components/seo/PreferredSourceButton";
import { useNewsletterSubscription } from "@/hooks/useNewsletterSubscription";
import { useAuthFlags } from "@/contexts/AuthContext";
import { MemberUpgradeGate } from "@/components/header/UserMenu";
import { signUpHref } from "@/components/header/navigationConfig";
import {
  NEWSLETTER_PROMISE,
  NEWSLETTER_SUBMIT_LABEL,
  NEWSLETTER_SUBMITTING_LABEL,
} from "@/content/newsletterCopy";

/** Footer column titles: sentence case, no tracking. */
const COLUMN_TITLE = "text-sm font-semibold mb-4 text-neutral-200";

interface FooterProps {
  /**
   * Show the Google preferred-source button (SEO-037). Off on restaurant and
   * event detail pages, and on pages that already place one in their body
   * (article, homepage, this weekend), so no page shows it twice.
   */
  preferredSource?: boolean;
  /** Show the newsletter form. Off on pages with their own signup (WEB-ADS-044). */
  newsletter?: boolean;
}

export default function Footer({ preferredSource = true, newsletter = true }: FooterProps = {}) {
  const [email, setEmail] = useState("");
  const { subscribe, loading: isLoading } = useNewsletterSubscription();
  const { isAuthenticated } = useAuthFlags();
  const { pathname, search } = useLocation();

  // Double opt-in through the newsletter-subscribe edge function (WEB-FEAT-019,
  // Home plan WP7). This used to insert into newsletter_subscribers from the
  // browser, which skipped confirmation (the column default is 'active'), told
  // anyone typing an address whether it was already subscribed (the 23505
  // branch), and wrote consent_records before the person had confirmed
  // anything. Consent is now recorded by the confirm RPC when the emailed link
  // is clicked, and the hook shows the server's one answer for every outcome.
  const handleNewsletterSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!email) return;
    const ok = await subscribe({ email, source: "footer" });
    if (ok) setEmail("");
  };

  return (
    <footer className="bg-neutral-900 text-white" aria-labelledby="site-footer-heading">
      <h2 id="site-footer-heading" className="sr-only">
        Site footer
      </h2>
      {/* CTA Banner: only for people who could act on it (guests and free
          members), the same gate the header's Upgrade link uses. */}
      <MemberUpgradeGate isAuthenticated={isAuthenticated}>
      <div className="bg-primary py-8">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
          <div className="flex flex-col md:flex-row items-center justify-between gap-4">
            <div className="text-center md:text-left">
              <h3 className="text-xl font-bold text-primary-foreground mb-1">
                Unlock premium features
              </h3>
              <p className="text-primary-foreground/90 text-sm">
                Unlimited favorites, saved-search alerts and no ads with Insider
              </p>
            </div>
            {/* asChild: one interactive element, not a <button> inside an <a>. */}
            <Button asChild size="lg" variant="secondary" className="font-semibold">
              <Link to="/pricing">
                <Crown className="h-4 w-4 mr-2" aria-hidden="true" />
                View Plans
                <SpriteIcon name="arrow-right" className="h-4 w-4 ml-2" aria-hidden="true" />
              </Link>
            </Button>
          </div>
        </div>
      </div>
      </MemberUpgradeGate>

      {/* Main Footer */}
      <div className="py-12">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
          {/* TWO-UP LINK COLUMNS ON A PHONE (WEB-UX-037).
              Measured at 375x800: this grid was 1376px with everything in one
              column - brand 360, Explore 320, For You 156, Business 444. The
              three link columns are short lists of one-line items, so stacking
              them wasted the right half of the screen for 920px of the scroll.
              grid-cols-2 pairs them; the brand cell keeps the full width
              because its newsletter input needs it. */}
          <div className="grid grid-cols-2 md:grid-cols-2 lg:grid-cols-5 gap-x-6 gap-y-8">
            {/* Brand */}
            {/* md:col-span-1 is LOAD-BEARING. Without it the mobile
                `col-span-2` carries into the md 2-column layout, the brand cell
                takes a whole row of its own, and the tablet footer grows 336px
                (2157 -> 2493 measured at 768). The full width is only wanted
                where the grid is 2 columns wide and the newsletter input needs
                them both. */}
            <div className="col-span-2 md:col-span-1 lg:col-span-2">
              <OptimizedLogo
                variant="logo2"
                alt="Des Moines Insider"
                className="h-12 w-auto mb-4"
                height={48}
                loading="lazy"
                fetchPriority="low"
              />
              <p className="text-neutral-400 mb-4 text-sm">
                Events, restaurants and things to do in Des Moines, updated
                daily. {/* WEB-SEO-016: "Join 15,000+ locals" removed — nothing
                measures it. */}
              </p>

              {newsletter && (
                <>
                  {/* Newsletter Benefit Line */}
                  <p className="text-neutral-300 text-sm mb-2 flex items-center gap-1.5">
                    {NEWSLETTER_PROMISE}
                  </p>

                  {/* Newsletter Mini Form */}
                  <form onSubmit={handleNewsletterSubmit} className="flex gap-2 mb-2" aria-label="Newsletter subscription">
                    <label htmlFor="footer-newsletter-email" className="sr-only">Email address for newsletter</label>
                    <Input
                      id="footer-newsletter-email"
                      type="email"
                      autoComplete="email"
                      inputMode="email"
                      placeholder="you@example.com"
                      value={email}
                      onChange={(e) => setEmail(e.target.value)}
                      className="bg-neutral-800 border-neutral-700 text-white placeholder:text-neutral-400 h-11"
                      required
                      aria-describedby="newsletter-description"
                    />
                    <span id="newsletter-description" className="sr-only">Subscribe to receive weekly updates about Des Moines events</span>
                    <Button type="submit" disabled={isLoading} size="sm" className="h-11 px-5 whitespace-nowrap">
                      {isLoading ? NEWSLETTER_SUBMITTING_LABEL : NEWSLETTER_SUBMIT_LABEL}
                    </Button>
                  </form>

                  {/* CAN-SPAM disclosure. Submitting starts a double opt-in; the
                      consent_records row is written when the emailed link is
                      confirmed, not here. */}
                  <p className="text-neutral-400 text-xs mb-1 flex items-center gap-1">
                    <SpriteIcon name="users" className="h-3 w-3" aria-hidden="true" />
                    Free forever, unsubscribe anytime.
                  </p>
                  <p className="text-neutral-400 text-[11px] mb-4 leading-snug">
                    By subscribing you agree to receive marketing emails from Des Moines Insider and acknowledge our{" "}
                    <Link to="/privacy-policy" className="underline hover:text-neutral-300">
                      Privacy Policy
                    </Link>
                    . Every email includes a one-click unsubscribe link.
                  </p>
                </>
              )}

              {/* Social Links.

                  WEB-SEO-023: these linked to bare facebook.com, twitter.com
                  and instagram.com -- the SITES, not profiles. A "Follow us on
                  Facebook" button that opens Facebook's homepage is a dead
                  control that looks alive, and it disagreed with the sameAs
                  array the JSON-LD was emitting at the same time.

                  Both now read BRAND.social, which is empty until the owner
                  supplies real profile URLs. An absent row of icons is honest;
                  three icons that go nowhere are not. */}
              {BRAND.social.length > 0 && (
                <div className="flex gap-3" role="group" aria-label="Social media links">
                  {BRAND.social.map((href) => {
                    const network = href.includes('facebook')
                      ? { label: 'Facebook', Icon: Facebook }
                      : href.includes('instagram')
                        ? { label: 'Instagram', Icon: Instagram }
                        : { label: 'X', Icon: Twitter };
                    return (
                      <a
                        key={href}
                        href={href}
                        target="_blank"
                        rel="noopener noreferrer"
                        aria-label={`Follow us on ${network.label} (opens in new tab)`}
                        className="tap-area-44 w-9 h-9 rounded-full bg-neutral-800 hover:bg-neutral-700 flex items-center justify-center transition-colors focus:outline-none focus:ring-2 focus:ring-primary focus:ring-offset-2 focus:ring-offset-neutral-900"
                      >
                        <network.Icon className="h-4 w-4" aria-hidden="true" />
                      </a>
                    );
                  })}
                </div>
              )}

              {/* App Store badge. */}
              <a
                href="https://apps.apple.com/us/app/des-moines-insider-events/id6759137729"
                target="_blank"
                rel="noopener noreferrer"
                aria-label="Download Des Moines Insider on the App Store (opens in new tab)"
                className="inline-flex min-h-11 items-center mt-4 focus:outline-none focus:ring-2 focus:ring-primary focus:ring-offset-2 focus:ring-offset-neutral-900 rounded-lg"
              >
                <img
                  src="https://tools.applemediaservices.com/api/badges/download-on-the-app-store/black/en-us?size=250x83&releaseDate=1700000000"
                  alt="Download on the App Store"
                  width={120}
                  height={40}
                  className="h-10 w-auto"
                  loading="lazy"
                />
              </a>
            </div>

            {/* Explore */}
            <nav aria-label="Explore links">
              <h3 className={COLUMN_TITLE}>Explore</h3>
              <ul className="footer-link-list space-y-2">
                <li>
                  <Link to="/events" className="footer-link flex items-center gap-2">
                    <SpriteIcon name="calendar" className="h-3.5 w-3.5" /> Events
                  </Link>
                </li>
                <li>
                  <Link to="/events/today" className="footer-link">
                    Today's Events
                  </Link>
                </li>
                <li>
                  <Link to="/events/this-weekend" className="footer-link">
                    This Weekend
                  </Link>
                </li>
                <li>
                  <Link to="/trip-planner" className="footer-link">
                    Plan a trip
                  </Link>
                </li>
                <li>
                  <Link to="/restaurants" className="footer-link flex items-center gap-2">
                    <Utensils className="h-3.5 w-3.5" /> Restaurants
                  </Link>
                </li>
                <li>
                  {/* SEO-039: a static link to the openings list from every page, the homepage included. */}
                  <Link to="/restaurants/new" className="footer-link">
                    New Restaurants
                  </Link>
                </li>
                <li>
                  <Link to="/attractions" className="footer-link flex items-center gap-2">
                    <SpriteIcon name="map-pin" className="h-3.5 w-3.5" /> Attractions
                  </Link>
                </li>
                <li>
                  <Link to="/map" className="footer-link flex items-center gap-2">
                    <Map className="h-3.5 w-3.5" /> Discover Map
                  </Link>
                </li>
                <li>
                  <Link to="/deals" className="footer-link flex items-center gap-2">
                    <DollarSign className="h-3.5 w-3.5" /> Deals & Coupons
                  </Link>
                </li>
                <li>
                  <Link to="/stay" className="footer-link flex items-center gap-2">
                    <SpriteIcon name="building-2" className="h-3.5 w-3.5" /> Hotels & Stay
                  </Link>
                </li>
                <li>
                  <Link to="/submit-event" className="footer-link flex items-center gap-2">
                    <PlusCircle className="h-3.5 w-3.5" /> Submit an Event
                  </Link>
                </li>
              </ul>
            </nav>

            {/* For You */}
            <nav aria-label="Account links">
              <h3 className={COLUMN_TITLE}>For you</h3>
              <ul className="footer-link-list space-y-2">
                <li>
                  <Link to="/pricing" className="footer-link">
                    Pricing
                  </Link>
                </li>
                {!isAuthenticated && (
                  <li>
                    <Link to={signUpHref(pathname, search)} className="footer-link">
                      Sign Up Free
                    </Link>
                  </li>
                )}
                <li>
                  <Link to="/gamification" className="footer-link">
                    Earn Rewards
                  </Link>
                </li>
                <li>
                  <Link to="/articles" className="footer-link">
                    Articles & Guides
                  </Link>
                </li>
              </ul>
            </nav>

            {/* Business & Legal */}
            <nav aria-label="Business links">
              <h3 className={COLUMN_TITLE}>Business</h3>
              <ul className="footer-link-list space-y-2">
                <li>
                  <Link to="/advertise" className="footer-link">
                    Advertise With Us
                  </Link>
                </li>
                <li>
                  <Link to="/business-partnership" className="footer-link">
                    Business Partnership
                  </Link>
                </li>
                <li>
                  <Link to="/privacy-policy" className="footer-link">
                    Privacy Policy
                  </Link>
                </li>
                <li>
                  <Link to="/terms" className="footer-link">
                    Terms of Service
                  </Link>
                </li>
                <li>
                  <Link to="/accessibility" className="footer-link">
                    Accessibility
                  </Link>
                </li>
                <li>
                  <Link to="/cookie-policy" className="footer-link">
                    Cookie Policy
                  </Link>
                </li>
                <li>
                  <Link to="/acceptable-use" className="footer-link">
                    Acceptable Use
                  </Link>
                </li>
                <li>
                  <Link to="/dmca" className="footer-link">
                    DMCA / Copyright
                  </Link>
                </li>
                <li>
                  <Link to="/dpa" className="footer-link">
                    Data Processing (DPA)
                  </Link>
                </li>
                <li>
                  <Link to="/about" className="footer-link">
                    About Us
                  </Link>
                </li>
                <li>
                  <Link to="/contact" className="footer-link">
                    Contact Us
                  </Link>
                </li>
                <li>
                  <Link to="/support" className="footer-link">
                    Help &amp; Support
                  </Link>
                </li>
                <li>
                  <Link to="/affiliate-disclosure" className="footer-link">
                    Affiliate Disclosure
                  </Link>
                </li>
                <li>
                  {/* CPRA §1798.135 requires a clear, conspicuous "Do Not Sell or
                      Share" / privacy-choices link. Reopens the consent panel
                      (pre-filled) so the opt-out is functional site-wide, logged
                      out or in — without wiping any existing choice. */}
                  <button
                    type="button"
                    onClick={reopenConsentBanner}
                    className="footer-link text-left focus:outline-none focus:ring-2 focus:ring-primary rounded-sm"
                  >
                    Your Privacy Choices
                  </button>
                </li>
              </ul>
            </nav>
          </div>
        </div>
      </div>

      {/* Bottom Bar */}
      {/* SEO-008 / SEO-015: the site directory, on every page.

          Our hubs carried 54-79 unique internal links against ~250 on each of
          catchdesmoines.com's, measured 2026-08-28, while we publish 1,109 URLs.
          Link equity was arriving at the hubs and stopping there, which is a
          large part of why entity pages rank on page one and the hubs sit on
          page three to six.

          The footer is the one place that lifts every page at once, including
          the ~1,070 entity pages. A predecessor exists - FooterSEOLinks in
          seo/InternalLinks.tsx - complete, exported and imported by nothing.
          scripts/__tests__/site-directory-routes.test.mjs asserts this one is
          actually rendered here, and that every href resolves to a real route:
          a bad link in this block would manufacture a soft 404 on the whole
          site at once, and the SPA fallback answers 200 so it would not even
          fail loudly. */}
      <div className="border-t border-neutral-800 py-10">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
          <SiteDirectory />
        </div>
      </div>

      {preferredSource && (
        <div className="border-t border-neutral-800 py-6">
          <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
            <PreferredSourceButton
              surface="dark"
              description="Using Google? Add us as a preferred source to see more Des Moines Insider stories in Top Stories."
            />
          </div>
        </div>
      )}

      <div className="border-t border-neutral-800 py-6">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
          <div className="flex flex-col md:flex-row md:items-center md:justify-between gap-3 text-center md:text-left">
            <div className="flex items-center justify-center md:justify-start text-sm text-neutral-400">
              <span>Made with</span>
              <Heart className="h-4 w-4 mx-1 text-red-500 fill-red-500" />
              <span>for Des Moines</span>
            </div>
            <div className="text-neutral-400 text-xs space-y-1">
              <p>
                © {new Date().getFullYear()} Des Moines Insider. All rights reserved.
              </p>
              {/* Contact line. This is not a CAN-SPAM postal address: a city
                  and state don't meet 15 U.S.C. 7704(a)(5). The street address
                  or PO box is an owner decision (home-pass2.md, Deferred). */}
              <address className="not-italic">
                Des Moines Insider · Des Moines, Iowa, USA ·{" "}
                <a
                  href="mailto:hello@desmoinesinsider.com"
                  className="underline hover:no-underline"
                >
                  hello@desmoinesinsider.com
                </a>
              </address>
            </div>
          </div>
        </div>
      </div>
    </footer>
  );
}