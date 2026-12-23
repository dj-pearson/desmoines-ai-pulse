import { describe, it, expect, vi, beforeEach, beforeAll, afterAll } from "vitest";
import type { ReactNode } from "react";

const rpc = vi.fn();
vi.mock("@/integrations/supabase/client", () => ({
  supabase: { rpc: (...a: unknown[]) => rpc(...a) },
}));
const captureHandledError = vi.fn();
vi.mock("@/lib/errorHandler", () => ({
  captureHandledError: (...a: unknown[]) => captureHandledError(...a),
}));

const { renderHook, waitFor, act } = await import("@testing-library/react");
const { QueryClient, QueryClientProvider } = await import("@tanstack/react-query");
const { storage } = await import("@/lib/safeStorage");
const mod = await import("../useSharePoll");
const {
  useSharePoll,
  useCreateSharePoll,
  useCastSharePollVote,
  getSharePollVoterToken,
  normalizeVoterName,
  sharePollErrorKind,
  sharePollQueryKey,
  SHARE_POLL_VOTER_TOKEN_KEY,
  SHARE_POLL_VOTER_NAME_KEY,
} = mod;

function makeClient() {
  return new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
}
function wrap(client: InstanceType<typeof QueryClient>) {
  return ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
}

// ROW's expires_at is a near-future date. Pin the clock so the fixture keeps
// meaning "not yet expired" after that day passes (check-fixture-dates).
beforeAll(() => {
  vi.setSystemTime(new Date("2026-12-20T12:00:00Z"));
});
afterAll(() => {
  vi.useRealTimers();
});

const ROW = {
  code: "abc123def456",
  title: "Friday show",
  target_type: "event",
  target_id: "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa",
  created_at: "2026-12-20T00:00:00Z",
  expires_at: "2027-01-19T00:00:00Z",
  is_expired: false,
  in_count: 2,
  maybe_count: 1,
  out_count: 0,
  in_names: ["Ann", "Bob"],
  maybe_names: ["Cy"],
  out_names: [],
  my_choice: null,
  my_name: null,
};

beforeEach(() => {
  rpc.mockReset();
  captureHandledError.mockReset();
  storage.remove(SHARE_POLL_VOTER_TOKEN_KEY);
  storage.remove(SHARE_POLL_VOTER_NAME_KEY);
});

describe("voter token", () => {
  it("is generated once and reused from storage", () => {
    const first = getSharePollVoterToken();
    expect(first).toMatch(/^[A-Za-z0-9_-]{16,128}$/);
    expect(storage.getString(SHARE_POLL_VOTER_TOKEN_KEY)).toBe(first);
    expect(getSharePollVoterToken()).toBe(first);
  });

  it("replaces a stored value the server would reject", () => {
    storage.setString(SHARE_POLL_VOTER_TOKEN_KEY, "short");
    const token = getSharePollVoterToken();
    expect(token).not.toBe("short");
    expect(token).toMatch(/^[A-Za-z0-9_-]{16,128}$/);
  });
});

describe("normalizeVoterName", () => {
  it("trims, collapses whitespace, strips invisible characters and caps at 40", () => {
    expect(normalizeVoterName("  Ann\u200b \n Smith\t")).toBe("Ann Smith");
    expect(normalizeVoterName("x".repeat(100))).toHaveLength(40);
    expect(normalizeVoterName("   ")).toBe("");
    expect(normalizeVoterName(null)).toBe("");
  });

  it("keeps markup as literal text rather than removing or interpreting it", () => {
    expect(normalizeVoterName("<b>Bob</b>")).toBe("<b>Bob</b>");
  });
});

describe("sharePollErrorKind", () => {
  it("maps the migration's named errors", () => {
    expect(sharePollErrorKind({ message: "share_poll_not_found", code: "P0002" })).toBe("not_found");
    expect(sharePollErrorKind({ message: "share_poll_expired", code: "P0001" })).toBe("expired");
    expect(sharePollErrorKind({ message: "share_poll_full", code: "P0001" })).toBe("full");
    expect(sharePollErrorKind({ message: "share_poll_invalid", code: "22023" })).toBe("invalid");
    expect(sharePollErrorKind({ message: "permission denied for function create_share_poll", code: "42501" })).toBe("auth");
    expect(sharePollErrorKind({ message: "share_poll_rate", code: "P0001" })).toBe("rate_limited");
    expect(sharePollErrorKind({ message: "Could not find the function", code: "PGRST202" })).toBe("unavailable");
    expect(sharePollErrorKind({ message: "boom", code: "XX000" })).toBe("unknown");
  });
});

