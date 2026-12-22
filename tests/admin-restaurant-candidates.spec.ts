/**
 * /admin/restaurant-candidates: the review queue the weekly Places search
 * fills (WEB-BE-088). Route-mocked on fixtureBackend with a seeded admin
 * session, like admin-restaurant-hide. Pins that approve publishes through the
 * RPC and enriches only that listing, that a failed enrichment is shown, and
 * that a rejection can be taken back. The RPCs run against Postgres in
 * supabase/functions/_tests/restaurant-discovery.test.ts.
 */
import { test, expect, type Page, type Route } from '@playwright/test';
import { installFixtureBackend } from './support/fixtureBackend';

const ADMIN_ID = '00000000-0000-4000-8000-0000000000ad';
const candidate = (n: number) => ({
  id: `00000000-0000-4000-8000-00000000000${n}`,
  google_place_id: `place-${n}`,
  name: `Cafe ${n}`,
  formatted_address: `${n} Main St, Ankeny, IA 50023, USA`,
  primary_type: 'cafe',
  same_name_restaurant_ids: [],
  created_at: '2026-01-01T00:00:00Z',
  reviewed_at: null,
  status: 'pending',
});

function authStorageKey(): string {
  const url = process.env.VITE_SUPABASE_URL || 'https://placeholder.supabase.co';
  try {
    return `sb-${new URL(url).hostname.split('.')[0]}-auth-token`;
  } catch {
    return 'sb-placeholder-auth-token';
  }
}

const json = (route: Route, body: unknown, headers: Record<string, string> = {}) =>
  route.fulfill({
    contentType: 'application/json',
    headers: { 'access-control-allow-origin': '*', 'access-control-expose-headers': 'content-range', ...headers },
    body: JSON.stringify(body),
  });

async function openQueue(page: Page) {
  const user = { id: ADMIN_ID, aud: 'authenticated', role: 'authenticated', email: 'admin@example.com', app_metadata: {}, user_metadata: {} };
  await page.addInitScript(
    ({ user, storageKey }) => {
      localStorage.setItem(
        storageKey,
        JSON.stringify({
          access_token: 'test-access-token',
          refresh_token: 'test-refresh-token',
          token_type: 'bearer',
          expires_in: 3600,
          expires_at: Math.floor(Date.now() / 1000) + 3600,
          user,
        }),
      );
      localStorage.setItem(
        'cookie-consent',
        JSON.stringify({ version: '2026-04-13', timestamp: new Date().toISOString(), essential: true, preferences: true, analytics: true, advertising: true }),
      );
    },
    { user, storageKey: authStorageKey() },
  );
  const state = { rows: [candidate(1), candidate(2)], calls: [] as unknown[] };
  await installFixtureBackend(page);
  await page.route('**/auth/v1/**', (route) => json(route, route.request().url().includes('/user') ? user : {}));
  await page.route('**/rest/v1/user_roles*', (route) => json(route, [{ role: 'admin' }]));
  await page.route('**/rest/v1/restaurants*', (route) => json(route, []));
  await page.route('**/rest/v1/restaurant_candidates*', (route) => {
    const status = new URL(route.request().url()).searchParams.get('status')?.slice(3);
    const rows = state.rows.filter((r) => r.status === status);
    return json(route, rows, { 'content-range': `0-${rows.length}/${rows.length}` });
  });
  const decide = (rpc: string, status: string, answer: unknown) =>
    page.route(`**/rest/v1/rpc/${rpc}`, (route) => {
      const body = route.request().postDataJSON() as { p_candidate_id: string };
      state.calls.push([rpc, body]);
      state.rows = state.rows.map((r) => (r.id === body.p_candidate_id ? { ...r, status } : r));
      return json(route, answer);
    });
  await decide('approve_restaurant_candidate', 'approved', { outcome: 'added', restaurant_id: 'r-1' });
  await decide('reject_restaurant_candidate', 'rejected', { rejected: true });
  await decide('undo_restaurant_candidate_rejection', 'pending', { still_blocked: false });
  await page.route('**/functions/v1/bulk-update-restaurants', (route) => {
    if (route.request().method() === 'OPTIONS') return route.fallback();
    state.calls.push(['enrich', route.request().postDataJSON()]);
    return json(route, { success: true, updated: 0, errors: 1, errorDetails: [{ id: 'r-1', name: 'Cafe 1', error: 'Places 429' }] });
  });
  await page.goto('/admin/restaurant-candidates');
  await expect(page.getByText('Showing 2 of 2 waiting')).toBeVisible({ timeout: 20_000 });
  return state;
}

test.describe('admin: restaurant candidates (WEB-BE-088)', () => {
  test('approving takes the place off the queue and says its Google details failed', async ({ page }) => {
    const state = await openQueue(page);
    await page.getByRole('button', { name: 'Approve Cafe 1' }).click();
    await expect(page.getByRole('listitem', { name: 'Cafe 1' })).toHaveCount(0);
    await expect(page.getByText(/1 approved listing has no Google details yet: Places 429/)).toBeVisible();
    await expect(page.getByRole('listitem', { name: 'Cafe 2' })).toBeVisible();
    expect(state.calls).toEqual([
      ['approve_restaurant_candidate', { p_candidate_id: candidate(1).id }],
      ['enrich', { restaurantIds: ['r-1'], batchSize: 1 }],
    ]);
  });

  test('a rejection leaves the queue and Undo brings it back', async ({ page }) => {
    const state = await openQueue(page);
    await page.getByRole('button', { name: 'Reject Cafe 2' }).click();
    await page.getByLabel('Reason').selectOption('out_of_scope');
    await page.getByRole('button', { name: 'Reject and block' }).click();
    await expect(page.getByText('Showing 1 of 1 waiting')).toBeVisible();

    await page.getByRole('button', { name: 'Show rejected places' }).click();
    await page.getByRole('button', { name: 'Undo rejecting Cafe 2' }).click();
    await expect(page.getByRole('button', { name: 'Approve Cafe 2' })).toBeVisible();
    await expect(page.getByText('Nothing has been rejected.')).toBeVisible();
    expect(state.calls).toEqual([
      ['reject_restaurant_candidate', { p_candidate_id: candidate(2).id, p_reason_category: 'out_of_scope', p_note: null }],
      ['undo_restaurant_candidate_rejection', { p_candidate_id: candidate(2).id }],
    ]);
  });
});
