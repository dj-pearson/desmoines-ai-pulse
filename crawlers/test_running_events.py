#!/usr/bin/env python3
"""Offline checks that an ongoing event is stored once, not once a day (WEB-BE-082).

    python crawlers/test_running_events.py

Catch Des Moines lists an ongoing event (a pop-up, an exhibit, Photos with
Santa) under every day it runs. The duplicate check keyed on title, venue and
day, so each daily crawl inserted another row, every one carrying the same
end_date and every one shown as running: on 2026-12-19 production held 364
running rows for 81 events, and /events/today listed Photos with Santa seven
times. A row that started earlier and runs through the incoming day is now the
same event, the rule tier 5 of supabase/functions/_shared/eventDedup.ts applies.
"""
import asyncio
import os
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)

from test_dedupe import load_crawler_class  # noqa: E402
from test_listing_update import run_checks as listing_update_checks  # noqa: E402


class FakeQuery:
    """Records the filters of one PostgREST read and answers from a script."""

    def __init__(self, log, answers):
        self.log = log
        self.answers = answers
        self.filters = []

    def select(self, *_a):
        return self

    def _add(self, op, col, val):
        self.filters.append((op, col, val))
        return self

    def ilike(self, col, val):
        return self._add("ilike", col, val)

    def eq(self, col, val):
        return self._add("eq", col, val)

    def lt(self, col, val):
        return self._add("lt", col, val)

    def gte(self, col, val):
        return self._add("gte", col, val)

    def limit(self, n):
        return self._add("limit", None, n)

    def execute(self):
        self.log.append(self.filters)

        class R:
            pass

        r = R()
        r.data = self.answers.pop(0) if self.answers else []
        return r


class FakeSupabase:
    def __init__(self, answers):
        self.log = []
        self.answers = list(answers)

    def table(self, _name):
        return FakeQuery(self.log, self.answers)


def main():
    failures = []

    def check(name, cond, detail=""):
        print(f"  {'ok  ' if cond else 'FAIL'}  {name} {detail if not cond else ''}")
        if not cond:
            failures.append(name)

    Crawler = load_crawler_class()
    ns = Crawler.__init__.__globals__
    covers_day = ns["covers_day"]
    central_day_start_utc = ns["central_day_start_utc"]
    absolute_detail_url = ns["absolute_detail_url"]

    print("the rule, mirrored from coversDay in eventDedup.ts")
    check("a day inside the run is covered", covers_day("2026-12-04", "2026-12-25", "2026-12-19"))
    check("the last day is covered", covers_day("2026-12-04", "2026-12-25", "2026-12-25"))
    check("the day after is not", not covers_day("2026-12-04", "2026-12-25", "2026-12-26"))
    check("a same-day end is not a run", not covers_day("2026-12-04", "2026-12-04", "2026-12-04"))
    check("Central midnight in December is 06:00Z", central_day_start_utc("2026-12-19") == "2026-12-19T06:00:00+00:00")
    check("Central midnight in July is 05:00Z", central_day_start_utc("2026-07-04") == "2026-07-04T05:00:00+00:00")
    check("a relative detail path is made absolute",
          absolute_detail_url("/event/photos-with-santa/59996/") == "https://www.catchdesmoines.com/event/photos-with-santa/59996/")
    check("no path, no url", absolute_detail_url(None) is None and absolute_detail_url("") is None)

    santa_detail = {"end_date_raw": "2026-12-25"}

    def santa(day, with_end=True):
        e = {"title": "Photos with Santa", "date": day, "venue": "Merle Hay Mall", "location": "Des Moines, IA"}
        if with_end:
            e["_detail"] = santa_detail
        return e

    async def run(events):
        crawler = Crawler(dry_run=True)
        crawler.known_venues = []
        inserted = 0
        for e in events:
            if await crawler._check_duplicate(e):
                crawler.duplicates_skipped += 1
                continue
            if await crawler._insert_event(e):
                inserted += 1
        return inserted, crawler.duplicates_skipped

    print("\nwithin one run")
    days = ["2026-12-19", "2026-12-20", "2026-12-21"]
    inserted, skipped = asyncio.run(run([santa(d) for d in days]))
    check("an event listed under three days with an end date is written once",
          (inserted, skipped) == (1, 2), f"inserted={inserted} skipped={skipped}")
    inserted, skipped = asyncio.run(run([santa(d, with_end=False) for d in days]))
    check("counter: without an end date the three days stay three rows",
          (inserted, skipped) == (3, 0), f"inserted={inserted} skipped={skipped}")
    inserted, _ = asyncio.run(run([santa("2026-12-19"), santa("2026-12-27")]))
    check("a listing after the end date is a new row", inserted == 2, f"inserted={inserted}")

    print("\nagainst the table")

    def db_check(answers, event):
        crawler = Crawler(dry_run=False)
        crawler.supabase = FakeSupabase(answers)
        verdict = asyncio.run(crawler._check_duplicate(event))
        return verdict, crawler.supabase.log

    santa_row = {
        "id": "running-row", "title": "Photos with Santa", "category": "Family",
        "original_description": "Recurring daily until December 24, 2026.",
        "date": "2026-11-28T18:00:00+00:00", "end_date": "2026-12-25T05:59:59+00:00",
    }
    verdict, log = db_check([[], [santa_row]], santa("2026-12-19"))
    check("a row running through the day is a duplicate", verdict is True)
    check("two reads: same day, then running", len(log) == 2, str(log))
    running = log[1] if len(log) > 1 else []
    check("the running read asks for an earlier start day", ("lt", "event_local_date", "2026-12-19") in running, str(running))
    check("and an end at or after the day's Central midnight",
          ("gte", "end_date", "2026-12-19T06:00:00+00:00") in running, str(running))
    check("and the same title and venue",
          ("ilike", "title", "Photos with Santa") in running and ("ilike", "venue", "Merle Hay Mall") in running, str(running))

    trivia_row = {
        "id": "series-row", "title": "Photos with Santa", "category": "Entertainment",
        "original_description": "Recurring weekly on Thursday until November 16, 2028.",
        "date": "2026-12-04T01:00:00+00:00", "end_date": "2028-11-17T05:59:59+00:00",
    }
    verdict, log = db_check([[], [trivia_row]], santa("2026-12-19"))
    check("a row whose end is a series end (WEB-BE-079) is not running", verdict is False)

    last_weeks = {
        **trivia_row, "original_description": "Recurring weekly on Saturday until December 25, 2026.",
        "date": "2026-12-13T01:00:00+00:00", "end_date": "2026-12-26T05:59:59+00:00",
    }
    verdict, log = db_check([[], [last_weeks]], santa("2026-12-19"))
    check("a weekly night in the series' last two weeks is not a copy of the one before", verdict is False)

    verdict, log = db_check([[], [{"id": "no-dates"}]], santa("2026-12-19"))
    check("a row that cannot be judged is not running", verdict is False)

    verdict, log = db_check([[], []], santa("2026-12-19"))
    check("counter: nothing running and nothing that day is not a duplicate", verdict is False)

    verdict, log = db_check([[{"id": "same-day"}]], santa("2026-12-19"))
    check("a same-day match still stops at the first read", verdict is True and len(log) == 1, str(log))

    failures += listing_update_checks()

    if failures:
        print(f"\n{len(failures)} check(s) failed")
        sys.exit(1)
    print("\nall checks passed")


if __name__ == "__main__":
    main()
