import { useState } from "react";
import { Users } from "lucide-react";
import ShareDialog from "@/components/ShareDialog";
import { Button, type ButtonProps } from "@/components/ui/button";
import { useOptionalAuthState } from "@/contexts/AuthContext";
import { useCreateSharePoll, type SharePollTargetType } from "@/hooks/useSharePoll";
import { BRAND } from "@/lib/brandConfig";
import { askWhosInErrorMessage, sharePollTitle, sharePollUrl } from "@/lib/sharePollView";
import { toast } from "@/lib/toast";

/**
 * "Ask who's in" (WEB-SHARE-006). For a signed-in user on an event page or
 * their own trip: creates a "Who's in?" poll through create_share_poll and
 * opens the share dialog with the /in/:code link. Renders nothing signed out,
 * since only an account can own a poll.
 *
 * One poll per mount: a second click reopens the dialog with the same link
 * rather than starting a second poll that splits the votes.
 */
export interface AskWhosInButtonProps {
  targetType: SharePollTargetType;
  targetId: string;
  /** The event or plan title; the poll is "Who's in for <title>?". */
  title: string;
  size?: ButtonProps["size"];
  className?: string;
}

export function AskWhosInButton({ targetType, targetId, title, size, className }: AskWhosInButtonProps) {
  const auth = useOptionalAuthState();
  const createPoll = useCreateSharePoll();
  const [code, setCode] = useState<string | null>(null);
  const [open, setOpen] = useState(false);

  if (!auth?.user) return null;

  const pollTitle = sharePollTitle(title);

  const handleOpenChange = (next: boolean) => {
    if (!next) {
      setOpen(false);
      return;
    }
    if (code) {
      setOpen(true);
      return;
    }
    if (createPoll.isPending) return;
    createPoll.mutate(
      { targetType, targetId, title },
      {
        onSuccess: (newCode) => {
          setCode(newCode);
          setOpen(true);
        },
        onError: (error) => {
          // SharePollError reports unknown failures itself.
          toast.error(askWhosInErrorMessage(error));
        },
      },
    );
  };

  return (
    <ShareDialog
      kind="poll"
      campaign="poll"
      title={pollTitle}
      itemName={title}
      itemId={targetId}
      description="Tap In, Maybe or Out. No account needed."
      url={code ? sharePollUrl(code, BRAND.baseUrl) : ""}
      open={open}
      onOpenChange={handleOpenChange}
      triggerLabel={`Ask who's in for ${title}`}
      trigger={
        <Button
          variant="outline"
          size={size}
          className={className}
          disabled={createPoll.isPending}
          aria-busy={createPoll.isPending || undefined}
        >
          <Users className="mr-2 h-4 w-4" aria-hidden="true" />
          {createPoll.isPending ? "Starting poll..." : "Ask who's in"}
        </Button>
      }
    />
  );
}
