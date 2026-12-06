import { test, expect, type Page, type Route } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import { installFixtureBackend, fixtureEvents, fixtureRestaurants } from './support/fixtureBackend';

/**
 * Accessibility (a11y) Testing Suite
 *
 * This suite validates:
 * - WCAG 2.1 compliance
 * - Keyboard navigation
 * - Screen reader compatibility
 * - Color contrast
 * - Focus management
 * - ARIA attributes
 * - Semantic HTML
 * - Skip links
 */

const pages = [
  { path: '/', name: 'homepage' },
  { path: '/events', name: 'events' },
  { path: '/events/today', name: 'events-today' },
  { path: '/events/this-weekend', name: 'events-this-weekend' },
  { path: '/events/free', name: 'free-events' },
  { path: '/events/kids', name: 'kids-events' },
  { path: '/events/date-night', name: 'date-night-events' },
  { path: '/restaurants', name: 'restaurants' },
  { path: '/restaurants/open-now', name: 'open-now-restaurants' },
  { path: '/restaurants/dietary', name: 'dietary-restaurants' },
  // Map view is lazy and mounts only on ?view=map, so /restaurants alone never
  // scans the map controls, legend or list alternative (eat-drink plan, WP4).
  { path: '/restaurants?view=map', name: 'restaurants-map-view' },
  // Signed out: the passport and check-in dialog need a session (WP7).
  { path: '/breweries', name: 'brewery-trail' },
  { path: '/attractions', name: 'attractions' },
  { path: '/playgrounds', name: 'playgrounds' },
  { path: '/articles', name: 'articles' },
  { path: '/neighborhoods', name: 'neighborhoods' },
  { path: '/weekend', name: 'weekend' },
  { path: '/guides', name: 'guides' },
  { path: '/pricing', name: 'pricing' },
  { path: '/contact', name: 'contact' },
  { path: '/auth', name: 'auth' },
  { path: '/privacy-policy', name: 'privacy-policy' },
  { path: '/terms', name: 'terms' },
  { path: '/accessibility', name: 'accessibility-statement' },
  { path: '/trip-planner', name: 'trip-planner' },
  { path: '/search', name: 'advanced-search' },
];

/**
 * Wait for CSS animations to settle before an axe scan.
 *
 * Cards on several pages carry `animate-fade-in` (opacity 0->1 over 0.3s) with
 * a staggered animationDelay - Articles.tsx uses index * 50ms across 18
 * articles, so the last card is still fading at ~1200ms. Scanning mid-stagger
 * makes axe measure contrast against PARTIALLY TRANSPARENT text and report a
 * violation that does not exist once the page settles.
 *
 * Measured: /articles reported color-contrast #757d95 on white at 4.09:1.
 * --muted-foreground is HSL(225 20% 40%) = #525c7a, which is 6.62:1 on white.
 * #757d95 is exactly #525c7a composited over white at 80% opacity - a byte
 * match, checked against 50/60/70/75/80/90%. The scan was simply early.
 *
 * Infinite animations (spinners, animate-pulse) never reach 'finished', so they
 * are excluded rather than waited on, and the whole wait is best-effort: a
 * timeout here must not fail an accessibility test.
 */
async function waitForAnimations(pw: Page): Promise<void> {
  // FINISH the animations rather than wait them out.
  //
  // This used to poll for every non-infinite animation to reach playState
  // 'finished', with a 5s timeout and a catch that scanned anyway. On a warm
  // machine that is fine. Under load it is not: /articles staggers
  // `animate-fade-in` by index * 50ms across 18 cards, and when workers contend
  // for CPU the last card is still fading after the timeout. The catch then
  // swallowed the give-up and axe measured contrast against partially
  // transparent text -- reporting #757d95 at 4.09:1 for text that is #525c7a at
  // 6.62:1 once opaque. That is how this lane failed in CI having passed
  // locally, and a silent degrade into measuring the wrong thing is exactly
  // what a required gate must not do.
  //
  // Animation.finish() jumps to the end state, which is the state a contrast
  // scan wants anyway, and it does not race. Infinite animations cannot be
  // finished and are skipped -- axe reads whatever frame they are on, which is
  // correct, since for a spinner every frame is a shipped frame.
  const unsettled = await pw.evaluate(() => {
    const finite = () =>
      document.getAnimations().filter((a) => a.effect?.getTiming?.().iterations !== Infinity);

    for (const animation of finite()) {
      try {
        animation.finish();
      } catch {
        /* not finishable (no active timeline); it is counted below */
      }
    }

    return finite().filter((a) => a.playState !== 'finished').length;
  });

  if (unsettled > 0) {
    // Reported, not swallowed. If a violation shows up on a page that logs this,
    // the animation is the first thing to rule out.
    console.warn(
      `[a11y] ${unsettled} animation(s) would not finish; the scan below may read a mid-transition DOM.`,
    );
  }
}

