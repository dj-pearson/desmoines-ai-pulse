import type { Page, Route } from '@playwright/test';

/**
 * A PostgREST-shaped backend made of fixtures (WEB-CI-028 AC2).
 *
 * WHY THIS EXISTS. The smoke lane builds with placeholder VITE_SUPABASE_*, so
 * every query fails and no list page ever shows a row. Three specs -
 * search-filters, url-filter-state and sticky-filter-chips - were written,
 * committed, and then run by no workflow, and the reason the last four passes
 * could not wire them up was always the same seven tests: they assert on
 * RESULTS. A removable chip, a visible result count, a list that changes when
 * you type. None of that can happen against a backend that answers nothing.
 *
 * The note on those passes said they "need a preview deploy with a live
 * backend". They do not. They need ROWS, and rows are twenty lines of
 * page.route. What a live backend would add is coverage of the backend, which
 * is not what a filter-chip spec is for - and backend-down.spec.ts already
 * covers the unreachable case on purpose.
 *
 * WHAT THIS DELIBERATELY DOES NOT DO. It is not a PostgREST emulator. It does
 * not parse `or=(...)`, it does not apply `ilike`, and it does not sort. Every
 * request for a table gets that table's rows. The specs using it asserts that
 * the UI reacts - the URL carries the query, the chip renders, a count appears,
 * the list re-renders - not that filtering returns the right subset, which is
 * a query-level question and belongs in a unit test over the query builder.
 * A fake that pretends to filter would let a broken filter pass.
 */

const ISO = '2026-01-01T00:00:00Z';

/**
 * One row per kind carries "Jazz" in its name.
 *
 * sticky-filter-chips loads each page with ?q=jazz and asserts a removable chip
 * renders. /restaurants filters its list CLIENT-side, so with no matching row
 * the page takes its empty-results branch - where the chips are not rendered -
 * and the spec fails on a page that is behaving correctly. /events filters
 * server-side, so it never noticed. Naming a match makes the scenario the spec
 * describes (a search WITH results) the one it actually runs.
 */
const MATCH = 'Jazz';

/**
 * Enough distinct titles that a changed list is observably changed.
 *
 * The 2026-10-01 date is in the past for any run that leaves the clock alone,
 * and that is stable: it cannot rot further. A spec that needs these rows to
 * be upcoming pins the clock before that day (event-detail, home-tonight and
 * a dozen others do). Do not move it to a near-future literal; that is the
 * shape that broke home-dashboard on 2026-11-02, and check-fixture-dates
 * flags it (WEB-QA-041). For a spec-local row, use centralDay() from
 * ./fixtureClock.
 */
function events(n = 12) {
  return Array.from({ length: n }, (_, i) => ({
    id: `20000000-0000-0000-0000-${String(i).padStart(12, '0')}`,
    title: i === 0 ? `${MATCH} Night at the Fixture` : `Fixture Event ${i}`,
    description: 'An event supplied by tests/support/fixtureBackend.',
    category: i % 2 === 0 ? 'Music' : 'Food',
    date: '2026-10-01',
    event_start_utc: '2026-10-01T19:00:00Z',
    start_time: '19:00:00',
    end_time: null,
    location: 'Des Moines',
    venue: `Fixture Venue ${i}`,
    city: 'Des Moines',
    state: 'IA',
    address: `${100 + i} Locust St`,
    image_url: null,
    price: i % 3 === 0 ? 'Free' : '$15',
    is_featured: i < 2,
    latitude: 41.58,
    longitude: -93.62,
    created_at: ISO,
    updated_at: ISO,
  }));
}

/**
 * EVERY column in RESTAURANT_LIST_COLUMNS, because a missing one is a crash
 * rather than a blank. useRestaurants threw "Cannot read properties of
 * undefined" on a row that omitted them, and the page rendered its error state
 * - which from the outside is indistinguishable from the backend being down,
 * and cost half an iteration to tell apart. A fixture row has to be the shape
 * the projection asks for, not the shape the assertions read.
 */
function restaurants(n = 12) {
  return Array.from({ length: n }, (_, i) => restaurantRow(i));
}

