import { useEffect, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Helmet } from "react-helmet-async";
import { formatInTimeZone } from "date-fns-tz";
import EnhancedLocalSEO from "@/components/EnhancedLocalSEO";
import RestaurantCard from "@/components/RestaurantCard";
import { FollowLedgerDialog } from "@/components/restaurants/FollowLedgerDialog";
import { RestaurantLedgerList } from "@/components/restaurants/RestaurantLedgerList";
import { Button } from "@/components/ui/button";
import { Breadcrumbs } from "@/components/ui/breadcrumbs";
import { CardsGridSkeleton } from "@/components/ui/loading-skeleton";
import { ErrorState } from "@/components/ui/error-state";
import { RelatedLinks } from "@/components/seo/InternalLinks";
import { useRestaurantLedger } from "@/hooks/useRestaurantLedger";
import { useUrlFilters } from "@/hooks/useUrlFilters";
import { supabase } from "@/integrations/supabase/client";
import { BRAND, getCanonicalUrl } from "@/lib/brandConfig";
import { RESTAURANT_LIST_COLUMNS } from "@/lib/listColumns";
import { NOT_CLOSED_RESTAURANT_FILTER } from "@/lib/restaurantStatus";
import { STALE_TIME } from "@/lib/queryConfig";
import { toJsonLd } from "@/lib/jsonLd";
import { isPrerender } from "@/lib/isPrerender";
import { storage } from "@/lib/safeStorage";
import { addCentralDays, centralDateOf } from "@/lib/timezone";
import { openingLabel } from "@/lib/restaurantOpenings";
import { findRestaurantArea, RESTAURANT_AREAS, restaurantInArea } from "@/lib/restaurantAreas";
import { ledgerInArea, type LedgerEntry } from "@/lib/restaurantLedger";
import { ledgerFeedUrl } from "@/lib/restaurantLedgerFeeds";
import {
  NEW_RESTAURANT_WINDOW_DAYS,
  newRestaurantsLead,
  selectNewRestaurants,
  type NewRestaurantRow,
} from "@/lib/newRestaurants";

type Row = NewRestaurantRow & {
  slug?: string | null;
  created_at?: string | null;
  [key: string]: unknown;
};

/**
 * When this browser last opened /restaurants/new, as an ISO timestamp. A new
 * key (pass 2, WP2.8); nothing else reads it.
 */
const LAST_VISIT_KEY = "restaurantsNewLastVisit";

function parseInstant(value: string | null | undefined): number | null {
  if (!value) return null;
  const t = Date.parse(value);
  return Number.isFinite(t) ? t : null;
}

/**
 * "3 places added since your last visit on Sep 20." Counts rows on this page
 * whose created_at, the day the row joined our listings, is after the last
 * visit. That is what "added" means here, and it is the one place created_at
 * is read: it says nothing about when a restaurant opened.
 */
function SinceLastVisit({ rows }: { rows: readonly Row[] }) {
  const [lastVisit, setLastVisit] = useState<number | null>(null);

  // Read after mount, never in the prerender, so the static HTML carries no
  // per-visitor line.
  useEffect(() => {
    if (isPrerender()) return;
    setLastVisit(parseInstant(storage.getString(LAST_VISIT_KEY)));
  }, []);

  if (lastVisit === null) return null;
  const added = rows.filter((r) => {
    const t = parseInstant(r.created_at);
    return t !== null && t > lastVisit;
  }).length;
  const when = formatInTimeZone(new Date(lastVisit), "America/Chicago", "MMM d");
  return (
    <p className="mb-8 text-base font-medium text-foreground">
      {added === 0
        ? `Nothing added since your last visit on ${when}.`
        : `${added} ${added === 1 ? "place" : "places"} added since your last visit on ${when}.`}
    </p>
  );
}

interface OpeningGridProps {
  rows: readonly Row[];
  now: Date;
  priorityCount?: number;
}

/** Cards with their dated line and, when the row has one, a Source link. */
function OpeningGrid({ rows, now, priorityCount = 0 }: OpeningGridProps) {
  return (
    <div className="grid gap-6 md:grid-cols-2 lg:grid-cols-3">
      {rows.map((r, i) => (
        <RestaurantCard
          key={r.id}
          restaurant={r as never}
          priority={i < priorityCount}
          openingLabel={openingLabel(r, now) ?? undefined}
          sourceUrl={r.source_url}
        />
      ))}
    </div>
  );
}