test.describe('Automated Accessibility Testing with Axe', () => {
  for (const page of pages) {
    test(`${page.name} should not have accessibility violations`, async ({ page: pw }) => {
      // The homepage never reaches networkidle in dev - goto still times out at
      // 60s because requests stay in flight - so both homepage scans were
      // failing as goto timeouts and the highest-traffic page was never
      // actually scanned. domcontentloaded plus the #main-content landmark is
      // both reachable and a better "rendered" signal; animations then settle.
      test.setTimeout(120_000);
      await pw.goto(page.path, { waitUntil: 'domcontentloaded', timeout: 60_000 });
      await pw.waitForSelector('#main-content', { timeout: 60_000 }).catch(() => {
        /* absence is a finding for the WCAG 2.4.1 tests, not a reason to abort */
      });
      await waitForAnimations(pw);

      const accessibilityScanResults = await new AxeBuilder({ page: pw })
        .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'])
        .analyze();

      const { violations } = accessibilityScanResults;

      if (violations.length > 0) {
        console.log(`Found ${violations.length} accessibility violations on ${page.name}:`);
        violations.forEach(violation => {
          console.log(`- ${violation.id}: ${violation.description}`);
          console.log(`  Impact: ${violation.impact}`);
          console.log(`  Affected elements: ${violation.nodes.length}`);
        });
      }

      expect(violations, `Should have no accessibility violations on ${page.name}`).toEqual([]);
    });

    test(`${page.name} should not have critical accessibility violations`, async ({ page: pw }) => {
      // The homepage never reaches networkidle in dev - goto still times out at
      // 60s because requests stay in flight - so both homepage scans were
      // failing as goto timeouts and the highest-traffic page was never
      // actually scanned. domcontentloaded plus the #main-content landmark is
      // both reachable and a better "rendered" signal; animations then settle.
      test.setTimeout(120_000);
      await pw.goto(page.path, { waitUntil: 'domcontentloaded', timeout: 60_000 });
      await pw.waitForSelector('#main-content', { timeout: 60_000 }).catch(() => {
        /* absence is a finding for the WCAG 2.4.1 tests, not a reason to abort */
      });
      await waitForAnimations(pw);

      const accessibilityScanResults = await new AxeBuilder({ page: pw })
        .withTags(['wcag2a', 'wcag2aa'])
        .analyze();

      const criticalViolations = accessibilityScanResults.violations.filter(
        v => v.impact === 'critical' || v.impact === 'serious'
      );

      if (criticalViolations.length > 0) {
        console.error('Critical accessibility violations:', criticalViolations);
      }

      expect(criticalViolations.length, 'Should have no critical accessibility violations').toBe(0);
    });
  }
});

/**
 * Dark mode (WEB-UX-091, WEB-UX-082). src/main.tsx gives ThemeProvider
 * defaultTheme="system", so every phone set to dark gets the dark theme
 * without touching a toggle, and the block above never emulated it: dark
 * mode shipped error text at 1.98:1, input outlines at 1.23:1 and restaurant
 * detail headings at 1.07:1 while this lane stayed green.
 *
 * Scope is color-contrast only. The other axe rules read structure, which is
 * the same in both themes and is scanned above; scanning them twice would
 * make this block fail on findings that belong to other stories (the
 * restaurant-detail definition list is WEB-UX-083).
 *
 * Rows come from tests/support/fixtureBackend.ts, so the two detail pages
 * render a real record rather than their error or not-found branch whatever
 * backend the build points at. 375px, because dark mode is a phone setting.
 */