function restaurantRow(i: number) {
  return {
    id: `10000000-0000-0000-0000-${String(i).padStart(12, '0')}`,
    name: i === 0 ? `${MATCH} Kitchen` : `Fixture Restaurant ${i}`,
    description: 'A restaurant supplied by tests/support/fixtureBackend.',
    cuisine: i % 2 === 0 ? 'American' : 'Italian',
    price_range: '$$',
    address: `${200 + i} Grand Ave`,
    city: 'Des Moines',
    state: 'IA',
    image_url: null,
    rating: 4.4,
    slug: `fixture-restaurant-${i}`,
    is_featured: i < 2,
    latitude: 41.58,
    longitude: -93.62,
    created_at: ISO,
    updated_at: ISO,
    data_quality_score: 80,
    enhanced: false,
    google_place_id: null,
    // The top-rated list ranks only rows with 25+ Google reviews (WEB-BE-076).
    google_review_count: 120,
    is_merged: false,
    is_sponsored: false,
    sponsored_until: null,
    location: 'Des Moines',
    merged_at: null,
    merged_into: null,
    opening: false,
    opening_date: null,
    opening_timeframe: null,
    phone: '515-555-0100',
    popularity_score: 50,
    source_url: 'https://example.com/fixture',
    status: 'active',
    website: 'https://example.com/fixture',
    writeup_generated_at: null,
    // RESTAURANT_HUB_LIST_COLUMNS: the hub's table path selects both.
    business_status: null,
    hours_json: null,
  };
}

function attractions(n = 12) {
  return Array.from({ length: n }, (_, i) => ({
    id: `30000000-0000-0000-0000-${String(i).padStart(12, '0')}`,
    name: i === 0 ? `${MATCH} Museum` : `Fixture Attraction ${i}`,
    description: 'An attraction supplied by tests/support/fixtureBackend.',
    type: i % 2 === 0 ? 'Museum' : 'Park',
    category: null,
    location: 'Des Moines',
    city: 'Des Moines',
    image_url: null,
    rating: 4.2,
    is_featured: i < 2,
    latitude: 41.58,
    longitude: -93.62,
    created_at: ISO,
    updated_at: ISO,
  }));
}

/**
 * The events rows, for a spec that answers one read itself on top of this
 * backend (route-smoke's list-to-detail check answers `id=eq.` lookups, which
 * this backend deliberately does not filter).
 */
export function fixtureEvents(): ReturnType<typeof events> {
  return events();
}

/** The restaurants rows, for a spec that changes one row and answers the read itself. */
export function fixtureRestaurants(): ReturnType<typeof restaurants> {
  return restaurants();
}

/** The attractions rows, for a spec that changes one row and answers the read itself. */
export function fixtureAttractions(): ReturnType<typeof attractions> {
  return attractions();
}

/**
 * The share code /trips/shared/<code> resolves on this backend (WEB-SHARE-011).
 * Any other code gets the RPC's NULL, so the page takes its not-found branch.
 */
export const FIXTURE_SHARED_TRIP_CODE = 'fixtureShareCode0001';

/**
 * get_shared_trip's answer for FIXTURE_SHARED_TRIP_CODE, in the shape the RPC
 * returns (migration 20261220000010): ONE jsonb object, not a row array, so
 * PostgREST sends the bare object and supabase-js hands it to parseSharedTrip
 * as-is. Wrapping it in [] would parse as "not found" and the found-state
 * assertions would fail on a page that is behaving correctly.
 *
 * One stop of each linkable kind (event, restaurant, attraction) plus a custom
 * stop with no link, all pointing at rows elsewhere in this file. Past dates on
 * purpose: the page does not care whether a plan is upcoming, and a past date
 * cannot rot (see events() above).
 */
export function fixtureSharedTrip() {
  const event = events()[0];
  const restaurant = restaurantRow(1);
  const attraction = attractions()[0];
  const stop = {
    duration_minutes: null,
    event_id: null,
    event_date: null,
    event_start_utc: null,
    restaurant_id: null,
    restaurant_slug: null,
    attraction_id: null,
    attraction_slug: null,
  };
  return {
    share_code: FIXTURE_SHARED_TRIP_CODE,
    title: 'Fixture Saturday Downtown',
    description: 'A plan supplied by tests/support/fixtureBackend.',
    start_date: '2026-10-03',
    end_date: '2026-10-03',
    items: [
      {
        ...stop,
        day_number: 1,
        order_index: 0,
        item_type: 'attraction',
        name: attraction.name,
        start_time: '10:00:00',
        end_time: '12:00:00',
        attraction_id: attraction.id,
        attraction_slug: 'fixture-attraction-0',
      },
      {
        ...stop,
        day_number: 1,
        order_index: 1,
        item_type: 'restaurant',
        name: restaurant.name,
        start_time: '12:30:00',
        end_time: '13:30:00',
        restaurant_id: restaurant.id,
        restaurant_slug: restaurant.slug,
      },
      {
        ...stop,
        day_number: 1,
        order_index: 2,
        item_type: 'custom',
        name: 'Fixture walk on the riverfront',
        start_time: '15:00:00',
        end_time: null,
      },
      {
        ...stop,
        day_number: 1,
        order_index: 3,
        item_type: 'event',
        name: event.title,
        start_time: '19:00:00',
        end_time: null,
        event_id: event.id,
        event_date: event.date,
        event_start_utc: event.event_start_utc,
      },
    ],
  };
}

