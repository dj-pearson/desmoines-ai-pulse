import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";

/** LEAP-003: a verified venue owner gets the embed code for their venue, and nobody else does. */

const claims = vi.hoisted(() => vi.fn());
vi.mock("@/hooks/useMyBusinessClaims", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/hooks/useMyBusinessClaims")>()),
  useMyBusinessClaims: claims,
  useListingSearch: () => ({ data: undefined, isLoading: false, isError: false }),
}));
vi.mock("@/hooks/useAuth", () => ({ useAuth: () => ({ user: { id: "u1" } }) }));
vi.mock("@/components/business/ListingStatsPanel", () => ({ ListingStatsPanel: () => null }));

import { YourListings } from "@/components/business/YourListings";

const ID = "07ac8dc5-3092-497e-bdbf-fd0c4dbc2786";

function show(claim: Record<string, unknown>) {
  const listing = { name: "Val Air Ballroom", href: null, values: {} };
  claims.mockReturnValue({
    data: [{ id: "c1", listing_type: "venue", listing_id: ID, status: "verified", method: "admin", listing, ...claim }],
  });
  render(<MemoryRouter><YourListings /></MemoryRouter>);
}
const code = () => screen.queryByLabelText<HTMLTextAreaElement>("Embed code for Val Air Ballroom");

describe("the venue embed code", () => {
  beforeEach(() => vi.clearAllMocks());

  it("copies the iframe for this venue in the chosen colors", async () => {
    const user = userEvent.setup();
    const writeText = vi.spyOn(navigator.clipboard, "writeText").mockResolvedValue();
    show({});
    await user.selectOptions(screen.getByLabelText("Colors"), "dark");
    await user.click(screen.getByRole("button", { name: "Copy code" }));

    const src = `https://desmoinesinsider.com/embed/venue/${ID}?theme=dark`;
    expect(writeText).toHaveBeenCalledWith(expect.stringContaining(`<iframe src="${src}"`));
    expect(code()?.value).toBe(writeText.mock.calls[0][0]);
    expect(screen.getByRole("link", { name: "Preview" })).toHaveAttribute("href", src);
    expect(screen.getByText("Code copied.")).toBeInTheDocument();
  });

  it("selects the code when the browser refuses to copy", async () => {
    const user = userEvent.setup();
    vi.spyOn(navigator.clipboard, "writeText").mockRejectedValue(new Error("denied"));
    show({});
    await user.click(screen.getByRole("button", { name: "Copy code" }));

    expect(screen.getByText(/The code is selected/)).toBeInTheDocument();
    expect(code()).toHaveFocus();
    expect(code()?.selectionEnd).toBe(code()?.value.length);
  });

  it("is not offered on a pending venue claim or on a restaurant", () => {
    show({ status: "pending" });
    show({ listing_type: "restaurant" });
    expect(screen.getAllByText("Val Air Ballroom")).toHaveLength(2);
    expect(code()).toBeNull();
  });
});