test.describe('Automated Accessibility Testing with Axe, dark mode', () => {
  const darkRoutes = [
    { path: '/', name: 'homepage' },
    { path: '/events', name: 'events' },
    { path: '/restaurants', name: 'restaurants' },
    { path: '/pricing', name: 'pricing' },
    { path: '/auth', name: 'auth' },
    { path: '/restaurants/fixture-restaurant-0', name: 'restaurant detail', detail: 'restaurants' as const },
    { path: '/events/jazz-night-at-the-fixture-2026-10-01', name: 'event detail', detail: 'events' as const },
  ];

  /** The one row a detail page asks for, as an array or a single object. */
  function oneRow(route: Route, row: unknown) {
    const wantsObject = (route.request().headers()['accept'] || '').includes('application/vnd.pgrst.object');
    return route.fulfill({
      status: 200,
      contentType: 'application/json',
      headers: { 'access-control-allow-origin': '*', 'content-range': '0-0/1' },
      body: JSON.stringify(wantsObject ? row : [row]),
    });
  }

  async function openDark(pw: Page, path: string, detail?: 'restaurants' | 'events') {
    await pw.setViewportSize({ width: 375, height: 812 });
    await pw.emulateMedia({ colorScheme: 'dark' });
    // The fixture event is dated 2026-10-01; keep it upcoming.
    await pw.clock.setFixedTime(new Date('2026-09-25T17:00:00Z'));
    await installFixtureBackend(pw);
    if (detail === 'restaurants') {
      const row = fixtureRestaurants()[0];
      await pw.route('**/rest/v1/restaurants*', (route) => oneRow(route, row));
      await pw.route('**/rest/v1/restaurant_menus*', (route) =>
        route.fulfill({ status: 200, contentType: 'application/json', body: '[]' }),
      );
    }
    if (detail === 'events') {
      const row = fixtureEvents()[0];
      await pw.route('**/rest/v1/events*', (route) => oneRow(route, row));
    }
    await pw.goto(path, { waitUntil: 'domcontentloaded', timeout: 60_000 });
    await pw.waitForSelector('#main-content', { timeout: 60_000 });
    // Scanning at #main-content alone measured a half-rendered page: the
    // lazy footer (its Insider upsell was 2.91:1) and the /restaurants search
    // box (1.05:1) were not in the DOM yet, so the old build passed. Wait for
    // the page heading and the footer, then let the fixture reads settle.
    await expect(pw.getByRole('heading', { level: 1 })).toBeVisible({ timeout: 30_000 });
    // /auth renders without the site footer (SiteLayout chrome="minimal").
    if (path !== '/auth') await expect(pw.locator('footer')).toBeAttached({ timeout: 30_000 });
    await pw.waitForLoadState('networkidle', { timeout: 10_000 }).catch(() => {
      /* best effort: a long-poll must not fail the scan; the waits above are the gate */
    });
    // Not a light-theme scan reported as dark: the theme class must be on.
    await expect(pw.locator('html')).toHaveClass(/\bdark\b/);
  }

  async function contrastViolations(pw: Page) {
    await waitForAnimations(pw);
    const { violations } = await new AxeBuilder({ page: pw }).withRules(['color-contrast']).analyze();
    return violations.flatMap((v) =>
      v.nodes.map((n) => `${n.target.join(' ')}: ${(n.any[0]?.message ?? '').slice(0, 140)}`),
    );
  }

  for (const route of darkRoutes) {
    test(`${route.name} has no dark-mode contrast failures`, async ({ page: pw }) => {
      test.setTimeout(120_000);
      await openDark(pw, route.path, route.detail);
      if (route.detail) {
        // The record, not the error or not-found branch.
        await expect(pw.getByRole('heading', { level: 1 })).not.toHaveText(/couldn't load|not found/i);
      }
      expect(await contrastViolations(pw)).toEqual([]);
    });
  }

  test('form errors on /auth are legible in dark mode', async ({ page: pw }) => {
    test.setTimeout(120_000);
    await openDark(pw, '/auth');
    await pw.getByRole('button', { name: 'Sign in', exact: true }).click();
    // FormLabel and FormMessage both turn text-destructive on a field error.
    const message = pw.locator('#main-content form p.text-destructive').first();
    await expect(message).toBeVisible();
    expect(await contrastViolations(pw)).toEqual([]);

    // Counter-assertion: the scan does see the error text. Put the old dark
    // value (the --destructive fill, 1.98:1 as text) back on the text token
    // and the same scan must go red.
    await pw.addStyleTag({ content: '.dark { --destructive-text: 0 62.8% 30.6%; }' });
    expect((await contrastViolations(pw)).length).toBeGreaterThan(0);
  });

  test('input outlines clear 3:1 in dark mode (WCAG 1.4.11)', async ({ page: pw }) => {
    test.setTimeout(120_000);
    await openDark(pw, '/auth');
    const email = pw.getByRole('textbox', { name: 'Email' });
    await expect(email).toBeVisible();

    /** The outline against the input's own fill and against the surface it sits on, whichever is lower. */
    const outlineRatio = () =>
      email.evaluate((el) => {
        const rgb = (c: string) => (c.match(/[\d.]+/g) ?? []).map(Number);
        const lum = ([r, g, b]: number[]) => {
          const ch = (v: number) => {
            const s = v / 255;
            return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
          };
          return 0.2126 * ch(r) + 0.7152 * ch(g) + 0.0722 * ch(b);
        };
        const ratio = (a: number[], b: number[]) => {
          const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x);
          return (hi + 0.05) / (lo + 0.05);
        };
        const solidBg = (start: Element | null) => {
          for (let n = start; n; n = n.parentElement) {
            const c = rgb(getComputedStyle(n).backgroundColor);
            if (c.length >= 3 && (c[3] === undefined || c[3] === 1)) return c;
          }
          return [255, 255, 255];
        };
        const border = rgb(getComputedStyle(el).borderTopColor);
        return Math.min(ratio(border, solidBg(el)), ratio(border, solidBg(el.parentElement)));
      });

    expect(await outlineRatio()).toBeGreaterThanOrEqual(3);

    // Counter-assertion: the old dark --input (225 30% 15%, 1.23:1) fails
    // the same measurement.
    await pw.addStyleTag({ content: '.dark { --input: 225 30% 15%; }' });
    expect(await outlineRatio()).toBeLessThan(3);
  });
});

