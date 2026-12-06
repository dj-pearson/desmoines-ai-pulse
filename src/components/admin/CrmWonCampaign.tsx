import { Button } from "@/components/ui/button";
import type { CrmOpportunity } from "@/hooks/useCrm";

interface CrmWonCampaignProps {
  opportunity: CrmOpportunity;
  /** The board could not read the campaign match; say so instead of "none yet". */
  matchUnavailable: boolean;
  disabled: boolean;
  onLink: (campaignId: string, name: string) => void;
}

/**
 * What a won deal became (AOS-PROSPECT-007). crm-console matches campaigns
 * that sponsor the account's listing; the closer confirms the right one, and
 * the opportunity's campaign_id is set server-side after the same check.
 */
export function CrmWonCampaign({ opportunity, matchUnavailable, disabled, onLink }: CrmWonCampaignProps) {
  if (opportunity.campaign_id) {
    return <p className="mt-1 text-xs font-medium text-green-600">campaign linked</p>;
  }
  // An older crm-console sends no suggestions at all: show nothing rather
  // than claim the business has not started a campaign.
  if (opportunity.campaign_suggestions === undefined) return null;
  if (matchUnavailable) {
    return <p className="mt-1 text-xs text-muted-foreground">Campaign match unavailable right now.</p>;
  }
  const suggestions = opportunity.campaign_suggestions;
  if (suggestions.length === 0) {
    return <p className="mt-1 text-xs text-muted-foreground">No campaign on their listing yet.</p>;
  }
  return (
    <div className="mt-1 space-y-1">
      <p className="text-xs text-muted-foreground">
        {suggestions.length === 1 ? "A campaign sponsors their listing:" : "Campaigns sponsor their listing:"}
      </p>
      {suggestions.slice(0, 3).map((c) => (
        <div key={c.campaign_id} className="flex items-center justify-between gap-1 text-xs">
          <span className="min-w-0 truncate">
            {c.name} <span className="text-muted-foreground">({c.status.replace(/_/g, " ")})</span>
          </span>
          <Button
            size="sm"
            variant="outline"
            className="h-6 shrink-0 px-2 text-xs"
            disabled={disabled}
            aria-label={`Link ${c.name} to this deal`}
            onClick={() => onLink(c.campaign_id, c.name)}
          >
            Link
          </Button>
        </div>
      ))}
    </div>
  );
}
