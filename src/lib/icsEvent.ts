/**
 * The single ICS / calendar-link implementation for events (WEB-FEAT-026).
 *
 * WHY THIS EXISTS RATHER THAN A THIRD COPY. The repo had two:
 *
 *   src/lib/calendar.ts          wired into EventDetails and Index, and WRONG
 *   src/hooks/use-calendar-export.ts   correct, and orphaned - zero call sites
 *
 * The wired one formatted dates with `format(date, "yyyyMMdd'T'HHmmss'Z'")`,
 * which renders LOCAL wall-clock time and then appends a literal `Z` asserting
 * UTC. Measured: an event at 7pm Central serialized as `20260908T190000Z`,
 * which is 2pm Central. Every calendar entry the site ever produced was five or
 * six hours early, depending on daylight saving. It also never escaped ICS text,
 * so any title containing a comma or semicolon - "Wine, Cheese & Jazz" - split
 * the SUMMARY field and corrupted the entry.
 *
 * The orphan had neither bug. So the fix was not to delete the unused file, it
 * was to delete the used one. The pure logic lives here so it can be tested
 * without mounting a hook, and `use-calendar-export` is now the toast-and-
 * download wrapper around it.
 *
 * ALL TIMES ARE UTC. ICS `DTSTART` with a trailing `Z` means UTC by
 * specification, and calendar clients convert to the reader's zone. Producing
 * that from a Date means using the UTC getters or `toISOString()`, never a
 * local-time formatter.
 *
 * THE EXPORT AGREES WITH THE PAGE (events-pass2 WP4 item 3). toIcsEvent takes
 * all-day from hasSpecificTime, the test the page uses, so the 19:31:58 marker
 * and SeatGeek's 03:30 placeholder export as dates, not as 7:31 PM and 3:30 AM
 * entries. The end is eventEnd() from eventTiming.ts, which reads end_date, so
 * a three-day festival exports as three days. The row never had the
 * event_end_utc it used to read.
 */
import { markdownToPlainText } from './aiText';
import { BRAND } from './brandConfig';
import { DEFAULT_EVENT_HOURS, eventEnd } from './eventTiming';
import { eventStatusLabel, eventStatusOf, splitTitleStatus, type EventStatus } from './eventStatus';
import { createEventSlugWithCentralTime, hasSpecificTime } from './timezone';

export interface IcsEventInput {
  id: string;
  title: string;
  description?: string;
  /** Fallback start when `event_start_utc` is absent. */
  date: string;
  location?: string;
  venue?: string;
  slug?: string;
  event_start_utc?: string;
  /** The end instant. toIcsEvent fills it from eventEnd(). */
  event_end_utc?: string;
  /**
   * True when the source published a date but no start time (WEB-BE-038, the
   * `time_tbd` column). The time component of `date` is then a placeholder -
   * SeatGeek's is 03:30 - and exporting it would drop a 3:30am entry into
   * someone's calendar. Such events are emitted as all-day instead, spanning
   * through the Central day of `event_end_utc` when that is a later day.
   */
  allDay?: boolean;
  /** Cancelled or postponed (WEB-BE-082). Absent means the event is on. */
  status?: EventStatus;
  /** The entry's page, when it is not an event page. */
  url?: string;
}

/**
 * Events with no published end time get this much duration: the same
 * DEFAULT_EVENT_HOURS the page and the JSON-LD use, so the three can't
 * disagree about when an event ends. It was two hours here and three there.
 */
export const DEFAULT_DURATION_MS = DEFAULT_EVENT_HOURS * 60 * 60 * 1000;

/**
 * Format an instant as an ICS UTC timestamp.
 *
 * `toISOString()` is always UTC, which is the whole point - see the header.
 */
export function formatIcsDate(date: Date): string {
  return `${date.toISOString().replace(/[-:]/g, '').split('.')[0]}Z`;
}

/**
 * Escape text for an iCalendar property value per RFC 5545 section 3.3.11.
 *
 * Backslash first, or it would double-escape the escapes added after it.
 */
export function escapeIcsText(text: string): string {
  return text
    .replace(/\\/g, '\\\\')
    .replace(/;/g, '\\;')
    .replace(/,/g, '\\,')
    .replace(/\r?\n/g, '\\n');
}

