/** Upcoming events with no coordinates, grouped by the venue text they carry. */
export interface UnmatchedVenue {
  venue: string;
  location: string | null;
  events: number;
  nextDate: string;
  /** A listed venue's name or alias; the nightly job fills these by itself. */
  known: boolean;
}

export interface EventWithoutCoordinates {
  venue: string | null;
  location: string | null;
  date: string;
}

const collapse = (text: string | null | undefined) => (text ?? "").trim().replace(/\s+/g, " ");

/**
 * Most events first, then the soonest. "Blank Park Zoo " and "blank park zoo"
 * are one venue: case and spacing are what every matcher here ignores.
 */
export function groupUnmatchedVenues(
  events: readonly EventWithoutCoordinates[],
  venues: ReadonlyArray<{ name: string; aliases?: string[] | null }>,
): UnmatchedVenue[] {
  const knownNames = new Set(
    venues.flatMap((v) => [v.name, ...(v.aliases ?? [])]).map((n) => collapse(n).toLowerCase()),
  );
  const groups = new Map<string, UnmatchedVenue>();
  for (const event of events) {
    const venue = collapse(event.venue);
    const key = venue.toLowerCase();
    const group = groups.get(key);
    if (group) {
      group.events += 1;
      if (event.date < group.nextDate) group.nextDate = event.date;
    } else {
      groups.set(key, {
        venue: venue || "(no venue)",
        location: collapse(event.location) || null,
        events: 1,
        nextDate: event.date,
        known: knownNames.has(key),
      });
    }
  }
  return [...groups.values()].sort((a, b) => b.events - a.events || a.nextDate.localeCompare(b.nextDate));
}
