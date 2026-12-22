/**
 * Explicit column projections for LIST queries (WEB-PERF-001).
 *
 * List cards/filters/sorting never read the heavy SEO/GEO text, the AI-prompt
 * audit fields, the tsvector, or the PostGIS geometry blob — but `select('*')`
 * drags all of them into every card payload over the wire. These lists keep
 * every column the list UI actually uses and drop only the known-heavy,
 * never-rendered ones:
 *   seo_title/seo_description/seo_keywords, geo_summary/geo_key_facts/geo_faq,
 *   search_vector, geom, writeup_prompt_used.
 *
 * Detail pages keep their full-row queries (they render SEO/GEO content).
 *
 * ai_writeup IS NOT IN THESE LISTS (WEB-PERF-035). It is a 250-350 word
 * paragraph per row and NO card renders it - the only readers are
 * ContentTable, which shows a tick for "has a writeup", and
 * AIEnhancementManager, which filters on it being null. So every /events and
 * /restaurants response was carrying roughly 2 KB per row to draw a checkmark
 * on a page the public never opens. The two admin surfaces ask for it
 * explicitly via ADMIN_EXTRA_COLUMNS below.
 */

/**
 * Columns only the admin tables need, appended to a list projection when the
 * caller asks. Kept here rather than spelled out at the call site so that
 * "what is heavy and why" stays in one file.
 */
export const ADMIN_EXTRA_COLUMNS = "ai_writeup";

/** A list projection plus the admin-only extras, when `includeAdminFields` is set. */
export function withAdminColumns(columns: string, include?: boolean): string {
  return include ? `${columns}, ${ADMIN_EXTRA_COLUMNS}` : columns;
}

export const RESTAURANT_LIST_COLUMNS =
  "city, created_at, cuisine, data_quality_score, description, enhanced, google_place_id, id, image_url, is_featured, is_merged, is_sponsored, sponsored_until, latitude, location, longitude, merged_at, merged_into, name, opening, opening_date, opening_timeframe, phone, popularity_score, price_range, rating, slug, source_url, status, updated_at, website, writeup_generated_at";

/**
 * The /restaurants hub's table path (fetchRestaurantList: any sort but the
 * default, a search, a diet filter, the sponsored pool). The list columns plus
 * hours_json and business_status, which the rotation RPC's to_jsonb(r) row
 * already carries. Without them the same card said "Open until 10 PM" under
 * the default sort and nothing once sorted by rating, a CLOSED_TEMPORARILY
 * place read as an ordinary listing, and a search could not label a Google
 * CLOSED_PERMANENTLY place it keeps on purpose (WEB-FEAT-094).
 */
export const RESTAURANT_HUB_LIST_COLUMNS =
  "city, created_at, cuisine, data_quality_score, description, enhanced, google_place_id, id, image_url, is_featured, is_merged, is_sponsored, sponsored_until, latitude, location, longitude, merged_at, merged_into, name, opening, opening_date, opening_timeframe, phone, popularity_score, price_range, rating, slug, source_url, status, updated_at, website, writeup_generated_at, business_status, hours_json";

/**
 * What restaurant detail reads on top of the list columns, instead of
 * select("*"), which also shipped search_vector, geom, writeup_prompt_used and
 * the heal bookkeeping on every view and every card hover. Checked against
 * RestaurantDetails.tsx and what it hands its row to: restaurantMeta (title,
 * description, schema), restaurantFaqs, reservations, and the pSEO area-page
 * matcher. Every name here is in scripts/db-snapshot.json (2026-08-24).
 */
export const RESTAURANT_DETAIL_EXTRA_COLUMNS =
  "menu_url, seo_title, seo_description, seo_keywords, seo_h1, geo_summary, geo_key_facts, geo_faq, ai_writeup";

export const RESTAURANT_DETAIL_COLUMNS = `${RESTAURANT_LIST_COLUMNS}, ${RESTAURANT_DETAIL_EXTRA_COLUMNS}`;

