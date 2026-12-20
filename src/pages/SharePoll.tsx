import { useEffect, useId, useRef, useState } from "react";
import { Link, useParams } from "react-router-dom";
import { format } from "date-fns";
import SEOHead from "@/components/SEOHead";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";
import { useOptionalAuthState } from "@/contexts/AuthContext";
import {
  SHARE_POLL_CHOICES,
  SHARE_POLL_NAME_MAX,
  SharePollError,
  getSavedVoterName,
  normalizeVoterName,
  useCastSharePollVote,
  useSharePoll,
  type SharePoll as SharePollData,
  type SharePollChoice,
} from "@/hooks/useSharePoll";
import { useSharePollEvent, useSharePollTrip } from "@/hooks/useSharePollEvent";
import { handleError } from "@/lib/errorHandler";
import { parseDateOnly } from "@/lib/dateOnly";
import {
  SHARE_POLL_CHOICE_LABEL,
  SHARE_POLL_CONFIRMATION,
  SHARE_POLL_TALLY_LABEL,
  sharePollNamesLine,
  sharePollSignupHref,
  sharePollTitle,
  sharePollTotal,
  sharePollTripStopsLine,
  sharePollVoteState,
  showSharePollSignup,
} from "@/lib/sharePollView";
import { createEventSlugWithCentralTime, formatEventPart, formatEventTimeOnly } from "@/lib/timezone";

/**
 * /in/:code - a "Who's in?" poll on an event or a trip plan (WEB-SHARE-006).
 * Friends vote In / Maybe / Out with a first name and no account. A repeat
 * visit from the same browser shows the earlier choice and lets them change
 * it (the voter token in safeStorage, see useSharePoll). Polls are personal,
 * so the page is noindex in every state.
 *
 * Voter names are plain text from strangers: they are only ever rendered as
 * React text nodes.
 */

const ROBOTS = "noindex, nofollow" as const;

function voteErrorMessage(error: unknown): string {
  const kind = error instanceof SharePollError ? error.kind : "unknown";
  switch (kind) {
    case "expired":
      return "This poll has closed, so votes can't be changed.";
    case "full":
      return "This poll already has 200 answers and can't take more.";
    case "not_found":
      return "This poll no longer exists.";
    case "invalid":
      return "Check your name and try again.";
    default:
      return "Couldn't save your answer. Try again.";
  }
}

function EventSummary({ eventId }: { eventId: string }) {
  const { data: event } = useSharePollEvent(eventId);
  if (!event) return null;
  const day = formatEventPart(event, "EEEE, MMM d");
  const time = formatEventTimeOnly(event);
  const place = event.venue?.trim() || event.location?.trim() || null;
  const when = [day, time].filter(Boolean).join(" at ");
  return (
    <div className="mt-3 space-y-1 text-muted-foreground" data-share-poll="event-summary">
      {when && <p>{when}</p>}
      {place && <p>{place}</p>}
      <p>
        <Link
          to={`/events/${createEventSlugWithCentralTime(event.title, event)}`}
          className="inline-flex min-h-11 items-center font-medium text-primary underline-offset-4 hover:underline"
        >
          See the event
        </Link>
      </p>
    </div>
  );
}

function tripRange(startDate: string, endDate: string): string {
  const a = parseDateOnly(startDate);
  if (startDate === endDate) return format(a, "EEEE, MMM d");
  return `${format(a, "MMM d")} - ${format(parseDateOnly(endDate), "MMM d")}`;
}