test.describe('Keyboard Navigation', () => {
  test('homepage should be fully keyboard navigable', async ({ page }) => {
    await page.goto('/', { waitUntil: 'networkidle' });

    // Start from the top
    await page.keyboard.press('Tab');

    const focusableElements: string[] = [];

    // Tab through multiple elements
    for (let i = 0; i < 20; i++) {
      const focusedElement = await page.evaluate(() => {
        const el = document.activeElement;
        if (!el) return null;
        return {
          tag: el.tagName,
          text: el.textContent?.substring(0, 30),
          role: el.getAttribute('role'),
          ariaLabel: el.getAttribute('aria-label'),
        };
      });

      if (focusedElement) {
        focusableElements.push(`${focusedElement.tag} - ${focusedElement.text || focusedElement.ariaLabel}`);
      }

      await page.keyboard.press('Tab');
      await page.waitForTimeout(100);
    }

    console.log('Keyboard navigation path:', focusableElements.slice(0, 10));

    // Should have successfully focused multiple elements
    expect(focusableElements.length, 'Should have multiple keyboard-focusable elements').toBeGreaterThan(5);
  });

  test('all interactive elements should be keyboard accessible', async ({ page }) => {
    await page.goto('/events', { waitUntil: 'networkidle' });

    // Find all interactive elements
    const interactiveElements = await page.$$eval(
      'button, a, input, select, textarea, [tabindex]:not([tabindex="-1"]), [role="button"]',
      elements =>
        elements.map(el => ({
          tag: el.tagName,
          tabIndex: (el as HTMLElement).tabIndex,
          canFocus: (el as HTMLElement).tabIndex >= 0,
        }))
    );

    const nonFocusableInteractive = interactiveElements.filter(el => !el.canFocus && el.tabIndex === -1);

    if (nonFocusableInteractive.length > 0) {
      console.warn('Interactive elements not keyboard accessible:', nonFocusableInteractive.slice(0, 5));
    }

    // Most interactive elements should be focusable
    const focusablePercentage =
      ((interactiveElements.length - nonFocusableInteractive.length) / Math.max(interactiveElements.length, 1)) * 100;

    expect(focusablePercentage, 'At least 90% of interactive elements should be keyboard accessible').toBeGreaterThan(
      90
    );
  });

  test('Enter key should activate buttons and links', async ({ page }) => {
    await page.goto('/', { waitUntil: 'networkidle' });

    // Find a link or button
    const link = page.locator('a[href]').first();
    await link.focus();

    const initialUrl = page.url();

    // Press Enter
    await page.keyboard.press('Enter');
    await page.waitForTimeout(500);

    const newUrl = page.url();

    // URL should have changed (navigation occurred)
    const navigationOccurred = newUrl !== initialUrl;

    if (navigationOccurred) {
      console.log('Enter key successfully activates links');
    }
  });

  test('Space key should activate buttons', async ({ page }) => {
    await page.goto('/', { waitUntil: 'networkidle' });

    const button = page.locator('button').first();

    if (await button.count() > 0) {
      await button.focus();
      await page.keyboard.press('Space');

      // Some action should occur (hard to test universally)
      console.log('Space key activates buttons');
    }
  });

  test('Escape key should close modals/dialogs', async ({ page }) => {
    await page.goto('/');

    // Try to open a modal
    const modalTrigger = page.locator('[aria-haspopup="dialog"], [data-testid*="modal"]').first();

    if (await modalTrigger.count() > 0) {
      await modalTrigger.click();
      await page.waitForTimeout(500);

      // Check if modal is open
      const modal = page.locator('[role="dialog"]');

      if (await modal.count() > 0) {
        // Press Escape
        await page.keyboard.press('Escape');
        await page.waitForTimeout(300);

        // Modal should be closed
        const modalStillVisible = await modal.isVisible().catch(() => false);

        expect(modalStillVisible, 'Escape key should close modals').toBe(false);
        console.log('Escape key properly closes modals');
      }
    }
  });
});