/**
 * Format an instant as an ICS DATE value (no time), in Des Moines local time.
 *
 * All-day events are a calendar DATE, and the date that matters is the local
 * one. Formatting the UTC date instead would move a late-evening event to the
 * following day for every reader.
 */
export function formatIcsDateOnly(date: Date): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/Chicago',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  })
    .format(date)
    .replace(/-/g, '');
}

/** The day after an ICS DATE, which is what an all-day DTEND must carry. */
export function nextIcsDateOnly(yyyymmdd: string): string {
  const year = Number(yyyymmdd.slice(0, 4));
  const month = Number(yyyymmdd.slice(4, 6));
  const day = Number(yyyymmdd.slice(6, 8));
  const next = new Date(Date.UTC(year, month - 1, day + 1));
  return next.toISOString().slice(0, 10).replace(/-/g, '');
}

/**
 * The entry's title, saying so first when the event is off ("CANCELLED: X").
 * STATUS alone is not enough: some calendars show a cancelled entry unchanged.
 */
function entryTitle(event: IcsEventInput): string {
  const label = eventStatusLabel(event.status ?? 'scheduled');
  return label ? `${label.toUpperCase()}: ${splitTitleStatus(event.title).title}` : event.title;
}

/** RFC 5545 has no "postponed"; TENTATIVE is its word for a date that may not hold. */
const ICS_STATUS: Record<EventStatus, string> = {
  scheduled: 'CONFIRMED',
  cancelled: 'CANCELLED',
  postponed: 'TENTATIVE',
};

/** Strip HTML so a description does not carry markup into a calendar entry. */
function stripHtml(text: string): string {
  return text.replace(/<[^>]*>/g, '');
}

export function resolveStart(event: IcsEventInput): Date {
  return new Date(event.event_start_utc || event.date);
}

export function resolveEnd(event: IcsEventInput, start: Date): Date {
  if (event.event_end_utc) {
    const end = new Date(event.event_end_utc);
    // A published end before the start is worse than no end at all: calendar
    // clients render a negative-duration event unpredictably.
    if (!Number.isNaN(end.getTime()) && end.getTime() > start.getTime()) return end;
  }
  return new Date(start.getTime() + DEFAULT_DURATION_MS);
}

export function eventUrl(event: IcsEventInput): string {
  return event.url ?? `${BRAND.baseUrl}/events/${event.slug || event.id}`;
}

/**
 * The exclusive DTEND date for an all-day entry: the day after the last
 * Central day the event covers. An end at exactly midnight belongs to the day
 * before it, or a one-day event would show as two.
 */
function allDayEndDate(start: Date, event: IcsEventInput): string {
  const startDay = formatIcsDateOnly(start);
  const end = event.event_end_utc ? new Date(event.event_end_utc) : null;
  if (!end || Number.isNaN(end.getTime()) || end.getTime() <= start.getTime()) {
    return nextIcsDateOnly(startDay);
  }
  const lastDay = formatIcsDateOnly(new Date(end.getTime() - 1));
  return nextIcsDateOnly(lastDay > startDay ? lastDay : startDay);
}

/** True when the event has a usable start. Callers should not offer export otherwise. */
export function hasUsableDate(event: IcsEventInput): boolean {
  return !Number.isNaN(resolveStart(event).getTime());
}

/**
 * Fold a content line at 75 octets, per RFC 5545 section 3.1.
 *
 * A long DESCRIPTION is the usual offender. Most clients tolerate an unfolded
 * line, but a subscribed feed is re-read by every calendar on a timer and the
 * strict parsers are the ones that silently drop the whole feed. Continuation
 * lines start with one space. Counting is by UTF-8 byte and never splits a
 * character, so an accented venue name survives.
 */
export function foldIcsLine(line: string): string {
  const encoder = new TextEncoder();
  if (encoder.encode(line).length <= 75) return line;
  const parts: string[] = [];
  let current = '';
  let bytes = 0;
  // The first line may carry 75 octets; continuations carry 74 after the space.
  let limit = 75;
  for (const ch of line) {
    const size = encoder.encode(ch).length;
    if (bytes + size > limit) {
      parts.push(current);
      current = '';
      bytes = 0;
      limit = 74;
    }
    current += ch;
    bytes += size;
  }
  parts.push(current);
  return parts.join('\r\n ');
}

