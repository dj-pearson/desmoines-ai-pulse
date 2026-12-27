import { useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { formatInTimeZone } from "date-fns-tz";
import { FAQSection, type FAQItem } from "@/components/FAQSection";
import { RestaurantCard } from "@/components/RestaurantCard";
import { DishMatchList } from "@/components/restaurants/DishMatchList";
import { OpenNowFilters, type NearMeState } from "@/components/restaurants/OpenNowFilters";
import EnhancedLocalSEO from "@/components/EnhancedLocalSEO";
import RelatedContent from "@/components/RelatedContent";
import { Button } from "@/components/ui/button";
import { SpriteIcon } from "@/components/ui/SpriteIcon";
import { Breadcrumbs } from "@/components/ui/breadcrumbs";
import { ErrorState } from "@/components/ui/error-state";
import {
  applyOpenNowFilters,
  cuisineValues,
  deriveOpenNow,
  facetCounts,
  OPEN_AT_OPTIONS,
  OPEN_NOW_ROW_LIMIT,
  openStatusOf,
  orderByDistance,
  resolveOpenAt,
  useOpenNowRestaurants,
  useServingWithoutHoursCount,
  type EvaluatedRestaurant,
  type OpenNowRestaurantRow,
} from "@/hooks/useOpenNowRestaurants";
import { dietFromParam } from "@/hooks/useDietaryRestaurants";
import { useDishSearch, type DishMatch } from "@/hooks/useDishSearch";
import { useMinuteClock } from "@/hooks/useMinuteClock";
import { useUrlFilters } from "@/hooks/useUrlFilters";
import { findRestaurantArea, restaurantAreaForCity } from "@/lib/restaurantAreas";
import { cardStatusLine, holidayName } from "@/lib/hoursTrust";
import { requestBrowserLocation } from "@/lib/browserLocation";
import { isPrerender } from "@/lib/isPrerender";
import {
  DES_MOINES_TIME_ZONE,
  formatOpenStatusLine,
} from "@/lib/restaurantStatus";
import { BRAND, getCanonicalUrl } from "@/lib/brandConfig";

/**
 * /restaurants/open-now (eat-drink plan WP5; pass 2 WP4.1-4.6).
 *
 * Every restaurant with listed hours is fetched once; which of them is open
 * is re-derived each minute on the Central clock, so a place leaves the list
 * at its close without a refetch. "Open at" re-runs the same evaluator at
 * tonight's 9, 10 or 11 PM or midnight, and the filters narrow the rows
 * already loaded, so neither adds a query. Every filter lives in the URL.
 *
 * In the build-time prerender the page is a description of the method, with
 * no clock, count or list: anything time-bound would be whatever the build saw.
 */

const PAGE_TITLE = `Restaurants Open Now in Des Moines | ${BRAND.name}`;
// Static on purpose: a count here would be whatever the prerender saw.
const PAGE_DESCRIPTION =
  "Which Des Moines restaurants are open right now, checked against each place's listed hours in Central time. Call ahead on holidays.";

const BREADCRUMBS = [
  { name: "Restaurants", url: "/restaurants" },
  { name: "Open Now", url: "/restaurants/open-now" },
];

/**
 * The FAQ ships as FAQPage JSON-LD, so each answer says only what this page
 * does. Pass 2 WP4.6 cut the answers nothing in the data backed: Sunday
 * brunch hours, winter and State Fair hours, "fewer 24-hour options", and
 * delivery windows.
 */
const FAQ_DATA: FAQItem[] = [
  {
    question: "Which restaurants in Des Moines are open right now?",
    answer:
      "This page checks the listed hours of every restaurant we track against the current time in Des Moines (Central time) and shows the ones that are open. Listed hours can be out of date, so call ahead if you're cutting it close.",
  },
  {
    question: "How does this page decide a place is open?",
    answer:
      "It reads the opening hours Google lists for each restaurant and checks them against the time in Des Moines. When we can't read a place's hours, we don't call it open or closed; it goes in the \"Hours we couldn't read\" list with a link to its page. Places with no listed hours at all aren't checked either; the page says how many there are.",
  },
  {
    question: "Can I see what's open later tonight?",
    answer:
      "Yes. Pick a time under \"Open at\" (9 PM, 10 PM, 11 PM or midnight) and the list shows the places whose listed hours have them open then. The time and any filters go in the page address, so the link shares the same view.",
  },
  {
    question: "What restaurants are open late in Des Moines?",
    answer:
      "Pick midnight under \"Open at\". Until midnight, this page also lists every place whose listed hours have it open at 12:30 AM. Hours differ by day, so check the day on the place's own page.",
  },
  {
    question: "Are holiday and seasonal hours included?",
    answer: 
      "No. On New Year's Day, Easter, the Fourth of July, Thanksgiving, Christmas Eve and Christmas Day this page still goes by each place's usual hours, and says so at the top. Seasonal changes aren't marked. Call ahead before you go.",
  },
];

/** Cards before the list switches to compact rows (WP4.3). */
const CARD_LIMIT = 24;
/** Compact rows shown before "Show all". */
const ROW_PREVIEW = 36;

const FILTER_KEYS = ["at", "cuisine", "city", "hour", "area", "diet", "dish"];

function centralHour(now: Date): number {
  return Number(formatInTimeZone(now, DES_MOINES_TIME_ZONE, "H"));
}

function timeOfDayHeading(hour: number): string {
  if (hour >= 5 && hour < 11) return "Breakfast and brunch spots open now";
  if (hour >= 11 && hour < 16) return "Lunch spots open now";
  if (hour >= 16 && hour < 21) return "Dinner options open now";
  return "Late-night food open now";
}

function restaurantHref(restaurant: Pick<OpenNowRestaurantRow, "slug" | "id">): string {
  return `/restaurants/${restaurant.slug || restaurant.id}`;
}

/** `grid` is 0 for the first grid on the page, whose first row is the LCP candidate. */
function RestaurantGrid({ items, grid }: { items: readonly EvaluatedRestaurant[]; grid: number }) {
  return (
    <ul className="grid gap-6 md:grid-cols-2 lg:grid-cols-3" role="list">
      {items.map(({ restaurant }, index) => (
        <li key={restaurant.id} className="content-auto" data-open-now-card>
          <RestaurantCard restaurant={restaurant} priority={grid === 0 && index < 3} />
        </li>
      ))}
    </ul>
  );
}

function RestaurantLinkList({ items }: { items: readonly EvaluatedRestaurant[] }) {
  return (
    <ul className="divide-y divide-border rounded-xl border">
      {items.map(({ restaurant, status }) => {
        const detail = [cuisineValues(restaurant)[0], restaurant.city?.trim()].filter(Boolean).join(", ");
        return (
          <li
            key={restaurant.id}
            className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 px-4 py-3"
            data-open-now-row
          >
            <span className="min-w-0">
              <Link to={restaurantHref(restaurant)} className="font-semibold text-foreground hover:text-primary hover:underline">
                {restaurant.name}
              </Link>
              {detail && <span className="ml-2 text-sm text-muted-foreground">{detail}</span>}
            </span>
            <span className="text-sm text-muted-foreground">{formatOpenStatusLine(status)}</span>
          </li>
        );
      })}
    </ul>
  );
}

/** Cards for the first `cards` items, then compact rows with "Show all". */
function CappedList({
  items,
  cards,
  grid,
  label,
}: {
  items: readonly EvaluatedRestaurant[];
  cards: number;
  grid: number;
  label: string;
}) {
  const [showAll, setShowAll] = useState(false);
  const cardItems = items.slice(0, cards);
  const rows = items.slice(cards);
  const shownRows = showAll ? rows : rows.slice(0, ROW_PREVIEW);
  return (
    <>
      {cardItems.length > 0 && <RestaurantGrid items={cardItems} grid={grid} />}
      {rows.length > 0 && (
        <div className={cardItems.length > 0 ? "mt-6" : undefined}>
          <RestaurantLinkList items={shownRows} />
          {rows.length > shownRows.length && (
            <Button type="button" variant="outline" className="mt-4 min-h-11" onClick={() => setShowAll(true)}>
              Show all {rows.length} more {label}
            </Button>
          )}
        </div>
      )}
    </>
  );
}

/** Places listed under a dish search, at most this many. */
const DISH_PLACES_LIMIT = 12;
const DISH_CLOSED_PLACES_LIMIT = 6;

/**
 * Who has the dish, from the menus we have captured: the places open at `at`,
 * or, when none is, the ones that list it with when they open. A search that
 * found nothing and one that failed say so, because they are different answers.
 */
function DishResults({
  search,
  matches,
  at,
  whenLabel,
}: {
  search: ReturnType<typeof useDishSearch>;
  /** The matches left after the page's own filters. */
  matches: readonly DishMatch[];
  at: Date;
  whenLabel: string;
}) {
  const { term } = search;
  if (!term || search.isUnavailable) return null;
  if (search.isError) {
    return (
      <div className="mb-8 flex flex-wrap items-center gap-x-3 gap-y-1" role="status" data-open-now-dishes>
        <p className="text-muted-foreground">We couldn't search menus for &ldquo;{term}&rdquo;.</p>
        <Button type="button" variant="outline" className="min-h-11" onClick={() => void search.refetch()}>
          Retry
        </Button>
      </div>
    );
  }
  if (!search.isSuccess) return null;
  if (matches.length === 0) {
    const elsewhere = search.matches.length;
    return (
      <p className="mb-8 text-muted-foreground" role="status" data-open-now-dishes>
        {elsewhere === 0 ? (
          <>No menu we've captured mentions &ldquo;{term}&rdquo;.</>
        ) : (
          <>
            {elsewhere} {elsewhere === 1 ? "place lists" : "places list"} &ldquo;{term}&rdquo;, but not within your
            filters.
          </>
        )}
      </p>
    );
  }

  const evaluated = matches.map((match) => ({ match, status: openStatusOf(match.restaurant, at) }));
  const open = evaluated.filter((e) => e.status.isOpen);
  const shown = open.length > 0 ? open.slice(0, DISH_PLACES_LIMIT) : evaluated.slice(0, DISH_CLOSED_PLACES_LIMIT);

  return (
    <section aria-labelledby="dish-results-heading" className="mb-8 max-w-3xl" data-open-now-dishes>
      <h2 id="dish-results-heading" className="mb-2 text-xl font-semibold">
        &ldquo;{term}&rdquo; on menus we have
      </h2>
      {open.length === 0 && (
        <p className="mb-2 text-muted-foreground">
          {matches.length} {matches.length === 1 ? "place lists" : "places list"} it; none is open {whenLabel} by the
          hours we have.
        </p>
      )}
      <DishMatchList items={shown.map(({ match, status }) => ({ match, statusLine: cardStatusLine(status, at) }))} />
      <p className="mt-2 text-sm text-muted-foreground">
        From menus we've captured. Prices and dishes change, so check with the place.
      </p>
    </section>
  );
}

/** The static page: the method, not a snapshot. */
function PrerenderedMethod() {
  return (
    <div className="mb-10 max-w-[70ch] space-y-4 text-lg text-muted-foreground" data-open-now-static>
      <p>
        This page checks each place's listed hours against the time in Des Moines when you open it, and lists the ones
        that are open. You can also pick a time later tonight, up to midnight, and narrow the list by cuisine, area
        or diet.
      </p>
      <p className="text-base">
        Or browse <Link to="/restaurants" className="font-semibold text-primary hover:underline">all Des Moines restaurants</Link>{" "}
        and <Link to="/restaurants/new" className="font-semibold text-primary hover:underline">new restaurants</Link>.
      </p>
    </div>
  );
}

function HowThisWorks({ withoutHours }: { withoutHours: number | null }) {
  return (
    <section aria-labelledby="how-open-now-heading" className="mb-10 max-w-[70ch]">
      <h2 id="how-open-now-heading" className="mb-3 text-xl font-semibold">
        How this page works
      </h2>
      <p className="mb-3 text-muted-foreground">
        We read the opening hours Google lists for each restaurant and check them against the time in Des Moines, once a
        minute while the page is open. A place whose hours we can't read, or that has no listed hours, isn't counted as
        open or closed.
        {withoutHours !== null && withoutHours > 0 && (
          <span className="md:hidden">
            {" "}
            {withoutHours} more {withoutHours === 1 ? "place has" : "places have"} no listed hours, so{" "}
            {withoutHours === 1 ? "it isn't" : "they aren't"} counted.
          </span>
        )}
      </p>
      <p className="mb-3 text-muted-foreground">
        Holiday and seasonal hours aren't in our listings, and a kitchen can stop taking orders before the posted close.
        Call ahead if you're cutting it close.
      </p>
      <p className="text-muted-foreground">
        Looking for a diet? See{" "}
        <Link to="/restaurants/dietary" className="font-semibold text-primary hover:underline">
          restaurants by diet
        </Link>
        , or use the diet filter above.
      </p>
    </section>
  );
}

export default function OpenNowRestaurants() {
  const prerender = isPrerender();
  const now = useMinuteClock();
  const { data: rows, isLoading, error, refetch } = useOpenNowRestaurants({ enabled: !prerender });
  const { data: withoutHours } = useServingWithoutHoursCount({ enabled: !prerender });
  const { getStr, setParam, setMany, clearParams } = useUrlFilters();
  const [nearMe, setNearMe] = useState<NearMeState>({ kind: "off" });

  const atParam = getStr("at", "");
  const cuisine = getStr("cuisine", "");
  const oneMoreHour = getStr("hour", "") === "1";
  // City was its own chip group matched on the raw column, so it and Area gave
  // different answers for one town. ?city= links still work: a town that is an
  // area is that area, anything else is the raw match with a chip to remove it.
  const cityParam = getStr("city", "");
  const area = findRestaurantArea(getStr("area", "")) ?? restaurantAreaForCity(cityParam) ?? null;
  const city = area ? "" : cityParam;
  const diet = dietFromParam(getStr("diet", ""));
  const dish = getStr("dish", "");

  const openAt = resolveOpenAt(atParam, now);
  const evalAt = openAt?.instant ?? now;
  const whenLabel = openAt ? `at ${openAt.clock} ${openAt.when}` : "right now";

  // For the time being checked: "Open at midnight" on Dec 31 is New Year's Day.
  const holiday = holidayName(evalAt);

  const filtered = useMemo(
    () => (rows ? applyOpenNowFilters(rows, { cuisine, city, area, diet }) : null),
    [rows, cuisine, city, area, diet],
  );
  const view = useMemo(
    () => (filtered ? deriveOpenNow(filtered, evalAt, 5, oneMoreHour ? 60 : 0) : null),
    [filtered, evalAt, oneMoreHour],
  );
  const cuisineOptions = useMemo(() => (rows ? facetCounts(rows, cuisineValues, 10) : []), [rows]);
  // The page's filters apply to the dish rows too. Each match carries its own
  // restaurant, so a place with no listed hours is still named.
  const dishSearch = useDishSearch(dish);
  const dishMatches = useMemo(() => {
    const kept = new Set(
      applyOpenNowFilters(dishSearch.matches.map((m) => m.restaurant), { cuisine, city, area, diet }).map((r) => r.id),
    );
    return dishSearch.matches.filter((m) => kept.has(m.restaurant.id));
  }, [dishSearch.matches, cuisine, city, area, diet]);

  const origin = nearMe.kind === "on" ? nearMe.origin : null;
  const open = view ? (origin ? orderByDistance(view.open, origin, evalAt) : view.open) : [];
  const closingSoon = view ? (origin ? orderByDistance(view.closingSoon, origin, evalAt) : view.closingSoon) : [];

  const hour = centralHour(now);
  // WP4.6: only in the evening; after midnight its 12:30 AM has passed.
  const showPastMidnight = !openAt && hour >= 18;
  const clockLabel = `${formatInTimeZone(now, DES_MOINES_TIME_ZONE, "h:mm a")} CT`;
  const dateLabel = formatInTimeZone(now, DES_MOINES_TIME_ZONE, "EEEE, MMMM d, yyyy");

  const openCount = open.length + closingSoon.length;
  const readableCount = view ? view.withReadableHours : 0;
  const atLimit = (rows?.length ?? 0) >= OPEN_NOW_ROW_LIMIT;
  const filtersOn = Boolean(cuisine || city || area || diet || oneMoreHour);
  const openCards = Math.min(open.length, CARD_LIMIT);
  const closingCards = Math.max(0, CARD_LIMIT - openCards);

  const atOptions: string[] = [...OPEN_AT_OPTIONS];
  if (openAt && !atOptions.includes(atParam)) atOptions.push(atParam);

  const findNearMe = () => {
    setNearMe({ kind: "locating" });
    requestBrowserLocation().then(
      (origin) => setNearMe({ kind: "on", origin }),
      (error: Error) => setNearMe({ kind: "failed", message: error.message }),
    );
  };

  return (
    <div className="min-h-screen bg-background">
      <EnhancedLocalSEO
        pageTitle={PAGE_TITLE}
        pageDescription={PAGE_DESCRIPTION}
        canonicalUrl={getCanonicalUrl("/restaurants/open-now")}
        pageType="website"
        breadcrumbs={BREADCRUMBS}
        faqData={FAQ_DATA}
        isTimeSensitive={true}
        keywords={[
          "restaurants open now Des Moines",
          "open restaurants Des Moines",
          "restaurants open late Des Moines",
          "late night food Des Moines",
          "breakfast open now Des Moines",
        ]}
      />
      <div className="container mx-auto px-4 py-4 md:py-8">
        <Breadcrumbs
          items={[
            { label: "Home", href: "/" },
            { label: "Restaurants", href: "/restaurants" },
            { label: "Open Now" },
          ]}
          className="mb-2 md:mb-4"
        />

        {/* WEB-UX-084: on a phone the intro is the clock and one sentence with
            the count, so the first open place is on the first screen. The
            no-hours count moves under "How this page works" there. */}
        <div className="mb-4 md:mb-6">
          <div className="mb-2 flex items-center gap-2 md:mb-4">
            <SpriteIcon name="clock" className="h-6 w-6 shrink-0 text-primary" aria-hidden="true" />
            <h1 className="text-2xl font-bold md:text-3xl">Restaurants Open Now in Des Moines</h1>
          </div>

          {prerender ? (
            <PrerenderedMethod />
          ) : (
            <>
              <div className="mb-1 flex flex-wrap items-center gap-x-4 gap-y-1 text-muted-foreground md:mb-4">
                <span className="hidden items-center gap-1 md:flex">
                  <SpriteIcon name="calendar" className="h-4 w-4" aria-hidden="true" />
                  {dateLabel}
                </span>
                <span className="flex items-center gap-1">
                  <SpriteIcon name="clock" className="h-4 w-4" aria-hidden="true" />
                  <time
                    dateTime={now.toISOString()}
                    className="font-semibold text-foreground"
                    data-open-now-clock
                  >
                    {clockLabel}
                  </time>
                </span>
              </div>

              <p className="max-w-[70ch] text-base text-muted-foreground md:mb-2 md:text-lg" data-open-now-summary>
                {view ? (
                  <strong className="text-foreground">
                    {openCount} of {readableCount}
                    {atLimit ? "+" : ""} places whose hours we can read {openCount === 1 ? "is" : "are"} open{" "}
                    {whenLabel}
                    {filtersOn ? ", with your filters" : ""}.
                  </strong>
                ) : (
                  <strong className="text-foreground">Checking listed hours against the time in Des Moines.</strong>
                )}
              </p>
              {view && typeof withoutHours === "number" && withoutHours > 0 && (
                <p className="mb-2 hidden max-w-[70ch] text-muted-foreground md:block" data-open-now-no-hours>
                  {withoutHours} more {withoutHours === 1 ? "place has" : "places have"} no listed hours, so{" "}
                  {withoutHours === 1 ? "it isn't" : "they aren't"} counted here.{" "}
                  <Link to="/restaurants" className="font-semibold text-primary hover:underline">
                    Browse all restaurants
                  </Link>
                  .
                </p>
              )}
              <p className="hidden max-w-[70ch] text-sm text-muted-foreground md:block">
                Hours come from each restaurant's listing and can be out of date. Call ahead to confirm, especially on
                holidays.
              </p>
            </>
          )}
        </div>

        {!prerender && (
          <>
            {holiday && (
              <p
                className="mb-4 max-w-[70ch] rounded-xl border bg-card px-4 py-3 text-foreground md:mb-6"
                role="status"
                data-open-now-holiday
              >
                <strong className="font-semibold">{holiday}:</strong> these are usual hours. Holiday hours aren't
                confirmed, so call ahead.
              </p>
            )}
            <OpenNowFilters
              atValue={openAt ? atParam : ""}
              atOptions={atOptions.map((value) => {
                const resolved = resolveOpenAt(value, now);
                return { value, label: resolved ? `${resolved.clock} ${resolved.when}` : value };
              })}
              areaSlug={area?.slug ?? ""}
              areaLabel={area?.label ?? null}
              dietId={diet?.id ?? ""}
              dietLabel={diet?.label ?? null}
              oneMoreHour={oneMoreHour}
              cuisine={cuisine}
              city={city}
              dish={dish}
              cuisineOptions={cuisineOptions}
              nearMe={nearMe}
              onNearMeToggle={() => (nearMe.kind === "on" ? setNearMe({ kind: "off" }) : findNearMe())}
              setParam={setParam}
              onAreaChange={(slug) => setMany({ area: slug, city: "" })}
              clearParams={clearParams}
              clearKeys={FILTER_KEYS}
              showClear={Boolean(filtersOn || openAt || dish)}
              resultCount={view ? openCount : null}
            />

            <DishResults search={dishSearch} matches={dishMatches} at={evalAt} whenLabel={whenLabel} />

            {error && !isLoading ? (
              <ErrorState error={error} onRetry={() => void refetch()} />
            ) : isLoading || !view ? (
              <div className="grid gap-6 md:grid-cols-2 lg:grid-cols-3" aria-busy="true">
                {[...Array(6)].map((_, i) => (
                  <div key={i} className="animate-pulse motion-reduce:animate-none">
                    <div className="mb-4 h-48 rounded-lg bg-muted"></div>
                    <div className="mb-2 h-4 w-3/4 rounded bg-muted"></div>
                    <div className="h-4 w-1/2 rounded bg-muted"></div>
                  </div>
                ))}
              </div>
            ) : openCount > 0 ? (
              <>
                {open.length > 0 && (
                  <section aria-labelledby="open-now-heading" className="mb-10">
                    <h2 id="open-now-heading" className="mb-6 text-2xl font-bold">
                      {openAt ? `Open at ${openAt.clock} ${openAt.when}` : timeOfDayHeading(hour)} ({open.length})
                    </h2>
                    <CappedList items={open} cards={openCards} grid={0} label="open" />
                  </section>
                )}
                {closingSoon.length > 0 && (
                  <section aria-labelledby="closing-soon-heading" className="mb-10">
                    <h2 id="closing-soon-heading" className="mb-6 text-2xl font-bold">
                      {openAt ? `Closing within the hour after ${openAt.clock}` : "Closing within the hour"} (
                      {closingSoon.length})
                    </h2>
                    <CappedList items={closingSoon} cards={closingCards} grid={openCards === 0 ? 0 : 1} label="closing soon" />
                  </section>
                )}
              </>
            ) : (
              <section aria-labelledby="none-open-heading" className="mb-10" data-open-now-empty>
                <h2 id="none-open-heading" className="mb-4 text-2xl font-bold">
                  {filtersOn
                    ? `Nothing matching your filters is open ${whenLabel}`
                    : openAt
                      ? `Nothing we have hours for is open ${whenLabel}`
                      : `Nothing we have hours for is open right now (${clockLabel})`}
                </h2>
                {view.nextToOpen.length > 0 ? (
                  <>
                    <p className="mb-4 text-muted-foreground">Next to open:</p>
                    <RestaurantLinkList items={view.nextToOpen} />
                  </>
                ) : (
                  <p className="text-muted-foreground">
                    Browse <Link to="/restaurants" className="font-semibold text-primary hover:underline">all restaurants</Link> instead.
                  </p>
                )}
              </section>
            )}

            {view && showPastMidnight && view.openPastMidnight.length > 0 && (
              <section aria-labelledby="past-midnight-heading" className="mb-10">
                <h2 id="past-midnight-heading" className="mb-2 text-xl font-semibold">
                  Open past midnight tonight ({view.openPastMidnight.length})
                </h2>
                <p className="mb-4 text-sm text-muted-foreground">Places whose listed hours have them open at 12:30 AM.</p>
                <RestaurantLinkList items={view.openPastMidnight} />
              </section>
            )}

            {view && view.unreadable.length > 0 && (
              <details className="mb-10 max-w-3xl rounded-xl border px-4 py-3" data-open-now-unreadable>
                <summary className="cursor-pointer font-semibold">
                  Hours we couldn't read ({view.unreadable.length})
                </summary>
                <p className="mt-2 text-sm text-muted-foreground">
                  These places list hours in a form we can't check, so they aren't counted above. Their pages show the text
                  as listed.
                </p>
                <ul className="mt-2 columns-1 gap-6 sm:columns-2">
                  {view.unreadable.map((row) => (
                    <li key={row.id} className="py-1">
                      <Link to={restaurantHref(row)} className="text-primary hover:underline">
                        {row.name}
                      </Link>
                    </li>
                  ))}
                </ul>
              </details>
            )}
          </>
        )}

        <HowThisWorks withoutHours={!prerender && view && typeof withoutHours === "number" ? withoutHours : null} />

        {/* SEO-003: the FAQ is rendered here, so the FAQPage block FAQSection
            emits matches what visitors see. The answers are static text, so
            the prerender and the live render emit the same block. */}
        <FAQSection faqs={FAQ_DATA} />

        <RelatedContent currentPath="/restaurants/open-now" title="More Des Moines Dining & Activities" />
      </div>
    </div>
  );
}