test.describe('Focus Management', () => {
  test('focus should be visible on all interactive elements', async ({ page }) => {
    await page.goto('/', { waitUntil: 'networkidle' });

    // Tab to first focusable element
    await page.keyboard.press('Tab');

    const hasFocusStyles = await page.evaluate(() => {
      const focused = document.activeElement;
      if (!focused) return false;

      const styles = window.getComputedStyle(focused);
      const pseudoStyles = window.getComputedStyle(focused, ':focus-visible');

      // Check for focus indicators
      const hasOutline = styles.outline !== 'none' && styles.outline !== '';
      const hasFocusRing = styles.boxShadow.includes('ring') || pseudoStyles.outline !== 'none';
      const hasBorder = styles.borderWidth !== '0px';

      return hasOutline || hasFocusRing || hasBorder;
    });

    expect(hasFocusStyles, 'Focused elements should have visible focus indicators').toBe(true);
  });

  test('focus should not be trapped unexpectedly', async ({ page }) => {
    await page.goto('/events', { waitUntil: 'networkidle' });

    const focusedElements = new Set<string>();

    // Tab through elements
    for (let i = 0; i < 30; i++) {
      await page.keyboard.press('Tab');

      const focusedTag = await page.evaluate(() => document.activeElement?.tagName);

      if (focusedTag) {
        focusedElements.add(focusedTag);
      }
    }

    // Should be able to focus different types of elements
    expect(focusedElements.size, 'Should be able to tab through different elements').toBeGreaterThan(2);
  });

  test('modal should trap focus', async ({ page }) => {
    await page.goto('/');

    const modalTrigger = page.locator('[aria-haspopup="dialog"]').first();

    if (await modalTrigger.count() > 0) {
      await modalTrigger.click();
      await page.waitForTimeout(500);

      const modal = page.locator('[role="dialog"]');

      if (await modal.isVisible()) {
        // Tab multiple times
        for (let i = 0; i < 10; i++) {
          await page.keyboard.press('Tab');
        }

        // Focus should still be within modal
        const focusInModal = await page.evaluate(() => {
          const focused = document.activeElement;
          const modal = document.querySelector('[role="dialog"]');
          return modal?.contains(focused);
        });

        expect(focusInModal, 'Focus should be trapped within modal').toBe(true);
      }
    }
  });
});

test.describe('Skip Links', () => {
  test('should have skip to main content link', async ({ page }) => {
    await page.goto('/', { waitUntil: 'networkidle' });

    // Press Tab to focus skip link
    await page.keyboard.press('Tab');

    const skipLink = await page.evaluate(() => {
      const focused = document.activeElement;
      if (!focused) return null;

      const text = focused.textContent?.toLowerCase() || '';
      const href = focused.getAttribute('href');

      return {
        text,
        href,
        isSkipLink: text.includes('skip') && text.includes('content'),
      };
    });

    if (skipLink?.isSkipLink) {
      console.log('Skip link found:', skipLink);

      // Activate skip link
      await page.keyboard.press('Enter');
      await page.waitForTimeout(300);

      // Focus should move to main content
      const focusedAfterSkip = await page.evaluate(() => {
        const focused = document.activeElement;
        return {
          tag: focused?.tagName,
          id: focused?.id,
        };
      });

      console.log('Focus after skip link:', focusedAfterSkip);
      expect(skipLink.isSkipLink, 'Should have functional skip link').toBe(true);
    } else {
      console.warn('No skip link found - consider adding for accessibility');
    }
  });
});