/** What the page can be narrowed to, as `?show=`. "" is everything. */
const SHOW_OPTIONS = [
  { value: "", label: "All" },
  { value: "opened", label: "Opened" },
  { value: "soon", label: "Opening soon" },
  { value: "closed", label: "Closed" },
] as const;
type Show = (typeof SHOW_OPTIONS)[number]["value"];

interface ClosingsProps {
  entries: readonly LedgerEntry[];
  isLoading: boolean;
  error: unknown;
  onRetry: () => void;
  today: string;
  /** "in Ankeny", or "" for the metro. */
  where: string;
}

/** Closings, with a failed read kept apart from none recorded. */
function Closings({ entries, isLoading, error, onRetry, today, where }: ClosingsProps) {
  return (
    <section aria-labelledby="closed-heading" className="mb-12" aria-busy={isLoading || undefined}>
      <h2 id="closed-heading" className="text-2xl font-bold mb-2">
        Closed{isLoading || error ? "" : ` (${entries.length})`}
      </h2>
      {error ? (
        <div role="alert" className="flex flex-wrap items-center gap-3">
          <p className="text-foreground">Couldn't load closings.</p>
          <Button type="button" variant="outline" className="min-h-11" onClick={onRetry}>
            Try again
          </Button>
        </div>
      ) : isLoading ? (
        <p className="text-muted-foreground">Loading closings...</p>
      ) : (
        <>
          <p className="mb-4 max-w-prose text-muted-foreground">
            {entries.length === 0 && `No closings recorded${where} in the past 12 months. `}
            The date is the day a closure was recorded, which can be later than the last day of service. Closings
            with no recorded date are left out.
          </p>
          {entries.length > 0 && <RestaurantLedgerList entries={entries} today={today} />}
        </>
      )}
    </section>
  );
}

/**
 * /restaurants/new (SEO-010, SEO-026, SEO-039).
 *
 * "new restaurants des moines 2026" is our best generic query and it was
 * landing on a single restaurant's detail page. The list follows one stated
 * rule (src/lib/newRestaurants.ts): an opening_date in the last 12 months on a
 * row that is not closed, merged or still upcoming, newest first under month
 * headers. The page writes nothing about any restaurant; the first sentence is
 * computed from the rows, and the cards carry what the rows carry.
 *
 * The openings and closings ledger (restaurant_ledger) adds what those rows
 * cannot say: closings, places Google showed open before anyone published a
 * date, and announcements with a season but no day. It is a second request, so
 * the openings still render when it fails, and before its migration is applied
 * the page is what it was. `?area=` and `?show=` narrow both.
 */
