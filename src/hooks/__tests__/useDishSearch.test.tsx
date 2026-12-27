import type { ReactNode } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderHook, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const rpc = vi.fn();
vi.mock("@/integrations/supabase/client", () => ({ supabase: { rpc: (...args: unknown[]) => rpc(...args) } }));

const { useDishSearch } = await import("@/hooks/useDishSearch");

function run(term: string) {
  const client = new QueryClient();
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
  return renderHook(() => useDishSearch(term, { debounceMs: 0 }), { wrapper });
}
const row = (id: string, status: string | null) => ({
  restaurant_id: id,
  restaurant_data: { id, name: id, status },
  item_name: "Pho tai",
  section_name: "Soups",
  price: "13",
  captured_at: "2026-10-11T18:00:00Z",
  match_count: 4,
});

beforeEach(() => rpc.mockReset());

describe("useDishSearch", () => {
  it("asks search_dishes and drops places nobody can eat at today", async () => {
    rpc.mockResolvedValue({ data: [row("a", "open"), row("b", "opening_soon"), row("c", null)], error: null });
    const { result } = run(" pho ");
    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(rpc).toHaveBeenCalledWith("search_dishes", { p_query: "pho", p_limit: 200 });
    expect(result.current.matches.map((m) => [m.restaurant_id, m.match_count])).toEqual([["a", 4], ["c", 4]]);
  });

  it("a failed request is an error, not an empty answer", async () => {
    rpc.mockResolvedValue({ data: null, error: { code: "57014", message: "timeout" } });
    const { result } = run("pho");
    await waitFor(() => expect(result.current.isError).toBe(true));
    expect(result.current.isSuccess).toBe(false);
    expect(result.current.isUnavailable).toBe(false);
  });

  it.each(["PGRST202", "42883"])("a missing function (%s) is unavailable, not an error", async (code) => {
    rpc.mockResolvedValue({ data: null, error: { code, message: "no function" } });
    const { result } = run("pho");
    await waitFor(() => expect(result.current.isUnavailable).toBe(true));
    expect(result.current.isError).toBe(false);
  });

  it("asks nothing under three letters", () => {
    run("ph");
    expect(rpc).not.toHaveBeenCalled();
  });
});
