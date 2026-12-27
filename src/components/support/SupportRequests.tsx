import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { AlertTriangle, ChevronDown, Loader2 } from "lucide-react";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";
import { Textarea } from "@/components/ui/textarea";
import { SupportRating } from "@/components/support/SupportRating";
import { useReplyToSupport, useSupportRequests } from "@/hooks/useSupportRequests";
import {
  isFinished,
  lastReplyAt,
  MAX_REPLY_LENGTH,
  requestStatus,
  requestTitle,
  type SupportRequest,
} from "@/lib/supportThread";
import { formatInCentralTime } from "@/lib/timezone";
import { cn } from "@/lib/utils";

const when = (iso: string) => `${formatInCentralTime(iso, "MMM d, h:mm a")} CT`;

const SENDER_NAME: Record<string, string> = {
  user: "You",
  agent: "Support assistant",
  admin: "Des Moines Insider",
};

interface ThreadProps {
  request: SupportRequest;
  draft: string;
  setDraft: (text: string) => void;
}

function Thread({ request, draft, setDraft }: ThreadProps) {
  // Rating a request can reopen it, which would take the comment box away
  // while somebody is using it.
  const [ratedHere, setRatedHere] = useState(false);
  const reply = useReplyToSupport();
  // The same id while the same text is retried, so a lost answer can't post it twice.
  const messageId = useRef<string | null>(null);
  const replyId = useId();
  const finished = isFinished(request);
  // The database counts code points. Over the limit the text is kept and Send
  // waits: maxLength would cut the end off a paste and say nothing.
  const length = [...draft.trim()].length;
  const tooLong = length > MAX_REPLY_LENGTH;

  const send = (e: FormEvent) => {
    e.preventDefault();
    const body = draft.trim();
    if (!body || tooLong || reply.isPending) return;
    // The text stays until it is saved, so a failed send loses nothing.
    messageId.current ??= crypto.randomUUID();
    reply.mutate(
      { ticketId: request.id, messageId: messageId.current, body },
      {
        onSuccess: () => {
          messageId.current = null;
          setDraft("");
        },
      },
    );
  };

  const opening = request.messages.some((m) => m.sender === "user")
    ? []
    : [{ id: "opening", sender: "user", body: request.body, created_at: request.created_at }];

  return (
    <div className="space-y-4 px-4 pb-4">
      <ol className="space-y-4" aria-label="Conversation">
        {[...opening, ...request.messages].map((m) => (
          <li key={m.id} className={cn("rounded-lg px-3 py-2", m.sender !== "user" && "bg-muted")}>
            <p className="text-xs text-muted-foreground">
              <span className="font-medium text-foreground">{SENDER_NAME[m.sender]}</span>, {when(m.created_at)}
            </p>
            <p className="mt-1 max-w-prose whitespace-pre-wrap break-words text-sm">{m.body}</p>
          </li>
        ))}
      </ol>

      {((request.status === "resolved" && request.csat_score === null) || ratedHere) && (
        <div className="border-t pt-4">
          <SupportRating ticketId={request.id} onRated={() => setRatedHere(true)} />
        </div>
      )}

      <form onSubmit={send} className="space-y-2 border-t pt-4">
        <Label htmlFor={replyId}>{finished ? "Not sorted? Reply to reopen this" : "Your reply"}</Label>
        <Textarea
          id={replyId}
          value={draft}
          onChange={(e) => {
            messageId.current = null;
            setDraft(e.target.value);
          }}
          readOnly={reply.isPending}
          aria-invalid={tooLong || undefined}
          aria-describedby={length > MAX_REPLY_LENGTH - 200 ? `${replyId}-count` : undefined}
          rows={3}
        />
        {length > MAX_REPLY_LENGTH - 200 && (
          <p id={`${replyId}-count`} className={cn("text-sm", tooLong ? "text-destructive" : "text-muted-foreground")}>
            {length} of {MAX_REPLY_LENGTH} characters.{tooLong && " Shorten it to send."}
          </p>
        )}
        {reply.isError && (
          <Alert variant="destructive">
            <AlertTriangle className="h-4 w-4" aria-hidden="true" />
            <AlertDescription>Your reply didn't send. It's still here, so you can try again.</AlertDescription>
          </Alert>
        )}
        <Button type="submit" className="min-h-11" disabled={reply.isPending || tooLong || !draft.trim()}>
          {reply.isPending && <Loader2 className="mr-2 h-4 w-4 animate-spin motion-reduce:animate-none" aria-hidden="true" />}
          {reply.isPending ? "Sending..." : reply.isError ? "Try again" : "Send reply"}
        </Button>
        <p role="status" className="text-sm text-muted-foreground empty:hidden">
          {reply.isSuccess && !draft ? "Sent. We'll email you when there's an answer." : ""}
        </p>
      </form>
    </div>
  );
}

