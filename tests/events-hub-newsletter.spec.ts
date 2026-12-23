import { test, expect, type Page } from '@playwright/test';
import { centralDay } from './support/fixtureClock';
import { installFixtureBackend } from './support/fixtureBackend';

/**
 * WEB-ADS-044: /events, /events/today and /events/this-weekend each carry one
 * newsletter signup, under the results and above the footer, and each sends
 * its own source. Before, the only form was the footer's, several phone
 * screens further down.
 *
 * One row that starts today and runs a week, so every hub has a result on
 * whatever day this runs. The handler answers every events request with it:
 * placement is under test, not the date bounds.
 */
const TITLE = 'Hub Newsletter Fixture Festival';

async function install(page: Page) {
  await installFixtureBackend(page);
  const start = `${centralDay(0)}T18:00:00+00:00`;
  const row = {
    id: '55000000-0000-0000-0000-000000000001',
    title: TITLE,
    category: 'Music',
    city: 'Des Moines',
    created_at: start,
    updated_at: start,
    date: start,
    end_date: `${centralDay(7)}T18:00:00+00:00`,
    enhanced_description: null,
    original_description: 'An event supplied by events-hub-newsletter.spec.ts.',
    event_start_local: null,
    event_start_utc: start,
    event_timezone: 'America/Chicago',
    image_url: null,
    is_enhanced: false,
    is_featured: false,
    is_sponsored: false,
    sponsored_until: null,
    latitude: 41.5908,
    longitude: -93.6208,
    location: 'Des Moines',
    venue: 'Fixture Hall',
    price: 'Free',
    source_url: null,
    writeup_generated_at: null,
  };
  await page.route('**/rest/v1/events**', (route) => {
    const headers = {
      'access-control-allow-origin': '*',
      'access-control-expose-headers': 'content-range',
      'content-range': '0-0/1',
    };
    return route.request().method() === 'HEAD'
      ? route.fulfill({ status: 200, headers, body: '' })
      : route.fulfill({ status: 200, contentType: 'application/json', headers, body: JSON.stringify([row]) });
  });
}

/** Record what the form posts, and answer as newsletter-subscribe does. */
async function captureSignups(page: Page): Promise<Array<Record<string, unknown>>> {
  const bodies: Array<Record<string, unknown>> = [];
  await page.route('**/functions/v1/newsletter-subscribe', (route) => {
    const headers = {
      'access-control-allow-origin': '*',
      'access-control-allow-headers': '*',
    };
    if (route.request().method() === 'OPTIONS') return route.fulfill({ status: 200, headers, body: 'ok' });
    bodies.push(route.request().postDataJSON() as Record<string, unknown>);
    return route.fulfill({ status: 200, contentType: 'application/json', headers, body: '{"message":"Almost there."}' });
  });
  return bodies;
}

const HUBS = [
  { path: '/events', source: 'events_hub' },
  { path: '/events/today', source: 'today_hub' },
  { path: '/events/this-weekend', source: 'weekend_hub' },
  // Redirects to /events/this-weekend, so it gets that page's signup.
  { path: '/weekend', source: 'weekend_hub' },
];

for (const viewport of [
  { width: 390, height: 844 },
  { width: 1280, height: 900 },
]) {
  test.describe(`at ${viewport.width}px`, () => {
    test.use({ viewport });

    for (const { path, source } of HUBS) {
      test(`${path} has one signup, between its results and the footer`, async ({ page }) => {
        await install(page);
        const bodies = await captureSignups(page);
        await page.goto(path, { waitUntil: 'domcontentloaded' });

        const result = page.locator('main').getByText(TITLE).last();
        await expect(result).toBeVisible({ timeout: 30_000 });
        const footer = page.locator('footer[aria-labelledby="site-footer-heading"]');
        await expect(footer.getByRole('link', { name: 'Privacy Policy' }).first()).toBeAttached();

        await expect(page.locator('input[type="email"]')).toHaveCount(1);
        const form = page.locator('main form', { has: page.locator('input[type="email"]') });
        await expect(form).toBeVisible();

        const top = async (l: typeof form) => (await l.boundingBox())!.y;
        expect(await top(form)).toBeGreaterThan(await top(result));
        expect(await top(form)).toBeLessThan(await top(footer));
        const overflow = await page.evaluate(
          () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
        );
        expect(overflow).toBeLessThanOrEqual(0);

        await form.locator('input').fill('reader@example.com');
        await form.getByRole('button', { name: 'Subscribe' }).click();
        await expect(page.locator('main').getByRole('heading', { name: 'Check your inbox' })).toBeVisible();
        expect(bodies.map((b) => b.source)).toEqual([source]);
      });
    }
  });
}

test('leaving a hub gives the footer its form back', async ({ page }) => {
  await install(page);
  await page.goto('/events', { waitUntil: 'domcontentloaded' });
  const footer = page.locator('footer[aria-labelledby="site-footer-heading"]');
  await expect(footer).toBeVisible({ timeout: 30_000 });
  await expect(footer.locator('#footer-newsletter-email')).toHaveCount(0);

  await footer.getByRole('link', { name: 'Contact Us' }).click();
  await expect(page).toHaveURL(/\/contact$/);
  await expect(footer.locator('#footer-newsletter-email')).toBeVisible();
});
