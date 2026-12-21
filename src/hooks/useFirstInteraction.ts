import { useSyncExternalStore } from "react";

/**
 * True once the visitor has scrolled, tapped, clicked or pressed a key in this
 * page load, and from then on for every component that asks.
 *
 * For reads that add nothing to the first screen's job, such as the share
 * count next to the Share button. Gating them on interaction keeps them out of
 * the first-view request budget (tests/events-request-budget.spec.ts), and a
 * visitor who bounces costs no request at all.
 */
const EVENTS = ["scroll", "pointerdown", "keydown", "touchstart", "wheel"] as const;

let interacted = false;
const listeners = new Set<() => void>();

function markInteracted() {
  if (interacted) return;
  interacted = true;
  for (const type of EVENTS) window.removeEventListener(type, markInteracted, true);
  listeners.forEach((l) => l());
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  if (!interacted && listeners.size === 1) {
    for (const type of EVENTS) window.addEventListener(type, markInteracted, { capture: true, passive: true });
  }
  return () => {
    listeners.delete(listener);
    if (!interacted && listeners.size === 0) {
      for (const type of EVENTS) window.removeEventListener(type, markInteracted, true);
    }
  };
}

export function useFirstInteraction(): boolean {
  return useSyncExternalStore(
    subscribe,
    () => interacted,
    () => false,
  );
}

/** Test-only: forget an earlier interaction. */
export function resetFirstInteractionForTests() {
  interacted = false;
}
