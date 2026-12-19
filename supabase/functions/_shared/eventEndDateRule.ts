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
