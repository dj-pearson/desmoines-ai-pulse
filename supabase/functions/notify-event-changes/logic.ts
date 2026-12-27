/**
 * Which event changes are worth telling someone, and what the email and push say. Pure: no reads, no
 * clock, no sends. notify.ts does those.
 */
import { CENTRAL_TZ, centralWallClockFromUtc } from "../_shared/centralTime.ts";
import { escapeHtml, escapeHtmlAttr } from "../_shared/escapeHtml.ts";
import { type EventStatus, eventStatusOf } from "../_shared/eventStatus.ts";
import type { PushMessage } from "../_shared/push.ts";
import { eventPath } from "../_shared/savedSearchMatch.ts";

/** How far back a run reads changes. */
export const WINDOW_MS = 48 * 60 * 60 * 1000;
/** An event is left alone this long after its last change, so a slip and its correction send nothing. */
export const SETTLE_MS = 30 * 60 * 1000;
/** More events than this changing within BURST_MS is a data fix, not news. */
export const MAX_CHANGED_EVENTS = 50;
export const BURST_MS = 60 * 60 * 1000;
/** A start moved by less than this is not worth a mail. */
const MIN_SHIFT_MS = 30 * 60 * 1000;
/** An event with no end_date counts as over this long after it starts, as on /events. */
const NO_END_MS = 2 * 60 * 60 * 1000;

/** Central wall-clock times that mean "no time given": ours, and SeatGeek's. */
const PLACEHOLDER_TIMES = new Set(["19:31:58", "03:30:00"]);

export interface EventChange {
  event_id: string;
  old_start: string | null;
  new_start: string | null;
  old_status: string | null;
  new_status: string | null;
  changed_at: string;
}

export interface CurrentEvent {
  id: string;
  title: string;
  date: string | null;
  end_date: string | null;
  event_start_utc: string | null;
  event_status: string | null;
  time_tbd: boolean | null;
  is_hidden: boolean | null;
  is_merged: boolean | null;
  archived_at: string | null;
}

/** Where an event stands: whether it is on, and when. */
export interface Standing {
  status: EventStatus;
  start: string | null;
  /** The source said there is no time yet, whatever the clock part reads. */
  timeTbd?: boolean;
}

const standing = (status: string | null, start: string | null, timeTbd = false): Standing => ({
  status: eventStatusOf({ event_status: status }),
  start,
  timeTbd,
});

const byTime = (a: EventChange, b: EventChange) => Date.parse(a.changed_at) - Date.parse(b.changed_at);

/** Changes grouped by event, oldest first. */
export function changesByEvent(changes: readonly EventChange[]): Map<string, EventChange[]> {
  const out = new Map<string, EventChange[]>();
  for (const change of [...changes].sort(byTime)) {
    const list = out.get(change.event_id) ?? [];
    list.push(change);
    out.set(change.event_id, list);
  }
  return out;
}

/** An event's changes as one: how it stood before the first, and after the last. */
export function netChange(changes: readonly EventChange[]): { before: Standing; after: Standing } {
  const first = changes[0];
  const last = changes[changes.length - 1];
  return {
    before: standing(first.old_status, first.old_start),
    after: standing(last.new_status, last.new_start),
  };
}

/** More than MAX_CHANGED_EVENTS events changing within an hour of each other. */
export interface Burst {
  start: string;
  end: string;
  events: number;
}

/**
 * The bursts in a run's changes. A sliding hour, not a clock hour: a correction
 * that straddles 11:00 would otherwise be two halves, each small enough to mail.
 * Only changes worth telling count, so a job that nudges a thousand rows by a
 * minute is not one.
 */
export function findBursts(changes: readonly EventChange[]): Burst[] {
  const news = [...changes].sort(byTime).filter((c) => {
    const { before, after } = netChange([c]);
    return describeChange(before, after) !== null;
  });
  const at = news.map((c) => Date.parse(c.changed_at));
  const inWindow = new Map<string, number>();
  const spans: [number, number][] = [];
  for (let first = 0, last = 0; last < news.length; last++) {
    inWindow.set(news[last].event_id, (inWindow.get(news[last].event_id) ?? 0) + 1);
    for (; at[last] - at[first] > BURST_MS; first++) {
      const left = inWindow.get(news[first].event_id)! - 1;
      if (left > 0) inWindow.set(news[first].event_id, left);
      else inWindow.delete(news[first].event_id);
    }
    if (inWindow.size <= MAX_CHANGED_EVENTS) continue;
    // Within an hour of the one before it is the same job still running.
    const open = spans[spans.length - 1];
    if (open && at[first] - open[1] <= BURST_MS) open[1] = at[last];
    else spans.push([at[first], at[last]]);
  }
  return spans.map(([start, end]) => ({
    start: new Date(start).toISOString(),
    end: new Date(end).toISOString(),
    events: new Set(news.filter((_, i) => at[i] >= start && at[i] <= end).map((c) => c.event_id)).size,
  }));
}