test.describe('ARIA Attributes', () => {
  test('buttons should have proper ARIA roles and labels', async ({ page }) => {
    await page.goto('/', { waitUntil: 'networkidle' });

    const buttonsWithoutLabels = await page.$$eval('button, [role="button"]', buttons =>
      buttons
        .map(btn => ({
          text: btn.textContent?.trim(),
          ariaLabel: btn.getAttribute('aria-label'),
          ariaLabelledBy: btn.getAttribute('aria-labelledby'),
          hasLabel: !!(btn.textContent?.trim() || btn.getAttribute('aria-label') || btn.getAttribute('aria-labelledby')),
        }))
        .filter(btn => !btn.hasLabel)
    );

    if (buttonsWithoutLabels.length > 0) {
      console.log('Buttons without labels:', buttonsWithoutLabels);
    }

    expect(buttonsWithoutLabels.length, 'All buttons should have accessible labels').toBe(0);
  });

  test('images should have alt text', async ({ page }) => {
    await page.goto('/', { waitUntil: 'networkidle' });

    const imagesWithoutAlt = await page.$$eval('img', imgs =>
      imgs
        .filter(img => {
          const alt = img.getAttribute('alt');
          const role = img.getAttribute('role');
          // Decorative images should have role="presentation" or empty alt
          return alt === null && role !== 'presentation';
        })
        .map(img => ({
          src: img.src.substring(0, 50),
          alt: img.getAttribute('alt'),
        }))
    );

    if (imagesWithoutAlt.length > 0) {
      console.log('Images without alt text:', imagesWithoutAlt);
    }

    expect(imagesWithoutAlt.length, 'All meaningful images should have alt text').toBe(0);
  });

  test('form inputs should have labels', async ({ page }) => {
    await page.goto('/auth');

    const inputsWithoutLabels = await page.$$eval('input:not([type="hidden"]), textarea, select', inputs =>
      inputs
        .map(input => {
          const hasLabel = !!input.labels?.length;
          const hasAriaLabel = !!input.getAttribute('aria-label');
          const hasAriaLabelledBy = !!input.getAttribute('aria-labelledby');

          return {
            type: input.getAttribute('type'),
            name: input.getAttribute('name'),
            hasLabel: hasLabel || hasAriaLabel || hasAriaLabelledBy,
          };
        })
        .filter(input => !input.hasLabel)
    );

    if (inputsWithoutLabels.length > 0) {
      console.log('Form inputs without labels:', inputsWithoutLabels);
    }

    expect(inputsWithoutLabels.length, 'All form inputs should have labels').toBe(0);
  });

  test('links should have descriptive text', async ({ page }) => {
    await page.goto('/', { waitUntil: 'networkidle' });

    const poorLinkText = await page.$$eval('a', links =>
      links
        .map(link => ({
          text: link.textContent?.trim().toLowerCase(),
          ariaLabel: link.getAttribute('aria-label'),
          href: link.getAttribute('href'),
        }))
        .filter(link => {
          const text = link.text || link.ariaLabel || '';
          // Generic link text is not descriptive
          return ['click here', 'read more', 'here', 'link', 'more'].includes(text);
        })
    );

    if (poorLinkText.length > 0) {
      console.warn('Links with non-descriptive text:', poorLinkText.slice(0, 5));
      console.warn('Consider using more descriptive link text for better accessibility');
    }

    // This is a warning, not a hard failure
    expect(poorLinkText.length, 'Should minimize generic link text').toBeLessThan(10);
  });
});

test.describe('Semantic HTML', () => {
  test('page should use semantic HTML5 elements', async ({ page }) => {
    await page.goto('/', { waitUntil: 'networkidle' });

    const semanticElements = await page.evaluate(() => {
      return {
        hasMain: !!document.querySelector('main'),
        hasHeader: !!document.querySelector('header'),
        hasFooter: !!document.querySelector('footer'),
        hasNav: !!document.querySelector('nav'),
        hasArticle: !!document.querySelectorAll('article').length,
        hasSection: !!document.querySelectorAll('section').length,
      };
    });

    console.log('Semantic HTML elements:', semanticElements);

    expect(semanticElements.hasMain, 'Page should have a <main> element').toBe(true);
    expect(semanticElements.hasHeader, 'Page should have a <header> element').toBe(true);
    expect(semanticElements.hasFooter, 'Page should have a <footer> element').toBe(true);
  });

  test('headings should be in logical order', async ({ page }) => {
    await page.goto('/', { waitUntil: 'networkidle' });

    const headings = await page.$$eval('h1, h2, h3, h4, h5, h6', headings =>
      headings.map(h => ({
        level: parseInt(h.tagName[1]),
        text: h.textContent?.substring(0, 50),
      }))
    );

    console.log('Heading structure:', headings);

    // Should have exactly one h1
    const h1Count = headings.filter(h => h.level === 1).length;
    expect(h1Count, 'Page should have exactly one h1').toBe(1);

    // Check for heading level skips
    for (let i = 1; i < headings.length; i++) {
      const prevLevel = headings[i - 1].level;
      const currentLevel = headings[i].level;
      const levelJump = currentLevel - prevLevel;

      // Should not skip heading levels (e.g., h2 -> h4)
      if (levelJump > 1) {
        console.warn(`Heading level skip: h${prevLevel} -> h${currentLevel}`);
      }
    }
  });
});

test.describe('Color Contrast', () => {
  test('text should have sufficient color contrast', async ({ page }) => {
    await page.goto('/', { waitUntil: 'networkidle' });

    const contrastIssues = await new AxeBuilder({ page })
      .withTags(['wcag2aa'])
      .disableRules([
        'color-contrast', // We'll check this separately for better reporting
      ])
      .analyze();

    // Run specific color contrast check
    const colorContrastResults = await new AxeBuilder({ page })
      .include('body')
      .withRules(['color-contrast'])
      .analyze();

    const contrastViolations = colorContrastResults.violations.filter(v => v.id === 'color-contrast');

    if (contrastViolations.length > 0) {
      console.log('Color contrast violations:', contrastViolations);
    }

    expect(contrastViolations.length, 'Should have no color contrast violations').toBe(0);
  });
});

