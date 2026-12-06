/**
 * The six content-table editors from WEB-BE-055 mount for an admin and stay
 * closed to everyone else (AC5).
 *
 * /admin/guides, /admin/venue-pages, /admin/trails, /admin/teams,
 * /admin/itineraries and /admin/meeting-venues all sit behind
 * <ProtectedRoute requireAdmin>. route-smoke.spec.ts skips ProtectedRoute
 * routes on purpose (the guard redirects before the lazy chunk loads), so
 * until this spec nothing in a CI lane ever imported these pages: a broken
 * lazy import or a render crash in any of them would have shipped green.
 *
 * Route-mocked on tests/support/fixtureBackend.ts with a seeded admin session
 * (the smoke lane builds with placeholder VITE_SUPABASE_*). Pins, per editor:
 *   - the page heading renders and the seeded row is listed;
 *   - Edit on that row opens the edit dialog with the row's name in the form;
 *   - New opens an empty create dialog;
 *   - opening and closing both dialogs sends no write to the table.
 * Counter-assertion: the same routes with no admin role show Access Denied and
 * never render the editor heading.
 */
import { test, expect, type Page, type Route } from '@playwright/test';
import { installFixtureBackend } from './support/fixtureBackend';

const USER_ID = '00000000-0000-4000-8000-0000000000ad';

interface EditorCase {
  route: string;
  table: string;
  heading: string;
  rowName: string;
  /** Label of the form field that holds rowName. */
  nameField: string;
  newButton: string;
  editTitle: string;
  newTitle: string;
  row: Record<string, unknown>;
}

const EDITORS: EditorCase[] = [
  {
    route: '/admin/guides',
    table: 'seasonal_guides',
    heading: 'Seasonal guides',
    rowName: 'Fall in Des Moines',
    nameField: 'Title',
    newButton: 'New guide',
    editTitle: 'Edit guide',
    newTitle: 'New guide',
    row: {
      id: '10000000-0000-4000-8000-000000000001',
      title: 'Fall in Des Moines',
      slug: 'fall-in-des-moines',
      season: 'fall',
      year: 2026,
      description: 'Apple orchards and leaf drives.',
      content: { sections: [{ heading: 'Orchards', items: ['Center Grove Orchard'] }] },
      cover_image: null,
      seo_title: null,
      seo_description: null,
      is_published: false,
      publish_date: '2026-09-01',
      updated_at: '2026-09-01T12:00:00Z',
    },
  },
  {
    route: '/admin/venue-pages',
    table: 'venues',
    heading: 'Venue pages',
    rowName: 'Wooly\'s',
    nameField: 'Name',
    newButton: 'New venue',
    editTitle: 'Edit venue',
    newTitle: 'New venue',
    row: {
      id: '10000000-0000-4000-8000-000000000002',
      name: 'Wooly\'s',
      slug: 'woolys',
      venue_type: 'club',
      address: '504 E Locust St, Des Moines, IA',
      latitude: 41.5907,
      longitude: -93.6111,
      capacity: 600,
      website: 'https://woolysdm.com',
      description: null,
      image_url: null,
      updated_at: '2026-09-01T12:00:00Z',
    },
  },
  {
    route: '/admin/trails',
    table: 'trails',
    heading: 'Trails',
    rowName: 'High Trestle Trail',
    nameField: 'Name',
    newButton: 'New trail',
    editTitle: 'Edit trail',
    newTitle: 'New trail',
    row: {
      id: '10000000-0000-4000-8000-000000000003',
      name: 'High Trestle Trail',
      slug: 'high-trestle-trail',
      description: null,
      length_miles: 25,
      difficulty: 'easy',
      surface_type: 'paved',
      activities: ['biking', 'walking'],
      trailhead_address: null,
      latitude: 41.7,
      longitude: -93.8,
      image_url: null,
      website: null,
      is_featured: true,
      updated_at: '2026-09-01T12:00:00Z',
    },
  },
  {
    route: '/admin/teams',
    table: 'teams',
    heading: 'Teams',
    rowName: 'Iowa Cubs',
    nameField: 'Name',
    newButton: 'New team',
    editTitle: 'Edit team',
    newTitle: 'New team',
    row: {
      id: '10000000-0000-4000-8000-000000000004',
      name: 'Iowa Cubs',
      slug: 'iowa-cubs',
      sport: 'baseball',
      league: 'Triple-A',
      venue_name: 'Principal Park',
      logo_url: null,
      website: null,
      schedule_url: 'https://www.milb.com/iowa/schedule',
      ticket_url: null,
      description: null,
      updated_at: '2026-09-01T12:00:00Z',
    },
  },
  {
    route: '/admin/itineraries',
    table: 'curated_itineraries',
    heading: 'Itineraries',
    rowName: 'A day downtown',
    nameField: 'Title',
    newButton: 'New itinerary',
    editTitle: 'Edit itinerary',
    newTitle: 'New itinerary',
    row: {
      id: '10000000-0000-4000-8000-000000000005',
      title: 'A day downtown',
      slug: 'a-day-downtown',
      description: null,
      duration: 'full-day',
      theme: 'general',
      cover_image: null,
      stops: [{ order: 1, name: 'Pappajohn Sculpture Park', entity_type: 'attraction', time_suggestion: '9:00 AM' }],
      seo_title: null,
      seo_description: null,
      is_published: false,
      updated_at: '2026-09-01T12:00:00Z',
    },
  },
  {
    route: '/admin/meeting-venues',
    table: 'meeting_venues',
    heading: 'Meeting venues',
    rowName: 'Iowa Events Center',
    nameField: 'Name',
    newButton: 'New meeting venue',
    editTitle: 'Edit meeting venue',
    newTitle: 'New meeting venue',
    row: {
      id: '10000000-0000-4000-8000-000000000006',
      name: 'Iowa Events Center',
      slug: 'iowa-events-center',
      venue_type: 'conference_center',
      catering: 'in_house',
      max_capacity: 15000,
      sq_footage: 300000,
      av_equipment: true,
      website: null,
      description: null,
      updated_at: '2026-09-01T12:00:00Z',
    },
  },
];