function TripSummary({ code }: { code: string }) {
  const { data: trip, isLoading } = useSharePollTrip(code, true);
  if (isLoading) return <Skeleton className="mt-3 h-5 w-1/2" />;
  if (!trip) return <p className="mt-3 text-muted-foreground">A Des Moines plan a friend made.</p>;
  const stopsLine = sharePollTripStopsLine(trip);
  const more = trip.stopCount - trip.stops.length;
  return (
    <div className="mt-3 space-y-2 text-muted-foreground" data-share-poll="trip-summary">
      <p>{[tripRange(trip.startDate, trip.endDate), stopsLine].filter(Boolean).join(", ")}</p>
      {trip.stops.length > 0 && (
        <ol className="list-decimal space-y-1 pl-5 text-foreground">
          {trip.stops.map((stop, i) => (
            <li key={`${stop.dayNumber}-${i}`}>
              {trip.dayCount > 1 ? `Day ${stop.dayNumber}: ${stop.name}` : stop.name}
            </li>
          ))}
        </ol>
      )}
      {more > 0 && <p className="text-sm">and {more === 1 ? "1 more stop" : `${more} more stops`}</p>}
      {trip.shareCode && (
        <p>
          <Link
            to={`/trips/shared/${encodeURIComponent(trip.shareCode)}`}
            className="inline-flex min-h-11 items-center font-medium text-primary underline-offset-4 hover:underline"
          >
            See the whole plan
          </Link>
        </p>
      )}
    </div>
  );
}

function Tally({ poll }: { poll: SharePollData }) {
  const total = sharePollTotal(poll);
  return (
    <section className="mt-10" aria-labelledby="share-poll-tally">
      <h2 id="share-poll-tally" className="text-lg font-semibold">
        {total === 0 ? "No answers yet" : total === 1 ? "1 answer so far" : `${total} answers so far`}
      </h2>
      <dl className="mt-3 grid gap-4 sm:grid-cols-3">
        {SHARE_POLL_CHOICES.map((choice) => {
          const line = sharePollNamesLine(poll.names[choice], poll.counts[choice]);
          return (
            <div key={choice} className="rounded-xl border p-4" data-share-poll-tally={choice}>
              <dt className="text-sm text-muted-foreground">{SHARE_POLL_TALLY_LABEL[choice]}</dt>
              <dd className="mt-1">
                <span className="text-2xl font-bold tabular-nums">{poll.counts[choice]}</span>
                {line && <p className="mt-1 text-sm">{line}</p>}
              </dd>
            </div>
          );
        })}
      </dl>
    </section>
  );
}

function VoteForm({ poll, isAuthenticated }: { poll: SharePollData; isAuthenticated: boolean }) {
  const cast = useCastSharePollVote(poll.code);
  const [name, setName] = useState(() => poll.myName ?? getSavedVoterName());
  const [nameError, setNameError] = useState<string | null>(null);
  const nameRef = useRef<HTMLInputElement>(null);
  const nameId = useId();
  const nameErrorId = useId();
  const state = sharePollVoteState(poll);
  const closed = state === "closed";

  const vote = (choice: SharePollChoice) => {
    const clean = normalizeVoterName(name);
    if (!clean) {
      setNameError("Add your first name so everyone knows who's coming.");
      nameRef.current?.focus();
      return;
    }
    setNameError(null);
    cast.mutate({ choice, name: clean });
  };

  return (
    <section className="mt-8" aria-labelledby="share-poll-vote">
      <h2 id="share-poll-vote" className="sr-only">
        Your answer
      </h2>
      {closed && <p className="mb-4 font-medium">This poll has closed.</p>}
      <form
        onSubmit={(e) => {
          // Enter in the name field must not cast a vote nobody chose.
          e.preventDefault();
        }}
      >
        <div className="max-w-sm">
          <Label htmlFor={nameId}>Your first name</Label>
          <Input
            id={nameId}
            ref={nameRef}
            value={name}
            onChange={(e) => setName(e.target.value)}
            maxLength={SHARE_POLL_NAME_MAX}
            autoComplete="given-name"
            disabled={closed}
            aria-invalid={nameError ? true : undefined}
            aria-describedby={nameError ? nameErrorId : undefined}
            className="mt-1 min-h-11"
          />
          {nameError && (
            <p id={nameErrorId} className="mt-1 text-sm text-destructive">
              {nameError}
            </p>
          )}
        </div>
        <div className="mt-4 grid gap-3 sm:grid-cols-3" role="group" aria-label="Are you in?">
          {SHARE_POLL_CHOICES.map((choice) => {
            const selected = poll.myChoice === choice;
            return (
              <Button
                key={choice}
                type="button"
                size="lg"
                variant={selected ? "default" : "outline"}
                aria-pressed={selected}
                disabled={closed || cast.isPending}
                onClick={() => vote(choice)}
                className="min-h-14 text-base"
                data-share-poll-choice={choice}
              >
                {SHARE_POLL_CHOICE_LABEL[choice]}
              </Button>
            );
          })}
        </div>
      </form>

      <div aria-live="polite" className="mt-4 min-h-6">
        {cast.isError ? (
          <p role="alert" className="text-destructive">
            {voteErrorMessage(cast.error)}
          </p>
        ) : poll.myChoice ? (
          <p data-share-poll="confirmation">
            <span className="font-medium">{SHARE_POLL_CONFIRMATION[poll.myChoice]}</span>
            {!closed && " Change your answer any time from this link."}
          </p>
        ) : null}
      </div>

      {showSharePollSignup(poll, isAuthenticated) && (
        <p className="mt-6 text-sm text-muted-foreground" data-share-poll="signup">
          <Link
            to={sharePollSignupHref(poll.code)}
            className="inline-flex min-h-11 items-center underline underline-offset-4 hover:text-foreground"
          >
            Get Des Moines Insider picks every week
          </Link>
        </p>
      )}
    </section>
  );
}