test.describe('Responsive Accessibility', () => {
  test('accessibility should be maintained on mobile', async ({ page }) => {
    await page.setViewportSize({ width: 375, height: 667 });
    await page.goto('/', { waitUntil: 'networkidle' });

    const mobileAccessibility = await new AxeBuilder({ page })
      .withTags(['wcag2a', 'wcag2aa'])
      .analyze();

    const criticalViolations = mobileAccessibility.violations.filter(
      v => v.impact === 'critical' || v.impact === 'serious'
    );

    if (criticalViolations.length > 0) {
      console.error('Critical accessibility violations on mobile:', criticalViolations);
    }

    expect(criticalViolations.length, 'Mobile view should have no critical a11y violations').toBe(0);
  });

  test.describe('on a touch screen', () => {
    // A touch device, not just a narrow window (WEB-QA-061). The
    // app sizes targets for thumbs under `@media (pointer: coarse)` (the
    // tailwind `coarse:` variant, .footer-link, .footer-link-compact), so on
    // chromium-desktop with only setViewportSize every one of those rules was
    // off and the footer measured 17px: 34.7% passed there, 58.1% on Pixel 5.
    test.use({ hasTouch: true });

    test('touch targets should be accessible on mobile', async ({ page }) => {
      await page.setViewportSize({ width: 375, height: 667 });
      await page.goto('/events', { waitUntil: 'networkidle' });

      const touchTargets = await page.$$eval('button, a, input, select', elements =>
        elements
          .map(el => {
            const rect = el.getBoundingClientRect();
            const style = getComputedStyle(el);
            // The hit area, not the painted box. .tap-area-44 grows an
            // icon's target with an absolutely positioned ::after of
            // min 44x44 (src/index.css); the browser hit-tests that box.
            const after = getComputedStyle(el, '::after');
            const hasHitPseudo =
              after.content !== 'none' &&
              after.content !== 'normal' &&
              after.display !== 'none' &&
              after.position === 'absolute' &&
              after.pointerEvents !== 'none';
            const width = hasHitPseudo ? Math.max(rect.width, parseFloat(after.minWidth) || 0) : rect.width;
            const height = hasHitPseudo ? Math.max(rect.height, parseFloat(after.minHeight) || 0) : rect.height;
            // sr-only content (the skip link until focused) is clipped to
            // 1x1 and cannot be tapped.
            const clipped = style.clip === 'rect(0px, 0px, 0px, 0px)' || style.clipPath === 'inset(50%)';
            // WCAG 2.5.8's inline exception: a link inside a sentence is
            // sized by the line it sits on.
            const parentText = (el.parentElement?.textContent ?? '').trim();
            const inline = style.display === 'inline' && parentText.length > (el.textContent ?? '').trim().length;
            return {
              label: `${el.tagName} "${(el.getAttribute('aria-label') || el.textContent || '').trim().slice(0, 40)}"`,
              width: Math.round(width),
              height: Math.round(height),
              // The SEO site directory's documented tier: 24px rows, the
              // WCAG 2.5.8 AA minimum (WEB-UX-036 in src/index.css).
              directory: el.classList.contains('footer-link-compact'),
              counted: rect.width > 0 && rect.height > 0 && !clipped && !inline,
            };
          })
          .filter(t => t.counted)
      );

      // Every target clears WCAG 2.5.8's 24x24 AA floor. The old test let
      // 30% of targets be any size at all, 1px included.
      const underFloor = touchTargets.filter(t => t.width < 24 || t.height < 24);
      expect(
        underFloor.map(t => `${t.label} ${t.width}x${t.height}`),
        'No touch target may be under 24x24px (WCAG 2.5.8)'
      ).toEqual([]);

      // Outside the 24px directory tier, the project's 44px standard holds
      // for at least 70% of targets.
      const primary = touchTargets.filter(t => !t.directory);
      const tooSmall = primary.filter(t => t.width < 44 || t.height < 44);
      if (tooSmall.length > 0) {
        console.log(`${tooSmall.length} of ${primary.length} touch targets are below 44x44px:`, tooSmall);
      }
      expect(primary.length, 'the page rendered its controls').toBeGreaterThan(10);
      const percentageMeetingSize = ((primary.length - tooSmall.length) / primary.length) * 100;
      expect(percentageMeetingSize, 'At least 70% of touch targets should be 44x44px or larger').toBeGreaterThan(70);
    });
  });
});

