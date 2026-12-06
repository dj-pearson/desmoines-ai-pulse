import { describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { CrmWonCampaign } from "@/components/admin/CrmWonCampaign";
import type { CrmOpportunity } from "@/hooks/useCrm";

/**
 * AOS-PROSPECT-007: a won card shows the campaigns crm-console matched to the
 * account's listing and links one on the closer's say-so.
 */

function won(extra: Partial<CrmOpportunity>): CrmOpportunity {
  return {
    id: "o1", name: "deal", stage: "won", value: 0, next_action: null, suggested_next_action: null,
    assigned_closer: null, onboarding_started: true, account_id: "a1", campaign_id: null,
    closed_at: null, updated_at: "2026-12-01T00:00:00Z", ...extra,
  };
}

const SUGGESTION = { campaign_id: "c1", name: "Holiday push", status: "pending_payment", created_at: "2026-12-01T00:00:00Z" };

describe("CrmWonCampaign", () => {
  it("links the suggested campaign by id", async () => {
    const onLink = vi.fn();
    render(<CrmWonCampaign opportunity={won({ campaign_suggestions: [SUGGESTION] })} matchUnavailable={false} disabled={false} onLink={onLink} />);
    expect(screen.getByText(/pending payment/)).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Link Holiday push to this deal" }));
    expect(onLink).toHaveBeenCalledWith("c1", "Holiday push");
  });

  it("says the deal is linked once campaign_id is set, and offers nothing", () => {
    render(<CrmWonCampaign opportunity={won({ campaign_id: "c1", campaign_suggestions: [SUGGESTION] })} matchUnavailable={false} disabled={false} onLink={vi.fn()} />);
    expect(screen.getByText("campaign linked")).toBeInTheDocument();
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("says 'none yet' only when the match was actually read", () => {
    const { rerender } = render(<CrmWonCampaign opportunity={won({ campaign_suggestions: [] })} matchUnavailable={false} disabled={false} onLink={vi.fn()} />);
    expect(screen.getByText("No campaign on their listing yet.")).toBeInTheDocument();
    rerender(<CrmWonCampaign opportunity={won({ campaign_suggestions: [] })} matchUnavailable disabled={false} onLink={vi.fn()} />);
    expect(screen.queryByText("No campaign on their listing yet.")).toBeNull();
    expect(screen.getByText("Campaign match unavailable right now.")).toBeInTheDocument();
  });

  it("shows nothing for an older crm-console that sends no suggestions", () => {
    const { container } = render(<CrmWonCampaign opportunity={won({})} matchUnavailable={false} disabled={false} onLink={vi.fn()} />);
    expect(container).toBeEmptyDOMElement();
  });
});