/**
 * Detail columns that later migrations add and scripts/db-snapshot.json does
 * not have: hours_json and business_status (20260919000009), neighborhood
 * (SEO-060), and the Places reservation fields (20260909000001), the last four
 * not in types.ts either. A missing one 42703s the whole select, so
 * fetchRestaurantDetail drops whichever the error names and retries. An array,
 * not a string, so check-list-columns does not hold the types.ts gap against it.
 */
export const RESTAURANT_DETAIL_OPTIONAL_COLUMNS = [
  "hours_json",
  "business_status",
  "neighborhood",
  "google_maps_uri",
  "reservable",
  "reservation_url",
  "reservation_provider",
  // WEB-BE-075 (20261121000110): when a visitor-visible field last changed.
  "content_changed_at",
  // WEB-BE-077 (20261121000160): copy provenance.
  "description_source",
  "geo_generated_at",
  // WEB-BE-070 (20261121000130): Google's review count, when the rating was
  // read, and who supplied price_range.
  "google_review_count",
  "google_rating_checked_at",
  "price_range_source",
  // WEB-FEAT-103 (20261121000140): set when an admin hid the listing. Only an
  // admin can read such a row; the page shows the removed notice for it.
  "hidden_at",
] as const;

// NOTE: keep every name here in sync with `public.events` AS DEPLOYED, not as
// migrated. A column that does not exist makes PostgREST reject the whole select
// with 42703, which surfaces as a blank events surface site-wide. WEB-QA-003 was
// that: `archived_at` was selected here before production had it and took out
// the homepage. It exists on `events` now (20260823000007_events_archived_at.sql
// adds it, and every events read filters on it), but it is still not in this
// projection because no card renders it; filters don't need a column selected.
//
// end_date (20260316000002_add_event_end_date.sql) is here so multi-day events
// can count as "happening now" (docs/page-plans/events.md WP0 item 3).
//
// time_tbd (20260902000016) is here as of SEO-055: probed present on production
// 2026-10-01 (`select time_tbd from events` returns rows, and SEO-055 wrote it on
// 148 of them). Cards need it to show "All day" instead of a crawler-default 7 pm.
//
// popularity_score is here as of SEO-036: probed present on production
// 2026-10-01. The hubs' top picks break ties on it, the weekly article's rule
// (src/lib/eventHubSummary.ts hubTopPicks).
export const EVENT_LIST_COLUMNS =
  "category, city, created_at, date, end_date, enhanced_description, event_start_local, event_start_utc, event_timezone, id, image_url, is_enhanced, is_featured, is_sponsored, sponsored_until, latitude, location, longitude, original_description, popularity_score, price, source_url, time_tbd, title, updated_at, venue, writeup_generated_at";

/**
 * The list columns plus what eventOutboundLink decides on, for the event cards
 * that link out (saved events, the Home quick view). Without affiliate_url a
 * Ticketmaster event opened its untagged page, and without source_url_broken a
 * link the checker flagged was still offered (WEB-FEAT-105). Both columns
 * answered an anon read of production on 2026-12-22. Not in
 * EVENT_LIST_COLUMNS: no other card links out.
 */
export const EVENT_LIST_LINK_COLUMNS = `${EVENT_LIST_COLUMNS}, affiliate_url, source_url_broken`;

// is_sponsored and sponsored_until are here because Attractions.tsx calls
// arrangeSponsored() on this list (WEB-FEAT-005) and the cards call
// isSponsoredActive(). Both columns exist on `attractions` but were absent from
// this projection, so every row arrived with them undefined and the sponsored
// boost had never once fired on that page. Restaurants and events already
// carry them; this brings attractions in line.
//
// admission_summary, parking_summary, fact_sources and facts_verified_at are
// SEO-046: the detail page states them under the h1, and the /attractions
// free-admission list reads the sources to show only verified "free".
//
// slug is WEB-PERF-031: cards link by the stored slug (lib/slugHref.ts),
// because a duplicate name was suffixed by the backfill and the name no longer
// identifies the row. Migration 20260919000008 is live (the 2026-10-01
// production export in scripts/content-backups/seo-046 carries it).
export const ATTRACTION_LIST_COLUMNS =
  "created_at, description, id, image_url, is_featured, is_sponsored, sponsored_until, latitude, location, longitude, name, rating, slug, type, updated_at, website, address, hours_summary, hours, is_indoor, is_kid_friendly, is_free, is_active, accessibility_notes, admission_summary, parking_summary, fact_sources, facts_verified_at";

