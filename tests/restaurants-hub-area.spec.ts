import { test, expect, type Page } from '@playwright/test';
import { installFixtureBackend } from './support/fixtureBackend';

/**
 * The hub's Area pill, the Nearest sort and the dishes above a search.
 *
 * The fixture backend does not filter, on purpose, so these read the REQUEST:
 * an area that never reaches the query would pass any check on the cards.
 */

const TOTAL = 478;
const DES_MOINES = { latitude: 41.5868, longitude: -93.625 };

async function prepareHub(page: Page) {
  const requests: string[] = [];
  page.on('request', (r) => {
    if (r.url().includes('/rest/v1/')) requests.push(decodeURIComponent(r.url()).replace(/\+/g, ' '));
  });
  await page.addInitScript(() => {
    window.localStorage.setItem(
      'cookie-consent',
      JSON.stringify({ version: '2026-04-13', timestamp: '2026-09-01T00:00:00Z', essential: true, preferences: false, analytics: false, advertising: false }),
    );
  });
  await installFixtureBackend(page, { restaurantTotal: TOTAL });
  return requests;
}

const listReads = (requests: string[]) => requests.filter((u) => /\/rest\/v1\/restaurants\?/.test(u) && u.includes('limit=30'));

test('picking an area sends it with the list, shows a chip and survives a reload', async ({ page }) => {
  const requests = await prepareHub(page);
  await page.goto('/restaurants');
  const bar = page.locator('[data-hub-controls]');
  await expect(bar.locator('[data-results-count]')).toContainText(`of ${TOTAL}`);

  await bar.getByRole('button', { name: 'Area', exact: true }).click();
  await page.getByRole('button', { name: 'Ankeny', exact: true }).click();
  await expect(page).toHaveURL(/[?&]area=ankeny/);
  await expect(bar.getByRole('button', { name: 'Remove Area: Ankeny' })).toBeVisible();
  await expect.poll(() => listReads(requests).some((u) => u.includes('or=(city.ilike.Ankeny,and(city.is.null'))).toBe(true);
  // The sponsored pool asks for the same town.
  expect(requests.some((u) => u.includes('is_sponsored') && u.includes('city.ilike.Ankeny'))).toBe(true);

  requests.length = 0;
  await page.reload();
  await expect.poll(() => listReads(requests).some((u) => u.includes('city.ilike.Ankeny'))).toBe(true);
  // The rotation function takes no area, so it is not asked.
  expect(requests.some((u) => u.includes('get_rotated_restaurants'))).toBe(false);

  await bar.getByRole('button', { name: 'Remove Area: Ankeny' }).click();
  await expect(page).not.toHaveURL(/area=/);
});

test.describe('at 375px', () => {
  test.use({ viewport: { width: 375, height: 812 }, hasTouch: true, isMobile: true });
  test('all five pills are on screen', async ({ page }) => {
    await prepareHub(page);
    await page.goto('/restaurants?area=west-des-moines&cuisine=Italian');
    const bar = page.locator('[data-hub-controls]');
    for (const name of ['Area', 'Cuisine', 'Price', 'Rating', 'Dietary']) {
      const box = (await bar.getByRole('button', { name: new RegExp(`^${name}`) }).boundingBox())!;
      expect(box.x, name).toBeGreaterThanOrEqual(0);
      expect(box.x + box.width, name).toBeLessThanOrEqual(375);
      expect(box.height, name).toBeGreaterThanOrEqual(44);
    }
    await expect(bar.locator('[data-filter-row-fade]')).toHaveCount(0);
  });
});

