import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";

type User = { id: string; email: string; user_metadata: Record<string, unknown> };
const auth: { user: User | null } = { user: null };
vi.mock("@/hooks/useAuth", () => ({ useAuth: () => auth }));
const row: { profile: { first_name: string | null; last_name: string | null } | null } = { profile: null };
vi.mock("@/hooks/useProfile", () => ({ useProfile: () => row }));
vi.mock("@/components/SEOHead", () => ({ default: () => null }));
vi.mock("@/hooks/useContactForm", () => ({ useContactForm: () => ({ submitContactForm: vi.fn(), loading: false }) }));
vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });

import Contact from "@/pages/Contact";

const page = () => (
  <MemoryRouter>
    <Contact />
  </MemoryRouter>
);
const name = () => screen.getByLabelText(/^Name/);
const email = () => screen.getByLabelText(/^Email/);

beforeEach(() => {
  auth.user = null;
  row.profile = null;
});

describe("contact form prefill", () => {
  it.each([
    [{ full_name: "Ada Lovelace" }, "Ada Lovelace"],
    [{ first_name: "Ada", last_name: "Lovelace" }, "Ada Lovelace"],
    [{ first_name: "Ada" }, "Ada"],
    [{}, ""],
  ])("fills from %o when the session arrives after the page", (user_metadata, expected) => {
    const { rerender } = render(page());
    expect(name()).toHaveValue("");
    auth.user = { id: "u1", email: "ada@example.com", user_metadata };
    rerender(page());
    expect(name()).toHaveValue(expected);
    expect(email()).toHaveValue("ada@example.com");
  });

  it("does not replace what was typed first", async () => {
    const { rerender } = render(page());
    await userEvent.type(name(), "Someone else");
    auth.user = { id: "u1", email: "ada@example.com", user_metadata: { full_name: "Ada" } };
    rerender(page());
    expect(name()).toHaveValue("Someone else");
    expect(email()).toHaveValue("ada@example.com");
  });

  it("falls back to the name on the profile, which arrives last", () => {
    auth.user = { id: "u1", email: "ada@example.com", user_metadata: {} };
    const { rerender } = render(page());
    expect(name()).toHaveValue("");
    row.profile = { first_name: "Ada", last_name: "Lovelace" };
    rerender(page());
    expect(name()).toHaveValue("Ada Lovelace");
  });

  it("prefers the account's own name, and never fills over a cleared field", async () => {
    auth.user = { id: "u1", email: "ada@example.com", user_metadata: { full_name: "Ada L." } };
    row.profile = { first_name: "Ada", last_name: "Lovelace" };
    const { rerender } = render(page());
    expect(name()).toHaveValue("Ada L.");
    await userEvent.clear(name());
    row.profile = { first_name: "Augusta", last_name: null };
    rerender(page());
    expect(name()).toHaveValue("");
  });
});
