import { useQuery, useMutation } from '@tanstack/react-query';
import { supabase } from '@/integrations/supabase/client';
import { handleError } from '@/lib/errorHandler';
import { attractionHref } from '@/lib/slugHref';
import {
  DEAL_RESTAURANT_STATUS_COLUMNS,
  DEAL_VENUE_RESTAURANT_COLUMNS,
  HAPPY_HOUR_RESTAURANT_COLUMNS,
} from '@/lib/listColumns';
import { NOT_CLOSED_RESTAURANT_FILTER, isServingToday, isShutRestaurant } from '@/lib/restaurantStatus';
import { UNDEFINED_COLUMN_CODE, confirmedDealFilter, isStaleOpenEndedDeal } from '@/lib/dealFreshness';

export interface Deal {
  id: string;
  title: string;
  description: string | null;
  business_name: string;
  entity_type: string;
  entity_id: string | null;
  deal_type: string;
  discount_value: string | null;
  code: string | null;
  terms: string | null;
  start_date: string;
  end_date: string | null;
  image_url: string | null;
  is_featured: boolean;
  created_at: string;
  /**
   * Recurrence (migration 20260520000015). Subset of mon..sun; null or empty
   * means every day. Times are Postgres TIME ("16:00:00"), Des Moines wall
   * time, and are set as a pair or not at all (deals_recurrence_times_paired).
   */
  days_of_week?: string[] | null;
  start_time?: string | null;
  end_time?: string | null;
  /**
   * When the deal was created or last re-confirmed by an admin (migration
   * 20261121000100, WEB-FEAT-104). Undefined only on the fallback read while
   * that migration is unapplied; see isStaleOpenEndedDeal.
   */
  last_confirmed_at?: string | null;
}

/**
 * The columns the card, the page and its JSON-LD read. `select('*')` also
 * shipped created_by (an admin's user id) and redemption_count to every
 * visitor. `code` stays in the list response until plan D6 moves it behind
 * the reveal.
 */
const DEAL_LIST_COLUMNS_BASE =
  'id, title, description, business_name, entity_type, entity_id, deal_type, discount_value, code, terms, start_date, end_date, image_url, is_featured, created_at, days_of_week, start_time, end_time';
const DEAL_LIST_COLUMNS = `${DEAL_LIST_COLUMNS_BASE}, last_confirmed_at`;

interface DealReadResult {
  data: unknown;
  error: { code?: string; message?: string } | null;
}

/**
 * Runs a public deals read with the confirmation rule (WEB-FEAT-104): the
 * last_confirmed_at column and the PostgREST filter that leaves out an
 * open-ended deal unconfirmed for 90 days. `build` gets the columns and the
 * extra `or` filter to apply, or null for none.
 *
 * If PostgREST answers 42703 (the column's migration is not applied yet) the
 * read is retried once without either, so shipping the page before the
 * migration costs the rule and not the deals. Whatever comes back is then
 * filtered by isStaleOpenEndedDeal too, so the rule holds on the client even
 * if a query lost its filter.
 */
async function readPublicDeals(
  build: (columns: string, confirmedOr: string | null) => PromiseLike<DealReadResult>,
  now: Date,
): Promise<{ deals: Deal[]; error: DealReadResult['error'] }> {
  let result = await build(DEAL_LIST_COLUMNS, confirmedDealFilter(now));
  if (result.error?.code === UNDEFINED_COLUMN_CODE) {
    result = await build(DEAL_LIST_COLUMNS_BASE, null);
  }
  if (result.error) return { deals: [], error: result.error };
  const deals = ((result.data ?? []) as unknown as Deal[]).filter((d) => !isStaleOpenEndedDeal(d, now));
  return { deals, error: null };
}

/** Deals are listed and scheduled in Des Moines time, whatever the browser's zone. */
const DEALS_TIME_ZONE = 'America/Chicago';

