/**
 * Setup file for `vitest.future.config.ts` (WEB-QA-066 AC4): moves the clock
 * FUTURE_CLOCK_DAYS ahead (default 90) for every test, so a test that only
 * passes until its hardcoded dates go by fails now instead of on that day.
 *
 * dealFreshness.test.ts is the shape this exists for: a NOW in the past fed to
 * code that reads the real clock. It has no future literal, so
 * check-fixture-dates could not have flagged it; it went red two days after it
 * was written.
 *
 * The clock is shifted, not frozen. vi.setSystemTime would freeze Date, and a
 * frozen clock breaks tests that measure elapsed time for reasons that have
 * nothing to do with dates. The shifted Date keeps ticking.
 *
 * How it interacts with a test's own clock handling:
 * - vi.useFakeTimers() starts from Date.now(), which is the shifted value, and
 *   vi.useRealTimers() puts back the Date it found, which is this one.
 * - vi.setSystemTime() without fake timers swaps in vitest's MockDate, and
 *   vi.useRealTimers() then restores vitest's own copy of the unshifted Date.
 *   The beforeEach below puts the shift back when it finds that unshifted Date,
 *   and leaves any other Date (a pin the test set) alone.
 */
import { beforeEach } from 'vitest';

const DAY_MS = 24 * 60 * 60 * 1000;

export function futureClockDays(raw: string | undefined): number {
  if (raw === undefined || raw === '') return 90;
  const days = Number(raw);
  if (!Number.isInteger(days) || days < 1) {
    throw new Error(`FUTURE_CLOCK_DAYS must be a positive whole number, got "${raw}"`);
  }
  return days;
}

const OFFSET_MS = futureClockDays(process.env.FUTURE_CLOCK_DAYS) * DAY_MS;
const RealDate = globalThis.Date;

const shiftedNow = (): number => RealDate.now() + OFFSET_MS;

// A Proxy rather than a subclass so `Date()` called without `new` still works
// and `instanceof Date` keeps meaning RealDate.prototype.
const ShiftedDate = new Proxy(RealDate, {
  construct(target, args: unknown[], newTarget) {
    if (args.length === 0) return new target(shiftedNow());
    return Reflect.construct(target, args, newTarget);
  },
  apply() {
    return new RealDate(shiftedNow()).toString();
  },
  get(target, prop, receiver) {
    if (prop === 'now') return shiftedNow;
    return Reflect.get(target, prop, receiver);
  },
});

globalThis.Date = ShiftedDate;

beforeEach(() => {
  if (globalThis.Date === RealDate) globalThis.Date = ShiftedDate;
});
