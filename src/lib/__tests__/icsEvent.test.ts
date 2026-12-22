/**
 * Tests for ICS generation (WEB-FEAT-026).
 *
 * The first two describe blocks pin the two bugs that shipped in the
 * implementation this replaces: local wall-clock time labelled as UTC, and
 * unescaped ICS text. Both were live, and both are invisible in review because
 * the output looks like a plausible timestamp and a plausible title.
 */
import { describe, it, expect } from 'vitest';
import {
  buildEventIcs,
  formatIcsDateOnly,
  nextIcsDateOnly,
  escapeIcsText,
  formatIcsDate,
  googleCalendarUrl,
  hasUsableDate,
  outlookCalendarUrl,
  resolveEnd,
  resolveStart,
  toIcsEvent,
  DEFAULT_DURATION_MS,
} from '../icsEvent';

const EVENING_EVENT = {
  id: 'abc-123',
  title: 'Jazz in the Park',
  // 7pm Central on 2026-09-08, expressed as an offset so the test does not
  // depend on the runner's timezone.
  date: '2026-09-08T19:00:00-05:00',
};

describe('formatIcsDate (the timezone regression)', () => {
  it('emits the UTC instant, not local wall-clock time', () => {
    // The old implementation produced 20260908T190000Z for this instant, which
    // is 2pm Central: five hours early, every single time.
    expect(formatIcsDate(new Date('2026-09-08T19:00:00-05:00'))).toBe('20260909T000000Z');
  });

  it('round-trips a UTC input unchanged', () => {
    expect(formatIcsDate(new Date('2026-01-15T08:30:00Z'))).toBe('20260115T083000Z');
  });

  it('handles the standard-time offset too', () => {
    // January is CST (-06:00), so the offset differs from the September case.
    expect(formatIcsDate(new Date('2026-01-15T19:00:00-06:00'))).toBe('20260116T010000Z');
  });

  it('always ends in Z and carries no punctuation', () => {
    const formatted = formatIcsDate(new Date('2026-07-04T12:00:00Z'));
    expect(formatted).toMatch(/^\d{8}T\d{6}Z$/);
  });
});

describe('escapeIcsText (the field-corruption regression)', () => {
  it('escapes commas, which would otherwise split the field', () => {
    expect(escapeIcsText('Wine, Cheese & Jazz')).toBe('Wine\\, Cheese & Jazz');
  });

  it('escapes semicolons', () => {
    expect(escapeIcsText('Doors 6pm; music 8pm')).toBe('Doors 6pm\\; music 8pm');
  });

  it('escapes newlines', () => {
    expect(escapeIcsText('Line one\nLine two')).toBe('Line one\\nLine two');
    expect(escapeIcsText('Line one\r\nLine two')).toBe('Line one\\nLine two');
  });

  it('escapes backslashes first so escapes are not double-escaped', () => {
    expect(escapeIcsText('a\\b')).toBe('a\\\\b');
    // A backslash next to a comma must produce exactly one escape for each.
    expect(escapeIcsText('a\\,b')).toBe('a\\\\\\,b');
  });
});

