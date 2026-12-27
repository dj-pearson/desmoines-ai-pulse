import { describe, it, expect, vi, beforeEach } from "vitest";
import { renderHook, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";

/**
 * An organizer's edit hid the live listing and then nothing looked at it: only
 * a first submission reached the automatic check. The order matters too. The
 * check can publish within seconds, so it may only start once the unpublish
 * has finished.
 */

const h = vi.hoisted(() => {
  const calls: string[] = [];
  let releaseUnpublish = () => {};
  const unpublish = { answer: { data: null, error: null } as { data: unknown; error: unknown } };
  const chain: Record<string, unknown> = {};
  for (const m of ["select", "update", "insert", "eq"]) chain[m] = vi.fn(() => chain);
  const row = { id: "sub-1", user_id: "owner-1", title: "Jazz in the Park", date: "2026-03-14T12:00:00Z", status: "pending" };
  chain.maybeSingle = vi.fn(async () => ({ data: row, error: null }));
  chain.single = vi.fn(async () => ({ data: row, error: null }));
  return {
    calls,
    from: vi.fn(() => chain),
    invoke: vi.fn(async (name: string) => {
      calls.push(name);
      return { data: null, error: null };
    }),
    rpc: vi.fn((name: string) => {
      calls.push(name);
      return new Promise((resolve) => {
        releaseUnpublish = () => resolve(unpublish.answer);
      });
    }),
    unpublish,
    release: () => releaseUnpublish(),
  };
});

vi.mock("@/integrations/supabase/client", () => ({
  supabase: { functions: { invoke: h.invoke }, rpc: h.rpc, from: h.from },
}));
vi.mock("@/hooks/useAuth", () => ({ useAuth: () => ({ user: { id: "owner-1", email: "o@example.com" } }) }));

import { useSubmitEvent, useUpdateEvent } from "@/hooks/useUserSubmittedEvents";

function setup<T>(hook: () => T) {
  const client = new QueryClient();
  const invalidate = vi.spyOn(client, "invalidateQueries");
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
  return { ...renderHook(hook, { wrapper }), invalidate };
}

beforeEach(() => {
  h.calls.length = 0;
});

describe("an edit goes back through review", () => {
  it("hides the listing first, then asks for the check once", async () => {
    const { result, invalidate } = setup(() => useUpdateEvent());
    const saved = result.current.mutateAsync({ id: "sub-1", title: "Jazz", status: "pending" });

    await waitFor(() => expect(h.calls).toEqual(["unpublish_submission"]));
    h.release();
    await saved;

    expect(h.calls[0]).toBe("unpublish_submission");
    expect(h.calls.filter((c) => c === "triage-event-submission")).toHaveLength(1);
    expect(h.calls.filter((c) => c === "notify-event-submission")).toHaveLength(1);
    expect(h.invoke).toHaveBeenCalledWith("triage-event-submission", { body: { submissionId: "sub-1" } });
    // Once for the save, once when the check settles.
    await waitFor(() => expect(invalidate).toHaveBeenCalledTimes(2));
  });

  it.each([
    ["a live listing it hid", { data: true, error: null }, "hidden"],
    ["no live listing", { data: false, error: null }, "not_live"],
    ["a refused call", { data: null, error: { message: "permission denied" } }, "failed"],
  ])("reports %s", async (_name, answer, listing) => {
    h.unpublish.answer = answer;
    const { result } = setup(() => useUpdateEvent());
    const saved = result.current.mutateAsync({ id: "sub-1", status: "pending" });
    await waitFor(() => expect(h.calls).toEqual(["unpublish_submission"]));
    h.release();
    expect(await saved).toMatchObject({ submission: { id: "sub-1" }, listing });
    // The edit is saved whatever happened to the listing, so it is still checked.
    expect(h.calls).toContain("triage-event-submission");
  });

  it("does neither when the edit does not ask for review", async () => {
    const { result } = setup(() => useUpdateEvent());
    await result.current.mutateAsync({ id: "sub-1", tags: ["Free"] });
    expect(h.calls).toEqual([]);
  });

  it("a first submission still asks for the check, and hides nothing", async () => {
    const { result } = setup(() => useSubmitEvent());
    await result.current.mutateAsync({ title: "Jazz in the Park" });
    expect(h.calls).toEqual(["notify-event-submission", "triage-event-submission"]);
  });
});