const DAY_KEYS = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'] as const;
const DAY_LABELS: Record<string, string> = {
  mon: 'Mon',
  tue: 'Tue',
  wed: 'Wed',
  thu: 'Thu',
  fri: 'Fri',
  sat: 'Sat',
  sun: 'Sun',
};
/** Display order: the week starts on Monday for a happy-hour line. */
const WEEK_ORDER = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'];

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * The public read policy only returns deals inside their date window, but the
 * admin FOR ALL policy returns every row, so an admin browsing /deals saw
 * expired and scheduled deals the public never does. Saying the window in the
 * query makes the page list the same set for everyone.
 */
function activeWindowFilter(nowIso: string): { start: string; endOr: string } {
  return { start: nowIso, endOr: `end_date.is.null,end_date.gte.${nowIso}` };
}

/** The fields of a deal's restaurant that decide whether /deals lists it. */
export interface DealRestaurantStatus {
  id: string;
  status: string | null;
  business_status: string | null;
}

/**
 * Drops the deals whose linked restaurant is shut (isShutRestaurant). The
 * restaurant page shows none for such a place and the Happy hour now strip
 * skips it, so /deals listing it sent the visitor from "Half-price drafts" to
 * a page that says Temporarily closed and has no Deals section (WEB-FEAT-067).
 * A deal with no entity_id, or whose restaurant was not returned, is kept:
 * the only thing this knows how to say is "that door is shut".
 */
export function dropShutRestaurantDeals(deals: Deal[], restaurants: DealRestaurantStatus[]): Deal[] {
  const shut = new Set(restaurants.filter((r) => isShutRestaurant(r)).map((r) => r.id));
  if (shut.size === 0) return deals;
  return deals.filter((d) => !(d.entity_type === 'restaurant' && d.entity_id && shut.has(d.entity_id)));
}

/**
 * In-date deals for /deals (and the explore deals row), featured first.
 * Two reads, because deals.entity_id is polymorphic and has no foreign key to
 * embed through: the deals, then the status of the restaurants they name. A
 * failed status read is reported and the deals linked to a restaurant are
 * left out, since nothing can then say their door is open; the rest of the
 * page still lists.
 */
export async function fetchDeals(category?: string): Promise<Deal[]> {
  const now = new Date();
  const active = activeWindowFilter(now.toISOString());
  const { deals, error } = await readPublicDeals((columns, confirmedOr) => {
    let query = supabase
      .from('deals')
      .select(columns)
      .lte('start_date', active.start)
      .or(active.endOr);
    if (confirmedOr) query = query.or(confirmedOr);
    query = query.order('is_featured', { ascending: false }).order('end_date', { ascending: true });
    if (category && category !== 'all') {
      query = query.eq('entity_type', category);
    }
    return query;
  }, now);
  if (error) throw error;

  const ids = uniqueIds(deals, 'restaurant');
  if (ids.length === 0) return deals;
  const { data: restaurantRows, error: restaurantError } = await supabase
    .from('restaurants')
    .select(DEAL_RESTAURANT_STATUS_COLUMNS)
    .in('id', ids);
  if (restaurantError) {
    // Without the status nothing can say which doors are shut, and a deal at
    // a closed restaurant is never shown (WEB-FEAT-104), so the restaurant
    // deals sit this read out. Attraction and hotel deals are still listed.
    handleError(restaurantError, { component: 'useDeals', action: 'fetchRestaurantStatus' });
    return deals.filter((d) => !(d.entity_type === 'restaurant' && d.entity_id));
  }
  return dropShutRestaurantDeals(deals, (restaurantRows ?? []) as unknown as DealRestaurantStatus[]);
}

export function useDeals(category?: string) {
  return useQuery({
    queryKey: ['deals', category],
    queryFn: () => fetchDeals(category),
    staleTime: 5 * 60 * 1000,
  });
}

/**
 * The in-date deals linked to one restaurant (entity_type 'restaurant',
 * entity_id = the restaurant's id). Same columns and date window as /deals, so
 * a deal shows on the venue page exactly when it shows on the list.
 *
 * A failed read is reported and answered with no deals: the section is a
 * supplement to the restaurant page, and an error card there would push the
 * menu down to say something the visitor can't act on.
 */