describe('resolveStart / resolveEnd', () => {
  it('prefers event_start_utc over the loose date column', () => {
    const start = resolveStart({
      ...EVENING_EVENT,
      event_start_utc: '2026-09-09T01:00:00Z',
    });
    expect(start.toISOString()).toBe('2026-09-09T01:00:00.000Z');
  });

  it('defaults to DEFAULT_EVENT_HOURS (three) with no published end', () => {
    expect(DEFAULT_DURATION_MS).toBe(3 * 60 * 60 * 1000);
    const start = resolveStart(EVENING_EVENT);
    const end = resolveEnd(EVENING_EVENT, start);
    expect(end.getTime() - start.getTime()).toBe(DEFAULT_DURATION_MS);
  });

  it('uses a published end when there is one', () => {
    const event = { ...EVENING_EVENT, event_end_utc: '2026-09-09T03:30:00Z' };
    const start = resolveStart(event);
    expect(resolveEnd(event, start).toISOString()).toBe('2026-09-09T03:30:00.000Z');
  });

  it('ignores an end that precedes the start', () => {
    // A negative-duration event renders unpredictably across clients, so the
    // default is safer than the published value.
    const event = { ...EVENING_EVENT, event_end_utc: '2026-09-01T00:00:00Z' };
    const start = resolveStart(event);
    expect(resolveEnd(event, start).getTime() - start.getTime()).toBe(DEFAULT_DURATION_MS);
  });

  it('ignores an unparseable end', () => {
    const event = { ...EVENING_EVENT, event_end_utc: 'not a date' };
    const start = resolveStart(event);
    expect(resolveEnd(event, start).getTime() - start.getTime()).toBe(DEFAULT_DURATION_MS);
  });
});

describe('buildEventIcs', () => {
  it('writes the correct UTC start and end', () => {
    const ics = buildEventIcs(EVENING_EVENT)!;
    expect(ics).toContain('DTSTART:20260909T000000Z');
    expect(ics).toContain('DTEND:20260909T030000Z');
  });

  it('escapes the summary', () => {
    const ics = buildEventIcs({ ...EVENING_EVENT, title: 'Wine, Cheese & Jazz' })!;
    expect(ics).toContain('SUMMARY:Wine\\, Cheese & Jazz');
  });

  it('strips HTML from the description', () => {
    const ics = buildEventIcs({
      ...EVENING_EVENT,
      description: '<p>Live <strong>music</strong></p>',
    })!;
    expect(ics).toContain('DESCRIPTION:Live music');
    expect(ics).not.toContain('<strong>');
  });

  it('uses CRLF line endings, as the spec requires', () => {
    const ics = buildEventIcs(EVENING_EVENT)!;
    expect(ics).toContain('\r\n');
    expect(ics.split('\r\n')[0]).toBe('BEGIN:VCALENDAR');
  });

  it('omits optional properties rather than emitting empty ones', () => {
    const ics = buildEventIcs(EVENING_EVENT)!;
    expect(ics).not.toContain('DESCRIPTION:\r\n');
    expect(ics).not.toContain('LOCATION:');
  });

  it('prefers venue over location', () => {
    const ics = buildEventIcs({
      ...EVENING_EVENT,
      venue: 'Water Works Park',
      location: 'Des Moines, IA',
    })!;
    expect(ics).toContain('LOCATION:Water Works Park');
  });

  it('opens and closes every block it opens', () => {
    const ics = buildEventIcs(EVENING_EVENT)!;
    for (const block of ['VCALENDAR', 'VEVENT', 'VALARM']) {
      expect(ics).toContain(`BEGIN:${block}`);
      expect(ics).toContain(`END:${block}`);
    }
  });

  it('returns null for an unparseable date rather than an Invalid Date file', () => {
    expect(buildEventIcs({ id: 'x', title: 'Broken', date: 'not a date' })).toBeNull();
    expect(hasUsableDate({ id: 'x', title: 'Broken', date: 'not a date' })).toBe(false);
    expect(hasUsableDate(EVENING_EVENT)).toBe(true);
  });
});

describe('calendar links', () => {
  it('sends Google the UTC range', () => {
    const url = googleCalendarUrl(EVENING_EVENT)!;
    expect(url).toContain('dates=20260909T000000Z%2F20260909T030000Z');
  });

  it('sends Outlook ISO instants', () => {
    const url = outlookCalendarUrl(EVENING_EVENT)!;
    expect(url).toContain(encodeURIComponent('2026-09-09T00:00:00.000Z'));
  });

  it('returns null for an unusable date', () => {
    const broken = { id: 'x', title: 'Broken', date: 'nope' };
    expect(googleCalendarUrl(broken)).toBeNull();
    expect(outlookCalendarUrl(broken)).toBeNull();
  });

  it('does not ICS-escape URL parameters', () => {
    // ICS escaping inside a query string would put literal backslashes into
    // the calendar entry's title.
    const url = googleCalendarUrl({ ...EVENING_EVENT, title: 'Wine, Cheese' })!;
    expect(url).not.toContain('%5C');
  });
});

