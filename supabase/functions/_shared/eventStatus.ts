/**
 * Is this event still on? (WEB-BE-082)
 *
 * Sources say so in two places: schema.org eventStatus in a page's JSON-LD, and
 * a notice in the title ("Opera in the Park/CANCELLED"). Both reduce to the
 * value of events.event_status (migration 20261223150010). Null means nobody
 * said, which every reader treats as scheduled.
 *
 * Pure and import-free: src/lib/eventStatus.ts uses this same file in the
 * browser and in the Pages middleware. crawlers/event_detail.py is the Python
 * port; eventStatusCases.json is what both must answer.
 */
export type EventStatus = "scheduled" | "cancelled" | "postponed";

const SCHEMA_STATUS: Record<string, EventStatus> = {
  eventscheduled: "scheduled",
  // On, at the date the page now gives.
  eventrescheduled: "scheduled",
  eventmovedonline: "scheduled",
  eventcancelled: "cancelled",
  eventpostponed: "postponed",
};

/** schema.org eventStatus, as a full URL, a bare name or a list of either. */
export function schemaEventStatus(raw: unknown): EventStatus | null {
  const value = Array.isArray(raw) ? raw[0] : raw;
  if (typeof value !== "string") return null;
  return SCHEMA_STATUS[value.trim().split("/").pop()!.toLowerCase()] ?? null;
}

// A notice is in capitals and set off by punctuation, or in brackets. Anything
// looser reads a show called "Cancelled: A Comedy" as called off.
const SEPARATOR = "(?:[:|]|/+|[-\\u2013\\u2014*]+)";
const TITLE_NOTICES: ReadonlyArray<{ re: RegExp; status: number; title: number }> = [
  { re: /^\s*[[(]\s*(cancell?ed|postponed)\s*[\])][\s:-]*(\S.*)$/i, status: 1, title: 2 },
  { re: new RegExp(`^\\W*(CANCELL?ED|POSTPONED)\\s*${SEPARATOR}\\s*(\\w.*)$`), status: 1, title: 2 },
  { re: /^(.*\S)\s*[[(]\s*(cancell?ed|postponed)\s*[\])]\W*$/i, status: 2, title: 1 },
  { re: new RegExp(`^(.*\\w\\W*?)\\s*${SEPARATOR}\\s*(CANCELL?ED|POSTPONED)\\W*$`), status: 2, title: 1 },
];

/** The status a title announces, and the title without the notice. */
export function splitTitleStatus(title: string | null | undefined): { status: EventStatus | null; title: string } {
  const text = title ?? "";
  for (const notice of TITLE_NOTICES) {
    const m = notice.re.exec(text);
    if (m) {
      const status = m[notice.status].toLowerCase() === "postponed" ? "postponed" : "cancelled";
      return { status, title: m[notice.title].trim() };
    }
  }
  return { status: null, title: text };
}

/** What a stored or scraped event says: its own field first, then its title. */
export function eventStatusOf(event: { event_status?: string | null; title?: string | null }): EventStatus {
  const own = event.event_status;
  if (own === "scheduled" || own === "cancelled" || own === "postponed") return own;
  return splitTitleStatus(event.title).status ?? "scheduled";
}

const titleKey = (title: string | null | undefined) =>
  splitTitleStatus(title).title.toLowerCase().replace(/[^a-z0-9]/g, "");

const hostOf = (url: string | null | undefined): string | null => {
  try {
    return new URL(url ?? "").hostname.toLowerCase().replace(/^www\./, "");
  } catch {
    return null;
  }
};

interface StatusItem {
  event_status?: string | null;
  title?: string | null;
  source_url?: string | null;
}

/**
 * The status to write for a scraped item, or null to leave the row alone. With
 * the stored row it matched, the titles must also be equal apart from the
 * notice: the dedupe accepts an 80% similar title from one listing page, which
 * is good enough to skip an insert and not to call another class off.
 *
 * The title's notice wins over the page's own field, as in the Python crawler's
 * status_change: templates say EventScheduled on every page, a person typed
 * CANCELLED.
 *
 * "scheduled" is returned only for a stored row read from the same site, whose
 * page now says so itself; writeEventStatuses puts it only over a cancelled or
 * postponed row. Another site's default must not undo a cancellation.
 */
export function statusToWrite(
  item: StatusItem,
  row?: { title?: string | null; source_url?: string | null },
): EventStatus | null {
  const status = splitTitleStatus(item.title).status ?? eventStatusOf({ event_status: item.event_status });
  if (row && titleKey(item.title) !== titleKey(row.title)) return null;
  if (status !== "scheduled") return status;
  const host = hostOf(item.source_url);
  return row && item.event_status === "scheduled" && host !== null && host === hostOf(row.source_url)
    ? "scheduled"
    : null;
}

/**
 * Record cancellations and postponements on stored rows, and their being
 * lifted.
 *
 * Separate from the insert on purpose: until the migration is applied the
 * column is a 42703, which here costs the status and in the insert would cost
 * every event in the chunk. Stops at the first error. A row an admin locked, or
 * that already says so, is not matched.
 */
export async function writeEventStatuses(
  // deno-lint-ignore no-explicit-any
  supabase: any,
  statuses: ReadonlyMap<string, EventStatus>,
): Promise<{ written: number; error: string | null }> {
  let written = 0;
  for (const [id, status] of statuses) {
    if (status === "scheduled") continue;
    const { data, error } = await supabase
      .from("events")
      .update({ event_status: status, updated_at: new Date().toISOString() })
      .eq("id", id)
      .or(`event_status.is.null,event_status.neq.${status}`)
      .is("locked_fields->status", null)
      .select("id");
    if (error) return { written, error: error.message ?? String(error) };
    written += (data ?? []).length;
  }
  // Nearly every matched row is "scheduled", so these go in one statement. Null
  // already means scheduled: only a called-off row changes.
  const backOn = [...statuses].filter(([, status]) => status === "scheduled").map(([id]) => id);
  if (backOn.length > 0) {
    const { data, error } = await supabase
      .from("events")
      .update({ event_status: "scheduled", updated_at: new Date().toISOString() })
      .in("id", backOn)
      .in("event_status", ["cancelled", "postponed"])
      .is("locked_fields->status", null)
      .select("id");
    if (error) return { written, error: error.message ?? String(error) };
    written += (data ?? []).length;
  }
  return { written, error: null };
}
