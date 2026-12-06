import { expect, type Page } from '@playwright/test';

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
