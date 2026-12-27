import { test, expect, type Page, type Route } from '@playwright/test';
import { installFixtureBackend } from './support/fixtureBackend';

/**
 * Openings, "new" and the restaurant card (docs/page-plans/eat-drink-pass2.md,
 * WP2 items 5-8).
 *
 * - /restaurants/new lists openings under month headers and leaves a stale
 *   announcement (opening_soon, dated 2025-06-15) off entirely (SEO-039),
 *   counting it in the "set aside" sentence instead.
 * - Each opening carries a Source link from source_url; a javascript: URL is
 *   not rendered as one.
 * - "N added since your last visit" reads a timestamp the page stored on the
 *   previous visit.
 * - The hub's openings watch lists the place that opened last week first and
 *   leaves the stale announcement out.
 * - A card whose row was created yesterday but opened in 2019 shows no "new"
 *   line, and no card says "Popular" or "Featured".
 * - Under the build-time prerender flag the hub cards carry no "Open until".
 * - The openings and closings ledger adds closings, places Google showed open
 *   and announcements with only a season; the area and "show" filters narrow
 *   it, Follow gives a calendar and an RSS address, and a failed or missing
 *   ledger never reads as "nothing closed".
 *
 * RUNS AGAINST FIXTURES. Dates are computed from today's Central date, so the
 * rows stay "last week" and "next month" whenever this runs.
 */

const DAY_MS = 86_400_000;

function centralDate(offsetDays = 0): string {
  // en-CA formats as YYYY-MM-DD.
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Chicago' }).format(
    new Date(Date.now() + offsetDays * DAY_MS),
  );
}

const YESTERDAY_ISO = new Date(Date.now() - DAY_MS).toISOString();
const LONG_AGO_ISO = '2024-01-01T00:00:00Z';

function row(i: number, name: string, fields: Record<string, unknown>) {
  return {
    id: `60000000-0000-0000-0000-${String(i).padStart(12, '0')}`,
    name,
    slug: name.toLowerCase().replace(/[^a-z0-9]+/g, '-'),
    description: 'A row supplied by tests/restaurants-new.spec.ts.',
    cuisine: 'American',
    price_range: '$$',
    city: 'Des Moines',
    image_url: null,
    rating: 4.5,
    is_featured: true,
    latitude: 41.58,
    longitude: -93.62,
    created_at: LONG_AGO_ISO,
    updated_at: LONG_AGO_ISO,
    data_quality_score: 80,
    enhanced: false,
    google_place_id: null,
    is_merged: false,
    is_sponsored: false,
    sponsored_until: null,
    location: 'East Village',
    merged_at: null,
    merged_into: null,
    opening: null,
    opening_date: null,
    opening_timeframe: null,
    phone: null,
    popularity_score: 95,
    source_url: null,
    status: 'open',
    website: null,
    writeup_generated_at: null,
    ...fields,
  };
}

const FRESH = row(1, 'Fresh Noodle Bar', {
  status: 'newly_opened',
  opening_date: centralDate(-7),
  created_at: YESTERDAY_ISO,
  source_url: 'https://www.example.com/fresh-noodle',
});
const STALE = row(2, 'Stale Promise Cafe', {
  status: 'opening_soon',
  opening_date: '2025-06-15',
  source_url: 'javascript:alert(1)',
});
const NEXT = row(3, 'Next Month Tacos', {
  status: 'opening_soon',
  opening_date: centralDate(30),
  source_url: 'https://news.example.org/tacos',
});
/** Imported yesterday, open since 2019, open around the clock. */
const OLD_FAVORITE = row(4, 'Old Favorite Diner', {
  status: 'open',
  opening_date: '2019-05-01',
  created_at: YESTERDAY_ISO,
  opening: 'Daily 12am-11:59pm',
});

function json(route: Route, rows: unknown[]) {
  return route.fulfill({
    status: 200,
    contentType: 'application/json',
    headers: {
      'access-control-allow-origin': '*',
      'access-control-expose-headers': 'content-range',
      'content-range': rows.length > 0 ? `0-${rows.length - 1}/${rows.length}` : '*/0',
    },
    body: JSON.stringify(rows),
  });
}

/** The cookie banner sits over the bottom of the page; a stored decision keeps it closed. */
async function seedConsent(page: Page) {
  await page.addInitScript(() => {
    try {
      window.localStorage.setItem(
        'cookie-consent',
        JSON.stringify({
          version: '2026-04-13',
          timestamp: new Date().toISOString(),
          essential: true,
          preferences: false,
          analytics: false,
          advertising: false,
        }),
      );
    } catch {
      // Storage blocked: the banner shows and the spec fails loudly.
    }
  });
}

