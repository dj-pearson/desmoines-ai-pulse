import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

/**
 * WEB-BE-055: public.teams (/sports and /sports/:slug) could only be changed
 * by migration. The editor must write the NOT NULL columns, keep a team's URL
 * (TEAM_ALIASES is keyed by slug), and not drop a sport the list lacks.
 */

const save = vi.fn();
const list = vi.fn();
vi.mock("@/hooks/useAdminTeams", () => ({
  useAdminTeams: () => list(),
  useSaveTeam: () => ({ mutateAsync: save, isPending: false }),
}));
vi.mock("@/hooks/useAdminSeasonalGuides", () => ({
  isDuplicateSlugError: (e: { code?: string }) => e?.code === "23505",
}));
vi.mock("@/lib/errorHandler", () => ({ handleError: vi.fn() }));
vi.mock("@/lib/toast", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

import { TeamManager } from "@/components/admin/TeamManager";
import { buildTeamRow, emptyTeamForm, sportOptions, TEAM_SPORTS } from "@/lib/teamForm";

const CUBS = {
  id: "tm1",
  name: "Iowa Cubs",
  slug: "iowa-cubs",
  sport: "Baseball",
  league: "Triple-A (MiLB)",
  venue_name: "Principal Park",
  logo_url: null,
  website: "https://www.milb.com/iowa",
  schedule_url: null,
  description: "The Triple-A affiliate of the Chicago Cubs.",
};

const RUGBY = {
  ...CUBS,
  id: "tm2",
  name: "Des Moines Rugby",
  slug: "des-moines-rugby",
  sport: "Rugby",
  league: "Midwest Rugby",
  venue_name: null,
  website: null,
  description: null,
};

beforeAll(() => {
  // Radix Select reads these on open; jsdom has none of them.
  const proto = window.HTMLElement.prototype as unknown as Record<string, unknown>;
  proto.hasPointerCapture ??= () => false;
  proto.releasePointerCapture ??= () => undefined;
  proto.scrollIntoView ??= () => undefined;
});

beforeEach(() => {
  save.mockReset();
  list.mockReturnValue({ data: [CUBS, RUGBY], isLoading: false, error: null });
});

describe("TeamManager", () => {
  it("lists teams with their public path", () => {
    render(<TeamManager />);
    const row = screen.getByText("Iowa Cubs").closest("tr") as HTMLElement;
    expect(within(row).getByText("/sports/iowa-cubs")).toBeInTheDocument();
    expect(within(row).getByText("Triple-A (MiLB)")).toBeInTheDocument();
    expect(within(row).getByText("Principal Park")).toBeInTheDocument();
  });

  it("edits a team and keeps its slug", async () => {
    save.mockResolvedValue(undefined);
    const user = userEvent.setup();
    render(<TeamManager />);
    await user.click(screen.getByRole("button", { name: "Edit Iowa Cubs" }));
    expect(screen.getByLabelText("Slug")).toBeDisabled();
    await user.type(screen.getByLabelText("Schedule URL"), "https://www.milb.com/iowa/schedule");
    await user.click(screen.getByRole("button", { name: "Save" }));
    expect(save).toHaveBeenCalledTimes(1);
    const { id, row } = save.mock.calls[0][0];
    expect(id).toBe("tm1");
    expect(row).toEqual({
      name: "Iowa Cubs",
      slug: "iowa-cubs",
      sport: "Baseball",
      league: "Triple-A (MiLB)",
      venue_name: "Principal Park",
      logo_url: null,
      website: "https://www.milb.com/iowa",
      schedule_url: "https://www.milb.com/iowa/schedule",
      description: "The Triple-A affiliate of the Chicago Cubs.",
    });
    expect(row).not.toHaveProperty("venue_id");
  });

  it("keeps a sport the list has no entry for", async () => {
    save.mockResolvedValue(undefined);
    const user = userEvent.setup();
    render(<TeamManager />);
    await user.click(screen.getByRole("button", { name: "Edit Des Moines Rugby" }));
    await user.click(screen.getByRole("button", { name: "Save" }));
    expect(save.mock.calls[0][0].row.sport).toBe("Rugby");
  });

  it("refuses a new team with no sport or league", async () => {
    const user = userEvent.setup();
    render(<TeamManager />);
    await user.click(screen.getByRole("button", { name: /new team/i }));
    await user.type(screen.getByLabelText("Name"), "Iowa Demon Hawks");
    expect(screen.getByLabelText("Slug")).toHaveValue("iowa-demon-hawks");
    await user.click(screen.getByRole("button", { name: "Save" }));
    expect(save).not.toHaveBeenCalled();
    const alerts = screen.getAllByRole("alert").map((a) => a.textContent);
    expect(alerts).toContain("Sport is required.");
    expect(alerts.some((t) => t?.startsWith("League is required"))).toBe(true);
  });

  it("refuses a schedule link that is not a full URL", async () => {
    const user = userEvent.setup();
    render(<TeamManager />);
    await user.click(screen.getByRole("button", { name: "Edit Iowa Cubs" }));
    await user.type(screen.getByLabelText("Schedule URL"), "milb.com/iowa/schedule");
    await user.click(screen.getByRole("button", { name: "Save" }));
    expect(save).not.toHaveBeenCalled();
    expect(screen.getByRole("alert")).toHaveTextContent(/full https:\/\/ URL/);
  });

  it("creates a team through the sport list, and shows a slug clash on the slug field", async () => {
    save.mockRejectedValueOnce({ code: "23505" }).mockResolvedValueOnce(undefined);
    const user = userEvent.setup();
    render(<TeamManager />);
    await user.click(screen.getByRole("button", { name: /new team/i }));
    await user.type(screen.getByLabelText("Name"), "Iowa Cubs");
    await user.type(screen.getByLabelText("League"), "Triple-A (MiLB)");
    fireEvent.keyDown(screen.getByRole("combobox", { name: "Sport" }), { key: "Enter" });
    const listbox = await screen.findByRole("listbox");
    fireEvent.click(within(listbox).getByRole("option", { name: "Baseball" }));
    await user.click(screen.getByRole("button", { name: "Save" }));
    expect(save.mock.calls[0][0]).toEqual({
      id: undefined,
      row: expect.objectContaining({ name: "Iowa Cubs", slug: "iowa-cubs", sport: "Baseball", league: "Triple-A (MiLB)" }),
    });
    expect(await screen.findByText("Another team already uses this slug.")).toBeInTheDocument();
  });
});

describe("teamForm", () => {
  it("builds a row with optional fields as null", () => {
    const built = buildTeamRow({
      ...emptyTeamForm(),
      name: " Iowa Wild ",
      slug: "iowa-wild",
      sport: "Hockey",
      league: "AHL",
      venue_name: "  ",
    });
    expect(built.errors).toEqual({});
    expect(built.row).toEqual({
      name: "Iowa Wild",
      slug: "iowa-wild",
      sport: "Hockey",
      league: "AHL",
      venue_name: null,
      logo_url: null,
      website: null,
      schedule_url: null,
      description: null,
    });
  });

  it("refuses a slug that is not URL-safe", () => {
    const built = buildTeamRow({ ...emptyTeamForm(), name: "X", slug: "Iowa Wild", sport: "Hockey", league: "AHL" });
    expect(built.row).toBeNull();
    expect(built.errors.slug).toMatch(/lowercase/);
  });

  it("offers the known sports, plus the row's own", () => {
    expect(sportOptions("Baseball")).toEqual(TEAM_SPORTS);
    expect(sportOptions("")).toEqual(TEAM_SPORTS);
    expect(sportOptions("Rugby")).toEqual([...TEAM_SPORTS, "Rugby"]);
  });
});