export interface VeventOptions {
  /**
   * Add a one-hour display alarm. Right for a single event someone chose to
   * add; wrong for a subscribed feed, where it would ring for every one of
   * hundreds of events the reader never picked.
   */
  alarm?: boolean;
  /** DTSTAMP. Injected so tests and feeds produce stable output. */
  stamp?: Date;
}

/**
 * The VEVENT lines for one event, unfolded. Null when the start cannot be
 * parsed, so a malformed row is skipped rather than written as `Invalid Date`.
 */
function veventLines(event: IcsEventInput, options: VeventOptions = {}): string[] | null {
  const start = resolveStart(event);
  if (Number.isNaN(start.getTime())) return null;
  const end = resolveEnd(event, start);
  const status = event.status ?? 'scheduled';
  const alarm = (options.alarm ?? true) && status === 'scheduled';

  const description = event.description ? escapeIcsText(stripHtml(event.description)) : '';
  const location = event.venue || event.location || '';

  // DTEND on an all-day event is EXCLUSIVE, so a one-day event ends on the
  // following date. Getting this wrong shows a two-day block.
  const startDateOnly = formatIcsDateOnly(start);
  const timing = event.allDay
    ? [
        `DTSTART;VALUE=DATE:${startDateOnly}`,
        `DTEND;VALUE=DATE:${allDayEndDate(start, event)}`,
      ]
    : [`DTSTART:${formatIcsDate(start)}`, `DTEND:${formatIcsDate(end)}`];

  return [
    'BEGIN:VEVENT',
    `UID:${event.id}@desmoinesinsider.com`,
    `DTSTAMP:${formatIcsDate(options.stamp ?? new Date())}`,
    ...timing,
    `SUMMARY:${escapeIcsText(entryTitle(event))}`,
    description ? `DESCRIPTION:${description}` : '',
    location ? `LOCATION:${escapeIcsText(location)}` : '',
    `URL:${eventUrl(event)}`,
    `STATUS:${ICS_STATUS[status]}`,
    // A client that already has the entry applies the change on a higher number.
    `SEQUENCE:${status === 'scheduled' ? 0 : 1}`,
    ...(alarm
      ? [
          'BEGIN:VALARM',
          // An all-day start is midnight, so -PT1H would ring at 11pm the
          // night before. 9am on the day is the useful nudge for an event
          // whose time is not published (WEB-FEAT-088).
          event.allDay ? 'TRIGGER:PT9H' : 'TRIGGER:-PT1H',
          'ACTION:DISPLAY',
          'DESCRIPTION:Event reminder',
          'END:VALARM',
        ]
      : []),
    'END:VEVENT',
  ].filter(Boolean);
}

export interface CalendarOptions extends VeventOptions {
  /** X-WR-CALNAME: what the reader's calendar list shows. */
  name?: string;
  /**
   * How often a subscribing client should re-fetch, as an ISO 8601 duration
   * (`PT6H`). Only meaningful for a feed; a one-off download omits it.
   */
  refreshInterval?: string;
}

/**
 * A full VCALENDAR for any number of events. Rows without a usable start are
 * skipped. The single-event download and the subscribed feeds both come
 * through here, so there is one serializer and the two cannot disagree about
 * when an event starts.
 */
export function buildCalendarIcs(events: readonly IcsEventInput[], options: CalendarOptions = {}): string {
  const header = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//Des Moines Insider//Event Calendar//EN',
    'CALSCALE:GREGORIAN',
    'METHOD:PUBLISH',
    `X-WR-CALNAME:${escapeIcsText(options.name ?? 'Des Moines Events')}`,
    'X-WR-TIMEZONE:America/Chicago',
    ...(options.refreshInterval
      ? [
          `REFRESH-INTERVAL;VALUE=DURATION:${options.refreshInterval}`,
          // Outlook and older Apple clients read this one instead.
          `X-PUBLISHED-TTL:${options.refreshInterval}`,
        ]
      : []),
  ];
  const body = events.flatMap((event) => veventLines(event, options) ?? []);
  return [...header, ...body, 'END:VCALENDAR'].map(foldIcsLine).join('\r\n');
}

/**
 * Build the ICS document for one event.
 *
 * Returns null when the start date cannot be parsed, so a malformed row
 * produces no download rather than a file full of `Invalid Date`.
 */
export function buildEventIcs(event: IcsEventInput): string | null {
  if (!hasUsableDate(event)) return null;
  return buildCalendarIcs([event], { alarm: true });
}

