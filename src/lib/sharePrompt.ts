/**
 * WEB-SHARE-010: ask to share right after someone decides to go (saved an
 * event, added it to a calendar, generated a trip), and only then.
 *
 * Two halves:
 * - a frequency cap kept in safeStorage: at most once per item, ever, and at
 *   most SHARE_PROMPT_WEEKLY_CAP prompts in any rolling 7 days per browser;
 * - a tiny request bus. The control that saw the intent (FavoriteButton,
 *   AddToCalendarMenu, the trip planner) calls requestSharePrompt(key); a
 *   SharePrompt rendered for the same key claims it. A request nobody claims
 *   costs nothing against the cap, so a save on a list card (which has no
 *   prompt slot) does not use up the week's allowance.
 */
import { storage } from "@/lib/safeStorage";

/** New key; nothing else reads or writes it. Shape changes get a new key. */
export const SHARE_PROMPT_STORAGE_KEY = "dmi:share-prompt:v1";

export const SHARE_PROMPT_WEEKLY_CAP = 3;
export const SHARE_PROMPT_WINDOW_MS = 7 * 24 * 60 * 60 * 1000;

/** Item keys remembered for the once-per-item rule; oldest dropped first. */
const MAX_REMEMBERED_ITEMS = 300;

/** How long an unclaimed request waits for a prompt to mount (tab switch). */
export const SHARE_PROMPT_REQUEST_TTL_MS = 10_000;

export interface SharePromptState {
  /** Item key -> when its prompt was shown (epoch ms). */
  shown: Record<string, number>;
  /** Item keys whose prompt the person dismissed. */
  dismissed: string[];
}

function emptyState(): SharePromptState {
  return { shown: {}, dismissed: [] };
}

/** Read the stored state, tolerating anything malformed as "nothing shown". */
export function readSharePromptState(): SharePromptState {
  const raw = storage.get<unknown>(SHARE_PROMPT_STORAGE_KEY, null);
  if (!raw || typeof raw !== "object") return emptyState();
  const { shown, dismissed } = raw as Partial<SharePromptState>;
  const cleanShown: Record<string, number> = {};
  if (shown && typeof shown === "object") {
    for (const [key, at] of Object.entries(shown)) {
      if (typeof at === "number" && Number.isFinite(at)) cleanShown[key] = at;
    }
  }
  return {
    shown: cleanShown,
    dismissed: Array.isArray(dismissed) ? dismissed.filter((d): d is string => typeof d === "string") : [],
  };
}

function writeSharePromptState(state: SharePromptState): void {
  const entries = Object.entries(state.shown);
  const shown =
    entries.length > MAX_REMEMBERED_ITEMS
      ? Object.fromEntries(entries.sort((a, b) => b[1] - a[1]).slice(0, MAX_REMEMBERED_ITEMS))
      : state.shown;
  storage.set<SharePromptState>(SHARE_PROMPT_STORAGE_KEY, {
    shown,
    dismissed: state.dismissed.slice(-MAX_REMEMBERED_ITEMS),
  });
}

/** Prompts shown in the rolling week ending at `now`. */
export function sharePromptsShownThisWeek(state: SharePromptState, now: number): number {
  return Object.values(state.shown).filter((at) => at <= now && now - at < SHARE_PROMPT_WINDOW_MS).length;
}

/** Whether a prompt for this item may be shown now. */
export function canShowSharePrompt(itemKey: string, now: number = Date.now()): boolean {
  const state = readSharePromptState();
  if (itemKey in state.shown) return false;
  if (state.dismissed.includes(itemKey)) return false;
  return sharePromptsShownThisWeek(state, now) < SHARE_PROMPT_WEEKLY_CAP;
}

export function recordSharePromptShown(itemKey: string, now: number = Date.now()): void {
  const state = readSharePromptState();
  state.shown[itemKey] = now;
  writeSharePromptState(state);
}

export function recordSharePromptDismissed(itemKey: string): void {
  const state = readSharePromptState();
  if (!state.dismissed.includes(itemKey)) state.dismissed.push(itemKey);
  writeSharePromptState(state);
}

/**
 * Check the cap and, if it allows, count this showing. One call so two
 * prompts for the same key on one page cannot both pass the check.
 */
export function tryClaimSharePrompt(itemKey: string, now: number = Date.now()): boolean {
  if (!canShowSharePrompt(itemKey, now)) return false;
  recordSharePromptShown(itemKey, now);
  return true;
}

/* ---------------------------------------------------------------- bus --- */

type Listener = (itemKey: string) => void;
const listeners = new Set<Listener>();
let pending: { itemKey: string; at: number } | null = null;

/** Item keys, so two kinds with the same uuid space cannot collide. */
export function sharePromptKey(kind: string, id: string): string {
  return `${kind}:${id}`;
}

/** Say that the person just acted on this item with intent to go. */
export function requestSharePrompt(itemKey: string, now: number = Date.now()): void {
  pending = { itemKey, at: now };
  listeners.forEach((listener) => listener(itemKey));
}

export function subscribeSharePrompt(listener: Listener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/**
 * A request for this key made shortly before the prompt mounted (the trip
 * planner switches tabs after generating). Consumed on read.
 */
export function takePendingSharePrompt(itemKey: string, now: number = Date.now()): boolean {
  if (!pending || pending.itemKey !== itemKey) return false;
  const fresh = now - pending.at < SHARE_PROMPT_REQUEST_TTL_MS;
  pending = null;
  return fresh;
}

/** Test seam. */
export function resetSharePromptBusForTests(): void {
  listeners.clear();
  pending = null;
}
