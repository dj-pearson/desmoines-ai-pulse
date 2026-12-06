import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

/**
 * WEB-BE-055: public.curated_itineraries (/itineraries and /itineraries/:slug)
 * could only be changed by migration. The editor must keep an itinerary's URL,
 * write stops in the order shown with order = position, carry through stop keys
 * it does not edit (entity_id), and stay inside the duration CHECK.
 */

const save = vi.fn();
const remove = vi.fn();
const list = vi.fn();
vi.mock("@/hooks/useAdminItineraries", () => ({
  useAdminItineraries: () => list(),
  useSaveItinerary: () => ({ mutateAsync: save, isPending: false }),
  useDeleteItinerary: () => ({ mutateAsync: remove, isPending: false }),
}));
vi.mock("@/hooks/useAdminSeasonalGuides", () => ({
  isDuplicateSlugError: (e: { code?: string }) => e?.code === "23505",
}));
vi.mock("@/integrations/supabase/client", () => ({ supabase: {} }));
vi.mock("@/lib/errorHandler", () => ({ handleError: vi.fn() }));
vi.mock("@/lib/toast", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

import { ItineraryManager } from "@/components/admin/ItineraryManager";
import { buildItineraryRow, emptyItineraryForm, emptyStop, moveStop } from "@/lib/itineraryForm";

const DATE_DAY = {
  id: "it1",
  title: "Perfect Date Day",
  slug: "date-day",
  description: "A romantic day.",
  duration: "full-day",
  theme: "romance",
  cover_image: null,
  stops: [
    // Stored out of order on purpose: the form must show them by `order`.
    { order: 2, entity_type: "attraction", name: "Botanical Garden", description: "", time_suggestion: "12:00 PM", tips: "" },
    { order: 1, entity_type: "restaurant", name: "Kitchen Collective", description: "Brunch.", time_suggestion: "10:00 AM", tips: "", entity_id: "r-42" },
  ],
  seo_title: null,
  seo_description: null,
  is_published: true,
  updated_at: "2026-02-28T00:00:00Z",
};

const DRAFT = { ...DATE_DAY, id: "it2", title: "Winter Draft", slug: "winter-draft", stops: [], is_published: false };

beforeEach(() => {
  save.mockReset();
  remove.mockReset();
  list.mockReturnValue({ data: [DATE_DAY, DRAFT], isLoading: false, error: null });
});

describe("ItineraryManager", () => {
  it("lists itineraries with path, stop count and status; drafts get no view link", () => {
    render(<ItineraryManager />);
    const row = screen.getByText("Perfect Date Day").closest("tr") as HTMLElement;
    expect(within(row).getByText("/itineraries/date-day")).toBeInTheDocument();
    expect(within(row).getByText("Romance")).toBeInTheDocument();
    expect(within(row).getByText("2")).toBeInTheDocument();
    expect(within(row).getByText("Published")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "View Perfect Date Day" })).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "View Winter Draft" })).toBeNull();
  });

  it("edits an itinerary: keeps the slug, reorders stops and keeps entity_id", async () => {
    save.mockResolvedValue(undefined);
    const user = userEvent.setup();
    render(<ItineraryManager />);
    await user.click(screen.getByRole("button", { name: "Edit Perfect Date Day" }));
    expect(screen.getByLabelText("Slug")).toBeDisabled();
    // Shown by `order`, so Kitchen Collective is stop 1.
    expect(screen.getByLabelText("Stop 1 name")).toHaveValue("Kitchen Collective");
    await user.click(screen.getByRole("button", { name: "Move stop 2 up" }));
    expect(screen.getByLabelText("Stop 1 name")).toHaveValue("Botanical Garden");
    await user.click(screen.getByRole("button", { name: "Save" }));

    expect(save).toHaveBeenCalledTimes(1);
    const { id, row } = save.mock.calls[0][0];
    expect(id).toBe("it1");
    expect(row.slug).toBe("date-day");
    expect(row.stops.map((s: { name: string; order: number }) => [s.order, s.name])).toEqual([
      [1, "Botanical Garden"],
      [2, "Kitchen Collective"],
    ]);
    expect(row.stops[1].entity_id).toBe("r-42");
  });

  it("creates an itinerary with a slug from the title and refuses a stop without a name", async () => {
    save.mockResolvedValue(undefined);
    const user = userEvent.setup();
    render(<ItineraryManager />);
    await user.click(screen.getByRole("button", { name: "New itinerary" }));
    await user.type(screen.getByLabelText("Title"), "Rainy Day & Museums");
    expect(screen.getByLabelText("Slug")).toHaveValue("rainy-day-and-museums");
    await user.click(screen.getByRole("button", { name: "Save" }));
    expect(save).not.toHaveBeenCalled();
    expect(screen.getByText("Each stop needs a name.")).toBeInTheDocument();

    await user.type(screen.getByLabelText("Stop 1 name"), "Des Moines Art Center");
    await user.selectOptions(screen.getByLabelText("Duration"), "half-day");
    await user.click(screen.getByRole("button", { name: "Save" }));
    expect(save).toHaveBeenCalledTimes(1);
    const { id, row } = save.mock.calls[0][0];
    expect(id).toBeUndefined();
    expect(row).toMatchObject({ slug: "rainy-day-and-museums", duration: "half-day", is_published: false });
    expect(row.stops).toEqual([
      { order: 1, entity_type: "attraction", name: "Des Moines Art Center", description: "", time_suggestion: "", tips: "" },
    ]);
  });

  it("shows a duplicate slug on the slug field", async () => {
    save.mockRejectedValue({ code: "23505" });
    const user = userEvent.setup();
    render(<ItineraryManager />);
    await user.click(screen.getByRole("button", { name: "New itinerary" }));
    await user.type(screen.getByLabelText("Title"), "Perfect Date Day");
    await user.clear(screen.getByLabelText("Slug"));
    await user.type(screen.getByLabelText("Slug"), "date-day");
    await user.type(screen.getByLabelText("Stop 1 name"), "Centro");
    await user.click(screen.getByRole("button", { name: "Save" }));
    expect(await screen.findByText("Another itinerary already uses this slug.")).toBeInTheDocument();
  });

  it("deletes only after confirming", async () => {
    remove.mockResolvedValue(undefined);
    const user = userEvent.setup();
    render(<ItineraryManager />);
    await user.click(screen.getByRole("button", { name: "Delete Winter Draft" }));
    expect(remove).not.toHaveBeenCalled();
    await user.click(screen.getByRole("button", { name: "Delete" }));
    expect(remove).toHaveBeenCalledWith("it2");
  });
});