export async function fetchRestaurantDeals(restaurantId: string): Promise<Deal[]> {
  const now = new Date();
  const active = activeWindowFilter(now.toISOString());
  const { deals, error } = await readPublicDeals((columns, confirmedOr) => {
    let query = supabase
      .from('deals')
      .select(columns)
      .eq('entity_type', 'restaurant')
      .eq('entity_id', restaurantId)
      .lte('start_date', active.start)
      .or(active.endOr);
    if (confirmedOr) query = query.or(confirmedOr);
    return query.order('is_featured', { ascending: false }).order('end_date', { ascending: true });
  }, now);
  if (error) {
    handleError(error, { component: 'useRestaurantDeals', action: 'fetch', metadata: { restaurantId } });
    return [];
  }
  return deals;
}

export function useRestaurantDeals(restaurantId: string | undefined) {
  return useQuery({
    queryKey: ['deals', 'restaurant', restaurantId],
    queryFn: () => fetchRestaurantDeals(restaurantId as string),
    enabled: !!restaurantId,
    staleTime: 5 * 60 * 1000,
  });
}

/** The restaurant fields the Happy hour now strip links and filters on. */
export interface HappyHourRestaurant {
  id: string;
  name: string | null;
  slug: string | null;
  status: string | null;
  business_status: string | null;
}

export interface HappyHourCandidate {
  deal: Deal;
  restaurant: HappyHourRestaurant;
}

/** Upper bound on in-date timed restaurant deals read for the hub strip. */
const HAPPY_HOUR_DEAL_LIMIT = 200;

/**
 * Every in-date restaurant deal with a daily time window, paired with a
 * restaurant someone can eat at today (WEB-FEAT-025). The time window is the
 * point: a happy hour is "3-6 PM", and only a deal with start_time/end_time
 * can be said to be running now. This is the editorial data DealManager
 * already curates; there is no second specials table to keep in step.
 *
 * Two reads, because deals.entity_id is polymorphic and has no foreign key to
 * embed through. A deal whose restaurant is missing, closed for good or
 * temporarily closed is dropped: a happy hour at a door that is shut is not an
 * offer. A failed read is reported and answered with nothing, so the strip
 * hides rather than claiming there is no happy hour anywhere.
 */
export async function fetchHappyHourCandidates(): Promise<HappyHourCandidate[]> {
  const now = new Date();
  const active = activeWindowFilter(now.toISOString());
  // The confirmation filter is in the query, not only after it, so stale
  // deals cannot take the capped slots.
  const { deals, error: dealError } = await readPublicDeals((columns, confirmedOr) => {
    let query = supabase
      .from('deals')
      .select(columns)
      .eq('entity_type', 'restaurant')
      .not('entity_id', 'is', null)
      .not('start_time', 'is', null)
      .not('end_time', 'is', null)
      .lte('start_date', active.start)
      .or(active.endOr);
    if (confirmedOr) query = query.or(confirmedOr);
    return query
      .order('is_featured', { ascending: false })
      .order('end_date', { ascending: true })
      .limit(HAPPY_HOUR_DEAL_LIMIT);
  }, now);
  if (dealError) {
    handleError(dealError, { component: 'useHappyHourNow', action: 'fetchDeals' });
    return [];
  }
  const ids = [...new Set(deals.map((d) => d.entity_id).filter((id): id is string => !!id))].sort();
  if (ids.length === 0) return [];

  const { data: restaurantRows, error: restaurantError } = await supabase
    .from('restaurants')
    .select(HAPPY_HOUR_RESTAURANT_COLUMNS)
    .in('id', ids)
    .or(NOT_CLOSED_RESTAURANT_FILTER);
  if (restaurantError) {
    handleError(restaurantError, { component: 'useHappyHourNow', action: 'fetchRestaurants' });
    return [];
  }
  const byId = new Map<string, HappyHourRestaurant>();
  for (const row of (restaurantRows ?? []) as unknown as HappyHourRestaurant[]) {
    if (isServingToday(row)) byId.set(row.id, row);
  }
  const candidates: HappyHourCandidate[] = [];
  for (const deal of deals) {
    const restaurant = deal.entity_id ? byId.get(deal.entity_id) : undefined;
    if (restaurant) candidates.push({ deal, restaurant });
  }
  return candidates;
}

