import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { SpriteIcon } from "@/components/ui/SpriteIcon";
import ShareDialog, { type ShareKind } from "@/components/ShareDialog";
import {
  recordSharePromptDismissed,
  subscribeSharePrompt,
  takePendingSharePrompt,
  tryClaimSharePrompt,
} from "@/lib/sharePrompt";

export const SHARE_PROMPT_TEXT = "Send this to whoever's coming";

interface ShareTarget {
  title: string;
  description: string;
  url: string;
  kind?: ShareKind;
  /** Id of the shared row; ShareDialog records it with the share (WEB-SHARE-001). */
  itemId?: string;
  onShare?: () => void;
}

export interface SharePromptProps {
  /** sharePromptKey(kind, id); the key the intent control requests. */
  itemKey: string;
  /** Open the existing ShareDialog for this item. */
  share?: ShareTarget;
  /**
   * For items whose share is not ShareDialog (a trip's share link). Used when
   * `share` is absent.
   */
  onSend?: () => void;
  /** Lead-in shown before the button. */
  lead?: string;
  className?: string;
}

/**
 * WEB-SHARE-010. A one-line inline offer to share, shown right after the
 * person saved this item, added it to a calendar or generated it, and only
 * when the frequency cap in @/lib/sharePrompt allows. Not a modal and it never
 * takes focus: it sits in reading order after the control that asked for it
 * and is announced through a polite live region that is always mounted, so
 * the insertion is heard.
 */
export function SharePrompt({ itemKey, share, onSend, lead = "Going?", className }: SharePromptProps) {
  const [visible, setVisible] = useState(false);

  useEffect(() => {
    // A new item starts hidden: an offer shown for the previous key must not
    // carry over to this one (the planner reuses one prompt across trips).
    // A request made just before this mounted (the trip planner generates,
    // then switches to the itinerary tab) still shows it.
    setVisible(takePendingSharePrompt(itemKey) && tryClaimSharePrompt(itemKey));
    return subscribeSharePrompt((requested) => {
      if (requested !== itemKey) return;
      takePendingSharePrompt(itemKey);
      if (tryClaimSharePrompt(itemKey)) setVisible(true);
    });
  }, [itemKey]);

  const dismiss = () => {
    recordSharePromptDismissed(itemKey);
    setVisible(false);
  };

  const sendButton = (
    <Button type="button" size="sm" className="min-h-11" aria-label={SHARE_PROMPT_TEXT}>
      <SpriteIcon name="share-2" className="mr-2 h-4 w-4" />
      {SHARE_PROMPT_TEXT}
    </Button>
  );

  return (
    <div aria-live="polite" className={className} data-testid="share-prompt-region">
      {visible && (share || onSend) && (
        <div className="flex flex-wrap items-center gap-2 rounded-xl bg-muted px-3 py-2 text-sm">
          <span className="text-foreground">{lead}</span>
          {share ? (
            <ShareDialog
              title={share.title}
              description={share.description}
              url={share.url}
              kind={share.kind}
              itemId={share.itemId}
              onShare={share.onShare}
              trigger={sendButton}
            />
          ) : (
            <Button type="button" size="sm" className="min-h-11" onClick={onSend}>
              <SpriteIcon name="share-2" className="mr-2 h-4 w-4" />
              {SHARE_PROMPT_TEXT}
            </Button>
          )}
          <Button type="button" variant="ghost" size="sm" className="min-h-11" onClick={dismiss}>
            Not now
          </Button>
        </div>
      )}
    </div>
  );
}