describe("buildItineraryRow", () => {
  const valid = () => ({
    ...emptyItineraryForm(),
    title: "Date Day",
    slug: "date-day",
    stops: [{ ...emptyStop(), name: "Centro", time_suggestion: "6:30 PM" }],
  });

  it("accepts a valid form", () => {
    expect(buildItineraryRow(valid()).row).not.toBeNull();
  });

  it("refuses a duration outside the CHECK list", () => {
    const built = buildItineraryRow({ ...valid(), duration: "week" });
    expect(built.row).toBeNull();
    expect(built.errors.duration).toBeTruthy();
  });

  it("refuses a time the calendar download cannot read", () => {
    const form = valid();
    form.stops[0].time_suggestion = "evening";
    const built = buildItineraryRow(form);
    expect(built.row).toBeNull();
    expect(built.errors.stopErrors?.[0]?.time_suggestion).toBeTruthy();
  });

  it("refuses to publish an itinerary with no stops but saves it as a draft", () => {
    expect(buildItineraryRow({ ...valid(), stops: [], is_published: true }).errors.stops).toBeTruthy();
    expect(buildItineraryRow({ ...valid(), stops: [], is_published: false }).row).not.toBeNull();
  });

  it("refuses a cover image that is not an http(s) URL", () => {
    expect(buildItineraryRow({ ...valid(), cover_image: "javascript:alert(1)" }).errors.cover_image).toBeTruthy();
  });

  it("moveStop leaves the list alone at the edges", () => {
    const stops = [{ ...emptyStop(), name: "a" }, { ...emptyStop(), name: "b" }];
    expect(moveStop(stops, 0, -1)).toBe(stops);
    expect(moveStop(stops, 1, 1)).toBe(stops);
    expect(moveStop(stops, 1, -1).map((s) => s.name)).toEqual(["b", "a"]);
  });
});