/**
 * "Your requests": every support ticket on the account with its conversation.
 * ?ticket=<id> opens one, which is where the reply email points.
 */
export function SupportRequests() {
  const { data: requests, isPending, isError, refetch, isFetching } = useSupportRequests();
  const [params, setParams] = useSearchParams();
  const openId = params.get("ticket");
  const linkedId = useRef(openId);
  const linkedRow = useRef<HTMLLIElement>(null);
  const headingId = useId();
  // Kept here, so closing a request doesn't throw away what was typed in it.
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const found = requests?.some((r) => r.id === openId) ?? false;

  // Only for the ticket the link named; opening another row must not scroll.
  useEffect(() => {
    if (found && openId === linkedId.current) {
      linkedRow.current?.scrollIntoView?.({ block: "start" });
      linkedId.current = null;
    }
  }, [found, openId]);

  const toggle = (id: string) => {
    linkedId.current = null;
    setParams(
      (prev) => {
        const next = new URLSearchParams(prev);
        if (prev.get("ticket") === id) next.delete("ticket");
        else next.set("ticket", id);
        return next;
      },
      { replace: true },
    );
  };

  return (
    <section id="your-requests" aria-labelledby={headingId} className="scroll-mt-20">
      <h2 id={headingId} className="mb-3 text-xl font-semibold">
        Your requests
      </h2>

      {isPending ? (
        <div className="space-y-2" role="status" aria-label="Loading your requests">
          <Skeleton className="h-16 w-full" />
          <Skeleton className="h-16 w-full" />
        </div>
      ) : isError ? (
        <Alert variant="destructive">
          <AlertTriangle className="h-4 w-4" aria-hidden="true" />
          <AlertDescription className="space-y-3">
            <p>We couldn't load your requests.</p>
            <Button variant="outline" className="min-h-11 text-foreground" onClick={() => void refetch()} disabled={isFetching}>
              {isFetching ? "Trying..." : "Try again"}
            </Button>
          </AlertDescription>
        </Alert>
      ) : (
        <>
          {openId && !found && (
            <p role="status" className="mb-3 rounded-lg bg-muted p-3 text-sm">
              We couldn't find that request on this account. It may have been joined with another one below, or opened
              from a different account.
            </p>
          )}
          {requests.length === 0 ? (
            <p className="text-sm text-muted-foreground">
              Nothing yet. When the assistant passes a question to our team, or you send us a{" "}
              <Link to="/contact" className="text-foreground underline underline-offset-2">
                message
              </Link>
              , it shows up here with our answer.
            </p>
          ) : (
            <ul className="divide-y rounded-xl border bg-card text-card-foreground">
              {requests.map((request) => {
                const open = request.id === openId;
                const answered = lastReplyAt(request);
                return (
                  <li key={request.id} ref={request.id === linkedId.current ? linkedRow : undefined} className="scroll-mt-20">
                    <button
                      type="button"
                      aria-expanded={open}
                      aria-controls={open ? `request-${request.id}` : undefined}
                      onClick={() => toggle(request.id)}
                      className="flex min-h-14 w-full items-center gap-3 rounded-xl px-4 py-3 text-left hover:bg-muted/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
                    >
                      <span className="min-w-0 flex-1">
                        <span className={cn("block font-medium", !open && "truncate")}>{requestTitle(request)}</span>
                        <span className="block text-sm text-muted-foreground">
                          <span className="font-medium text-foreground">{requestStatus(request)}</span>
                          {answered ? `. Last reply ${when(answered)}` : `. Sent ${when(request.created_at)}, no reply yet`}
                        </span>
                      </span>
                      <ChevronDown
                        className={cn("h-5 w-5 shrink-0 text-muted-foreground transition-transform", open && "rotate-180")}
                        aria-hidden="true"
                      />
                    </button>
                    {open && (
                      <div id={`request-${request.id}`}>
                        <Thread
                          request={request}
                          draft={drafts[request.id] ?? ""}
                          setDraft={(text) => setDrafts((all) => ({ ...all, [request.id]: text }))}
                        />
                      </div>
                    )}
                  </li>
                );
              })}
            </ul>
          )}
        </>
      )}
    </section>
  );
}
