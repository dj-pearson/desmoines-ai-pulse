/** A menu that fails to load is not a menu we never captured. */
import type { ReactNode } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { HelmetProvider } from "react-helmet-async";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

let answer: { data: unknown; error: { message: string } | null };
vi.mock("@/integrations/supabase/client", () => {
  const chain: Record<string, unknown> = {};
  for (const m of ["select", "eq", "order", "limit"]) chain[m] = () => chain;
  chain.maybeSingle = () => Promise.resolve(answer);
  return { supabase: { from: () => chain } };
});

const { RestaurantMenuSection } = await import("@/components/RestaurantMenuSection");

function Wrapper({ children }: { children: ReactNode }) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return (
    <HelmetProvider>
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    </HelmetProvider>
  );
}
const show = (menuUrl?: string) =>
  render(
    <Wrapper>
      <RestaurantMenuSection restaurantId="r1" restaurantName="Test Diner" menuUrl={menuUrl} />
    </Wrapper>,
  );

beforeEach(() => {
  answer = { data: null, error: { message: "timeout" } };
});
afterEach(cleanup);

it("says the menu didn't load, links to their own, and Retry asks again", async () => {
  show("https://diner.example/menu");
  expect(await screen.findByText("We couldn't load the menu.")).toBeTruthy();
  expect(screen.queryByText(/haven't captured/)).toBeNull();
  expect(screen.getByRole("link", { name: /Menu \(on their site\)/ }).getAttribute("href")).toBe("https://diner.example/menu");

  answer = { data: null, error: null };
  fireEvent.click(screen.getByRole("button", { name: "Retry" }));
  expect(await screen.findByText(/We haven't captured Test Diner's menu/)).toBeTruthy();
});

it("offers Retry with no menu link when the listing has none", async () => {
  show();
  expect(await screen.findByRole("button", { name: "Retry" })).toBeTruthy();
  expect(screen.queryByRole("link")).toBeNull();
});
