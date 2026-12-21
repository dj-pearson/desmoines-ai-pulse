import { beforeEach, describe, expect, it } from "vitest";
import { storage } from "@/lib/safeStorage";
import {
  SHARE_PROMPT_STORAGE_KEY,
  SHARE_PROMPT_WEEKLY_CAP,
  SHARE_PROMPT_WINDOW_MS,
  SHARE_PROMPT_REQUEST_TTL_MS,
  canShowSharePrompt,
  readSharePromptState,
  recordSharePromptDismissed,
  requestSharePrompt,
  resetSharePromptBusForTests,
  subscribeSharePrompt,
  takePendingSharePrompt,
  tryClaimSharePrompt,
} from "@/lib/sharePrompt";

const DAY = 24 * 60 * 60 * 1000;
const T0 = Date.UTC(2026, 11, 1, 18);

beforeEach(() => {
  storage.remove(SHARE_PROMPT_STORAGE_KEY);
  resetSharePromptBusForTests();
});

describe("share prompt frequency cap", () => {
  it("shows a fresh item, and never the same item twice", () => {
    expect(canShowSharePrompt("event:a", T0)).toBe(true);
    expect(tryClaimSharePrompt("event:a", T0)).toBe(true);
    expect(canShowSharePrompt("event:a", T0 + 1)).toBe(false);
    // Still refused long after the weekly window has rolled over.
    expect(tryClaimSharePrompt("event:a", T0 + 60 * DAY)).toBe(false);
    // Counter-assertion: another item is still allowed.
    expect(canShowSharePrompt("event:b", T0 + 1)).toBe(true);
  });

  it(`allows ${SHARE_PROMPT_WEEKLY_CAP} prompts in a rolling week, then refuses`, () => {
    for (let i = 0; i < SHARE_PROMPT_WEEKLY_CAP; i++) {
      expect(tryClaimSharePrompt(`event:${i}`, T0 + i * DAY)).toBe(true);
    }
    expect(tryClaimSharePrompt("event:next", T0 + 3 * DAY)).toBe(false);
    // Just before the first one ages out: still capped.
    expect(canShowSharePrompt("event:next", T0 + SHARE_PROMPT_WINDOW_MS - 1)).toBe(false);
    // Once it has: one slot frees up, and only one.
    expect(tryClaimSharePrompt("event:next", T0 + SHARE_PROMPT_WINDOW_MS)).toBe(true);
    expect(canShowSharePrompt("event:other", T0 + SHARE_PROMPT_WINDOW_MS)).toBe(false);
  });

  it("persists in safeStorage under its own key", () => {
    tryClaimSharePrompt("trip:x", T0);
    const stored = storage.get<{ shown: Record<string, number> }>(SHARE_PROMPT_STORAGE_KEY);
    expect(stored?.shown["trip:x"]).toBe(T0);
  });

  it("remembers a dismissal", () => {
    recordSharePromptDismissed("event:d");
    expect(readSharePromptState().dismissed).toEqual(["event:d"]);
    expect(canShowSharePrompt("event:d", T0)).toBe(false);
    // A dismissal is not a showing, so it costs nothing against the week.
    expect(canShowSharePrompt("event:e", T0)).toBe(true);
  });

  it("treats malformed stored state as nothing shown", () => {
    storage.set(SHARE_PROMPT_STORAGE_KEY, { shown: { "event:a": "yesterday" }, dismissed: "no" });
    expect(readSharePromptState()).toEqual({ shown: {}, dismissed: [] });
    storage.setString(SHARE_PROMPT_STORAGE_KEY, "{not json");
    expect(canShowSharePrompt("event:a", T0)).toBe(true);
  });
});

describe("share prompt request bus", () => {
  it("delivers a request to subscribers", () => {
    const seen: string[] = [];
    const off = subscribeSharePrompt((key) => seen.push(key));
    requestSharePrompt("event:a", T0);
    off();
    requestSharePrompt("event:b", T0);
    expect(seen).toEqual(["event:a"]);
  });

  it("keeps a request briefly for a prompt that mounts after it, consumed once", () => {
    requestSharePrompt("trip:t", T0);
    // Another key neither gets it nor consumes it.
    expect(takePendingSharePrompt("trip:other", T0 + 1)).toBe(false);
    expect(takePendingSharePrompt("trip:t", T0 + 100)).toBe(true);
    expect(takePendingSharePrompt("trip:t", T0 + 101)).toBe(false);

    requestSharePrompt("trip:t", T0);
    expect(takePendingSharePrompt("trip:t", T0 + SHARE_PROMPT_REQUEST_TTL_MS)).toBe(false);
  });
});
