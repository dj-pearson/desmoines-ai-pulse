/**
 * Is an ingested end date the event's own end, or the end of a series?
 * (WEB-BE-079, WEB-BE-082.) The rule lives in eventEndDateRule.json so the
 * Python crawler (crawlers/event_detail.py keeps_end_date), this module and
 * the one-off repair SQL apply the same one; the `cases` in that file are run
 * against both implementations.
 *
 * In order: a span of at most maxSpanDays is kept; a Festival, or a title
 * naming an exhibit, festival, fair or season, is kept at any span; a title or
 * description that says weekly or monthly, or a weekday plural in the title,
 * loses it; anything else is kept up to maxRunningSpanDays.
 */
import rule from "./eventEndDateRule.json" with { type: "json" };

export interface EndDateRule {
  maxSpanDays: number;
  maxRunningSpanDays: number;
  maxOneNightDays: number;
  minRunWeekdays: number;
  multiDayCategories: string[];
  multiDayTitleWords: string[];
  seriesWords: string[];
  seriesTitleWeekdays: string[];
}

export const END_DATE_RULE: EndDateRule = rule;

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** Word-boundary match, plural allowed: "exhibit" finds "Exhibits", not "exhibition". */
function hasWord(text: string, words: string[]): boolean {
  return words.some((w) => new RegExp(`\\b${escape(w)}s?\\b`).test(text));
}

export function keepsEndDate(
  spanDays: number,
  title: string,
  category: string | null | undefined,
  description = "",
  r: EndDateRule = END_DATE_RULE,
): boolean {
  if (spanDays <= r.maxSpanDays) return true;
  const t = (title ?? "").toLowerCase();
  if (r.multiDayCategories.includes(category ?? "") || hasWord(t, r.multiDayTitleWords)) return true;
  if (hasWord(`${t} ${(description ?? "").toLowerCase()}`, r.seriesWords) || hasWord(t, r.seriesTitleWeekdays)) {
    return false;
  }
  return spanDays <= r.maxRunningSpanDays;
}

const WEEKDAYS = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"];
const DAY = WEEKDAYS.join("|");

/** "Recurring weekly every day until ...", or weekly on at least minRunWeekdays
 *  weekdays, ranges expanded. Reads only the clause that says how it recurs. */
function recursNearlyEveryDay(description: string, r: EndDateRule): boolean {
  for (const clause of description.toLowerCase().matchAll(/\bweekly\b([^.]*)/g)) {
    const text = clause[1].split(/\buntil\b/)[0];
    if (/\bevery day\b/.test(text)) return true;
    const days = new Set<number>();
    for (const m of text.matchAll(new RegExp(`\\b(${DAY})\\b(?:\\s*(?:through|thru|to|-)\\s*(${DAY})\\b)?`, "g"))) {
      const from = WEEKDAYS.indexOf(m[1]);
      const steps = m[2] ? (WEEKDAYS.indexOf(m[2]) - from + 7) % 7 : 0;
      for (let i = 0; i <= steps; i++) days.add((from + i) % 7);
    }
    if (days.size >= r.minRunWeekdays) return true;
  }
  return false;
}

/**
 * Does a stored row with this end run as ONE event, so that a later day inside
 * the span is a copy of it? Stricter than keepsEndDate, which keeps any end
 * within maxSpanDays: see $runComment in the JSON. Mirrored by
 * runs_as_one_event in crawlers/event_detail.py; `runCases` hold both to it.
 */
export function runsAsOneEvent(
  spanDays: number,
  title: string,
  category: string | null | undefined,
  description = "",
  r: EndDateRule = END_DATE_RULE,
): boolean {
  if (!(spanDays > r.maxOneNightDays)) return false;
  if (spanDays <= r.maxSpanDays && recursNearlyEveryDay(description ?? "", r)) return true;
  // Asked as if past the short-span allowance, so the series words decide.
  return keepsEndDate(Math.max(spanDays, r.maxSpanDays + 1), title, category, description, r);
}
