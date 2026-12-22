import { useId } from "react";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { addCentralDays } from "@/lib/timezone";
import { formatCampaignDate } from "@/lib/campaignDisplay";
import type { NewsletterIssue } from "@/hooks/useNewsletterOffer";

interface NewsletterIssuePickerProps {
  issues: NewsletterIssue[];
  /** The chosen issue, yyyy-MM-dd. */
  value: string | null;
  onChange: (date: string) => void;
  problem: string | null;
}

/** The digest goes out once a week, so this lists Tuesdays instead of a calendar. */
export function NewsletterIssuePicker({ issues, value, onChange, problem }: NewsletterIssuePickerProps) {
  const id = useId();
  const chosen = value && issues.some((issue) => issue.date === value && issue.open) ? value : "";

  return (
    <div className="mt-3 max-w-sm space-y-1.5">
      <Label htmlFor={id}>Issue date</Label>
      <Select value={chosen} onValueChange={onChange}>
        <SelectTrigger id={id} className="min-h-11" aria-describedby={problem ? `${id}-problem` : undefined}>
          <SelectValue placeholder="Pick a Tuesday" />
        </SelectTrigger>
        <SelectContent>
          {issues.map((issue) => (
            <SelectItem key={issue.date} value={issue.date} disabled={!issue.open}>
              {formatCampaignDate(issue.date)}
              {issue.open ? "" : " (sold)"}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      {problem && (
        <p id={`${id}-problem`} role="alert" className="text-sm font-medium text-destructive">
          {problem}
        </p>
      )}
      {chosen && (
        <p className="text-sm">
          Upload your logo and copy by {formatCampaignDate(addCentralDays(chosen, -1), "MMMM d")} so review can finish
          before the issue goes out.
        </p>
      )}
    </div>
  );
}
