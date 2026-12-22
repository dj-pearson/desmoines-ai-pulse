#!/usr/bin/env python3
"""Offline checks that a re-crawled event updates its row (WEB-BE-082).

    python crawlers/test_listing_update.py

Also run by test_running_events.py, which is how CI reaches it:
event-crawler.yml is read from develop but checks out main, so a step naming a
file main does not have yet would fail every daily run until the next release.
"""
import asyncio
import json
import os
import sys
from datetime import datetime, timedelta

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)

from event_detail import schema_event_status, split_title_status  # noqa: E402
from listing_update import CENTRAL_TZ, clock_times, listing_id, page_start, without_locked  # noqa: E402
from test_dedupe import load_crawler_class  # noqa: E402

TODAY = datetime.now(CENTRAL_TZ).replace(hour=0, minute=0, second=0, microsecond=0)
URL = "https://www.catchdesmoines.com/event/jazz-night/123/"


def day(n):
    return (TODAY + timedelta(days=n)).strftime("%Y-%m-%d")


def utc(n, hour, minute=0):
    d = TODAY + timedelta(days=n)
    return d.replace(hour=hour, minute=minute).astimezone(tz=None).isoformat()


class Table:
    """One PostgREST request against an in-memory events table. Only the
    predicates the crawler uses; `missing` plays a column not migrated yet."""

    def __init__(self, db):
        self.db, self.tests, self.patch, self.new, self.window = db, [], None, None, (0, 999)

    def select(self, columns):
        if self.db.missing and self.db.missing in columns:
            raise RuntimeError(f"42703 column events.{self.db.missing} does not exist")
        return self

    def update(self, patch):
        self.patch = patch
        return self

    def insert(self, row):
        self.new = row
        return self

    def _where(self, test):
        self.tests.append(test)
        return self

    @staticmethod
    def _value(row, col):
        if col == "event_local_date":
            return datetime.fromisoformat(row["date"]).astimezone(CENTRAL_TZ).strftime("%Y-%m-%d")
        return row.get(col)

    def ilike(self, col, val):
        return self._where(lambda r: (r.get(col) or "").lower() == val.replace("\\", "").lower())

    def eq(self, col, val):
        return self._where(lambda r: self._value(r, col) == val)

    def lt(self, col, val):
        return self._where(lambda r: (self._value(r, col) or "") < val)

    def gte(self, col, val):
        return self._where(lambda r: datetime.fromisoformat(r[col]) >= datetime.fromisoformat(val) if r.get(col) else False)

    def like(self, col, val):
        return self._where(lambda r: val.strip("%") in (r.get(col) or ""))

    def limit(self, _n):
        return self

    order = limit

    def range(self, a, b):
        self.window = (a, b)
        return self

    def execute(self):
        class R:
            pass

        out = R()
        if self.new is not None:
            self.db.rows.append({"id": f"new-{len(self.db.rows)}", **self.new})
            out.data = [self.new]
            return out
        hits = [r for r in self.db.rows if all(t(r) for t in self.tests)]
        if self.patch is not None:
            self.db.writes.append(self.patch)
            for r in hits:
                r.update(self.patch)
        out.data = [dict(r) for r in hits[self.window[0]:self.window[1] + 1]]
        return out


class Database:
    def __init__(self, rows, missing=None):
        self.rows, self.missing, self.writes = rows, missing, []

    def table(self, name):
        assert name == "events", name
        return Table(self)


def stored(n=10, hour=19, **over):
    return {
        "id": "row-1", "title": "Jazz Night", "venue": "Noce", "date": utc(n, hour), "time_tbd": False,
        "original_description": "A quartet.", "source_detail_url": URL, "is_merged": False,
        "end_date": None, "locked_fields": None, **over,
    }


def listing(n=10, time="19:00:00", **over):
    return {
        "title": "Jazz Night", "venue": "Noce", "location": "Des Moines, IA", "description": "A quartet.",
        "date": f"{day(n)} {time}" if time else day(n), "detail_url": "/event/jazz-night/123/", **over,
    }


FAR = {"title": "Far Away", "venue": "Elsewhere", "date": None, "detail_url": "/event/far/999/"}


def page(n, body="", venue="Noce", clock="", status="EventScheduled"):
    return (
        f'<script type="application/ld+json">{{"@type":"Event","eventStatus":"https://schema.org/{status}",'
        '"name":"Jazz Night","startDate":"'
        f'{day(n)}{clock}","location":{{"@type":"Place","name":"{venue}"}}}}</script><p>{body}</p>'
    )