function authStorageKey(): string {
  const url = process.env.VITE_SUPABASE_URL || 'https://placeholder.supabase.co';
  try {
    return `sb-${new URL(url).hostname.split('.')[0]}-auth-token`;
  } catch {
    return 'sb-placeholder-auth-token';
  }
}

function json(route: Route, body: unknown, status = 200) {
  return route.fulfill({
    status,
    contentType: 'application/json',
    headers: { 'access-control-allow-origin': '*' },
    body: JSON.stringify(body),
  });
}

/** A signed-in session; `admin` decides what user_roles answers. */
async function signIn(page: Page, admin: boolean) {
  await page.addInitScript(
    ({ userId, storageKey }) => {
      const user = {
        id: userId,
        aud: 'authenticated',
        role: 'authenticated',
        email: 'editor@example.com',
        app_metadata: { provider: 'email' },
        user_metadata: {},
        created_at: '2026-01-01T00:00:00Z',
      };
      try {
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
          JSON.stringify({ version: '2026-04-13', timestamp: '2026-04-13T00:00:00Z', essential: true, preferences: true, analytics: true, advertising: true }),
        );
      } catch {
        /* private mode - the assertions fail, not this */
      }
    },
    { userId: USER_ID, storageKey: authStorageKey() },
  );
  await installFixtureBackend(page);
  await page.route('**/auth/v1/**', (route) =>
    route.request().url().includes('/user')
      ? json(route, { id: USER_ID, aud: 'authenticated', role: 'authenticated', email: 'editor@example.com', app_metadata: {}, user_metadata: {} })
      : json(route, {}),
  );
  await page.route('**/rest/v1/user_roles*', (route) => json(route, admin ? [{ role: 'admin' }] : []));
}

/** Answers the editor's table with its one row and counts anything that is not a read. */
async function editorTable(page: Page, editor: EditorCase) {
  const state = { writes: [] as string[] };
  await page.route(`**/rest/v1/${editor.table}?*`, (route) => {
    const method = route.request().method();
    if (method !== 'GET' && method !== 'HEAD') {
      state.writes.push(method);
      return json(route, []);
    }
    return json(route, [editor.row]);
  });
  return state;
}

test.describe('admin content editors mount for an admin (WEB-BE-055)', () => {
  for (const editor of EDITORS) {
    test(`${editor.route} lists its row and opens the edit and create forms`, async ({ page }) => {
      await signIn(page, true);
      const state = await editorTable(page, editor);
      await page.goto(editor.route);

      await expect(page.getByRole('heading', { level: 1, name: editor.heading, exact: true })).toBeVisible({ timeout: 20_000 });
      await expect(page.getByText(editor.rowName, { exact: true }).first()).toBeVisible();

      await page.getByRole('button', { name: `Edit ${editor.rowName}` }).click();
      const editDialog = page.getByRole('dialog');
      await expect(editDialog.getByRole('heading', { name: editor.editTitle })).toBeVisible();
      await expect(editDialog.getByLabel(editor.nameField, { exact: true })).toHaveValue(editor.rowName);
      await page.keyboard.press('Escape');
      await expect(page.getByRole('dialog')).toHaveCount(0);

      await page.getByRole('button', { name: editor.newButton }).click();
      const newDialog = page.getByRole('dialog');
      await expect(newDialog.getByRole('heading', { name: editor.newTitle })).toBeVisible();
      await expect(newDialog.getByLabel(editor.nameField, { exact: true })).toHaveValue('');
      await page.keyboard.press('Escape');
      await expect(page.getByRole('dialog')).toHaveCount(0);

      expect(state.writes, `${editor.route} wrote to ${editor.table} without a save`).toEqual([]);
    });
  }
});

test.describe('admin content editors stay closed without the admin role (WEB-BE-055)', () => {
  for (const editor of EDITORS) {
    test(`${editor.route} shows Access Denied to a signed-in non-admin`, async ({ page }) => {
      await signIn(page, false);
      await editorTable(page, editor);
      await page.goto(editor.route);

      await expect(page.getByRole('heading', { name: 'Access Denied' })).toBeVisible({ timeout: 20_000 });
      await expect(page.getByRole('heading', { level: 1, name: editor.heading, exact: true })).toHaveCount(0);
      await expect(page.getByText(editor.rowName, { exact: true })).toHaveCount(0);
    });
  }
});