function NotFound() {
  return (
    <div data-share-poll="not-found">
      <h1 className="text-2xl font-bold sm:text-3xl">This poll isn't available</h1>
      <p className="mt-3 max-w-prose text-muted-foreground">
        The link may be mistyped, or the poll was removed.
      </p>
      <div className="mt-6">
        <Button asChild className="min-h-11">
          <Link to="/events">See what's on in Des Moines</Link>
        </Button>
      </div>
    </div>
  );
}

export default function SharePoll() {
  const { code } = useParams<{ code: string }>();
  const hasCode = !!code?.trim();
  const auth = useOptionalAuthState();
  const isAuthenticated = !!auth?.user;
  const { data: poll, isLoading, error } = useSharePoll(code);

  useEffect(() => {
    // Unknown failures are reported inside SharePollError; this records the
    // rest (a 404 code is data, not an error, and resolves to null).
    if (error && !(error instanceof SharePollError)) {
      handleError(error, { component: "SharePoll", action: "fetchSharePoll" });
    }
  }, [error]);

  let body: JSX.Element;
  if (!hasCode) {
    body = <NotFound />;
  } else if (isLoading) {
    body = (
      <div data-share-poll="loading" aria-busy="true" aria-label="Loading poll">
        <Skeleton className="h-9 w-2/3" />
        <Skeleton className="mt-3 h-5 w-1/3" />
        <Skeleton className="mt-8 h-14 w-full" />
      </div>
    );
  } else if (error && !(error instanceof SharePollError && error.kind === "not_found")) {
    body = (
      <div data-share-poll="error" role="alert">
        <h1 className="text-2xl font-bold sm:text-3xl">We couldn't load this poll</h1>
        <p className="mt-3 max-w-prose text-muted-foreground">Try again in a minute.</p>
      </div>
    );
  } else if (!poll) {
    body = <NotFound />;
  } else {
    body = (
      <article data-share-poll="found" data-share-poll-state={sharePollVoteState(poll)}>
        <h1 className="text-3xl font-bold tracking-tight">{sharePollTitle(poll.title)}</h1>
        {poll.targetType === "event" ? (
          <EventSummary eventId={poll.targetId} />
        ) : (
          <TripSummary code={poll.code} />
        )}
        <VoteForm key={poll.code} poll={poll} isAuthenticated={isAuthenticated} />
        <Tally poll={poll} />
      </article>
    );
  }

  return (
    <>
      <SEOHead
        title={poll ? sharePollTitle(poll.title) : "Who's in?"}
        description="A friend wants to know who's in. Tap In, Maybe or Out. No account needed."
        robots={ROBOTS}
      />
      <div className="container mx-auto max-w-3xl px-4 py-10">{body}</div>
    </>
  );
}