// Hotels: 43 columns, of which the list UI reads none of the SEO/GEO text or
// the gallery array. Verified by grepping every useHotels caller
// (pages/Hotels.tsx, components/EventHotelCallout.tsx,
// components/admin/HotelManager.tsx, pages/AdminContent.tsx) for seo_, geo_ and
// gallery_urls: zero hits, admin included -- the manager's form does not expose
// them either. Dropped: seo_title, seo_description, seo_keywords, seo_h1,
// geo_summary, geo_key_facts, geo_faq, gallery_urls.
export const HOTEL_LIST_COLUMNS =
  "address, affiliate_provider, affiliate_url, affiliate_url_updated_at, amenities, area, avg_nightly_rate, brand_parent, chain_name, check_in_time, check_out_time, city, created_at, description, email, google_place_id, hotel_type, id, image_url, is_active, is_featured, latitude, longitude, name, phone, price_range, short_description, slug, sort_order, star_rating, state, total_rooms, updated_at, website, zip";

/**
 * The Google Places photo credit for a hotel card (migration 20261020000002).
 * Kept OUT of HOTEL_LIST_COLUMNS on purpose: FavoritesView selects that
 * constant with no fallback, and a column the database does not have yet
 * 42703s the whole select. useHotels appends this and retries without it on
 * 42703. Fold it into HOTEL_LIST_COLUMNS once the migration is live.
 */
export const HOTEL_PLACES_PHOTO_COLUMNS = "places_photo_attribution";

/**
 * Playgrounds (WEB-PERF-035 AC2). useAdvancedSearch carried the comment "No
 * playground LIST_COLUMNS constant exists" and fell back to select('*').
 *
 * DERIVED FROM THE GENERATED TYPES, not from memory. My first version of this
 * constant named seven columns the table does not have - address, city,
 * has_water, hours, is_accessible, is_fenced, parking - which is precisely the
 * failure this file's own header warns about: PostgREST rejects the WHOLE
 * select with 42703 for one unknown name, and the surface goes blank.
 *
 * public.playgrounds has 20 columns and carries no seo_*, geo_*, search_vector
 * or geom at all, so there is nothing heavy to drop. What this constant buys is
 * therefore not payload but the invariant: a named projection fails loudly when
 * a column is renamed, where select('*') silently changes shape.
 *
 * Omitted: image_checked_at and manually_curated, both operational fields that
 * no list card reads (checked pages/Playgrounds.tsx, hooks/usePlaygrounds.ts,
 * hooks/useAdvancedSearch.ts). PlaygroundManager reads manually_curated, so the
 * admin path keeps its own query.
 *
 * slug (WEB-PERF-031, migration 20260919000008, present on every row of the
 * 2026-10-01 export in scripts/content-backups/seo-061): two of those five rows
 * are riverview-park-2 and union-park-2, so a link built from the name opens a
 * different playground. Cards link with lib/slugHref.ts.
 */
export const PLAYGROUND_LIST_COLUMNS =
  "accessibility_notes, age_range, amenities, created_at, description, has_restrooms, has_shade, id, image_url, is_featured, latitude, location, longitude, name, rating, slug, source, surface_type, updated_at";