for (const width of [390, 1280]) {
  test(`the accessibility button is out of the way while the Area list is open, at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 844 });
    await prepareHub(page);
    await page.goto('/restaurants');
    const widget = page.getByRole('button', { name: 'Open accessibility settings' });
    await expect(widget).toBeVisible({ timeout: 30_000 });
    await page.locator('[data-hub-controls]').getByRole('button', { name: 'Area', exact: true }).click();
    const option = page.getByRole('button', { name: 'Valley Junction', exact: true });
    await expect(option).toBeVisible();
    await expect(widget).toBeHidden();
    // It comes back, so it is never lost.
    await page.keyboard.press('Escape');
    await expect(option).toBeHidden();
    await expect(widget).toBeVisible();
  });
}

test.describe('Nearest', () => {
  const pickNearest = async (page: Page) => {
    await page.getByRole('combobox', { name: 'Sort restaurants' }).click();
    await page.getByRole('option', { name: 'Nearest' }).click();
  };
  /** The radius function, answering like PostgREST: a window of 200. */
  const answerNearest = async (page: Page) => {
    const bodies: unknown[] = [];
    await page.route('**/rest/v1/rpc/restaurants_within_radius_v2*', (route) => {
      bodies.push(route.request().postDataJSON());
      return route.fulfill({
        status: 206,
        contentType: 'application/json',
        headers: {
          'access-control-allow-origin': '*',
          'access-control-expose-headers': 'content-range',
          'content-range': '0-0/200',
        },
        body: JSON.stringify([{ id: 'near-1', slug: 'near-one', name: 'Near One', city: 'Des Moines', status: 'open' }]),
      });
    });
    return bodies;
  };

  test('with permission: 200 nearest, no coordinates in the URL and no miles on the page', async ({ page, context }) => {
    await context.grantPermissions(['geolocation']);
    await context.setGeolocation(DES_MOINES);
    await prepareHub(page);
    const bodies = await answerNearest(page);
    await page.goto('/restaurants');
    await pickNearest(page);
    await expect(page.locator('[data-results-count]')).toContainText('of the 200 nearest restaurants');
    await expect(page.locator('main, #root').getByRole('link', { name: 'Near One' }).first()).toBeVisible();
    expect(bodies[0]).toEqual({ center_lat: DES_MOINES.latitude, center_lng: DES_MOINES.longitude, radius_miles: 50, limit_count: 200 });
    expect(new URL(page.url()).search).toBe('?sort=nearest');
    await expect(page.locator('#all-restaurants-heading').locator('..')).not.toContainText(/\d\s?mi\b/);
  });

  test('refused: says so and keeps the sort', async ({ page }) => {
    await page.addInitScript(() => {
      navigator.geolocation.getCurrentPosition = (_ok, fail) => fail?.({ code: 1, message: 'denied' } as GeolocationPositionError);
    });
    await prepareHub(page);
    await page.goto('/restaurants?sort=rating');
    await pickNearest(page);
    await expect(page.locator('[data-nearest-status]')).toHaveText("We couldn't get your location, so the list keeps its usual order.");
    await expect(page.getByRole('combobox', { name: 'Sort restaurants' })).toContainText('Highest Rated');
    await expect(page).toHaveURL(/\?sort=rating$/);
  });

  test('a shared link asks for nothing and shows Recommended', async ({ page }) => {
    await page.addInitScript(() => {
      (window as unknown as { __asked: number }).__asked = 0;
      navigator.geolocation.getCurrentPosition = () => {
        (window as unknown as { __asked: number }).__asked += 1;
      };
    });
    const requests = await prepareHub(page);
    await page.goto('/restaurants?sort=nearest');
    await expect(page.locator('[data-results-count]')).toContainText(`of ${TOTAL} restaurants`);
    await expect(page.getByRole('combobox', { name: 'Sort restaurants' })).toContainText('Recommended');
    expect(await page.evaluate(() => (window as unknown as { __asked: number }).__asked)).toBe(0);
    expect(requests.some((u) => u.includes('within_radius'))).toBe(false);
  });
});

test.describe('dishes above a search', () => {
  // Wednesday 2026-09-02, 7 PM Central.
  const NOW = new Date('2026-09-03T00:00:00Z');
  const HOURS = (close: number) => ({
    periods: [0, 1, 2, 3, 4, 5, 6].map((day) => ({ open: { day, hour: 7 }, close: { day, hour: close } })),
  });
  const dish = (i: number, name: string, close: number, city = 'Ankeny') => ({
    restaurant_id: `d${i}`,
    restaurant_data: { id: `d${i}`, slug: `place-${i}`, name, city, status: 'open', hours_json: HOURS(close) },
    item_name: 'Pho tai',
    section_name: 'Soups',
    price: '13',
    captured_at: '2026-08-11T17:00:00Z',
    match_count: 1,
  });
  const answer = (page: Page, status: number, body: unknown) =>
    page.route('**/rest/v1/rpc/search_dishes', (route) =>
      route.fulfill({
        status,
        contentType: 'application/json',
        headers: { 'access-control-allow-origin': '*' },
        body: JSON.stringify(body),
      }),
    );

  test('five at most, open first, in the picked area, linked to the menu', async ({ page }) => {
    await page.clock.setFixedTime(NOW);
    await prepareHub(page);
    await answer(page, 200, [
      dish(1, 'Shut Early', 14),
      dish(2, 'Open Late', 22),
      dish(3, 'Clive Pho', 22, 'Clive'),
      ...[4, 5, 6, 7].map((i) => dish(i, `Also Shut ${i}`, 14)),
    ]);
    await page.goto('/restaurants?q=pho&area=ankeny');
    const group = page.locator('[data-hub-dishes]');
    await expect(group.getByRole('heading', { name: "On menus we've captured" })).toBeVisible();
    const items = group.getByRole('listitem');
    await expect(items).toHaveCount(5);
    await expect(items.nth(0)).toContainText('Pho tai $13 at Open Late');
    await expect(items.nth(0)).toContainText('Open until 10 PM \u00b7 menu from Aug 11, 2026');
    await expect(items.nth(1)).toContainText('Shut Early');
    await expect(group).not.toContainText('Clive Pho');
    await expect(items.nth(0).getByRole('link')).toHaveAttribute('href', '/restaurants/place-2#menu');
  });

  for (const [label, status, body] of [
    ['no menu has it', 200, []],
    ['the request fails', 500, { code: '57014', message: 'timeout' }],
    ['the function is not there yet', 404, { code: 'PGRST202', message: 'no function' }],
  ] as const) {
    test(`nothing at all when ${label}`, async ({ page }) => {
      await prepareHub(page);
      await answer(page, status, body);
      const asked = page.waitForResponse('**/rest/v1/rpc/search_dishes');
      await page.goto('/restaurants?q=pho');
      await asked;
      await expect(page.locator('[data-results-count]')).toContainText('Showing');
      await expect(page.locator('[data-hub-dishes]')).toHaveCount(0);
      await expect(page.getByText("On menus we've captured")).toHaveCount(0);
    });
  }
});
