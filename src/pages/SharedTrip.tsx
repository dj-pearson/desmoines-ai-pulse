import { useEffect } from "react";
import { Link, useParams } from "react-router-dom";
import { format } from "date-fns";
import { CopySharedTripButton } from "@/components/CopySharedTripButton";
import SEOHead from "@/components/SEOHead";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { useSharedTrip } from "@/hooks/useSharedTrip";
import { handleError } from "@/lib/errorHandler";
import { parseDateOnly } from "@/lib/dateOnly";
import {
  formatStopTime,
  groupStopsByDay,
  sharedStopHref,
  type SharedTrip as SharedTripData,
  type SharedTripStop,
} from "@/lib/sharedTrip";

/**
 * /trips/shared/:code - a trip plan someone shared by link (WEB-SHARE-002).
 * Readable without an account. Shared plans are personal, so the page is
 * noindex in every state.
 */

const PLANNER_PATH = "/trip-planner";
const ROBOTS = "noindex, nofollow" as const;

const TYPE_LABEL: Record<string, string> = {
  event: "Event",
  restaurant: "Food & drink",
  attraction: "Attraction",
  transport: "Getting there",
  break: "Break",
  custom: "Stop",
};

function rangeLabel(trip: SharedTripData): string {
  const a = parseDateOnly(trip.start_date);
  const b = parseDateOnly(trip.end_date);
  if (trip.start_date === trip.end_date) return format(a, "EEEE, MMM d, yyyy");
  return `${format(a, "MMM d")} - ${format(b, "MMM d, yyyy")}`;
}

function PlanYourOwn() {
  return (
    <Button asChild className="min-h-11">
      <Link to={PLANNER_PATH}>Plan your own day</Link>
    </Button>
  );
}

function StopRow({ stop }: { stop: SharedTripStop }) {
  const href = sharedStopHref(stop);
  const start = formatStopTime(stop.start_time);
  const end = formatStopTime(stop.end_time);
  const name = stop.name ?? TYPE_LABEL[stop.item_type] ?? "Stop";
  return (
    <li className="flex gap-4 py-3">
      <div className="w-20 shrink-0 text-sm tabular-nums text-muted-foreground">
        {start ? (end ? `${start} - ${end}` : start) : ""}
      </div>
      <div className="min-w-0">
        {href ? (
          <Link to={href} className="font-medium underline-offset-4 hover:underline">
            {name}
          </Link>
        ) : (
          <span className="font-medium">{name}</span>
        )}
        <p className="text-sm text-muted-foreground">{TYPE_LABEL[stop.item_type] ?? "Stop"}</p>
      </div>
    </li>
  );
}

function NotFound() {
  return (
    <div data-shared-trip="not-found">
      <h1 className="text-2xl font-bold sm:text-3xl">This plan isn't available</h1>
      <p className="mt-3 max-w-prose text-muted-foreground">
        The link may be mistyped, or whoever made the plan has stopped sharing it.
      </p>
      <div className="mt-6">
        <PlanYourOwn />
      </div>
    </div>
  );
}

export default function SharedTrip() {
  const { code } = useParams<{ code: string }>();
  const hasCode = !!code?.trim();
  const { data: trip, isLoading, error } = useSharedTrip(code);

  useEffect(() => {
    if (error) handleError(error, { component: "SharedTrip", action: "fetchSharedTrip" });
  }, [error]);

  let body: JSX.Element;
  if (!hasCode) {
    body = <NotFound />;
  } else if (isLoading) {
    body = (
      <div data-shared-trip="loading" aria-busy="true" aria-label="Loading plan">
        <Skeleton className="h-9 w-2/3" />
        <Skeleton className="mt-3 h-5 w-1/3" />
        <Skeleton className="mt-8 h-24 w-full" />
      </div>
    );
  } else if (error) {
    body = (
      <div data-shared-trip="error" role="alert">
        <h1 className="text-2xl font-bold sm:text-3xl">We couldn't load this plan</h1>
        <p className="mt-3 max-w-prose text-muted-foreground">Try again in a minute.</p>
        <div className="mt-6">
          <PlanYourOwn />
        </div>
      </div>
    );
  } else if (!trip) {
    body = <NotFound />;
  } else {
    const days = groupStopsByDay(trip.items);
    body = (
      <article data-shared-trip="found">
        <p className="text-sm text-muted-foreground">A plan shared with you</p>
        <h1 className="mt-1 text-3xl font-bold tracking-tight">{trip.title}</h1>
        <p className="mt-2 text-muted-foreground">{rangeLabel(trip)}</p>
        {trip.description && <p className="mt-4 max-w-prose">{trip.description}</p>}
        <div className="mt-5">
          <CopySharedTripButton code={trip.share_code || (code ?? "").trim()} />
        </div>

        {days.length === 0 ? (
          <p className="mt-8 text-muted-foreground">This plan has no stops yet.</p>
        ) : (
          days.map(({ day, stops }) => (
            <section key={day} className="mt-8" aria-labelledby={`shared-day-${day}`}>
              {days.length > 1 && (
                <h2 id={`shared-day-${day}`} className="text-lg font-semibold">
                  Day {day}
                </h2>
              )}
              <ol className="mt-2 divide-y" aria-label={days.length > 1 ? undefined : "Stops"}>
                {stops.map((stop) => (
                  <StopRow key={`${stop.day_number}-${stop.order_index}`} stop={stop} />
                ))}
              </ol>
            </section>
          ))
        )}

        <div className="mt-10 rounded-xl border p-5">
          <h2 className="text-lg font-semibold">Make one for your crew</h2>
          <p className="mt-1 max-w-prose text-sm text-muted-foreground">
            Pick your dates and see what's on in Des Moines each day. It's free.
          </p>
          <div className="mt-4">
            <PlanYourOwn />
          </div>
        </div>
      </article>
    );
  }

  return (
    <>
      <SEOHead
        title={trip ? `${trip.title} - a shared Des Moines plan` : "Shared Des Moines plan"}
        description="A Des Moines day plan someone shared with you on Des Moines Insider."
        robots={ROBOTS}
      />
      <div className="container mx-auto max-w-3xl px-4 py-10">{body}</div>
    </>
  );
}
