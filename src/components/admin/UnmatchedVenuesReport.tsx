import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { useEventsWithoutCoordinates } from "@/hooks/useEventsWithoutCoordinates";
import type { KnownVenue } from "@/hooks/useKnownVenues";
import { groupUnmatchedVenues } from "@/lib/unmatchedVenues";

const TOP = 15;

const shortDate = (iso: string) =>
  new Date(iso).toLocaleDateString("en-US", {
    month: "short",
    day: "numeric",
    year: "numeric",
    timeZone: "America/Chicago",
  });

interface UnmatchedVenuesReportProps {
  venues: KnownVenue[];
}

/** The venue names worth adding next: upcoming events that have no map pin. */
export function UnmatchedVenuesReport({ venues }: UnmatchedVenuesReportProps) {
  const { data: events, isLoading, error } = useEventsWithoutCoordinates();
  const groups = groupUnmatchedVenues(events ?? [], venues);

  return (
    <section aria-labelledby="unmatched-venues-heading" className="space-y-3">
      <div>
        <h2 id="unmatched-venues-heading" className="text-lg font-semibold">
          Upcoming events with no map pin
        </h2>
        <p className="max-w-prose text-sm text-muted-foreground">
          Add the venue, or add the name below as an alias of one already listed. Its events get
          their pin in the next nightly data-quality run.
        </p>
      </div>
      {isLoading ? (
        <p className="text-sm text-muted-foreground">Loading events...</p>
      ) : error ? (
        <p className="text-sm text-destructive" role="alert">
          Events could not be loaded, so this list is unknown. Reload to try again.
        </p>
      ) : groups.length === 0 ? (
        <p className="text-sm text-muted-foreground">Every upcoming event has a map pin.</p>
      ) : (
        <>
          <p className="text-sm">
            {events.length} {events.length === 1 ? "event" : "events"} at {groups.length}{" "}
            {groups.length === 1 ? "venue name" : "venue names"}
            {groups.length > TOP ? `, top ${TOP} shown` : ""}
          </p>
          <div className="overflow-x-auto rounded-lg border">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Venue as the source wrote it</TableHead>
                  <TableHead>Location</TableHead>
                  <TableHead className="text-right">Events</TableHead>
                  <TableHead>Next</TableHead>
                  <TableHead>Status</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {groups.slice(0, TOP).map((g) => (
                  <TableRow key={g.venue}>
                    <TableCell className="font-medium">{g.venue}</TableCell>
                    <TableCell>{g.location ?? "-"}</TableCell>
                    <TableCell className="text-right tabular-nums">{g.events}</TableCell>
                    <TableCell className="whitespace-nowrap">{shortDate(g.nextDate)}</TableCell>
                    <TableCell>{g.known ? "Listed, waiting for the nightly run" : "Not listed"}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
        </>
      )}
    </section>
  );
}