describe("useSharePoll", () => {
  it("calls get_share_poll with the normalized code and this browser's token, and maps the row", async () => {
    rpc.mockResolvedValue({ data: [{ ...ROW, my_choice: "in", my_name: "Ann Smith" }], error: null });
    const client = makeClient();
    const { result } = renderHook(() => useSharePoll("  ABC123DEF456 "), { wrapper: wrap(client) });
    await waitFor(() => expect(result.current.isSuccess).toBe(true));

    expect(rpc).toHaveBeenCalledWith("get_share_poll", {
      p_code: "abc123def456",
      p_voter_token: getSharePollVoterToken(),
    });
    expect(result.current.data).toEqual({
      code: "abc123def456",
      title: "Friday show",
      targetType: "event",
      targetId: ROW.target_id,
      createdAt: ROW.created_at,
      expiresAt: ROW.expires_at,
      isExpired: false,
      counts: { in: 2, maybe: 1, out: 0 },
      names: { in: ["Ann", "Bob"], maybe: ["Cy"], out: [] },
      myChoice: "in",
      myName: "Ann Smith",
    });
  });

  it("resolves to null for an unknown code", async () => {
    rpc.mockResolvedValue({ data: [], error: null });
    const { result } = renderHook(() => useSharePoll("nope"), { wrapper: wrap(makeClient()) });
    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(result.current.data).toBeNull();
  });

  it("does not query without a code", () => {
    renderHook(() => useSharePoll(""), { wrapper: wrap(makeClient()) });
    expect(rpc).not.toHaveBeenCalled();
  });

  it("surfaces a typed error and reports only unexpected ones", async () => {
    rpc.mockResolvedValue({ data: null, error: { message: "Could not find the function", code: "PGRST202" } });
    const { result } = renderHook(() => useSharePoll("abc123def456"), { wrapper: wrap(makeClient()) });
    await waitFor(() => expect(result.current.isError).toBe(true));
    expect((result.current.error as InstanceType<typeof mod.SharePollError>).kind).toBe("unavailable");
    expect(captureHandledError).not.toHaveBeenCalled();

    rpc.mockResolvedValue({ data: null, error: { message: "boom", code: "XX000" } });
    const second = renderHook(() => useSharePoll("other0000000"), { wrapper: wrap(makeClient()) });
    await waitFor(() => expect(second.result.current.isError).toBe(true));
    expect(captureHandledError).toHaveBeenCalledTimes(1);
  });
});

describe("useCreateSharePoll", () => {
  it("calls create_share_poll and returns the code", async () => {
    rpc.mockResolvedValue({ data: "abc123def456", error: null });
    const { result } = renderHook(() => useCreateSharePoll(), { wrapper: wrap(makeClient()) });
    let code: string | undefined;
    await act(async () => {
      code = await result.current.mutateAsync({
        targetType: "event",
        targetId: ROW.target_id,
        title: "  Friday \n show ",
      });
    });
    expect(code).toBe("abc123def456");
    expect(rpc).toHaveBeenCalledWith("create_share_poll", {
      p_target_type: "event",
      p_target_id: ROW.target_id,
      p_title: "Friday show",
    });
  });

  it("rejects with kind auth when the caller is signed out", async () => {
    rpc.mockResolvedValue({ data: null, error: { message: "permission denied for function create_share_poll", code: "42501" } });
    const { result } = renderHook(() => useCreateSharePoll(), { wrapper: wrap(makeClient()) });
    await expect(
      result.current.mutateAsync({ targetType: "trip", targetId: ROW.target_id, title: "Trip" }),
    ).rejects.toMatchObject({ kind: "auth" });
  });
});

describe("useCastSharePollVote", () => {
  it("upserts with the stored token, saves the name, and writes the returned poll into the cache", async () => {
    rpc.mockResolvedValue({
      data: [{ ...ROW, in_count: 3, in_names: ["Ann", "Bob", "Dee"], my_choice: "in", my_name: "Dee" }],
      error: null,
    });
    const client = makeClient();
    const { result } = renderHook(() => useCastSharePollVote("ABC123DEF456"), { wrapper: wrap(client) });
    await act(async () => {
      await result.current.mutateAsync({ choice: "in", name: "  Dee  " });
    });

    const token = getSharePollVoterToken();
    expect(rpc).toHaveBeenCalledWith("cast_share_poll_vote", {
      p_code: "abc123def456",
      p_voter_token: token,
      p_voter_name: "Dee",
      p_choice: "in",
    });
    expect(storage.getString(SHARE_POLL_VOTER_NAME_KEY)).toBe("Dee");
    const cached = client.getQueryData(sharePollQueryKey("abc123def456")) as { counts: { in: number }; myChoice: string };
    expect(cached.counts.in).toBe(3);
    expect(cached.myChoice).toBe("in");
  });

  it("a second vote from the same browser reuses the same token", async () => {
    rpc.mockResolvedValue({ data: [ROW], error: null });
    const { result } = renderHook(() => useCastSharePollVote("abc123def456"), { wrapper: wrap(makeClient()) });
    await act(async () => {
      await result.current.mutateAsync({ choice: "in", name: "Ann" });
      await result.current.mutateAsync({ choice: "out", name: "Ann" });
    });
    const tokens = rpc.mock.calls.map((c) => (c[1] as { p_voter_token: string }).p_voter_token);
    expect(tokens).toHaveLength(2);
    expect(tokens[0]).toBe(tokens[1]);
  });

  it("refuses an empty name without calling the server", async () => {
    const { result } = renderHook(() => useCastSharePollVote("abc123def456"), { wrapper: wrap(makeClient()) });
    await expect(result.current.mutateAsync({ choice: "in", name: "   " })).rejects.toMatchObject({ kind: "invalid" });
    expect(rpc).not.toHaveBeenCalled();
  });

  it("maps an expired or full poll and does not save the name", async () => {
    rpc.mockResolvedValueOnce({ data: null, error: { message: "share_poll_expired", code: "P0001" } });
    rpc.mockResolvedValueOnce({ data: null, error: { message: "share_poll_full", code: "P0001" } });
    const { result } = renderHook(() => useCastSharePollVote("abc123def456"), { wrapper: wrap(makeClient()) });
    await expect(result.current.mutateAsync({ choice: "maybe", name: "Ann" })).rejects.toMatchObject({ kind: "expired" });
    await expect(result.current.mutateAsync({ choice: "maybe", name: "Ann" })).rejects.toMatchObject({ kind: "full" });
    expect(storage.getString(SHARE_POLL_VOTER_NAME_KEY)).toBeNull();
  });
});
