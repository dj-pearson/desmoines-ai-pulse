import { test, expect, type Request } from '@playwright/test';
import {
  FIXTURE_SHARED_TRIP_CODE,
  fixtureSharedTrip,
  installFixtureBackend,
} from './support/fixtureBackend';

/**
 * WEB-SHARE-011: the shared-plan journey, on a production build.
 *
 * /trips/shared/:code is how a plan reaches someone who has never visited
 * (WEB-SHARE-002), and "Copy this plan" is the reason that friend makes an
 * account (WEB-SHARE-004). Both are runtime behaviour - an RPC that answers a
 * bare jsonb object, a lazy route, a button that reads the auth state - so
 * only a built page can say the loop still works.
 *
 * fixtureBackend answers rpc/get_shared_trip for FIXTURE_SHARED_TRIP_CODE with
 * the RPC's object shape, and NULL for any other code, as the RPC does.
 */

const TRIP = fixtureSharedTrip();

function isSharedTripRpc(req: Request): boolean {
  return req.method() === 'POST' && /\/rest\/v1\/rpc\/get_shared_trip\b/.test(req.url());
}

test.describe('/trips/shared/:code', () => {
  test('a shared plan renders its stops, each linked to its page', async ({ page }) => {
    await installFixtureBackend(page);
    const rpc = page.waitForRequest(isSharedTripRpc);
    await page.goto(`/trips/shared/${FIXTURE_SHARED_TRIP_CODE}`);

    // The page asked the RPC for this code, not something else.
    expect((await rpc).postDataJSON()).toEqual({ p_share_code: FIXTURE_SHARED_TRIP_CODE });

    await expect(page.locator('[data-shared-trip="found"]')).toBeVisible({ timeout: 30_000 });
    await expect(page.getByRole('heading', { level: 1, name: TRIP.title })).toBeVisible();

    // Every stop, in plan order.
    const stops = page.getByRole('list', { name: 'Stops' }).getByRole('listitem');
    await expect(stops).toHaveCount(TRIP.items.length);
    for (const [i, item] of TRIP.items.entries()) {
      await expect(stops.nth(i)).toContainText(item.name);
    }

    // Linkable stops link to their detail pages; the custom stop does not.
    const [attraction, restaurant, custom, event] = TRIP.items;
    await expect(stops.nth(0).getByRole('link', { name: attraction.name })).toHaveAttribute(
      'href',
      `/attractions/${attraction.attraction_slug}`,
    );
    await expect(stops.nth(1).getByRole('link', { name: restaurant.name })).toHaveAttribute(
      'href',
      `/restaurants/${restaurant.restaurant_slug}`,
    );
    await expect(stops.nth(2).getByText(custom.name)).toBeVisible();
    await expect(stops.nth(2).getByRole('link')).toHaveCount(0);
    await expect(stops.nth(3).getByRole('link', { name: event.name })).toHaveAttribute('href', /^\/events\/.+/);

    // Shared plans are personal: noindex in the found state too.
    await expect(page.locator('meta[name="robots"]')).toHaveAttribute('content', /noindex/);
  });

  test("'Copy this plan' sends a signed-out visitor to sign up, returning to the plan", async ({ page }) => {
    await installFixtureBackend(page);
    await page.goto(`/trips/shared/${FIXTURE_SHARED_TRIP_CODE}?ref=FRIEND42`);

    const copy = page.getByRole('button', { name: 'Copy this plan' });
    await expect(copy).toBeEnabled({ timeout: 30_000 });

    // Counter-assertion: no copy is attempted for a signed-out visitor.
    const copyCalls: string[] = [];
    page.on('request', (req) => {
      if (/\/rest\/v1\/rpc\/copy_shared_trip\b/.test(req.url())) copyCalls.push(req.url());
    });

    await copy.click();
    await page.waitForURL(/\/auth\?/, { timeout: 30_000 });

    const url = new URL(page.url());
    expect(url.pathname).toBe('/auth');
    expect(url.searchParams.get('mode')).toBe('signup');
    const back = new URL(url.searchParams.get('redirect') ?? '', 'http://x');
    expect(back.pathname).toBe(`/trips/shared/${FIXTURE_SHARED_TRIP_CODE}`);
    expect(back.searchParams.get('copy')).toBe('1');
    // The sharer's referral code survives the trip through /auth.
    expect(back.searchParams.get('ref')).toBe('FRIEND42');
    expect(copyCalls).toEqual([]);
  });

  test('an unknown code renders the not-found state', async ({ page }) => {
    await installFixtureBackend(page);
    const rpc = page.waitForResponse((res) => isSharedTripRpc(res.request()));
    await page.goto('/trips/shared/noSuchShareCode');

    // The RPC answered (NULL), so this is "no such plan", not an outage.
    expect((await rpc).status()).toBe(200);

    const notFound = page.locator('[data-shared-trip="not-found"]');
    await expect(notFound).toBeVisible({ timeout: 30_000 });
    await expect(page.getByRole('heading', { level: 1, name: "This plan isn't available" })).toBeVisible();
    await expect(notFound.getByRole('link', { name: 'Plan your own day' })).toHaveAttribute('href', '/trip-planner');
    await expect(page.locator('[data-shared-trip="found"]')).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Copy this plan' })).toHaveCount(0);
  });
});