async function openNewPage(page: Page, lastVisit?: string) {
  await seedConsent(page);
  if (lastVisit) {
    await page.addInitScript((value) => {
      try {
        window.localStorage.setItem('restaurantsNewLastVisit', value);
      } catch {
        // Storage blocked: the since-last-visit assertion fails loudly.
      }
    }, lastVisit);
  }
  await installFixtureBackend(page);
  // Registered after the fixture backend, so it wins for the restaurants table.
  await page.route('**/rest/v1/restaurants?*', (route) => json(route, [FRESH, STALE, NEXT, OLD_FAVORITE]));
  await page.goto('/restaurants/new');
  await expect(page.getByRole('heading', { name: /^Opened in [A-Z][a-z]+ \d{4}/ }).first()).toBeVisible({ timeout: 30_000 });
}

async function openHub(page: Page, { prerender = false } = {}) {
  await seedConsent(page);
  if (prerender) {
    await page.addInitScript(() => {
      (window as { __DMI_PRERENDER__?: boolean }).__DMI_PRERENDER__ = true;
    });
  }
  await installFixtureBackend(page);
  await page.route('**/rest/v1/rpc/get_rotated_restaurants', (route) =>
    json(route, [OLD_FAVORITE].map((r) => ({ restaurant_data: r, total_count: 1 }))),
  );
  await page.route('**/rest/v1/restaurants?*', (route) => {
    const url = decodeURIComponent(route.request().url());
    // Only the openings watch names opening_soon. The fixture does not filter,
    // so the stale row reaches the browser and the client has to drop it.
    return url.includes('opening_soon') ? json(route, [STALE, FRESH]) : route.fallback();
  });
  await page.goto('/restaurants');
  const card = page.locator('article', { has: page.getByRole('link', { name: 'Old Favorite Diner', exact: true }) }).first();
  await expect(card).toBeVisible({ timeout: 30_000 });
  return card;
}

test.describe('/restaurants/new', () => {
  test('lists openings by month and leaves a stale announcement off', async ({ page }) => {
    await openNewPage(page);

    // The first sentence is computed from the rows: one opening, one date.
    await expect(page.getByText(/^1 restaurant opened in the Des Moines area on [A-Z][a-z]+ \d{1,2}, \d{4}, going by/)).toBeVisible();

    const upcoming = page.locator('section[aria-labelledby="upcoming-heading"]');
    await expect(upcoming.getByRole('link', { name: 'Next Month Tacos', exact: true })).toBeVisible();
    await expect(page.getByText('Stale Promise Cafe')).toHaveCount(0);
    await expect(page.getByText(/1 more place is marked new or announced without a confirmed, sourced date/)).toBeVisible();

    const month = page.locator('section[aria-labelledby^="opened-"]').first();
    await expect(month.locator('article', { hasText: 'Fresh Noodle Bar' })).toContainText(/Opened [A-Z][a-z]{2} \d{1,2}/);
    // Opened in 2019: not in the past year, whatever created_at says.
    await expect(page.getByText('Old Favorite Diner')).toHaveCount(0);
  });

  test('each opening links its source, and only over http(s)', async ({ page }) => {
    await openNewPage(page);

    const fresh = page.locator('article', { hasText: 'Fresh Noodle Bar' });
    const source = fresh.getByRole('link', { name: /^Source: example\.com$/ });
    await expect(source).toHaveAttribute('href', 'https://www.example.com/fresh-noodle');
    await expect(source).toHaveAttribute('target', '_blank');

    await expect(page.locator('article', { hasText: 'Next Month Tacos' }).getByRole('link', { name: /^Source:/ })).toHaveAttribute(
      'href',
      'https://news.example.org/tacos',
    );
    await expect(page.locator('a[href^="javascript:"]')).toHaveCount(0);
  });

  test('says how many places were added since the last visit, and stores this one', async ({ page }) => {
    const threeDaysAgo = new Date(Date.now() - 3 * DAY_MS).toISOString();
    await openNewPage(page, threeDaysAgo);

    // FRESH was created yesterday; the rest long ago.
    await expect(page.getByText(/^1 place added since your last visit on [A-Z][a-z]{2} \d{1,2}\.$/)).toBeVisible();

    const stored = await page.evaluate(() => window.localStorage.getItem('restaurantsNewLastVisit'));
    expect(stored).not.toBe(threeDaysAgo);
    expect(Date.parse(stored ?? '')).toBeGreaterThan(Date.now() - 60_000);
  });

  test('says nothing about a last visit on the first one', async ({ page }) => {
    await openNewPage(page);
    await expect(page.getByText(/since your last visit/)).toHaveCount(0);
  });

  test('the Save button is a 44px target', async ({ page }) => {
    await openNewPage(page);
    const save = page.locator('article', { hasText: 'Fresh Noodle Bar' }).getByRole('button', { name: /^Save / });
    const box = await save.boundingBox();
    expect(box?.width ?? 0).toBeGreaterThanOrEqual(44);
    expect(box?.height ?? 0).toBeGreaterThanOrEqual(44);
  });
});