def crawl(Crawler, rows, events, html, missing=None, dry_run=False):
    """One run over an extracted listing. Returns (crawler, database, pages read)."""
    pages = []
    crawler = Crawler(max_pages=1, dry_run=dry_run)
    db = Database(rows, missing)

    def clients():
        crawler.supabase = db
        crawler._load_stored_listings()

    async def listing_html(_page=0):
        return "<a href='/event/jazz-night/123/'>x</a>"

    async def extract(_html, _url):
        # A last listing far ahead, so the walk is known to have passed every stored day.
        return [*events, {**FAR, "date": f"{day(40)} 19:00:00"}]

    async def detail(url):
        pages.append(url)
        return {"source_url": url, "html": html if "/123" in url else ""}

    crawler._init_clients, crawler.crawl_events_list = clients, listing_html
    crawler.extract_events_with_claude, crawler.crawl_event_detail = extract, detail
    ns = Crawler.run.__globals__
    ns["robots_delay"] = lambda *_a: 0
    ns.setdefault("asyncio", asyncio)
    ns.setdefault("time", __import__("time"))
    asyncio.run(crawler.run())
    db.rows = [r for r in db.rows if r["title"] != "Far Away"]
    return crawler, db, [u for u in pages if "/123" in u]


def local(row):
    return datetime.fromisoformat(row["date"]).astimezone(CENTRAL_TZ).strftime("%Y-%m-%d %H:%M")