/**
 * Saved guides on the favorites screen (XPLAT-013 AC8). A guide saved on iOS
 * or on the article page is a content_favorites row with content_type
 * 'article'; this is what the Guides tab reads for it. No `content`: the body
 * is the heavy column and the card shows the excerpt. Links use the stored
 * slug, which is NOT NULL on articles.
 */
export const ARTICLE_LIST_COLUMNS =
  "id, title, slug, excerpt, category, published_at";

/**
 * The Tonight rail and everything that reads its cache (home pass-2 WP2 item
 * 3): RestaurantsTonightStrip, SocialProof's per-area counts, the home rails'
 * shown-id exclusion. Every name is in scripts/db-snapshot.json (2026-08-24).
 * is_indoor is NOT here: it arrives in 20260908000001 and is read separately by
 * useEventIndoorFlags so a missing column can't blank the rail (42703).
 * time_tbd is not here for the reason given on EVENT_LIST_COLUMNS.
 */
export const TONIGHT_EVENT_COLUMNS =
  "id, title, date, event_start_utc, event_start_local, end_date, venue, location, city, category, price, latitude, longitude, is_sponsored, sponsored_until";

/**
 * Every column pickDinner and the Tonight card read, and nothing else.
 * hours_json (SEO-054): the only hours production carries; `opening` is a date.
 * business_status: a temporary closure is recorded only there (WEB-FEAT-037).
 */
export const TONIGHT_RESTAURANT_COLUMNS =
  "id, name, slug, cuisine, latitude, longitude, opening, hours_json, opening_date, status, business_status";

/**
 * Dinner near each event on /search (useSearchPairings). The same columns
 * pickDinner reads for Tonight, plus price_range for the card. It used to be a
 * private list in the hook without hours_json or business_status, so
 * pickDinner fell back to `opening` (a date in production) and never found a
 * dinner, and a CLOSED_TEMPORARILY place could not be ruled out (WEB-FEAT-038).
 */
export const SEARCH_PAIRING_RESTAURANT_COLUMNS =
  "id, name, slug, cuisine, price_range, latitude, longitude, opening, hours_json, opening_date, status, business_status";

/**
 * Restaurant map pins (useRestaurantMapPoints). business_status is how a pin
 * says "Temporarily closed": restaurants.status has no such value and Google
 * keeps publishing the weekly hours of a temporarily closed place
 * (WEB-FEAT-038). hours_json is what colours a pin open or closed: it is the
 * only hours production carries, and `opening` is a date (SEO-054), so
 * without it nearly every pin read "Hours unknown" (WEB-FEAT-040). Both
 * columns have been in production since 20260919000009, and open-now and
 * Tonight already select them.
 */
export const RESTAURANT_MAP_POINT_COLUMNS =
  "id, name, slug, latitude, longitude, cuisine, opening, hours_json, price_range, rating, image_url, phone, status, business_status";

/**
 * Restaurant pins on /discover-map. It selected `opening` alone and called
 * resolveOpenStatus(undefined, opening), and production stores a date in
 * `opening`, so under Now and Tonight every restaurant was "hours unknown" and
 * held back, and with no business_status a CLOSED_TEMPORARILY place could
 * never be ruled out (WEB-FEAT-053). discoverMapRestaurantStatus reads both.
 */
export const DISCOVER_MAP_RESTAURANT_COLUMNS =
  "id, slug, name, latitude, longitude, description, cuisine, rating, opening, hours_json, status, business_status, is_merged";

/**
 * Restaurants under a food article (pickHubRestaurants in useArticles). It
 * selected `opening` alone for hours, which production stores as a date, so
 * the block could never say "Open now", and it had no business_status, so a
 * CLOSED_TEMPORARILY place was offered as a place to try (WEB-FEAT-042).
 */
export const ARTICLE_HUB_RESTAURANT_COLUMNS =
  "id, slug, name, status, business_status, cuisine, opening, hours_json";