export function useHappyHourCandidates(enabled = true) {
  return useQuery({
    queryKey: ['deals', 'restaurant', 'happy-hour'],
    queryFn: fetchHappyHourCandidates,
    enabled,
    staleTime: 5 * 60 * 1000,
  });
}

/**
 * The candidates running at `now` on the Des Moines clock, one row per
 * restaurant (its first live deal in query order, so a featured one wins),
 * at most `max`. Recomputed by the caller each minute, so a happy hour leaves
 * the strip the minute it ends.
 */
export function happyHourNow(
  candidates: HappyHourCandidate[] | undefined,
  now: Date,
  max = 5,
): HappyHourCandidate[] {
  const seen = new Set<string>();
  const rows: HappyHourCandidate[] = [];
  for (const candidate of candidates ?? []) {
    if (rows.length >= max) break;
    if (seen.has(candidate.restaurant.id)) continue;
    if (!isDealLiveAt(candidate.deal, now)) continue;
    if (isStaleOpenEndedDeal(candidate.deal, now)) continue;
    seen.add(candidate.restaurant.id);
    rows.push(candidate);
  }
  return rows;
}

/**
 * A venue's deals in the order a visitor standing outside wants them: a
 * scheduled deal running now, then deals with no schedule (good whenever they
 * are in date), then starting later today, then other days, then the ones
 * already over for today. Deals outside their date window at `now`, and
 * open-ended ones past their re-confirm date (WEB-FEAT-104), are dropped, so
 * one that expires while the page is open leaves at that minute.
 * Stable within a group, so the query's featured-first order survives.
 */
export function orderDealsForVenue(deals: Deal[], now: Date = new Date()): Deal[] {
  const rank = (deal: Deal): number => {
    if (!hasDealSchedule(deal)) return 1;
    if (isDealLiveAt(deal, now)) return 0;
    const today = dealTodayStatus(deal, now);
    if (today?.kind === 'later') return 2;
    if (today?.kind === 'ended') return 4;
    return 3;
  };
  return deals
    .filter((d) => isDealListable(d, now))
    .map((deal, index) => ({ deal, index, rank: rank(deal) }))
    .sort((a, b) => a.rank - b.rank || a.index - b.index)
    .map(({ deal }) => deal);
}

/**
 * The deals a restaurant page shows, decided once so the Deals section, its
 * quick-link chip and the Restaurant node's makesOffer cannot disagree
 * (WEB-FEAT-036). A closed or temporarily closed place shows none: a special
 * at a place you can't walk into is not an offer. An open-ended deal nobody
 * has confirmed for 90 days is dropped by orderDealsForVenue (WEB-FEAT-104),
 * so it leaves the section and makesOffer together.
 */
export function venuePageDeals(deals: Deal[] | undefined, opts: { shut: boolean; now: Date }): Deal[] {
  if (opts.shut || !deals || deals.length === 0) return [];
  return orderDealsForVenue(deals, opts.now);
}

/**
 * Records a reveal. The card reveals the code before this resolves, and the
 * count it bumps is not rendered anywhere public, so there is nothing to
 * refetch on success. A failure must not hide the code the visitor already
 * sees; it goes to handleError and nowhere else.
 */
export function useClaimDeal() {
  return useMutation({
    mutationFn: async (dealId: string) => {
      const { error } = await supabase.rpc('increment_deal_redemption', { deal_id: dealId });
      if (error) throw error;
    },
    onError: (error) => {
      handleError(error, { component: 'Deals', action: 'claimDeal' });
    },
  });
}

/** A restaurant row as the /deals venue links read it. */
export interface DealVenueRestaurant {
  id: string;
  slug: string | null;
  is_merged?: boolean | null;
  merged_into?: string | null;
}

/**
 * The page a restaurant deal links to. A deal curated against a duplicate
 * that was later merged follows merged_into to the kept row (WEB-FEAT-069):
 * the duplicate's page only redirects there, and the kept row's Deals section
 * lists deals by its own id. A merged row whose survivor was not returned
 * keeps its own link, which still redirects, rather than losing the link.
 */
