/**
 * How the accessibility settings panel is reached on a phone.
 *
 * The floating button sits bottom-left over whatever scrolls under it. On a
 * page that is mostly a form that is a text field or the one link someone
 * needs: it covered "Type your question..." on /support and "Email me a reset
 * link" on a locked /auth. Below lg these pages have no floating button; the
 * mobile menu opens the same panel from every page, and /auth, which has no
 * menu, has the control in the page.
 */
const FORM_PAGES = new Set(["/auth", "/auth/reset-password", "/support", "/contact", "/csat", "/profile"]);

export function isFormPage(pathname: string): boolean {
  return FORM_PAGES.has(pathname.replace(/\/+$/, "") || "/");
}

export const OPEN_ACCESSIBILITY_SETTINGS = "open-accessibility-settings";

/** Opens the panel. Closing it puts focus on `returnFocusTo`. */
export function openAccessibilitySettings(returnFocusTo: HTMLElement | null) {
  window.dispatchEvent(new CustomEvent(OPEN_ACCESSIBILITY_SETTINGS, { detail: { returnFocusTo } }));
}