export default function NewRestaurants() {
  // A Central calendar day, not a UTC one: after 7 PM CDT the UTC date is
  // already tomorrow's.
  const since = addCentralDays(centralDateOf(), -NEW_RESTAURANT_WINDOW_DAYS);
  const { data, isLoading, error, refetch } = useQuery({
    queryKey: ["restaurants", "openings-hub", since],
    staleTime: STALE_TIME.CONTENT_LIST,
    queryFn: async (): Promise<Row[]> => {
      const { data, error } = await supabase
        .from("restaurants")
        .select(`${RESTAURANT_LIST_COLUMNS}, business_status`)
        .neq("is_merged", true)
        // Flagged rows come too, only so the page can say how many were set
        // aside; selectNewRestaurants decides what is listed.
        .or(`status.in.(newly_opened,opening_soon,announced),opening_date.gte.${since}`)
        // SEO-059: a recent opening date does not make a closed place new.
        .or(NOT_CLOSED_RESTAURANT_FILTER)
        .order("opening_date", { ascending: false, nullsFirst: false })
        .limit(200);
      if (error) throw error;
      return (data ?? []) as unknown as Row[];
    },
  });

  const now = new Date();
  const today = centralDateOf(now);
  const ledger = useRestaurantLedger(NEW_RESTAURANT_WINDOW_DAYS);
  const { getStr, setParam } = useUrlFilters();
  const area = findRestaurantArea(getStr("area", ""));
  const areaSlug = area?.slug ?? "";
  // "Closed" needs the ledger. A link to it on a site without one shows all.
  const asked = SHOW_OPTIONS.find((o) => o.value === getStr("show", ""))?.value ?? "";
  const show: Show = asked === "closed" && ledger.isUnavailable ? "" : asked;
  const shows = (section: Show) => show === "" || show === section;

  const rows = area ? (data ?? []).filter((r) => restaurantInArea(r as Parameters<typeof restaurantInArea>[0], area)) : data ?? [];
  const selection = selectNewRestaurants(rows, now);
  const { opened, months, openingSoon, setAsideIds } = selection;
  // Everything the ledger knows that no card above it already says.
  const onCards = new Set([...opened, ...openingSoon].map((r) => r.id));
  const extra = ledgerInArea(ledger.entries, area).filter((e) => !e.restaurant_id || !onCards.has(e.restaurant_id));
  const alsoOpened = extra.filter((e) => e.kind === "opened");
  const alsoAnnounced = extra.filter((e) => e.kind === "announced");
  const closed = extra.filter((e) => e.kind === "closed");
  const inLedger = new Set(extra.map((e) => e.restaurant_id));
  const where = area ? ` in ${area.label}` : "";
  const setAside = setAsideIds.filter((id) => !inLedger.has(id)).length;
  const year = Number(today.slice(0, 4));

  // Once the list has loaded, this visit becomes the next one's "last visit".
  // SinceLastVisit mounts in the same commit, and React runs a child's
  // effects before its parent's, so its read sees the previous value.
  useEffect(() => {
    if (!data || isPrerender()) return;
    storage.setString(LAST_VISIT_KEY, new Date().toISOString());
  }, [data]);
  const canonicalUrl = getCanonicalUrl("/restaurants/new");
  const pageTitle = `New Restaurants in Des Moines (${year})`;
  const pageDescription =
    "Restaurants that opened in Des Moines and its suburbs in the past 12 months, newest first by month, plus dated openings coming up and recorded closings.";

  const itemList = [...opened, ...openingSoon].slice(0, 50).map((r, i) => ({
    "@type": "ListItem",
    position: i + 1,
    url: getCanonicalUrl(`/restaurants/${r.slug || r.id}`),
    name: r.name,
  }));

  return (
    <div className="min-h-screen bg-background">
      <EnhancedLocalSEO
        pageTitle={pageTitle}
        pageDescription={pageDescription}
        canonicalUrl={canonicalUrl}
        pageType="website"
        breadcrumbs={[
          { name: "Restaurants", url: "/restaurants" },
          { name: "New Restaurants", url: "/restaurants/new" },
        ]}
        keywords={["new restaurants des moines", `new restaurants des moines ${year}`, "des moines restaurant openings"]}
      />
      {ledger.isSuccess && (
        <Helmet>
          <link
            rel="alternate"
            type="application/rss+xml"
            title="Restaurant openings and closings"
            href={ledgerFeedUrl("xml")}
          />
        </Helmet>
      )}
      {/* Only once the list has landed, so the loading render cannot leave a
          second, empty ItemList behind in the prerender (WEB-SEO-008). */}
      {!isLoading && itemList.length > 0 && (
        <Helmet>
          <script type="application/ld+json">
            {toJsonLd({
              "@context": "https://schema.org",
              "@type": "ItemList",
              name: `New restaurants in ${BRAND.city}`,
              url: canonicalUrl,
              numberOfItems: itemList.length,
              itemListOrder: "https://schema.org/ItemListOrderDescending",
              itemListElement: itemList,
            })}
          </script>
        </Helmet>
      )}
      <div className="container mx-auto px-4 py-8">
        <Breadcrumbs
          className="mb-4"
          items={[
            { label: "Home", href: "/" },
            { label: "Restaurants", href: "/restaurants" },
            { label: "New Restaurants" },
          ]}
        />
        <h1 className="text-3xl font-bold mb-3">New Restaurants in Des Moines ({year})</h1>

        {error ? (
          <ErrorState error={error} onRetry={() => void refetch()} />
        ) : isLoading ? (
          <CardsGridSkeleton count={6} variant="restaurant" label="Loading new restaurants..." />
        ) : (
          <>
            <p className="text-lg text-foreground max-w-prose mb-3">{newRestaurantsLead(selection, area?.label)}</p>
            <p className="text-muted-foreground max-w-prose mb-6">
              A restaurant is listed here when the opening date on its listing falls in the past 12 months and it
              is not closed or still marked as opening soon. The date we added a place to the site is not used,
              because most listings were added long after the place opened.
              {setAside > 0 &&
                ` ${setAside} more ${setAside === 1 ? "place is" : "places are"} marked new or announced without a confirmed, sourced date, so ${setAside === 1 ? "it is" : "they are"} left off until one is recorded.`}
            </p>

            <form
              aria-label="Filter openings and closings"
              className="mb-8 flex flex-wrap items-end gap-x-6 gap-y-4"
              onSubmit={(e) => e.preventDefault()}
            >
              <div className="flex w-full items-end gap-2 sm:w-auto">
                <div className="flex min-w-0 flex-1 flex-col gap-1">
                  <label htmlFor="ledger-area" className="text-sm font-medium">
                    Area
                  </label>
                  <select
                    id="ledger-area"
                    className="h-11 w-full rounded-md border border-input bg-background px-3 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                    value={areaSlug}
                    onChange={(e) => setParam("area", e.target.value)}
                  >
                    <option value="">Anywhere in the metro</option>
                    {RESTAURANT_AREAS.map((a) => (
                      <option key={a.slug} value={a.slug}>
                        {a.label}
                      </option>
                    ))}
                  </select>
                </div>
                {!ledger.isUnavailable && <FollowLedgerDialog areaSlug={areaSlug} />}
              </div>
              <div role="group" aria-label="Show" className="flex flex-wrap gap-2">
                {SHOW_OPTIONS.filter((o) => o.value !== "closed" || !ledger.isUnavailable).map((o) => (
                  <Button
                    key={o.value || "all"}
                    type="button"
                    size="sm"
                    variant={show === o.value ? "default" : "outline"}
                    aria-pressed={show === o.value}
                    className="min-h-11"
                    onClick={() => setParam("show", o.value)}
                  >
                    {o.label}
                  </Button>
                ))}
              </div>
            </form>

            {show !== "closed" && <SinceLastVisit rows={[...opened, ...openingSoon]} />}

            {shows("opened") && (
              <>
                {months.length === 0 ? (
                  <p className="mb-12 text-muted-foreground">
                    No openings recorded{where} in the past 12 months{alsoOpened.length > 0 ? " with a published date" : ""}.
                  </p>
                ) : (
                  months.map((m, i) => (
                    <section key={m.key} aria-labelledby={`opened-${m.key}`} className="mb-12">
                      <h2 id={`opened-${m.key}`} className="text-2xl font-bold mb-4">
                        Opened in {m.label} ({m.rows.length})
                      </h2>
                      <OpeningGrid rows={m.rows} now={now} priorityCount={i === 0 ? 3 : 0} />
                    </section>
                  ))
                )}
                {alsoOpened.length > 0 && (
                  <section aria-labelledby="also-opened-heading" className="mb-12">
                    <h2 id="also-opened-heading" className="text-2xl font-bold mb-2">
                      Also opened ({alsoOpened.length})
                    </h2>
                    <p className="mb-4 max-w-prose text-muted-foreground">
                      "Open by" is the day Google first showed a place open with hours. Its opening day wasn't
                      published.
                    </p>
                    <RestaurantLedgerList entries={alsoOpened} today={today} />
                  </section>
                )}
              </>
            )}

            {shows("soon") && (
              <section aria-labelledby="upcoming-heading" className="mb-12">
                <h2 id="upcoming-heading" className="text-2xl font-bold mb-2">
                  Opening soon ({openingSoon.length + alsoAnnounced.length})
                </h2>
                {openingSoon.length + alsoAnnounced.length === 0 && (
                  <p className="text-muted-foreground max-w-prose">
                    No upcoming opening{where} has both a future date and a source on its listing right now.
                  </p>
                )}
                {openingSoon.length > 0 && <OpeningGrid rows={openingSoon} now={now} />}
                {alsoAnnounced.length > 0 && (
                  <div className={openingSoon.length > 0 ? "mt-6" : undefined}>
                    <RestaurantLedgerList entries={alsoAnnounced} today={today} />
                  </div>
                )}
              </section>
            )}

            {shows("closed") && !ledger.isUnavailable && (
              <Closings
                entries={closed}
                isLoading={ledger.isLoading}
                error={ledger.error}
                onRetry={() => void ledger.refetch()}
                today={today}
                where={where}
              />
            )}
          </>
        )}

        <RelatedLinks
          title="More restaurant guides"
          variant="inline"
          className="mb-8"
          links={[
            { title: "All restaurants", href: "/restaurants" },
            { title: "Open now", href: "/restaurants/open-now" },
            { title: "Dietary options", href: "/restaurants/dietary" },
            { title: "Breweries", href: "/breweries" },
            { title: "Best of Des Moines", href: "/best-of" },
          ]}
        />
      </div>
    </div>
  );
}
