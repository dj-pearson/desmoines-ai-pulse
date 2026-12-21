import { useShareCount } from "@/hooks/useShareCount";
import { shareCountLabel, type ShareTarget } from "@/lib/shareTracking";

interface ShareCountNoteProps {
  target: ShareTarget | null | undefined;
  className?: string;
}

/**
 * "Shared N times" next to a detail page's Share button (WEB-SHARE-007).
 * Renders nothing below SHARE_COUNT_DISPLAY_MIN, while loading, and when the
 * count could not be read.
 */
export function ShareCountNote({ target, className }: ShareCountNoteProps) {
  const { data, isError } = useShareCount(target);
  const label = isError ? null : shareCountLabel(data);
  if (!label) return null;
  return (
    <span
      className={`inline-flex items-center text-sm text-muted-foreground ${className ?? ""}`}
      data-testid="share-count-note"
    >
      {label}
    </span>
  );
}