/** p_share_code out of an RPC POST body, or '' when there is none. */
function shareCodeOf(route: Route): string {
  try {
    const body = route.request().postDataJSON() as Record<string, unknown> | null;
    return typeof body?.p_share_code === 'string' ? body.p_share_code : '';
  } catch {
    return '';
  }
}

const TABLES: Record<string, () => unknown[]> = {
  events,
  restaurants,
  attractions,
  playgrounds: () => [],
  articles: () => [],
};

/**
 * RPCs that stand in for a table read, and which table's rows they return.
 *
 * MEASURED, NOT GUESSED. /restaurants reads its list through
 * rpc/get_rotated_restaurants, not from the restaurants table, so a fixture
 * that only answers table reads leaves that page on its empty state with the
 * search input correctly pre-filled - which looks exactly like the chip bug
 * the spec is hunting. The request log is the only way to tell those apart.
 */
const RPC_TABLES: Record<
  string,
  { table: string; wrap?: (row: unknown, total: number) => unknown; windowFromQuery?: boolean }
> = {
  // NOT bare rows. This RPC returns { restaurant_data, total_count } per row
  // and useRestaurants does rpcData.map((r) => r.restaurant_data). Handing it
  // bare restaurants produced a list of undefined and a crash inside
  // deprioritizeUnvisitable, which the page reported as "Something went wrong"
  // - indistinguishable from an outage, and the reason this took a while to
  // tell apart from a real defect. The shape of an RPC's RETURN is part of the
  // contract a fixture has to honour.
  get_rotated_restaurants: {
    table: 'restaurants',
    wrap: (row, total) => ({ restaurant_data: row, total_count: total }),
  },
  // A hub search on the default sort (WEB-BE-076). SETOF restaurants: bare
  // rows, with the page window in the query string as for a table read.
  search_restaurants_by_relevance: { table: 'restaurants', windowFromQuery: true },
};

/** The table name out of /rest/v1/<table>?... */
function tableOf(url: string): string | null {
  const m = /\/rest\/v1\/([a-z0-9_]+)/i.exec(url);
  return m ? m[1] : null;
}

function fulfil(route: Route, body: unknown, total: number) {
  const headers = {
    'access-control-allow-origin': '*',
    // supabase-js reads the count off this header when the caller asked for
    // one. Without it every "N results" label renders null and the count
    // assertions fail for a reason that has nothing to do with the UI.
    'content-range': total > 0 ? `0-${total - 1}/${total}` : `*/0`,
    // Cross-origin, the browser hides Content-Range from fetch() unless it is
    // exposed, and supabase-js then reads every count as null.
    'access-control-expose-headers': 'content-range',
  };

  // A COUNT-ONLY QUERY IS A HEAD REQUEST, and answering it with a body is not
  // a harmless extra. useRestaurants asks for `{ count: 'exact', head: true }`;
  // given a body, supabase-js threw "Cannot read properties of undefined
  // (reading 'status')" and the page rendered "Something went wrong" - which
  // looks exactly like an unreachable backend and is nothing like one.
  if (route.request().method() === 'HEAD') {
    return route.fulfill({ status: 200, headers, body: '' });
  }

  return route.fulfill({
    status: 200,
    contentType: 'application/json',
    headers,
    body: JSON.stringify(body),
  });
}

export interface FixtureBackendOptions {
  /**
   * Pretend the restaurants collection has this many rows (restaurants-hub
   * spec: 478, so the hub has 16 pages). Rows are generated on demand and the
   * request's own window is honoured - `limit_count`/`offset_count` in the
   * get_rotated_restaurants body, `limit`/`offset` on a table read - so page 2
   * really is rows 31-60 and every id on a page is distinct. This is paging,
   * not filtering: the header above still holds, and a cuisine or search
   * parameter changes nothing about which rows come back.
   */
  restaurantTotal?: number;
}

/** Rows [offset, offset + limit) of a collection of `total`, generated on demand. */
function restaurantWindow(total: number, offset: number, limit: number) {
  const start = Math.max(0, Math.min(offset, total));
  const end = Math.max(start, Math.min(start + Math.max(0, limit), total));
  return Array.from({ length: end - start }, (_, k) => restaurantRow(start + k));
}

