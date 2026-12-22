import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";

/**
 * LEAP-003: /submit-event tells an approved venue organizer that their events
 * publish directly, and tells nobody else.
 */

const claims = vi.hoisted(() => ({ current: undefined as unknown[] | undefined }));

vi.mock("@/hooks/useAuth", () => ({ useAuth: () => ({ user: { id: "u1" }, isLoading: false }) }));
vi.mock("@/hooks/useMyBusinessClaims", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/hooks/useMyBusinessClaims")>()),
  useMyBusinessClaims: () => ({ data: claims.current }),
}));
vi.mock("@/hooks/useUserSubmittedEvents", () => ({
  useSubmitEvent: () => ({ mutateAsync: vi.fn() }),
  useUpdateEvent: () => ({ mutateAsync: vi.fn() }),
}));
vi.mock("@/hooks/useMediaUpload", () => ({
  useMediaUpload: () => ({ upload: vi.fn(), isUploading: false, progress: 0, error: null }),
}));
vi.mock("@/components/business/BusinessLayout", () => ({
  BusinessLayout: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}));
vi.mock("@/components/SEOHead", () => ({ default: () => null }));

import SubmitEvent from "@/pages/SubmitEvent";
// The page lazy-loads this; importing it here keeps the cold load out of the waits.
import "@/components/EventSubmissionForm";

const claim = (over: Record<string, unknown> = {}) => ({
  id: "c1",
  listing_type: "venue",
  listing_id: "k1",
  status: "verified",
  method: "admin",
  listing: { name: "Hoyt Sherman Place", href: null, values: {} },
  ...over,
});

const page = () => (
  <MemoryRouter>
    <SubmitEvent />
  </MemoryRouter>
);
const venueField = () => screen.findByLabelText(/^Venue/);

beforeEach(() => {
  claims.current = undefined;
});

describe("/submit-event for a venue organizer", () => {
  it("names the venue and fills it in when the claims arrive after the form", async () => {
    const { rerender } = render(page());
    expect(await venueField()).toHaveValue("");

    claims.current = [claim()];
    rerender(page());

    await waitFor(async () => expect(await venueField()).toHaveValue("Hoyt Sherman Place"));
    expect(screen.getByText(/approved organizer for Hoyt Sherman Place/)).toBeInTheDocument();
  });

  it("does not replace a venue already typed", async () => {
    const { rerender } = render(page());
    await userEvent.type(await venueField(), "Water Works Park");
    claims.current = [claim()];
    rerender(page());

    await screen.findByText(/approved organizer/);
    expect(await venueField()).toHaveValue("Water Works Park");
  });

  it.each([
    ["verified by email domain only", { method: "email_domain" }],
    ["still pending", { status: "pending" }],
    ["a restaurant", { listing_type: "restaurant" }],
  ])("promises nothing when the claim is %s", async (_name, over) => {
    claims.current = [claim(over)];
    render(page());

    expect(await venueField()).toHaveValue("");
    expect(screen.queryByText(/approved organizer/)).not.toBeInTheDocument();
  });
});
