import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";

/**
 * Merged duplicates, events an admin hid and events that are over were public
 * on Android because each list read wrote its own filter. They now all go
 * through EventFilters.upcoming. This fails when a read of `events` in the data
 * source uses neither it nor one of the documented exceptions.
 */

const DIR = "android/app/src/main/java/com/desmoines/aipulse/data/remote";
const DATA_SOURCE = `${DIR}/EventsRemoteDataSource.kt`;
const FILTERS = `${DIR}/EventFilters.kt`;

/** Reads that answer "this row", not "a list of what's on". */
const NOT_LISTS: Record<string, string> = {
  fetchSeriesRows: "past editions are exactly the rows the stale sweep hid",
  fetchEvent: "reads one id, then EventListing.classify decides",
  fetchEventsById: "reads the ids of set reminders, then EventListing.classify decides",
};

/** Every function in the source that reads the events table, with its body. */
function eventReads(src: string): Map<string, string> {
  const reads = new Map<string, string>();
  const starts = [...src.matchAll(/^ {4}(?:private |internal )?suspend fun (\w+)\(/gm)];
  starts.forEach((m, i) => {
    const body = src.slice(m.index, starts[i + 1]?.index ?? src.length);
    if (/from\("events"\)/.test(body)) reads.set(m[1], body);
  });
  return reads;
}

function offenders(src: string): string[] {
  return [...eventReads(src)]
    .filter(([name, body]) => !(name in NOT_LISTS) && !/\b(upcoming\(now\(\)\)|visible\(\)|slugVisibility\(unlisted\))/.test(body))
    .map(([name]) => name);
}

describe("Android events lists leave out what the web leaves out", () => {
  const src = readFileSync(DATA_SOURCE, "utf8");

  it("finds the list reads, and each uses the shared filter", () => {
    const names = [...eventReads(src).keys()];
    for (const name of ["fetchEvents", "fetchFeaturedEvents", "fetchRelatedEvents", "fetchNearbyEventsViaTable"]) {
      expect(names).toContain(name);
      expect(eventReads(src).get(name), `${name} skips upcoming()`).toMatch(/upcoming\(now\(\)\)/);
      expect(eventReads(src).get(name), `${name} orders by date alone`).toMatch(/soonestFirst\(\)/);
    }
    expect(offenders(src)).toEqual([]);
  });

  it("would name a read that skipped it", () => {
    const bad = `${src}\n    suspend fun fetchLoose(): List<Event> =\n        db().from("events").select { filter { gte("date", "x") } }.decodeList()\n`;
    expect(offenders(bad)).toEqual(["fetchLoose"]);
  });

  it("every exception still exists", () => {
    for (const name of Object.keys(NOT_LISTS)) expect([...eventReads(src).keys()]).toContain(name);
  });

  it("the helper holds the web's predicates", () => {
    const filters = readFileSync(FILTERS, "utf8");
    const web = readFileSync("src/lib/eventQuery.ts", "utf8");
    for (const column of ["is_merged", "is_hidden"]) {
      expect(web).toContain(`.neq("${column}", true)`);
      expect(filters).toContain(`neq("${column}", true)`);
    }
    expect(web).toContain('.is("archived_at", null)');
    expect(filters).toContain('exact("archived_at", null)');
    expect(readFileSync("src/components/events/eventsHubQuery.ts", "utf8")).toMatch(
      /RECENT_START_GRACE_MS = 2 \* 60 \* 60 \* 1000/,
    );
    expect(filters).toContain("RECENT_START_GRACE: Duration = Duration.ofHours(2)");
  });
});
