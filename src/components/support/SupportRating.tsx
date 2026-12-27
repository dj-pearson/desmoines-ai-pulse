import { useEffect, useId, useRef, useState } from "react";
import { AlertTriangle, Loader2, Star } from "lucide-react";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { supabase } from "@/integrations/supabase/client";
import { readFunctionFailure } from "@/lib/edgeFunctionFailure";
import { handleError } from "@/lib/errorHandler";
import { cn } from "@/lib/utils";

const MAX_COMMENT_LENGTH = 1000;
const SCORES = [1, 2, 3, 4, 5];

interface CsatResponse {
  alreadyRated?: boolean;
  commentSaved?: boolean;
  reEscalated?: boolean;
}

interface SupportRatingProps {
  ticketId: string;
  /** 1 to 5 from a one-tap link: recorded at once. */
  tappedScore?: number;
  onRated?: () => void;
}

/**
 * Rate a resolved support request, on /csat and inside its thread.
 *
 * The score and the comment are saved separately when they arrive separately:
 * a one-tap link records the score on arrival, and the comment box stays open
 * after it, because that is when people have something to add.
 */
export function SupportRating({ ticketId, tappedScore, onRated }: SupportRatingProps) {
  const tapped = tappedScore && SCORES.includes(tappedScore) ? tappedScore : 0;
  const [score, setScore] = useState(tapped);
  const [comment, setComment] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const [rated, setRated] = useState<CsatResponse | null>(null);
  const [commentState, setCommentState] = useState<"open" | "saved" | "refused">("open");
  const id = useId();
  const autoSubmitted = useRef(false);

  const submit = async (withScore: number) => {
    if (withScore < 1 || submitting) return;
    const text = comment.trim();
    setSubmitting(true);
    setFailure(null);
    try {
      const { data, error } = await supabase.functions.invoke<CsatResponse>("support-csat-submit", {
        body: { ticketId, score: withScore, comment: text || undefined },
      });
      if (error) throw error;
      const result = data ?? {};
      // On a ticket rated before now, only commentSaved says the comment took.
      if (text) setCommentState(result.alreadyRated && !result.commentSaved ? "refused" : "saved");
      setRated((previous) => previous ?? result);
      onRated?.();
    } catch (error) {
      handleError(error, { component: "SupportRating", action: "submit" });
      const status = (error as { context?: { status?: number } } | null)?.context?.status;
      if (status === 403) setFailure("This request belongs to a different account. Sign in with that one to rate it.");
      else if (status === 404) setFailure("We couldn't find that support request.");
      else setFailure((await readFunctionFailure(error, "That didn't save. Please try again.")).message);
    } finally {
      setSubmitting(false);
    }
  };

  useEffect(() => {
    if (!tapped || autoSubmitted.current) return;
    autoSubmitted.current = true;
    void submit(tapped);
    // One submission per link, whatever re-renders later.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const status = !rated
    ? ""
    : commentState === "saved"
      ? "Thanks. We have your rating and your comment."
      : commentState === "refused"
        ? "This request already has a comment, so the new one wasn't added."
        : rated.alreadyRated
          ? "You've already rated this request. You can still add a comment."
          : `Thanks. You rated this ${score} out of 5.`;

  return (
    <div className="space-y-4">
      {!rated && (
        <fieldset disabled={submitting}>
          <legend className="mb-1 text-sm font-medium">How did we do, from 1 to 5?</legend>
          <div className="flex gap-1">
            {SCORES.map((n) => (
              <label
                key={n}
                className="flex h-11 w-11 cursor-pointer items-center justify-center rounded-md has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-ring"
              >
                <input
                  type="radio"
                  name={`${id}-score`}
                  value={n}
                  checked={score === n}
                  onChange={() => setScore(n)}
                  className="sr-only"
                />
                <Star
                  className={cn("h-7 w-7", n <= score ? "fill-primary text-primary" : "text-muted-foreground")}
                  aria-hidden="true"
                />
                <span className="sr-only">{`${n} star${n > 1 ? "s" : ""}`}</span>
              </label>
            ))}
          </div>
        </fieldset>
      )}

      <div role="status" className="space-y-1 text-sm empty:hidden">
        {status && <p className="font-medium">{status}</p>}
        {rated?.reEscalated && <p className="text-muted-foreground">Sorry it fell short. A person will take another look.</p>}
      </div>

      {commentState === "open" && (
        <>
          <div className="space-y-2">
            <Label htmlFor={`${id}-comment`}>{rated ? "Add a comment (optional)" : "Comment (optional)"}</Label>
            <Textarea
              id={`${id}-comment`}
              value={comment}
              onChange={(e) => setComment(e.target.value)}
              maxLength={MAX_COMMENT_LENGTH}
              rows={3}
            />
          </div>
          <Button
            type="button"
            className="min-h-11 w-full sm:w-auto"
            disabled={submitting || score < 1 || (rated !== null && !comment.trim())}
            onClick={() => void submit(score)}
          >
            {submitting && <Loader2 className="mr-2 h-4 w-4 animate-spin motion-reduce:animate-none" aria-hidden="true" />}
            {failure ? "Try again" : rated ? "Send comment" : "Send rating"}
          </Button>
        </>
      )}

      {failure && (
        <Alert variant="destructive">
          <AlertTriangle className="h-4 w-4" aria-hidden="true" />
          <AlertDescription>{failure}</AlertDescription>
        </Alert>
      )}
    </div>
  );
}