function numberOr(value: unknown, fallback: number): number {
  const n = typeof value === 'string' ? Number(value) : typeof value === 'number' ? value : NaN;
  return Number.isFinite(n) ? n : fallback;
}

/** The limit/offset window a PostgREST table read asked for. */
function tableWindow(url: string, total: number): { offset: number; limit: number } {
  const params = new URL(url).searchParams;
  const offset = numberOr(params.get('offset'), 0);
  return { offset, limit: numberOr(params.get('limit'), total - offset) };
}

/** The window an RPC POST body asked for (get_rotated_restaurants' argument names). */
function rpcWindow(route: Route, total: number): { offset: number; limit: number } {
  let body: Record<string, unknown> = {};
  try {
    body = (route.request().postDataJSON() as Record<string, unknown>) ?? {};
  } catch {
    body = {};
  }
  const offset = numberOr(body.offset_count, 0);
  return { offset, limit: numberOr(body.limit_count, total - offset) };
}

/**
 * Answer this page's Supabase traffic from fixtures. Call it BEFORE goto.
 *
 * Registration order matters in Playwright: the most recently registered
 * handler wins, so a caller that wants to override one table registers its own
 * route AFTER this. Learned the hard way in subscription-checkout.spec.ts,
 * where a catch-all added last swallowed the specific handler before it.
 */
export async function installFixtureBackend(
  page: Page,
  options: FixtureBackendOptions = {},
): Promise<void> {
  const { restaurantTotal } = options;

  await page.route('**/rest/v1/**', (route) => {
    const url = route.request().url();

    // A single-row read (.single()/.maybeSingle()) sets Accept to the object
    // profile. Returning an array to one of those makes supabase-js report
    // PGRST116 and the page takes its not-found branch.
    const wantsObject = (route.request().headers()['accept'] || '').includes(
      'application/vnd.pgrst.object',
    );

    const table = tableOf(url);

    if (table === 'restaurants' && restaurantTotal !== undefined && !wantsObject) {
      const { offset, limit } = tableWindow(url, restaurantTotal);
      return fulfil(route, restaurantWindow(restaurantTotal, offset, limit), restaurantTotal);
    }

    const rows = table && TABLES[table] ? TABLES[table]() : [];

    if (wantsObject) {
      return rows.length > 0
        ? fulfil(route, rows[0], 1)
        : route.fulfill({
            status: 406,
            contentType: 'application/json',
            headers: { 'access-control-allow-origin': '*' },
            body: JSON.stringify({ code: 'PGRST116', message: 'no rows' }),
          });
    }

    return fulfil(route, rows, rows.length);
  });

  // RPCs. Registered AFTER the table route on purpose - Playwright gives the
  // most recently registered handler the match, so this one wins for /rpc/
  // paths. An RPC that stands in for a table read returns that table's rows;
  // everything else answers empty rather than failing, so a page that calls one
  // does not fall into an error branch the spec is not about.
  await page.route('**/rest/v1/rpc/**', (route) => {
    const fn = /\/rest\/v1\/rpc\/([a-z0-9_]+)/i.exec(route.request().url())?.[1] ?? '';
    // get_shared_trip returns one jsonb object or NULL, never rows.
    if (fn === 'get_shared_trip') {
      const trip = shareCodeOf(route) === FIXTURE_SHARED_TRIP_CODE ? fixtureSharedTrip() : null;
      return fulfil(route, trip, trip ? 1 : 0);
    }
    const spec = RPC_TABLES[fn];
    if (spec?.table === 'restaurants' && restaurantTotal !== undefined) {
      const { offset, limit } = spec.windowFromQuery
        ? tableWindow(route.request().url(), restaurantTotal)
        : rpcWindow(route, restaurantTotal);
      const rows = restaurantWindow(restaurantTotal, offset, limit);
      const body = spec.wrap ? rows.map((row) => spec.wrap!(row, restaurantTotal)) : rows;
      return fulfil(route, body, restaurantTotal);
    }
    const rows = spec ? TABLES[spec.table]() : [];
    const body = spec?.wrap ? rows.map((row) => spec.wrap!(row, rows.length)) : rows;
    return fulfil(route, body, rows.length);
  });
  await page.route('**/functions/v1/**', (route) =>
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      headers: { 'access-control-allow-origin': '*' },
      body: JSON.stringify({}),
    }),
  );
}