export function restaurantVenueLinks(
  rows: DealVenueRestaurant[],
  survivors: DealVenueRestaurant[] = [],
): Record<string, string> {
  const byId = new Map<string, DealVenueRestaurant>();
  for (const row of [...rows, ...survivors]) byId.set(row.id, row);
  const links: Record<string, string> = {};
  for (const row of rows) {
    const survivor =
      row.is_merged && row.merged_into && row.merged_into !== row.id ? byId.get(row.merged_into) : undefined;
    const target = survivor ?? row;
    links[`restaurant:${row.id}`] = `/restaurants/${target.slug || target.id}`;
  }
  return links;
}

/** The survivors a page of restaurant rows points at that it does not already hold. */
function missingSurvivorIds(rows: DealVenueRestaurant[]): string[] {
  const have = new Set(rows.map((r) => r.id));
  const ids = new Set<string>();
  for (const row of rows) {
    if (row.is_merged && row.merged_into && !have.has(row.merged_into)) ids.add(row.merged_into);
  }
  return [...ids].sort();
}

/**
 * Venue links for a page of deals: one batched query per entity type, plus
 * one for the survivors of merged restaurants.
 * restaurants carry a slug (falls back to id, as RestaurantsTonightStrip
 * does); attractions have no stored slug yet (plan D2), so their route slug is
 * derived from the name the same way the attractions pages build it; hotels
 * link /stay/<slug> (hotels.slug is in the 2026-08-24 snapshot) and a hotel
 * without a slug gets no link rather than a guessed one.
 */
export async function fetchDealVenueLinks(deals: Deal[] | undefined): Promise<Record<string, string>> {
  const restaurantIds = uniqueIds(deals, 'restaurant');
  const attractionIds = uniqueIds(deals, 'attraction');
  const hotelIds = uniqueIds(deals, 'hotel');
  const [restaurants, attractions, hotels] = await Promise.all([
    restaurantIds.length
      ? supabase.from('restaurants').select(DEAL_VENUE_RESTAURANT_COLUMNS).in('id', restaurantIds)
      : Promise.resolve({ data: [], error: null }),
    attractionIds.length
      ? supabase.from('attractions').select('id, name, slug').in('id', attractionIds)
      : Promise.resolve({ data: [], error: null }),
    hotelIds.length
      ? supabase.from('hotels').select('id, slug').in('id', hotelIds)
      : Promise.resolve({ data: [], error: null }),
  ]);
  if (restaurants.error) throw restaurants.error;
  if (attractions.error) throw attractions.error;
  if (hotels.error) throw hotels.error;

  const restaurantRows = (restaurants.data ?? []) as unknown as DealVenueRestaurant[];
  let survivors: DealVenueRestaurant[] = [];
  const survivorIds = missingSurvivorIds(restaurantRows);
  if (survivorIds.length) {
    const { data, error } = await supabase
      .from('restaurants')
      .select(DEAL_VENUE_RESTAURANT_COLUMNS)
      .in('id', survivorIds);
    // The duplicate's own link still reaches the kept page by redirect, so a
    // failed survivor read costs a hop, not the links.
    if (error) handleError(error, { component: 'useDeals', action: 'fetchMergedSurvivors' });
    else survivors = (data ?? []) as unknown as DealVenueRestaurant[];
  }

  const links: Record<string, string> = restaurantVenueLinks(restaurantRows, survivors);
  for (const row of (attractions.data ?? []) as Array<{ id: string; name: string | null; slug?: string | null }>) {
    if (row.slug || row.name) links[`attraction:${row.id}`] = attractionHref(row);
  }
  for (const row of (hotels.data ?? []) as Array<{ id: string; slug: string | null }>) {
    if (row.slug) links[`hotel:${row.id}`] = `/stay/${row.slug}`;
  }
  return links;
}

