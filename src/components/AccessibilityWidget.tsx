import { useLocation } from 'react-router-dom';
import { useState, useRef, useEffect, useCallback, lazy, Suspense } from 'react';
import { Accessibility, X } from 'lucide-react';
import { cn } from '@/lib/utils';
import { useAccessibilityPreferences } from '@/contexts/AccessibilityContext';
// Not useAccessibility: this widget is mounted at the app root, and that hook
// (focus trap, list navigation, reduced motion) would ride along into the
// entry chunk for this one function (WEB-PERF-066).
import { announceToScreenReader } from '@/lib/announce';
import { OPEN_ACCESSIBILITY_SETTINGS, isFormPage } from '@/lib/accessibilitySettings';

/**
 * The panel is the whole weight of this feature - Switch, Button, Link and
 * eleven more lucide icons - and it opens only when someone taps the button
 * below. The widget is mounted at the app root, so before this split every
 * visitor downloaded all of it on every page (WEB-PERF-020).
 *
 * React.lazy fetches on RENDER, not on mount, and the panel renders only while
 * isOpen - so nothing is requested until the button is pressed.
 */
const AccessibilityPanel = lazy(() => import('@/components/AccessibilityPanel'));

export function AccessibilityWidget() {
  const [isOpen, setIsOpen] = useState(false);
  const panelRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  /** What opened the panel when it wasn't the floating button. */
  const returnFocusRef = useRef<HTMLElement | null>(null);
  const { hasCustomPreferences } = useAccessibilityPreferences();
  const hiddenOnPhones = isFormPage(useLocation().pathname);

  const handleToggle = useCallback(() => {
    setIsOpen(prev => {
      const next = !prev;
      announceToScreenReader(
        next ? 'Accessibility settings panel opened' : 'Accessibility settings panel closed',
        'polite'
      );
      return next;
    });
  }, []);

  const handleClose = useCallback(() => {
    setIsOpen(false);
    (returnFocusRef.current ?? triggerRef.current)?.focus();
    returnFocusRef.current = null;
    announceToScreenReader('Accessibility settings panel closed', 'polite');
  }, []);

  // The mobile menu and /auth open the panel through this event.
  useEffect(() => {
    const open = (e: Event) => {
      returnFocusRef.current = (e as CustomEvent<{ returnFocusTo: HTMLElement | null }>).detail?.returnFocusTo ?? null;
      setIsOpen(true);
      announceToScreenReader('Accessibility settings panel opened', 'polite');
    };
    window.addEventListener(OPEN_ACCESSIBILITY_SETTINGS, open);
    return () => window.removeEventListener(OPEN_ACCESSIBILITY_SETTINGS, open);
  }, []);

  // Close on Escape key
  useEffect(() => {
    if (!isOpen) return;

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        handleClose();
      }
    };

    document.addEventListener('keydown', handleKeyDown);
    return () => document.removeEventListener('keydown', handleKeyDown);
  }, [isOpen, handleClose]);

  // Close when clicking outside
  useEffect(() => {
    if (!isOpen) return;

    const handleClick = (e: MouseEvent) => {
      if (
        panelRef.current &&
        !panelRef.current.contains(e.target as Node) &&
        triggerRef.current &&
        !triggerRef.current.contains(e.target as Node)
      ) {
        handleClose();
      }
    };

    document.addEventListener('mousedown', handleClick);
    return () => document.removeEventListener('mousedown', handleClick);
  }, [isOpen, handleClose]);

  // Focus-on-open lives in the panel, not here. The ref is empty at the moment
  // isOpen flips true - the lazy chunk has not resolved and the panel has not
  // mounted yet - so an effect keyed on isOpen would silently never focus
  // anything, which is exactly the kind of a11y regression a code split
  // introduces without any visible symptom.

  return (
    <>
      {/* Floating trigger button */}
      <button
        ref={triggerRef}
        onClick={handleToggle}
        aria-expanded={isOpen}
        aria-controls="a11y-panel"
        aria-label={isOpen ? 'Close accessibility settings' : 'Open accessibility settings'}
        className={cn(
          'fixed bottom-20 left-4 z-[9998] lg:bottom-6',
          // On a phone the cookie banner's buttons sit where this button does,
          // and this one is on top (z-[9998] over z-[60]). Step aside while
          // the banner is up; CookieConsentBanner sets data-consent-open.
          'max-sm:[html[data-consent-open]_&]:hidden',
          // On a detail page it covered the sticky Reserve/Tickets bar's first
          // button (WEB-UX-081). Lifted above the bar; see index.css.
          'above-sticky-cta',
          // Below lg, never over a form: gone on the pages that are one, and
          // on any page while a text field has focus (index.css). The mobile
          // menu opens the same panel.
          'yield-to-text-field',
          hiddenOnPhones && 'max-lg:hidden',
          // At z-[9998] it drew undimmed over every Radix dialog and sheet
          // (z-50), the mobile menu included. Radix's scroll lock marks
          // <body> while one is open; the panel below is not a Radix modal.
          '[body[data-scroll-locked]_&]:hidden',
          // A Radix popover does not lock scrolling, so the filter lists on
          // /restaurants opened under it and it covered an option. Popover
          // content has role=dialog; a tooltip does not and leaves this alone.
          '[body:has(>[data-radix-popper-content-wrapper]>[role=dialog])_&]:hidden',
          'h-12 w-12 rounded-full shadow-lg',
          'bg-primary text-primary-foreground',
          'flex items-center justify-center',
          'transition-transform duration-200 hover:scale-110',
          'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2',
          hasCustomPreferences && 'ring-2 ring-secondary ring-offset-2 ring-offset-background'
        )}
      >
        {isOpen ? (
          <X className="h-5 w-5" aria-hidden="true" />
        ) : (
          <Accessibility className="h-5 w-5" aria-hidden="true" />
        )}
      </button>

      {/* Settings panel, fetched on first open. No fallback: a spinner in the
          corner of the screen for a chunk this small is more distracting than
          the brief nothing. */}
      {isOpen && (
        <Suspense fallback={null}>
          <AccessibilityPanel panelRef={panelRef} onClose={handleClose} />
        </Suspense>
      )}
    </>
  );
}