/**
 * What is left to tell once bursts are out. An event whose latest change was in
 * a burst is dropped whole: its row now holds the correction. One that changed
 * again afterwards is kept, with its other changes, because that is news.
 */
export function withoutBursts(
  byEvent: ReadonlyMap<string, EventChange[]>,
  bursts: readonly Burst[],
): Map<string, EventChange[]> {
  const inBurst = (c: EventChange) => {
    const at = Date.parse(c.changed_at);
    return bursts.some((b) => at >= Date.parse(b.start) && at <= Date.parse(b.end));
  };
  const out = new Map<string, EventChange[]>();
  for (const [id, changes] of byEvent) {
    if (inBurst(changes[changes.length - 1])) continue;
    out.set(id, changes.filter((c) => !inBurst(c)));
  }
  return out;
}

/** The failed run's error, which is also the admin's alert. */
export function burstMessage(bursts: readonly Burst[]): string {
  return bursts
    .map((b) =>
      `${b.events} events changed between ${b.start} and ${b.end}, more than ${MAX_CHANGED_EVENTS} within an hour. ` +
      `That looks like a data correction, so nobody was told about those changes. Any others were handled as usual.`
    )
    .join(" ");
}

export function isSettled(changes: readonly EventChange[], now: Date): boolean {
  return now.getTime() - Date.parse(changes[changes.length - 1].changed_at) >= SETTLE_MS;
}

/** How the row stands now. A notice in its title counts, as everywhere else. */
export function currentStanding(event: CurrentEvent): Standing {
  return {
    status: eventStatusOf(event),
    start: event.event_start_utc ?? event.date,
    timeTbd: event.time_tbd === true,
  };
}

/** Listed, and not over. */
export function isMailable(event: CurrentEvent, now: Date): boolean {
  if (event.is_hidden || event.is_merged || event.archived_at) return false;
  const start = Date.parse(event.event_start_utc ?? event.date ?? "");
  if (Number.isNaN(start)) return false;
  const end = Date.parse(event.end_date ?? "");
  return (Number.isNaN(end) ? start + NO_END_MS : Math.max(start, end)) > now.getTime();
}

const validStart = (s: Standing): Date | null => {
  const d = new Date(s.start ?? "");
  return Number.isNaN(d.getTime()) ? null : d;
};
const centralDay = (d: Date) => centralWallClockFromUtc(d).slice(0, 10);
const hasRealTime = (s: Standing, d: Date) =>
  !s.timeTbd && !PLACEHOLDER_TIMES.has(centralWallClockFromUtc(d).slice(11));

const clock = (d: Date) =>
  new Intl.DateTimeFormat("en-US", { timeZone: CENTRAL_TZ, hour: "numeric", minute: "2-digit" })
    .format(d)
    // ICU puts a narrow no-break space before AM/PM.
    .replace(/\s/g, " ");

/** "Fri, Jan 9 at 7:00 PM", or the day alone when no time was given. */
function when(s: Standing, d: Date, withYear = false): string {
  const day = new Intl.DateTimeFormat("en-US", {
    timeZone: CENTRAL_TZ,
    weekday: "short",
    month: "short",
    day: "numeric",
    year: withYear ? "numeric" : undefined,
  }).format(d);
  return hasRealTime(s, d) ? `${day} at ${clock(d)}` : day;
}

/**
 * What to tell someone who last knew `before`, or null when it isn't worth a
 * mail: the same day with a small shift, or a time where one side is a
 * placeholder.
 */