/**
 * Brewery Trail cards (useBreweries). Only what the card, its JSON-LD and the
 * upcoming label read, plus hours_json and business_status for the status
 * line: it selected RESTAURANT_LIST_COLUMNS, which has neither, and evaluated
 * `opening` alone, a date in production, so no card ever said "Open until"
 * and a CLOSED_TEMPORARILY taproom could not be told apart (WEB-FEAT-044).
 */
export const BREWERY_TRAIL_COLUMNS =
  "id, name, slug, city, location, description, image_url, latitude, longitude, opening, hours_json, opening_date, opening_timeframe, status, business_status";

/**
 * Restaurant typeahead rows (SearchAutocomplete, useEntitySuggestions). status
 * and business_status are what label a place closed for good and rank it last
 * instead of offering it like any other (WEB-FEAT-048).
 */
export const RESTAURANT_SUGGESTION_COLUMNS =
  "id, name, cuisine, slug, status, business_status";

/**
 * Restaurants behind the Happy hour now strip on /restaurants
 * (fetchHappyHourCandidates). The link needs name and slug; status and
 * business_status are how a deal at a closed or temporarily closed place is
 * kept off the strip (WEB-FEAT-025).
 */
export const HAPPY_HOUR_RESTAURANT_COLUMNS = "id, name, slug, status, business_status";

/**
 * Restaurants behind the deals on /deals and the explore deals row
 * (fetchDeals). Only what decides whether the door is shut: a deal at a
 * closed or temporarily closed place is dropped there, as it already was on
 * the restaurant page and the Happy hour now strip (WEB-FEAT-067).
 */
export const DEAL_RESTAURANT_STATUS_COLUMNS = "id, status, business_status";

/**
 * Restaurants a /deals card links to (fetchDealVenueLinks). is_merged and
 * merged_into are there so a deal curated against a duplicate that was later
 * merged links to the row it was merged into, not to the duplicate, whose
 * page redirects to a survivor with no Deals section for it (WEB-FEAT-069).
 */
export const DEAL_VENUE_RESTAURANT_COLUMNS = "id, slug, is_merged, merged_into";

/**
 * The restaurant an existing deal is linked to, as DealManager's venue picker
 * reads it (fetchLinkedDealVenue). is_merged and merged_into let the picker
 * say the link is a merged duplicate and name the kept row (WEB-FEAT-075).
 */
export const DEAL_LINKED_RESTAURANT_COLUMNS = "id, name, location, is_merged, merged_into";

/**
 * Cards on /restaurants/dietary/:diet (useDietaryRestaurants). What
 * RestaurantCard reads, plus hours_json and business_status: it selected
 * RESTAURANT_LIST_COLUMNS, which has neither, so with a date in `opening` no
 * card said "Open until", a CLOSED_TEMPORARILY place read as an ordinary
 * listing, and a Google CLOSED_PERMANENTLY row could not be told apart
 * (WEB-FEAT-064). latitude and longitude are for the card's Directions
 * action (WEB-UX-087); phone, already here, is for its Call action.
 */
export const DIETARY_RESTAURANT_COLUMNS =
  "id, slug, name, description, cuisine, rating, price_range, location, city, latitude, longitude, image_url, phone, website, status, business_status, opening, hours_json, opening_date, opening_timeframe, is_sponsored, sponsored_until";

/**
 * The four columns needed to DERIVE an event slug, and nothing else
 * (WEB-PERF-035 AC2).
 *
 * Events have no slug column - useEventBySlug fetches a candidate set and runs
 * createEventSlugWithCentralTime over it, which reads title, event_start_utc
 * and date. It was fetching those candidates with select('*'): a 3-day window
 * on the dated path, and up to 1000 rows on the legacy dateless path, every
 * one of them carrying the SEO/GEO text, search_vector and geom so that one of
 * them could be kept.
 *
 * The matched row is then re-fetched by id with select('*'), because the
 * detail page does render the SEO/GEO content. That is one extra round trip on
 * a cache miss against up to 999 discarded full rows.
 */
export const EVENT_SLUG_COLUMNS = "id, title, date, event_start_utc";