/** Google Calendar "add event" link. Returns null when the date is unusable. */
export function googleCalendarUrl(event: IcsEventInput): string | null {
  const start = resolveStart(event);
  if (Number.isNaN(start.getTime())) return null;
  const end = resolveEnd(event, start);

  // URLSearchParams handles the escaping here; ICS escaping would be wrong in
  // a URL and is deliberately not applied.
  const params = new URLSearchParams({
    action: 'TEMPLATE',
    text: entryTitle(event),
    // Google uses bare YYYYMMDD for all-day, with the same exclusive end.
    dates: event.allDay
      ? `${formatIcsDateOnly(start)}/${allDayEndDate(start, event)}`
      : `${formatIcsDate(start)}/${formatIcsDate(end)}`,
    details: event.description ? stripHtml(event.description) : '',
    location: event.venue || event.location || '',
    sf: 'true',
    output: 'xml',
  });
  return `https://calendar.google.com/calendar/render?${params.toString()}`;
}

/** `20260908` -> `2026-09-08`, the date form Outlook's deeplink reads. */
function dashedDate(yyyymmdd: string): string {
  return `${yyyymmdd.slice(0, 4)}-${yyyymmdd.slice(4, 6)}-${yyyymmdd.slice(6, 8)}`;
}

/**
 * Outlook Web "compose event" link. Returns null when the date is unusable.
 *
 * An all-day event sends `allday=true` with bare Central dates and the same
 * exclusive end as the ICS and Google paths. Before WEB-FEAT-088 this
 * link ignored allDay and sent the placeholder instant, so an untimed event
 * opened in Outlook at 7:31pm (the sentinel) or 3:30am (SeatGeek).
 */
export function outlookCalendarUrl(event: IcsEventInput): string | null {
  const start = resolveStart(event);
  if (Number.isNaN(start.getTime())) return null;
  const end = resolveEnd(event, start);

  const timing: Record<string, string> = event.allDay
    ? {
        allday: 'true',
        startdt: dashedDate(formatIcsDateOnly(start)),
        enddt: dashedDate(allDayEndDate(start, event)),
      }
    : { startdt: start.toISOString(), enddt: end.toISOString() };

  const params = new URLSearchParams({
    path: '/calendar/action/compose',
    rru: 'addevent',
    subject: entryTitle(event),
    ...timing,
    body: event.description ? stripHtml(event.description) : '',
    location: event.venue || event.location || '',
  });
  return `https://outlook.live.com/calendar/0/deeplink/compose?${params.toString()}`;
}

/**
 * Adapt a database event row to the ICS input shape.
 *
 * The mappings every call site would otherwise repeat and one of them would
 * get wrong:
 *  - description comes from enhanced_description, falling back to the original
 *  - `date` may arrive as a Date from some code paths and a string from others
 *  - all-day is `!hasSpecificTime`, so no placeholder time is ever exported
 *  - the end is eventEnd(): end_date when the row has one, else start plus
 *    DEFAULT_EVENT_HOURS, else the end of the Central day
 *  - the URL is the canonical Central-dated slug, not the row id
 */
export function toIcsEvent(row: {
  id: string;
  title: string;
  date: string | Date;
  location?: string | null;
  venue?: string | null;
  slug?: string;
  enhanced_description?: string | null;
  original_description?: string | null;
  description?: string | null;
  event_start_utc?: string | null;
  event_start_local?: string | null;
  end_date?: string | null;
  time_tbd?: boolean | null;
  source_url?: string | null;
  event_status?: string | null;
}): IcsEventInput {
  const date = row.date instanceof Date ? row.date.toISOString() : row.date;
  const timingRow = { ...row, date };
  const end = eventEnd(timingRow);
  return {
    id: row.id,
    title: row.title,
    // ICS DESCRIPTION is plain text; calendars show markdown verbatim.
    description:
      markdownToPlainText(row.enhanced_description || row.original_description || row.description) ||
      undefined,
    date,
    location: row.location ?? undefined,
    venue: row.venue ?? undefined,
    slug: row.slug || createEventSlugWithCentralTime(row.title, timingRow) || undefined,
    event_start_utc: row.event_start_utc ?? undefined,
    event_end_utc: end ? end.toISOString() : undefined,
    allDay: !hasSpecificTime(timingRow),
    status: eventStatusOf(row),
  };
}