export function useDealVenueLinks(deals: Deal[] | undefined) {
  const restaurantIds = uniqueIds(deals, 'restaurant');
  const attractionIds = uniqueIds(deals, 'attraction');
  const hotelIds = uniqueIds(deals, 'hotel');

  return useQuery({
    queryKey: ['deals', 'venues', restaurantIds, attractionIds, hotelIds],
    enabled: restaurantIds.length > 0 || attractionIds.length > 0 || hotelIds.length > 0,
    queryFn: () => fetchDealVenueLinks(deals),
    staleTime: 10 * 60 * 1000,
  });
}

function uniqueIds(deals: Deal[] | undefined, entityType: string): string[] {
  const ids = new Set<string>();
  for (const d of deals ?? []) {
    if (d.entity_type === entityType && d.entity_id) ids.add(d.entity_id);
  }
  return [...ids].sort();
}

/** Key into the map useDealVenueLinks returns. */
export function dealVenueKey(deal: Pick<Deal, 'entity_type' | 'entity_id'>): string | null {
  return deal.entity_id ? `${deal.entity_type}:${deal.entity_id}` : null;
}

export function getDealTypeLabel(dealType: string): string {
  const labels: Record<string, string> = {
    percentage: '% Off',
    dollar_off: '$ Off',
    bogo: 'BOGO',
    free_item: 'Free Item',
    package: 'Package',
  };
  return labels[dealType] || dealType;
}

export interface DealBadge {
  text: string;
  variant: 'destructive' | 'secondary' | 'default';
}

/**
 * Urgency first, then "New this week".
 *
 * "New" used to fire for any deal ending 14+ days out, so a months-old deal
 * with a far end date read as new forever. It now means what it says: the
 * later of start_date and created_at falls in the last 7 days, and only when
 * no urgency badge applies.
 *
 * Urgency counts Des Moines calendar days, not 24-hour blocks: a deal ending
 * at 9 AM tomorrow "Ends tomorrow", not "Last day!" because it is under 24
 * hours away.
 */
export function getDealExpiryBadge(
  deal: Pick<Deal, 'end_date' | 'start_date' | 'created_at'>,
  now: Date = new Date(),
): DealBadge | null {
  if (deal.end_date) {
    const end = new Date(deal.end_date);
    if (Number.isFinite(end.getTime())) {
      if (end.getTime() <= now.getTime()) return null;
      const days = desMoinesDaysBetween(now, end);
      if (days === 0) {
        const endMinutes = desMoinesClock(end).minutes;
        // An end stored as 23:59 CT means "through today"; don't print the minute.
        const text = endMinutes >= 23 * 60 + 59 ? 'Ends today' : `Ends today at ${clockLabel(endMinutes)}`;
        return { text, variant: 'destructive' };
      }
      if (days === 1) return { text: 'Ends tomorrow', variant: 'destructive' };
      if (days <= 3) return { text: `Ends in ${days} days`, variant: 'destructive' };
      if (days <= 7) return { text: `${days} days left`, variant: 'secondary' };
    }
  }

  const stamps = [deal.start_date, deal.created_at]
    .map((s) => (s ? new Date(s).getTime() : NaN))
    .filter((t) => Number.isFinite(t));
  if (stamps.length === 0) return null;
  const newest = Math.max(...stamps);
  const age = now.getTime() - newest;
  if (age >= 0 && age <= 7 * DAY_MS) return { text: 'New this week', variant: 'default' };
  return null;
}

// ---------------------------------------------------------------------------
// Schedule ("Tue-Thu, 4-6 PM") and "Live now"
// ---------------------------------------------------------------------------

/** Minutes past midnight from a Postgres TIME string, or null. */
function parseTime(value: string | null | undefined): number | null {
  if (!value) return null;
  const m = /^(\d{1,2}):(\d{2})/.exec(value);
  if (!m) return null;
  const h = Number(m[1]);
  const min = Number(m[2]);
  if (h > 24 || min > 59) return null;
  return h * 60 + min;
}

function dealDays(deal: Pick<Deal, 'days_of_week'>): string[] {
  return (deal.days_of_week ?? []).filter((d) => d in DAY_LABELS);
}

