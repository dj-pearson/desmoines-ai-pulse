import { formatInTimeZone } from "date-fns-tz";
import { DES_MOINES_TIME_ZONE, formatOpenStatusLine, type RestaurantOpenResult } from "@/lib/restaurantStatus";

/**
 * How far a restaurant's listed hours can be trusted: who gave them and when,
 * and whether today is a day they are likely to be wrong. The clock is always
 * passed in. None of this changes what the evaluator says is open.
 *
 * tests/fixtures/restaurant-hours-trust-cases.json holds the cases, so another
 * platform can read the same ones.
 */

/** Hours checked longer ago than this carry "call ahead". */
export const HOURS_FRESH_DAYS = 30;

const DAY_MS = 86_400_000;

/** "Dec 20, 2026" in Central time, or null for anything that is not a date. */
export function centralShortDate(value: unknown): string | null {
  if (typeof value !== "string" || !value) return null;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : formatInTimeZone(date, DES_MOINES_TIME_ZONE, "MMM d, yyyy");
}

/**
 * Where the hours came from and how old they are, or null when there are no
 * hours or no date to vouch for them. Hours an owner set carry source "owner"
 * and setAt (WEB-ADS-048); Google's carry fetchedAt (_shared/placeHours.ts).
 */
export function hoursTrustLine(hoursJson: unknown, now: Date): string | null {
  const raw = hoursJson as
    | { periods?: unknown; source?: unknown; setAt?: unknown; fetchedAt?: unknown }
    | null
    | undefined;
  if (!raw || !Array.isArray(raw.periods) || raw.periods.length === 0) return null;
  if (raw.source === "owner") {
    const setOn = centralShortDate(raw.setAt);
    return setOn ? `Hours from the owner, updated ${setOn}` : "Hours from the owner";
  }
  const checkedOn = centralShortDate(raw.fetchedAt);
  if (!checkedOn) return null;
  const ageDays = Math.floor((now.getTime() - Date.parse(raw.fetchedAt as string)) / DAY_MS);
  return ageDays <= HOURS_FRESH_DAYS
    ? `Hours from Google, checked ${checkedOn}`
    : `Hours last checked ${checkedOn}, call ahead`;
}

/** Easter Sunday's month and day (Gregorian, the Meeus/Jones/Butcher method). */
function easterMonthDay(year: number): string {
  const a = year % 19;
  const b = Math.floor(year / 100);
  const c = year % 100;
  const d = Math.floor(b / 4);
  const e = b % 4;
  const g = Math.floor((8 * b + 13) / 25);
  const h = (19 * a + b - d - g + 15) % 30;
  const i = Math.floor(c / 4);
  const k = c % 4;
  const l = (32 + 2 * e + 2 * i - h - k) % 7;
  const m = Math.floor((a + 11 * h + 22 * l) / 451);
  const month = Math.floor((h + l - 7 * m + 114) / 31);
  const day = ((h + l - 7 * m + 114) % 31) + 1;
  return `${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}

const FIXED_HOLIDAYS: Record<string, string> = {
  "01-01": "New Year's Day",
  "07-04": "Fourth of July",
  "12-24": "Christmas Eve",
  "12-25": "Christmas Day",
};

/** The holiday on this Central calendar date when many places change their hours, else null. */
export function holidayName(date: Date): string | null {
  const [year, monthDay, weekday] = formatInTimeZone(date, DES_MOINES_TIME_ZONE, "yyyy|MM-dd|i").split("|");
  const fixed = FIXED_HOLIDAYS[monthDay];
  if (fixed) return fixed;
  // The fourth Thursday of November is always the 22nd to the 28th.
  if (weekday === "4" && monthDay >= "11-22" && monthDay <= "11-28") return "Thanksgiving";
  return monthDay === easterMonthDay(Number(year)) ? "Easter Sunday" : null;
}

export const HOLIDAY_OPEN_LINE = "Holiday hours, call ahead";

const MINUTE_MS = 60_000;

/**
 * The holiday that makes this result's usual hours unreliable, or null: today,
 * for a place they call open, or for one they say opens later the same Central
 * day ("opens 5 PM" on Christmas). A next opening on another date is not held
 * against today.
 */
export function unconfirmedHoliday(result: RestaurantOpenResult | null, now: Date): string | null {
  if (!result) return null;
  if (!result.isOpen) {
    if (typeof result.nextOpensInMinutes !== "number") return null;
    const opensAt = new Date(now.getTime() + result.nextOpensInMinutes * MINUTE_MS);
    const day = (d: Date) => formatInTimeZone(d, DES_MOINES_TIME_ZONE, "yyyy-MM-dd");
    if (day(opensAt) !== day(now)) return null;
  }
  return holidayName(now);
}

/** The status line for a card or row: on a holiday, usual hours are no reason to say "Open until 10 PM" or "opens 5 PM". */
export function cardStatusLine(result: RestaurantOpenResult, now: Date): string | null {
  return unconfirmedHoliday(result, now) ? HOLIDAY_OPEN_LINE : formatOpenStatusLine(result);
}

/**
 * The detail page's sentence when the usual hours say open, or open later
 * today, on a holiday, else null: "Usual hours: open until 10 PM. New Year's
 * Day hours not confirmed, call ahead."
 */
export function holidayHoursSentence(result: RestaurantOpenResult | null, now: Date): string | null {
  const holiday = unconfirmedHoliday(result, now);
  if (!result || !holiday) return null;
  const usual = result.isOpen
    ? result.closesAt ? `open until ${result.closesAt}` : "open 24 hours"
    : `closed, opens ${result.nextOpensAt}`;
  return `Usual hours: ${usual}. ${holiday} hours not confirmed, call ahead.`;
}