def run_checks():
    failures = []

    def check(name, cond, detail=""):
        print(f"  {'ok  ' if cond else 'FAIL'}  {name} {detail if not cond else ''}")
        if not cond:
            failures.append(name)

    Crawler = load_crawler_class()

    print("\nreading a listing")
    check("the id outlives a reworded slug", listing_id("https://www.catchdesmoines.com/event/new-name/123") == "123")
    check("the listing page has no id", listing_id("https://www.catchdesmoines.com/events/") is None)
    check("a UTC start is read in Central time", page_start("2026-10-04T01:00:00Z") == ("2026-10-03", "20:00"))
    check("midnight is a day with no time", page_start("2026-10-03T00:00:00") == ("2026-10-03", None))
    check("clock times come from visible text only",
          clock_times("<script>'9 PM'</script><b>7:30 PM</b> to 12 a.m.") == {"19:30", "00:00"})
    check("a date lock holds the end date too",
          without_locked({"date": 1, "end_date": 2, "venue": 3}, {"date": {}}) == {"venue": 3})

    print("\na re-crawl")
    c, db, pages = crawl(Crawler, [stored()], [listing()], page(10))
    check("an unchanged event is not written, and its page is read once for a cancellation",
          (db.writes, len(pages)) == ([], 1), f"{db.writes} {pages}")

    c, db, _ = crawl(Crawler, [stored(end_date=utc(10, 22))], [listing(17)], page(17))
    check("a new date moves the row instead of adding one", len(db.rows) == 1 and local(db.rows[0]) == f"{day(17)} 19:00",
          str([local(r) for r in db.rows]))
    check("its old end goes with the old date", db.rows[0]["end_date"] is None)
    check("the local start agrees with the instant", db.rows[0].get("event_start_local") == f"{day(17)} 19:00:00")
    check("the run counts it as updated", (c.events_updated, c.events_inserted) == (1, 1), f"{c.events_updated}/{c.events_inserted}")

    c, db, _ = crawl(Crawler, [stored()], [listing(17, time=None)], page(17))
    check("a new date with no stated time is stored as time to be announced", db.rows[0]["time_tbd"] is True)

    c, db, _ = crawl(Crawler, [stored()], [listing(time="20:00:00")], page(10, "Doors 8:00 PM"))
    check("a new time updates the row", len(db.rows) == 1 and local(db.rows[0]) == f"{day(10)} 20:00")
    c, db, _ = crawl(Crawler, [stored()], [listing(time="20:00:00")], page(10, "Starts 7 PM. Bar until 8 PM"))
    check("a time the page still contradicts is not written", db.writes == [] and len(db.rows) == 1)
    c, db, _ = crawl(Crawler, [stored()], [listing(time="19:00:00"), listing(time="21:30:00")], page(10, "9:30 PM"))
    check("two showings on one day do not overwrite each other", db.writes == [])

    c, db, _ = crawl(Crawler, [stored(latitude=41.5, longitude=-93.6)], [listing(venue="xBk Live")], page(10, venue="xBk Live"))
    check("a new venue updates the row and drops the old pin",
          len(db.rows) == 1 and db.rows[0]["venue"] == "xBk Live" and db.rows[0]["latitude"] is None, str(db.rows))
    c, db, _ = crawl(Crawler, [stored()], [listing(venue="Noce Jazz Club")], page(10))
    check("a venue only the listing words differently is neither written nor inserted", db.writes == [] and len(db.rows) == 1)

    print("\nwhat must stay a separate event")
    c, db, _ = crawl(Crawler, [stored()], [listing(17)], page(10))
    check("a day the event's page does not confirm is not a move", local(db.rows[0]) == f"{day(10)} 19:00")
    c, db, _ = crawl(Crawler, [stored()], [listing(17, title="Blues Night", detail_url="/event/blues/124/")], page(17))
    check("another event at the venue is a new row", len(db.rows) == 2 and db.writes == [])
    c, db, _ = crawl(Crawler, [stored()], [listing(10), listing(17)], page(17))
    check("a second night under one id is a new row", len(db.rows) == 2 and db.writes == [])
    weekly = "Recurring weekly on Thursday until spring."
    c, db, _ = crawl(Crawler, [stored(original_description=weekly)], [listing(17)], page(17))
    check("a weekly series never moves a night", len(db.rows) == 2 and db.writes == [])
    c, db, _ = crawl(Crawler, [stored(n=50)], [listing(17)], page(17))
    check("a day past what the run read proves nothing", len(db.rows) == 2 and db.writes == [])
    c, db, _ = crawl(Crawler, [stored(n=-7)], [listing(17)], page(17))
    check("a past night stays in the record", len(db.rows) == 2 and db.writes == [])

    print("\nwhat is cancelled or postponed")
    with open(os.path.join(HERE, "..", "supabase", "functions", "_shared", "eventStatusCases.json"), encoding="utf-8") as fh:
        cases = json.load(fh)
    wrong = [c for c in cases["titles"] if split_title_status(c["title"]) != (c["status"], c["plain"])]
    wrong += [c for c in cases["schema"] if schema_event_status(c["raw"]) != c["status"]]
    check("the cases shared with eventStatus.ts", not wrong and len(cases["titles"]) >= 10, str(wrong))
    off, on = "EventCancelled", "EventScheduled"
    c, db, _ = crawl(Crawler, [stored()], [listing()], page(10, status=off))
    check("a page that says cancelled marks the row",
          len(db.rows) == 1 and db.rows[0].get("event_status") == "cancelled" and c.events_updated == 1, str(db.writes))
    c, db, _ = crawl(Crawler, [stored(event_status="cancelled")], [listing()], page(10, status=off))
    check("and the next run writes nothing", db.writes == [])
    c, db, _ = crawl(Crawler, [stored()], [listing(title="CANCELLED: Jazz Night")], page(10))
    check("a notice in the title marks the row instead of adding one",
          [(r["title"], r.get("event_status")) for r in db.rows] == [("Jazz Night", "cancelled")], str(db.rows))
    c, db, _ = crawl(Crawler, [], [listing(title="POSTPONED - Jazz Night")], page(10))
    check("a new event is stored with its status and its title as listed",
          [(r["title"], r.get("event_status")) for r in db.rows] == [("POSTPONED - Jazz Night", "postponed")], str(db.rows))
    c, db, _ = crawl(Crawler, [], [listing()], page(10))
    check("counter: a new event that is on names no status", len(db.rows) == 1 and "event_status" not in db.rows[0])
    c, db, _ = crawl(Crawler, [stored(event_status="cancelled")], [listing()], page(10, status=on))
    check("a page that says it is on again clears it", db.rows[0]["event_status"] == "scheduled")
    c, db, _ = crawl(Crawler, [stored(event_status="cancelled")], [listing()], "<p>no markup</p>")
    check("counter: a page that says nothing clears nothing", db.writes == [])
    c, db, _ = crawl(Crawler, [stored(event_status="postponed")], [listing(17)], page(17, status=""))
    check("a postponed event with its new date is on", local(db.rows[0]) == f"{day(17)} 19:00" and db.rows[0]["event_status"] == "scheduled")
    c, db, _ = crawl(Crawler, [stored()], [listing(10), listing(17)], page(10, status=off))
    check("one page for several nights cancels none of them", db.rows[0].get("event_status") is None)
    c, db, _ = crawl(Crawler, [stored(locked_fields={"status": {"by": "admin"}})], [listing()], page(10, status=off))
    check("a status an admin set is kept", db.writes == [])
    c, db, _ = crawl(Crawler, [stored()], [listing(title="CANCELLED: Jazz Night")], page(10, status=off), missing="event_status")
    check("before the migration the noticed title is still stored, without the column",
          db.writes == [] and [r["title"] for r in db.rows] == ["Jazz Night", "CANCELLED: Jazz Night"]
          and not any("event_status" in r for r in db.rows), str(db.rows))
    c, db, _ = crawl(Crawler, [stored()], [listing(17)], page(17), missing="event_status")
    check("and a move is still written", local(db.rows[0]) == f"{day(17)} 19:00")
    c, db, _ = crawl(Crawler, [stored()], [listing(17)], page(17), dry_run=True)
    check("a dry run writes no update", db.writes == [])

    print("\nwhat an admin corrected")
    c, db, _ = crawl(Crawler, [stored(locked_fields={"date": {"by": "admin"}})], [listing(17)], page(17))
    check("a locked date is kept, and no second row is added", len(db.rows) == 1 and db.writes == [])
    c, db, _ = crawl(Crawler, [stored(locked_fields={"venue": {"by": "admin"}})], [listing(17)], page(17))
    check("counter: a venue lock does not hold the date", local(db.rows[0]) == f"{day(17)} 19:00")
    c, db, _ = crawl(Crawler, [stored()], [listing(17)], page(17), missing="locked_fields")
    check("before the migration nothing is updated and the run still inserts", db.writes == [] and len(db.rows) == 2)
    return failures


if __name__ == "__main__":
    bad = run_checks()
    print(f"\n{len(bad)} check(s) failed" if bad else "\nall checks passed")
    sys.exit(1 if bad else 0)