function formatDays(days: string[]): string | null {
  if (days.length === 0 || days.length === 7) return days.length === 7 ? 'Daily' : null;
  const idx = WEEK_ORDER.map((d, i) => (days.includes(d) ? i : -1)).filter((i) => i >= 0);
  const runs: Array<[number, number]> = [];
  for (const i of idx) {
    const last = runs[runs.length - 1];
    if (last && last[1] === i - 1) last[1] = i;
    else runs.push([i, i]);
  }
  return runs
    .map(([a, b]) => {
      const from = DAY_LABELS[WEEK_ORDER[a]];
      const to = DAY_LABELS[WEEK_ORDER[b]];
      if (a === b) return from;
      if (b === a + 1) return `${from}, ${to}`;
      return `${from}-${to}`;
    })
    .join(', ');
}

function clock(minutes: number): { text: string; meridiem: 'AM' | 'PM' } {
  const m = minutes % (24 * 60);
  const h24 = Math.floor(m / 60);
  const mins = m % 60;
  const meridiem = h24 < 12 ? 'AM' : 'PM';
  const h12 = h24 % 12 === 0 ? 12 : h24 % 12;
  return { text: mins ? `${h12}:${String(mins).padStart(2, '0')}` : String(h12), meridiem };
}

/** "9 AM", "4:30 PM". */
function clockLabel(minutes: number): string {
  const c = clock(minutes);
  return `${c.text} ${c.meridiem}`;
}

function formatTimes(start: number, end: number): string {
  const a = clock(start);
  const b = clock(end);
  if (a.meridiem === b.meridiem) return `${a.text}-${b.text} ${b.meridiem}`;
  return `${a.text} ${a.meridiem}-${b.text} ${b.meridiem}`;
}

/**
 * The deal's recurring window as a short line, e.g. "Tue-Thu, 4-6 PM".
 * Null when the deal has no recurrence (it runs across its whole date range).
 */
export function formatDealSchedule(
  deal: Pick<Deal, 'days_of_week' | 'start_time' | 'end_time'>,
): string | null {
  const days = formatDays(dealDays(deal));
  const start = parseTime(deal.start_time);
  const end = parseTime(deal.end_time);
  const times = start !== null && end !== null ? formatTimes(start, end) : null;
  if (days && times) return `${days}, ${times}`;
  if (times) return `Daily, ${times}`;
  return days;
}

/** True when the deal has a day or time recurrence to evaluate. */
export function hasDealSchedule(deal: Pick<Deal, 'days_of_week' | 'start_time' | 'end_time'>): boolean {
  return dealDays(deal).length > 0 || (parseTime(deal.start_time) !== null && parseTime(deal.end_time) !== null);
}

/** Weekday key and minutes past midnight in Des Moines for an instant. */
export function desMoinesClock(now: Date): { day: string; minutes: number } {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: DEALS_TIME_ZONE,
    weekday: 'short',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(now);
  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? '';
  const day = get('weekday').slice(0, 3).toLowerCase();
  const hour = Number(get('hour')) % 24;
  const minute = Number(get('minute'));
  return { day, minutes: hour * 60 + minute };
}

/** Des Moines calendar date of an instant, as YYYY-MM-DD. */
function desMoinesDate(at: Date): string {
  // en-CA formats as YYYY-MM-DD.
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: DEALS_TIME_ZONE,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(at);
}

/** Whole Des Moines calendar days from `from` to `to` (0 = same date). */
function desMoinesDaysBetween(from: Date, to: Date): number {
  const a = Date.parse(`${desMoinesDate(from)}T00:00:00Z`);
  const b = Date.parse(`${desMoinesDate(to)}T00:00:00Z`);
  return Math.round((b - a) / DAY_MS);
}

function previousDay(day: string): string {
  const i = DAY_KEYS.indexOf(day as (typeof DAY_KEYS)[number]);
  return DAY_KEYS[(i + 6) % 7];
}

/**
 * In its date window and not an open-ended deal past its re-confirm date: the
 * test the restaurant page applies before it lists a deal (WEB-FEAT-104).
 */