/** A restaurant_ledger() row (20261228012010). */
function ledgerRow(i: number, name: string, fields: Record<string, unknown>) {
  const id = `70000000-0000-0000-0000-${String(i).padStart(12, '0')}`;
  return {
    entry_id: id,
    kind: 'closed',
    restaurant_id: id,
    slug: name.toLowerCase().replace(/[^a-z0-9]+/g, '-'),
    name,
    cuisine: 'Pizza',
    city: 'Des Moines',
    location: null,
    latitude: null,
    longitude: null,
    event_date: centralDate(-20),
    expected_timeframe: null,
    date_basis: 'marked_closed',
    listed_at: LONG_AGO_ISO,
    source_url: null,
    ...fields,
  };
}
const NEXT_YEAR = Number(centralDate().slice(0, 4)) + 1;
const LEDGER = [
  ledgerRow(1, 'Gone Slice', { date_basis: 'google_closed', source_url: 'https://www.google.com/maps/place/?q=place_id:P1' }),
  ledgerRow(2, 'Ankeny Grill', { city: 'Ankeny' }),
  ledgerRow(3, 'Quiet Opening', { kind: 'opened', date_basis: 'google_open', source_url: 'https://www.google.com/maps/place/?q=place_id:P3' }),
  ledgerRow(4, 'Someday Sushi', {
    kind: 'announced',
    date_basis: 'timeframe',
    restaurant_id: null,
    slug: null,
    city: null,
    location: '1 Main St, Ankeny, IA',
    event_date: null,
    expected_timeframe: `Summer ${NEXT_YEAR}`,
    source_url: 'https://news.example.org/sushi',
  }),
  // Already on a card: listed once, on the card.
  ledgerRow(5, 'Fresh Noodle Bar', { restaurant_id: FRESH.id, kind: 'opened', date_basis: 'opening_date' }),
];

