import { SpriteIcon } from "@/components/ui/SpriteIcon";

interface LastUpdatedBadgeProps {
  updatedAt?: string;
  className?: string;
}

function getRelativeTime(dateStr: string): string {
  const now = Date.now();
  const updated = new Date(dateStr).getTime();
  const diffMs = now - updated;
  const diffMin = Math.floor(diffMs / (1000 * 60));
  const diffHours = Math.floor(diffMs / (1000 * 60 * 60));
  const diffDays = Math.floor(diffMs / (1000 * 60 * 60 * 24));
  const diffWeeks = Math.floor(diffDays / 7);
  const diffMonths = Math.floor(diffDays / 30);

  if (diffMin < 1) return "Just now";
  if (diffMin < 60) return `${diffMin} minute${diffMin !== 1 ? "s" : ""} ago`;
  if (diffHours < 24) return `${diffHours} hour${diffHours !== 1 ? "s" : ""} ago`;
  if (diffDays === 1) return "Yesterday";
  if (diffDays < 7) return `${diffDays} days ago`;
  if (diffWeeks === 1) return "Last week";
  if (diffWeeks < 5) return `${diffWeeks} weeks ago`;
  if (diffMonths === 1) return "Last month";
  return `${diffMonths} months ago`;
}

/**
 * When the row last changed, and nothing more. Enrichment and backfills set
 * updated_at too, so it is not evidence that anyone checked the listing.
 */
export function LastUpdatedBadge({ updatedAt, className = "" }: LastUpdatedBadgeProps) {
  if (!updatedAt) return null;

  return (
    <div className={`flex items-center gap-1.5 text-xs text-muted-foreground ${className}`}>
      <SpriteIcon name="clock" className="h-3.5 w-3.5" />
      <span>Last updated: {getRelativeTime(updatedAt)}</span>
    </div>
  );
}
