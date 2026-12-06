import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

/**
 * WEB-BE-055: public.meeting_venues (the /group-travel cards) could only be
 * changed by migration, and its RLS had no UPDATE policy. The editor must
 * write values the CHECK constraints accept, keep a venue's slug, and never
 * write the columns it has no control for.
 */

const save = vi.fn();
const list = vi.fn();
vi.mock("@/hooks/useAdminMeetingVenues", () => ({
  useAdminMeetingVenues: () => list(),
  useSaveMeetingVenue: () => ({ mutateAsync: save, isPending: false }),
}));
vi.mock("@/hooks/useAdminSeasonalGuides", () => ({
  isDuplicateSlugError: (e: { code?: string }) => e?.code === "23505",
}));
vi.mock("@/integrations/supabase/client", () => ({ supabase: {} }));
vi.mock("@/lib/errorHandler", () => ({ handleError: vi.fn() }));
vi.mock("@/lib/toast", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

import { MeetingVenueManager } from "@/components/admin/MeetingVenueManager";

const EVENTS_CENTER = {
  id: "mv1",
  name: "Iowa Events Center",
  slug: "iowa-events-center",
  venue_type: "conference_center",
  max_capacity: 15000,
  sq_footage: 225000,
  catering: "in_house",
  av_equipment: true,
  website: null,
  description: "Iowa's premier convention facility.",
};

beforeEach(() => {
  save.mockReset();
  list.mockReturnValue({ data: [EVENTS_CENTER], isLoading: false, error: null });
});

describe("MeetingVenueManager", () => {
  it("lists venues with labelled type, capacity and catering", () => {
    render(<MeetingVenueManager />);
    const row = screen.getByText("Iowa Events Center").closest("tr") as HTMLElement;
    expect(within(row).getByText("Conference Center")).toBeInTheDocument();
    expect(within(row).getByText("15,000")).toBeInTheDocument();
    expect(within(row).getByText("In-House Catering")).toBeInTheDocument();
  });

  it("creates a venue with a slug from the name and typed columns", async () => {
    save.mockResolvedValue(undefined);
    const user = userEvent.setup();
    render(<MeetingVenueManager />);
    await user.click(screen.getByRole("button", { name: /new meeting venue/i }));
    await user.type(screen.getByLabelText("Name"), "Salisbury House");
    expect(screen.getByLabelText("Slug")).toHaveValue("salisbury-house");
    await user.type(screen.getByLabelText("Maximum capacity (people)"), "1,200");
    await user.type(screen.getByLabelText("Website"), "https://salisburyhouse.org");
    await user.click(screen.getByLabelText("A/V equipment on site"));
    await user.click(screen.getByRole("button", { name: "Save" }));
    expect(save).toHaveBeenCalledTimes(1);
    const { id, row } = save.mock.calls[0][0];
    expect(id).toBeUndefined();
    // Exactly the card columns: nothing for min_capacity, amenities, contact_email,
    // image_url or coordinates, so an edit cannot blank them.
    expect(row).toEqual({
      name: "Salisbury House",
      slug: "salisbury-house",
      venue_type: null,
      catering: null,
      max_capacity: 1200,
      sq_footage: null,
      av_equipment: true,
      website: "https://salisburyhouse.org",
      description: null,
    });
  });

  it("edits an existing venue with its slug fixed and values carried over", async () => {
    save.mockResolvedValue(undefined);
    const user = userEvent.setup();
    render(<MeetingVenueManager />);
    await user.click(screen.getByRole("button", { name: "Edit Iowa Events Center" }));
    expect(screen.getByLabelText("Slug")).toBeDisabled();
    const capacity = screen.getByLabelText("Maximum capacity (people)");
    expect(capacity).toHaveValue("15000");
    await user.clear(capacity);
    await user.type(capacity, "16980");
    await user.click(screen.getByRole("button", { name: "Save" }));
    const { id, row } = save.mock.calls[0][0];
    expect(id).toBe("mv1");
    expect(row).toMatchObject({
      venue_type: "conference_center",
      catering: "in_house",
      max_capacity: 16980,
      sq_footage: 225000,
      av_equipment: true,
    });
  });

  it("refuses a capacity that is not a whole number and a non-URL website", async () => {
    const user = userEvent.setup();
    render(<MeetingVenueManager />);
    await user.click(screen.getByRole("button", { name: "Edit Iowa Events Center" }));
    const capacity = screen.getByLabelText("Maximum capacity (people)");
    await user.clear(capacity);
    await user.type(capacity, "about 500");
    await user.type(screen.getByLabelText("Website"), "iowaeventscenter.com");
    await user.click(screen.getByRole("button", { name: "Save" }));
    expect(save).not.toHaveBeenCalled();
    expect(screen.getByText(/whole number of people/i)).toBeInTheDocument();
    expect(screen.getByText(/full https:\/\/ URL/i)).toBeInTheDocument();
  });

  it("shows a duplicate slug against the slug field", async () => {
    save.mockRejectedValue({ code: "23505" });
    const user = userEvent.setup();
    render(<MeetingVenueManager />);
    await user.click(screen.getByRole("button", { name: /new meeting venue/i }));
    await user.type(screen.getByLabelText("Name"), "Iowa Events Center");
    await user.click(screen.getByRole("button", { name: "Save" }));
    expect(await screen.findByText("Another meeting venue already uses this slug.")).toBeInTheDocument();
  });
});

describe("meeting_venues RLS", () => {
  it("has an admin UPDATE policy in some migration, since the editor updates rows", () => {
    const dir = join(process.cwd(), "supabase", "migrations");
    const sql = readdirSync(dir)
      .filter((f) => f.endsWith(".sql"))
      .map((f) => readFileSync(join(dir, f), "utf8"))
      .join("\n");
    const update = /CREATE POLICY\s+"[^"]+"\s+ON\s+public\.meeting_venues\s+FOR\s+UPDATE[\s\S]*?WITH CHECK\s*\(\s*EXISTS\s*\(SELECT 1 FROM public\.user_roles/i;
    expect(sql).toMatch(update);
    // Counter-check: the regex does not match the INSERT-only policy the table started with.
    const original = readFileSync(join(dir, "20260228000007_create_meeting_venues_and_rfps.sql"), "utf8");
    expect(original).not.toMatch(update);
  });
});
