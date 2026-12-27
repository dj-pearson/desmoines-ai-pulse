import { expect, type Locator, type Page } from '@playwright/test';

/**
 * WEB-UX-081: on a phone, the accessibility button (fixed bottom-left) and
 * BackToTop (fixed bottom-right) sat on the detail pages' sticky "Quick
 * actions" bar and swallowed taps on Reserve, the outbound listing link and
 * Directions.
 *
 * The check is a hit test, not a box comparison: for each corner of every
 * link and button in the bar, elementFromPoint must land inside that control.
 * It runs at the top, middle and bottom of the page, since BackToTop only
 * appears past 500px.
 */

/** Matches src/lib/cookieConsent.ts CONSENT_VERSION; with no record the banner hides the widget on phones. */
const CONSENT = { version: '2026-04-13', essential: true, preferences: true, analytics: false, advertising: false };

/** Call before page.goto: records cookie consent so the banner is not up. */
export async function skipCookieBanner(page: Page) {
  await page.addInitScript((consent) => {
    try {
      localStorage.setItem('cookie-consent', JSON.stringify({ ...consent, timestamp: new Date().toISOString() }));
    } catch {
      /* private mode: the widget assertion fails, not this */
    }
  }, CONSENT);
}

export interface FloatingCheckOptions {
  /** The page mounts BackToTop, so it must show (and not cover) at the bottom. */
  expectBackToTop: boolean;
}

export async function expectStickyBarUncovered(page: Page, { expectBackToTop }: FloatingCheckOptions) {
  const bar = page.getByRole('toolbar', { name: 'Quick actions' });
  await expect(bar).toBeVisible({ timeout: 30_000 });
  // Counter-assertion: the floater is on screen, so a clean hit test means it
  // was moved, not that it was missing.
  const widget = page.getByRole('button', { name: 'Open accessibility settings' });
  await expect(widget).toBeVisible();

  for (const where of ['top', 'middle', 'bottom'] as const) {
    await page.evaluate((w) => {
      const max = document.documentElement.scrollHeight - window.innerHeight;
      window.scrollTo(0, w === 'top' ? 0 : w === 'middle' ? max / 2 : max);
    }, where);
    if (where === 'bottom' && expectBackToTop) {
      await expect(page.getByRole('button', { name: 'Scroll to top' })).toBeVisible();
    }
    // One frame for BackToTop's scroll listener to render.
    await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => r(null))));

    const covered = await bar.evaluate((el) => {
      const misses: string[] = [];
      const controls = Array.from(el.querySelectorAll<HTMLElement>('a, button'));
      if (controls.length === 0) misses.push('no controls in the bar');
      for (const control of controls) {
        const r = control.getBoundingClientRect();
        // rounded-md is 10px (--radius 0.75rem - 2px), and Chrome hit-tests
        // the rounded shape: a 2px inset falls outside it and hits the bar.
        const inset = 6;
        const corners: Array<[number, number]> = [
          [r.left + inset, r.top + inset],
          [r.right - inset, r.top + inset],
          [r.left + inset, r.bottom - inset],
          [r.right - inset, r.bottom - inset],
        ];
        for (const [x, y] of corners) {
          const hit = document.elementFromPoint(x, y);
          if (!hit || !control.contains(hit)) {
            const by = hit?.closest('button, a') ?? hit;
            misses.push(
              `${control.textContent?.trim()} at ${Math.round(x)},${Math.round(y)} under ${
                by?.getAttribute('aria-label') ?? by?.tagName ?? 'nothing'
              }`,
            );
          }
        }
      }
      return misses;
    });
    expect(covered, `scrolled to ${where}`).toEqual([]);
  }
}

/**
 * On a phone, nothing that floats bottom-left may cover a control on a page
 * that is mostly a form: the accessibility button sat on the support chat's
 * input and on a locked-out person's reset link. Hit-tests the left edge of
 * every visible control inside `scope`, at the top, middle and bottom of the
 * page. Skips what the site's own fixed bars cover (header and tab bar), which
 * is what scrolling is for, and toasts, which go away.
 */
export async function expectFormControlsUncovered(page: Page, scope: Locator, atLeast: string) {
  await expect(page.getByRole('button', { name: 'Open accessibility settings' })).toBeHidden();
  let checked: string[] = [];
  for (const at of [0, 0.5, 1]) {
    await page.evaluate((f) => window.scrollTo(0, (document.documentElement.scrollHeight - innerHeight) * f), at);
    await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => r(null))));
    const { seen, misses } = await scope.evaluate((root) => {
      const seen: string[] = [];
      const misses: string[] = [];
      for (const el of root.querySelectorAll<HTMLElement>('a, button, input, textarea')) {
        const r = el.getBoundingClientRect();
        const x = r.left + 8;
        const y = r.top + r.height / 2;
        if (r.width < 24 || r.height < 16 || y < 0 || y > innerHeight || x < 0) continue;
        const hit = document.elementFromPoint(x, y);
        if (!hit) continue;
        const name = el.getAttribute('placeholder') || el.textContent?.trim() || el.id;
        if (el.contains(hit) || hit.contains(el)) seen.push(name);
        else if (!hit.closest('nav, header, [role="region"][aria-label^="Notifications"]')) misses.push(`${name} under ${hit.closest('button, a')?.getAttribute('aria-label') ?? hit.tagName}`);
      }
      return { seen, misses };
    });
    expect(misses, `scrolled to ${at}`).toEqual([]);
    checked = checked.concat(seen);
  }
  // Counter-assertion: the control this is about was on screen and tested.
  expect(checked).toContain(atLeast);
}