test.describe('/restaurants/new openings and closings ledger', () => {
  const answer = (page: Page, status: number, body: unknown) =>
    page.route('**/rest/v1/rpc/restaurant_ledger', (route) =>
      route.fulfill({
        status,
        contentType: 'application/json',
        headers: { 'access-control-allow-origin': '*' },
        body: JSON.stringify(body),
      }),
    );
  const open = async (page: Page, query: string, status: number, body: unknown) => {
    await seedConsent(page);
    await installFixtureBackend(page);
    await page.route('**/rest/v1/restaurants?*', (route) => json(route, [FRESH, STALE, NEXT, OLD_FAVORITE]));
    await answer(page, status, body);
    await page.goto(`/restaurants/new${query}`);
    await expect(page.getByRole('combobox', { name: 'Area' })).toBeVisible({ timeout: 30_000 });
  };
  const closed = (page: Page) => page.locator('section[aria-labelledby="closed-heading"]');

  test('closings carry a date and a source, and each place is listed once', async ({ page }) => {
    await open(page, '', 200, LEDGER);
    const gone = closed(page).getByRole('listitem').filter({ hasText: 'Gone Slice' });
    await expect(gone).toContainText(/Marked closed [A-Z][a-z]{2} \d{1,2}/);
    await expect(gone.getByRole('link', { name: 'Gone Slice', exact: true })).toHaveAttribute('href', '/restaurants/gone-slice');
    await expect(gone.getByRole('link', { name: /^Source: Google Maps/ })).toHaveAttribute('href', /place_id:P1$/);
    await expect(closed(page)).toContainText('the day a closure was recorded');

    await expect(page.locator('section[aria-labelledby="also-opened-heading"]')).toContainText(/Quiet Opening.*Open by [A-Z][a-z]{2} \d{1,2}/s);
    const soon = page.locator('section[aria-labelledby="upcoming-heading"]');
    await expect(soon.getByRole('heading', { name: 'Opening soon (2)' })).toBeVisible();
    await expect(soon).toContainText(`Opening Summer ${NEXT_YEAR}`);
    // No page here, so its name is not a link.
    await expect(soon.getByRole('link', { name: 'Someday Sushi', exact: true })).toHaveCount(0);
    await expect(page.getByRole('link', { name: 'Fresh Noodle Bar', exact: true })).toHaveCount(1);
  });

  test('area and show narrow every section and live in the URL', async ({ page }) => {
    await open(page, '', 200, LEDGER);
    await page.getByRole('combobox', { name: 'Area' }).selectOption('ankeny');
    await expect(page).toHaveURL(/[?&]area=ankeny/);
    await expect(closed(page).getByRole('listitem')).toHaveText([/Ankeny Grill/]);
    await expect(page.getByText('Fresh Noodle Bar')).toHaveCount(0);
    await expect(page.getByText('Someday Sushi', { exact: true })).toBeVisible();
    await expect(page.getByText('No openings recorded in Ankeny in the past 12 months.')).toBeVisible();

    await page.getByRole('group', { name: 'Show' }).getByRole('button', { name: 'Closed' }).click();
    await expect(page).toHaveURL(/show=closed/);
    await expect(page.getByRole('button', { name: 'Closed' })).toHaveAttribute('aria-pressed', 'true');
    await expect(page.getByText('Someday Sushi')).toHaveCount(0);

    await page.getByRole('combobox', { name: 'Area' }).selectOption('waukee');
    await expect(closed(page)).toContainText('No closings recorded in Waukee in the past 12 months.');
  });

  test('Follow gives the calendar and RSS address for the picked area', async ({ page }) => {
    await open(page, '?area=ankeny', 200, LEDGER);
    await page.getByRole('button', { name: 'Follow', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: 'Follow openings and closings' });
    await expect(dialog.getByRole('combobox', { name: 'Area' })).toHaveValue('ankeny');
    const rss = dialog.getByRole('link', { name: 'Open the RSS feed' });
    await expect(rss).toHaveAttribute('href', 'https://desmoinesinsider.com/feeds/restaurants-ankeny.xml');
    await expect(dialog.locator('input')).toHaveValue('https://desmoinesinsider.com/feeds/restaurants-ankeny.ics');
    await dialog.getByRole('combobox', { name: 'Area' }).selectOption('');
    await expect(rss).toHaveAttribute('href', 'https://desmoinesinsider.com/feeds/restaurants.xml');
  });

  test('a failed ledger says so and recovers on retry; the openings stay', async ({ page }) => {
    await open(page, '', 500, { code: '57014', message: 'timeout' });
    await expect(closed(page).getByRole('alert')).toContainText("Couldn't load closings.", { timeout: 15_000 });
    await expect(closed(page)).not.toContainText('No closings');
    await expect(page.locator('article', { hasText: 'Fresh Noodle Bar' })).toBeVisible();
    await answer(page, 200, LEDGER);
    await closed(page).getByRole('button', { name: 'Try again' }).click();
    await expect(closed(page)).toContainText('Gone Slice');
  });

  test('before the function exists the page keeps its openings and offers no closings', async ({ page }) => {
    const asked = page.waitForResponse('**/rest/v1/rpc/restaurant_ledger');
    await open(page, '?show=closed', 404, { code: 'PGRST202', message: 'no function' });
    await asked;
    await expect(closed(page)).toHaveCount(0);
    await expect(page.locator('article', { hasText: 'Fresh Noodle Bar' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Follow', exact: true })).toHaveCount(0);
  });

  test('at 390px nothing overflows and the controls are 44px', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await open(page, '', 200, LEDGER);
    await expect(closed(page).getByRole('listitem').first()).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
    const targets = page.getByRole('form', { name: 'Filter openings and closings' }).locator('button, select').or(closed(page).getByRole('link'));
    for (const target of await targets.all()) {
      expect((await target.boundingBox())?.height ?? 0, (await target.textContent()) ?? '').toBeGreaterThanOrEqual(44);
    }
  });
});

test.describe('/restaurants hub card and openings watch', () => {
  test('the watch lists the new opening first and leaves the stale one out', async ({ page }) => {
    await openHub(page);
    const watch = page.locator('section[aria-labelledby="openings-watch-heading"]');
    await expect(watch.getByRole('listitem').first()).toContainText('Fresh Noodle Bar', { timeout: 30_000 });
    await expect(watch.getByText('Stale Promise Cafe')).toHaveCount(0);
  });

  test('a row imported yesterday that opened in 2019 is not new, popular or featured', async ({ page }) => {
    const card = await openHub(page);
    await expect(card).not.toContainText(/New This Week|Opened|Popular|Featured/);
    // Control for the prerender test below: live, the hours line is there.
    await expect(card).toContainText(/Open until|Closes at/);
    await expect(card).toContainText('Google');
  });

  test('the prerendered card carries no live open status', async ({ page }) => {
    const card = await openHub(page, { prerender: true });
    await expect(card).not.toContainText(/Open until|Closes at|Closed, opens/);
  });
});