describe('all-day events (time_tbd)', () => {
  // SeatGeek publishes 03:30 as its no-time placeholder. Exporting that would
  // put a 3:30am entry in the reader's calendar.
  const PLACEHOLDER = {
    id: 'tbd-1',
    title: 'Date announced, time to follow',
    date: '2026-09-08T03:30:00Z',
    allDay: true,
  };

  it('formats the DATE in Des Moines local time, not UTC', () => {
    // 2026-09-09T02:00Z is 21:00 on the 8th in Central. The local calendar
    // date is the 8th; using the UTC date would advertise the 9th.
    expect(formatIcsDateOnly(new Date('2026-09-09T02:00:00Z'))).toBe('20260908');
  });

  it('rolls the exclusive end to the next day', () => {
    expect(nextIcsDateOnly('20260908')).toBe('20260909');
  });

  it('rolls across a month boundary', () => {
    expect(nextIcsDateOnly('20260831')).toBe('20260901');
  });

  it('rolls across a year boundary', () => {
    expect(nextIcsDateOnly('20261231')).toBe('20270101');
  });

  it('emits DATE values rather than a placeholder time', () => {
    const ics = buildEventIcs(PLACEHOLDER)!;
    expect(ics).toContain('DTSTART;VALUE=DATE:20260907');
    expect(ics).toContain('DTEND;VALUE=DATE:20260908');
    expect(ics).not.toContain('T033000Z');
  });

  it('sends Google a bare date range for an all-day event', () => {
    const url = googleCalendarUrl(PLACEHOLDER)!;
    expect(url).toContain('dates=20260907%2F20260908');
  });

  it('sends Outlook an all-day date range, not the placeholder time', () => {
    // The Outlook link ignored allDay, so a SeatGeek row opened as a 3:30am
    // entry and a 19:31:58 sentinel row as a 7:31pm one (WEB-FEAT-088).
    const params = new URL(outlookCalendarUrl(PLACEHOLDER)!).searchParams;
    expect(params.get('allday')).toBe('true');
    expect(params.get('startdt')).toBe('2026-09-07');
    expect(params.get('enddt')).toBe('2026-09-08');
  });

  it('sends Outlook a multi-day untimed run through its last day', () => {
    const params = new URL(
      outlookCalendarUrl({ ...PLACEHOLDER, event_end_utc: '2026-09-10T05:00:00Z' })!,
    ).searchParams;
    expect(params.get('startdt')).toBe('2026-09-07');
    // Midnight Central on the 10th belongs to the 9th, so the exclusive end is the 10th.
    expect(params.get('enddt')).toBe('2026-09-10');
  });

  it('keeps the Outlook link timed when allDay is not set', () => {
    const params = new URL(outlookCalendarUrl(EVENING_EVENT)!).searchParams;
    expect(params.get('allday')).toBeNull();
    expect(params.get('startdt')).toBe('2026-09-09T00:00:00.000Z');
  });

  it('does not ring an all-day entry at 11pm the night before', () => {
    // TRIGGER:-PT1H on a DATE start is 23:00 the previous evening.
    const ics = buildEventIcs(PLACEHOLDER)!;
    expect(ics).not.toContain('TRIGGER:-PT1H');
    expect(ics).toContain('TRIGGER:PT9H');
  });

  it('still alarms a timed event one hour before it starts', () => {
    expect(buildEventIcs(EVENING_EVENT)!).toContain('TRIGGER:-PT1H');
  });

  it('still emits a timed event when allDay is not set', () => {
    const ics = buildEventIcs({ ...PLACEHOLDER, allDay: false })!;
    expect(ics).toContain('DTSTART:20260908T033000Z');
    expect(ics).not.toContain('VALUE=DATE');
  });
});