export function describeChange(before: Standing, after: Standing): string | null {
  const from = validStart(before);
  const to = validStart(after);
  const planned = from ? `It was planned for ${when(before, from)}.` : "";
  if (after.status !== "scheduled") {
    if (after.status === before.status) return null;
    const word = after.status === "cancelled" ? "Cancelled" : "Postponed";
    return `${word}, according to its listing. ${planned}`.trim();
  }

  let moved: string | null = null;
  if (from && to) {
    if (centralDay(from) !== centralDay(to)) {
      const years = centralDay(from).slice(0, 4) !== centralDay(to).slice(0, 4);
      moved = `Moved from ${when(before, from, years)} to ${when(after, to, years)}.`;
    } else if (
      hasRealTime(before, from) && hasRealTime(after, to) &&
      Math.abs(to.getTime() - from.getTime()) >= MIN_SHIFT_MS
    ) {
      moved = `Now starts at ${clock(to)}, not ${clock(from)}, on ${when({ ...after, timeTbd: true }, to)}.`;
    }
  }
  if (before.status === "scheduled") return moved;
  const again = `Back on, according to its listing.`;
  return moved ? `${again} ${moved}` : to ? `${again} It is set for ${when(after, to)}.` : again;
}

/** The new status plus the new start: one notice each per person per event. */
export function changeKey(s: Standing): string {
  const start = validStart(s);
  return `${s.status}|${start ? start.toISOString() : ""}`;
}

/** What a sent notice told its reader, or null for a key this didn't write. */
export function standingFromKey(key: string): Standing | null {
  const [status, start, ...rest] = key.split("|");
  if (rest.length > 0 || start === undefined || !["scheduled", "cancelled", "postponed"].includes(status)) return null;
  return { status: status as EventStatus, start: start || null };
}

/**
 * How the event stood when this person last knew it: what our latest mail told
 * them, else how it was when they saved it. Null when it hasn't changed since.
 *
 * Without the first half a show called off, mailed about, and put back on
 * inside the window nets out to "nothing changed", and the reader is never
 * told it is on after all.
 */
export function lastKnown(
  changes: readonly EventChange[],
  savedAt: string,
  told: { change_key: string; sent_at: string } | null,
): Standing | null {
  if (told) {
    const known = standingFromKey(told.change_key);
    if (known) return known;
  }
  const saved = Date.parse(savedAt);
  const next = changes.find((c) => Date.parse(c.changed_at) > saved);
  return next ? standing(next.old_status, next.old_start) : null;
}

export interface MailItem {
  event: CurrentEvent;
  text: string;
}

export function changeLink(event: CurrentEvent, siteUrl: string): string {
  return `${siteUrl}${eventPath(event)}?utm_source=event-change&utm_medium=email`;
}

export function subjectFor(items: readonly MailItem[]): string {
  return items.length === 1
    ? `Change to an event you saved: ${items[0].event.title}`
    : `Changes to ${items.length} events you saved`;
}

/** Longest title or line a notification carries; phones show less than this. */
const PUSH_TEXT_MAX = 180;
const cut = (s: string) => (s.length <= PUSH_TEXT_MAX ? s : `${s.slice(0, PUSH_TEXT_MAX - 3).trimEnd()}...`);

/** One notification for everything in the email. A tap opens the event, or Saved when there are several. */
export function buildChangePush(items: readonly MailItem[]): PushMessage {
  if (items.length === 1) {
    const { event, text } = items[0];
    return { title: cut(event.title), body: cut(text), data: { type: "event", id: event.id } };
  }
  return {
    title: subjectFor(items),
    body: cut(items.map((item) => item.event.title).join(", ")),
    data: { url: "com.desmoines.aipulse://favorites" },
  };
}

/** The body. renderEmail() adds the footer and the opt-out. */
export function buildChangeEmail(items: readonly MailItem[], siteUrl: string): { html: string; text: string } {
  const heading = items.length === 1 ? "An event you saved has changed" : "Events you saved have changed";
  const advice = "Check the event's own listing before you go.";
  const rows = items
    .map((item) =>
      `<tr><td style="padding:12px 0;border-bottom:1px solid #eee;">
        <a href="${escapeHtmlAttr(changeLink(item.event, siteUrl))}" style="color:#1a1a1a;font-weight:600;">${escapeHtml(item.event.title)}</a>
        <div style="color:#444;font-size:15px;margin-top:4px;">${escapeHtml(item.text)}</div>
      </td></tr>`
    )
    .join("");
  return {
    html: `<h2 style="margin:0 0 16px;">${heading}</h2>
    <table style="width:100%;border-collapse:collapse;">${rows}</table>
    <p style="color:#444;margin:16px 0 0;">${advice}</p>`,
    text: [
      heading,
      "",
      ...items.flatMap((item) => [`- ${item.event.title}`, `  ${item.text}`, `  ${changeLink(item.event, siteUrl)}`]),
      "",
      advice,
    ].join("\n"),
  };
}