export function isDealListable(
  deal: Pick<Deal, 'start_date' | 'end_date' | 'last_confirmed_at'>,
  now: Date = new Date(),
): boolean {
  return inDateRange(deal, now) && !isStaleOpenEndedDeal(deal, now);
}

function inDateRange(deal: Pick<Deal, 'start_date' | 'end_date'>, now: Date): boolean {
  const t = now.getTime();
  if (deal.start_date && new Date(deal.start_date).getTime() > t) return false;
  if (deal.end_date && new Date(deal.end_date).getTime() < t) return false;
  return true;
}

/**
 * Whether the deal is redeemable at `now`, Des Moines time. A window that
 * crosses midnight (21:00-02:00) belongs to the day it starts on. A deal with
 * no recurrence is live across its whole date range.
 */
export function isDealLiveAt(
  deal: Pick<Deal, 'days_of_week' | 'start_time' | 'end_time' | 'start_date' | 'end_date'>,
  now: Date = new Date(),
): boolean {
  if (!inDateRange(deal, now)) return false;
  const days = dealDays(deal);
  const onDay = (d: string) => days.length === 0 || days.includes(d);
  const { day, minutes } = desMoinesClock(now);
  const start = parseTime(deal.start_time);
  const end = parseTime(deal.end_time);
  if (start === null || end === null) return onDay(day);
  if (start < end) return onDay(day) && minutes >= start && minutes < end;
  // Overnight window.
  return (onDay(day) && minutes >= start) || (onDay(previousDay(day)) && minutes < end);
}

/**
 * Whether the deal runs at some point on today's Des Moines date, or is
 * running right now. The second half matters for an overnight window: a Fri
 * 9 PM-2 AM deal is live at 1 AM Saturday (isDealLiveAt says so), and it used
 * to be missing from Today at that minute because only Saturday's weekday was
 * checked.
 */
export function isDealOnToday(
  deal: Pick<Deal, 'days_of_week' | 'start_time' | 'end_time' | 'start_date' | 'end_date'>,
  now: Date = new Date(),
): boolean {
  if (!inDateRange(deal, now)) return false;
  const days = dealDays(deal);
  if (days.length === 0 || days.includes(desMoinesClock(now).day)) return true;
  return isDealLiveAt(deal, now);
}

/**
 * Where a deal with a daily time window stands at `now`, from the same clock
 * the Running now badge uses: running, starting later today, or done for
 * today. Null when the deal has no time window or doesn't run today.
 */
export type DealTodayStatus =
  | { kind: 'running' }
  | { kind: 'later'; text: string }
  | { kind: 'ended'; text: string };

export function dealTodayStatus(
  deal: Pick<Deal, 'days_of_week' | 'start_time' | 'end_time' | 'start_date' | 'end_date'>,
  now: Date = new Date(),
): DealTodayStatus | null {
  const start = parseTime(deal.start_time);
  const end = parseTime(deal.end_time);
  if (start === null || end === null) return null;
  if (!isDealOnToday(deal, now)) return null;
  if (isDealLiveAt(deal, now)) return { kind: 'running' };
  const days = dealDays(deal);
  const { day, minutes } = desMoinesClock(now);
  const runsToday = days.length === 0 || days.includes(day);
  if (!runsToday) return null;
  if (minutes < start) return { kind: 'later', text: `Starts ${clockLabel(start)}` };
  return { kind: 'ended', text: 'Ended for today' };
}

export type DealWhen = 'all' | 'now' | 'today';

export function normalizeDealWhen(value: string | null | undefined): DealWhen {
  return value === 'now' || value === 'today' ? value : 'all';
}

/**
 * Every value applies the date window, including 'all': the page re-runs this
 * each minute, and a deal that expires while the page is open should leave the
 * list then, not at the next refetch.
 */
export function filterDealsByWhen(deals: Deal[], when: DealWhen, now: Date = new Date()): Deal[] {
  const listable = deals.filter((d) => !isStaleOpenEndedDeal(d, now));
  if (when === 'now') return listable.filter((d) => isDealLiveAt(d, now));
  if (when === 'today') return listable.filter((d) => isDealOnToday(d, now));
  return listable.filter((d) => inDateRange(d, now));
}