describe('a cancelled event (WEB-BE-082)', () => {
  const row = { id: 'x', title: 'Opera/CANCELLED', date: '2026-10-02T00:00:00Z', event_status: 'cancelled' };

  it('downloads as cancelled, says it once, and rings no alarm', () => {
    const ics = buildEventIcs(toIcsEvent(row))!;
    expect(ics).toContain('SUMMARY:CANCELLED: Opera\r\n');
    expect(ics).toContain('STATUS:CANCELLED');
    expect(ics).not.toContain('VALARM');
  });

  it('is labelled in the Google and Outlook links', () => {
    const input = toIcsEvent({ ...row, title: 'Opera' });
    expect(new URL(googleCalendarUrl(input)!).searchParams.get('text')).toBe('CANCELLED: Opera');
    expect(new URL(outlookCalendarUrl(input)!).searchParams.get('subject')).toBe('CANCELLED: Opera');
    expect(new URL(googleCalendarUrl({ ...input, status: undefined })!).searchParams.get('text')).toBe('Opera');
  });
});

describe('toIcsEvent matches the page (events-pass2 WP4 item 3)', () => {
  it('exports a 19:31:58 sentinel row as an all-day DATE on its Central day', () => {
    // 19:31:58 CDT Fri Sep 4 is 00:31:58Z on the 5th.
    const ics = buildEventIcs(
      toIcsEvent({
        id: 's1',
        title: 'Sentinel Show',
        date: '2026-09-05T00:31:58+00:00',
        event_start_local: '2026-09-04T19:31:58',
      }),
    )!;
    expect(ics).toContain('DTSTART;VALUE=DATE:20260904');
    expect(ics).toContain('DTEND;VALUE=DATE:20260905');
    expect(ics).not.toContain('T003158Z');
  });

  it('exports a SeatGeek 03:30 row as all-day with no time_tbd column', () => {
    const input = toIcsEvent({
      id: 'sg',
      title: 'Arena Show',
      date: '2026-09-04T08:30:00+00:00',
      event_start_utc: '2026-09-04T08:30:00+00:00',
      event_start_local: '2026-09-04T03:30:00',
      source_url: 'https://seatgeek.com/arena-show-tickets/123',
    });
    expect(input.allDay).toBe(true);
    expect(buildEventIcs(input)).toContain('DTSTART;VALUE=DATE:20260904');
  });

  it('spans a three-day untimed festival through its last day', () => {
    // Fri Sep 4 to Sun Sep 6, no published hours. DTEND is exclusive: Mon 7th.
    const ics = buildEventIcs(
      toIcsEvent({
        id: 'fest',
        title: 'Harvest Festival',
        date: '2026-09-05T00:31:58+00:00',
        event_start_local: '2026-09-04T19:31:58',
        end_date: '2026-09-06T23:00:00+00:00',
      }),
    )!;
    expect(ics).toContain('DTSTART;VALUE=DATE:20260904');
    expect(ics).toContain('DTEND;VALUE=DATE:20260907');
  });

  it('uses end_date for a timed three-day festival', () => {
    const ics = buildEventIcs(
      toIcsEvent({
        id: 'fest2',
        title: 'Art Fair',
        date: '2026-09-04T15:00:00Z',
        event_start_utc: '2026-09-04T15:00:00Z',
        end_date: '2026-09-06T22:00:00Z',
      }),
    )!;
    expect(ics).toContain('DTSTART:20260904T150000Z');
    expect(ics).toContain('DTEND:20260906T220000Z');
  });

  it('links the canonical Central-dated slug on the site origin', () => {
    const ics = buildEventIcs(
      toIcsEvent({ id: 'abc', title: 'Jazz in the Park', date: '2026-09-09T00:00:00Z' }),
    )!;
    expect(ics).toContain('URL:https://desmoinesinsider.com/events/jazz-in-the-park-2026-09-08');
  });
});