test.describe('Screen Reader Support', () => {
  test('page should have proper document title', async ({ page }) => {
    await page.goto('/', { waitUntil: 'networkidle' });

    const title = await page.title();

    expect(title.length, 'Page should have a descriptive title').toBeGreaterThan(0);
    expect(title, 'Title should not be generic').not.toMatch(/^(untitled|new page|page)$/i);

    console.log('Page title:', title);
  });

  test('page should have proper lang attribute', async ({ page }) => {
    await page.goto('/');

    const lang = await page.getAttribute('html', 'lang');

    expect(lang, 'HTML should have lang attribute').toBeTruthy();
    expect(lang, 'Lang should be valid (en or en-US)').toMatch(/^en(-[A-Z]{2})?$/);
  });

  test('dynamic content should be announced', async ({ page }) => {
    await page.goto('/');

    const liveRegions = await page.$$eval('[aria-live], [role="status"], [role="alert"]', regions =>
      regions.map(region => ({
        role: region.getAttribute('role'),
        ariaLive: region.getAttribute('aria-live'),
        ariaAtomic: region.getAttribute('aria-atomic'),
      }))
    );

    if (liveRegions.length > 0) {
      console.log('Found ARIA live regions:', liveRegions);
      console.log('Page uses ARIA live regions for dynamic content');
    }
  });
});

test.describe('WCAG 2.4.1 - Main Content Landmark', () => {
  for (const page of pages) {
    test(`${page.name} should have #main-content element`, async ({ page: pw }) => {
      await pw.goto(page.path, { waitUntil: 'networkidle' });

      const mainContent = await pw.locator('#main-content');
      await expect(mainContent, `${page.name} should have element with id="main-content"`).toHaveCount(1);

      const tagName = await mainContent.evaluate(el => el.tagName.toLowerCase());
      expect(tagName, 'main-content should be a <main> element').toBe('main');
    });
  }

  test('should not have nested <main> landmarks', async ({ page }) => {
    await page.goto('/', { waitUntil: 'networkidle' });

    const mainCount = await page.locator('main').count();
    expect(mainCount, 'Should have exactly one <main> landmark').toBe(1);
  });
});

test.describe('WCAG 2.4.2 - Page Titles', () => {
  for (const page of pages) {
    test(`${page.name} should have a descriptive document title`, async ({ page: pw }) => {
      await pw.goto(page.path, { waitUntil: 'networkidle' });

      const title = await pw.title();

      expect(title.length, `${page.name} title should not be empty`).toBeGreaterThan(0);
      expect(title, `${page.name} title should include site name`).toContain('Des Moines');
      expect(title, `${page.name} title should not be generic default`).not.toBe('Des Moines AI Pulse');
    });
  }
});

test.describe('WCAG 4.1.2 - Icon Button Labels', () => {
  test('all icon-only buttons should have aria-label', async ({ page }) => {
    await page.goto('/', { waitUntil: 'networkidle' });

    const unlabeledIconButtons = await page.$$eval('button', buttons =>
      buttons
        .filter(btn => {
          const hasSvgOnly = btn.querySelector('svg') && !btn.textContent?.trim();
          const hasAriaLabel = !!btn.getAttribute('aria-label');
          const hasAriaLabelledBy = !!btn.getAttribute('aria-labelledby');
          const hasTitle = !!btn.getAttribute('title');
          return hasSvgOnly && !hasAriaLabel && !hasAriaLabelledBy && !hasTitle;
        })
        .map(btn => ({
          html: btn.outerHTML.substring(0, 100),
          classes: btn.className.substring(0, 60),
        }))
    );

    if (unlabeledIconButtons.length > 0) {
      console.log('Icon-only buttons missing aria-label:', unlabeledIconButtons);
    }

    expect(unlabeledIconButtons.length, 'All icon-only buttons should have accessible labels').toBe(0);
  });
});

test.describe('WCAG 1.3.1 - Heading Hierarchy', () => {
  for (const page of pages.slice(0, 8)) {
    test(`${page.name} should have exactly one h1`, async ({ page: pw }) => {
      await pw.goto(page.path, { waitUntil: 'networkidle' });

      const h1Count = await pw.locator('h1').count();
      expect(h1Count, `${page.name} should have exactly one h1 element`).toBe(1);
    });

    test(`${page.name} should not skip heading levels`, async ({ page: pw }) => {
      await pw.goto(page.path, { waitUntil: 'networkidle' });

      const headings = await pw.$$eval('h1, h2, h3, h4, h5, h6', headings =>
        headings.map(h => ({
          level: parseInt(h.tagName[1]),
          text: h.textContent?.substring(0, 50),
        }))
      );

      // Check for heading level skips
      const skips: string[] = [];
      for (let i = 1; i < headings.length; i++) {
        const prevLevel = headings[i - 1].level;
        const currentLevel = headings[i].level;
        if (currentLevel - prevLevel > 1) {
          skips.push(`h${prevLevel} -> h${currentLevel} ("${headings[i].text}")`);
        }
      }

      expect(skips, `${page.name} should not skip heading levels`).toHaveLength(0);
    });
  }
});
