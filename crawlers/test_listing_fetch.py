#!/usr/bin/env python3
"""Offline checks for how the listing page is fetched (WEB-BE-078) and for
what a run records when it cannot be (WEB-BE-105).

    python crawlers/test_listing_fetch.py

From 2026-11-16 the daily crawl failed on most days: page 1 timed out waiting
for "networkidle", run() returned None, and main() then raised TypeError
writing the step outputs, so the log ended in a traceback instead of the cause.
These checks run with no dependencies installed: crawl4ai, anthropic, supabase
and dateutil are replaced by stubs, the browser by a fake that fails a set number
of times, and urlopen by a fake so nothing touches the network.
"""
import asyncio
import os
import sys
import types

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)


GOOD_HTML = "<a href='/event/x/1/'>x</a>"


class FakeResult:
    good_html = GOOD_HTML

    def __init__(self, ok):
        self.success = ok
        self.html = self.good_html if ok else ""
        self.error_message = None if ok else "Page.goto: Timeout 30000ms exceeded."


class FakeCrawler:
    """Fails `fail_times` calls (alternating a failed result and a raise), then succeeds."""

    fail_times = 0
    calls = []

    def __init__(self, config=None):
        pass

    async def __aenter__(self):
        return self

    async def __aexit__(self, *exc):
        return False

    async def arun(self, url, config=None):
        FakeCrawler.calls.append(config.kwargs)
        n = len(FakeCrawler.calls)
        if n <= FakeCrawler.fail_times:
            if n % 2:
                return FakeResult(False)
            raise RuntimeError("Failed on navigating ACS-GOTO")
        return FakeResult(True)


class FakeConfig:
    def __init__(self, **kwargs):
        self.kwargs = kwargs


def install_stubs():
    crawl4ai = types.ModuleType("crawl4ai")
    crawl4ai.AsyncWebCrawler = FakeCrawler
    crawl4ai.BrowserConfig = FakeConfig
    crawl4ai.CrawlerRunConfig = FakeConfig
    sys.modules["crawl4ai"] = crawl4ai
    sys.modules.setdefault("anthropic", types.ModuleType("anthropic"))
    supabase = types.ModuleType("supabase")
    supabase.create_client = lambda *a, **k: None
    supabase.Client = object
    sys.modules["supabase"] = supabase
    try:
        import dateutil  # noqa: F401
    except ImportError:
        dateutil = types.ModuleType("dateutil")
        dateutil.parser = types.ModuleType("dateutil.parser")
        sys.modules["dateutil"] = dateutil
        sys.modules["dateutil.parser"] = dateutil.parser


REFUSAL = "User-agent: *\nDisallow: /\n::error::from the site " + "x" * 600
ALLOW = "User-agent: *\nDisallow: /plugins/crm/count/\nAllow: /\nCrawl-delay: 2\n"
EVENT = {"title": "Jazz", "date": "2020-01-01", "detail_url": "/event/jazz/1/"}


def check_run_outcomes(c, check, no_sleep):
    """Whole runs through run(), with robots.txt, the browser and the model faked."""
    import io
    import logging
    import urllib.error

    c.robots_allows = REAL["robots_allows"]
    c.asyncio.sleep = no_sleep
    log = io.StringIO()
    handler = logging.StreamHandler(log)
    c.logger.addHandler(handler)

    def run(robots, fail_times=0, events=()):
        """robots: (status, content_type, body) or an exception. Returns the crawler, its result and the log."""
        requested = []

        class Resp:
            status, headers = (robots[0], {"Content-Type": robots[1]}) if isinstance(robots, tuple) else (0, {})

            def __enter__(self):
                return self

            def __exit__(self, *exc):
                return False

            def read(self):
                return robots[2].encode()

        def urlopen(req, timeout=None):
            url = req if isinstance(req, str) else req.full_url
            requested.append(url)
            if not url.endswith("/robots.txt"):
                raise OSError("HTTP Error 403: Forbidden")
            if isinstance(robots, Exception):
                raise robots
            return Resp()

        c.urlopen = urlopen
        c._robots_cache.clear()
        c._robots_evidence.clear()
        FakeCrawler.fail_times, FakeCrawler.calls = fail_times, []
        log.seek(0)
        log.truncate()
        crawler = c.CatchDesMoinesCrawler(max_pages=1)
        rows, inserted = [], []

        class Table:
            def insert(self, row):
                rows.append(row)
                return self

            def execute(self):
                return None

        crawler.supabase = types.SimpleNamespace(table=lambda name: Table())
        crawler._init_clients = lambda: None

        async def extract(_html, _url):
            return list(events)

        async def not_duplicate(_event):
            return False

        async def insert(event):
            inserted.append(event)
            return True

        if events:
            crawler.extract_events_with_claude = extract
        crawler._check_duplicate = not_duplicate
        crawler._insert_event = insert
        result = asyncio.run(crawler.run())
        crawler.post_heartbeat(result)
        outputs = dict(l.split("=", 1) for l in c.github_output_lines(result, crawler.failure_cause))
        return types.SimpleNamespace(result=result, out=outputs, log=log.getvalue(), row=rows[0],
                                     requested=requested, inserted=inserted, failed=c.run_failed(result))

    r = run((200, "text/plain", REFUSAL))
    check("robots refusal: its own status", r.out["crawl_status"] == "robots_disallowed" and r.failed, str(r.out))
    check("robots refusal: the comment's cause names robots.txt", "robots.txt refused" in r.out["failure_cause"])
    check("robots refusal: nothing but robots.txt was fetched",
          FakeCrawler.calls == [] and [u.endswith("/robots.txt") for u in r.requested] == [True], str(r.requested))
    check("robots refusal: the log has the status, type and body",
          "HTTP 200" in r.log and "text/plain" in r.log and "Disallow: /" in r.log)
    check("robots refusal: at most 500 characters of it, on one line",
          "x" * 400 in r.log and "x" * 500 not in r.log and "\n::error::" not in r.log)
    check("robots refusal: the ledger row says so",
          r.row["status"] == "failed" and r.row["metadata"]["crawlStatus"] == "robots_disallowed"
          and "robots.txt" in r.row["error"], str(r.row))

    r = run((200, "text/plain", ALLOW), events=[EVENT])
    check("robots allow: the crawl goes ahead",
          r.out["crawl_status"] == "ok" and not r.failed and len(FakeCrawler.calls) == 2, str(r.out))
    check("robots allow: no cause and a clean ledger row",
          r.out["failure_cause"] == "" and r.row["status"] == "success" and r.row["metadata"]["robots"] is None)

    http_error = urllib.error.HTTPError("https://x/robots.txt", 503, "Unavailable", {}, None)
    for name, robots in (("a 503", http_error), ("a timeout", TimeoutError("timed out")),
                         ("an HTML page", (200, "text/html", "<html>Access Denied</html>"))):
        r = run(robots, events=[EVENT])
        check(f"unreadable robots.txt ({name}) does not stop the crawl", r.out["crawl_status"] == "ok", str(r.out))

    r = run((200, "text/plain", "User-agent: *\nDisallow: /event/\n"), events=[EVENT])
    check("a refused detail page is not fetched and its own URL is kept",
          len(FakeCrawler.calls) == 1
          and r.inserted[0]["source_url"] == "https://www.catchdesmoines.com/event/jazz/1/", str(r.inserted))
    check("and the run records the refusal", r.out["crawl_status"] == "robots_disallowed" and r.failed)

    r = run((200, "text/plain", ALLOW), fail_times=99)
    check("a timeout is listing_failed, and named as a timeout",
          r.out["crawl_status"] == "listing_failed" and "timed out" in r.out["failure_cause"], str(r.out))
    check("the ledger names it too", "timed out" in r.row["error"], str(r.row["error"]))

    FakeResult.good_html = "<h1>Access Denied</h1>"
    r = run((200, "text/plain", ALLOW))
    FakeResult.good_html = GOOD_HTML
    check("a page with no event links is named as that",
          r.failed and "no event links" in r.out["failure_cause"], str(r.out))

    r = run((200, "text/plain", ALLOW), events=[dict(EVENT, detail_url="/events/")])
    check("an event with no page of its own never gets the listing URL",
          r.inserted[0]["source_url"] == "", str(r.inserted))
    c.logger.removeHandler(handler)


REAL = {}


def main():
    failures = []

    def check(name, cond, detail=""):
        print(f"  {'ok  ' if cond else 'FAIL'}  {name} {detail if not cond else ''}")
        if not cond:
            failures.append(name)

    install_stubs()
    import catchdesmoines_crawler as c

    REAL["robots_allows"] = c.robots_allows
    c.robots_allows = lambda url: True
    plain = {"html": None}

    def fake_urlopen(req, timeout=None):
        if plain["html"] is None:
            raise OSError("HTTP Error 403: Forbidden")
        body = plain["html"].encode()

        class Resp:
            def __enter__(self):
                return self

            def __exit__(self, *exc):
                return False

            def read(self):
                return body

        return Resp()

    c.urlopen = fake_urlopen

    async def no_sleep(_seconds):
        return None

    c.asyncio.sleep = no_sleep
    crawler = c.CatchDesMoinesCrawler.__new__(c.CatchDesMoinesCrawler)

    def fetch(fail_times):
        FakeCrawler.fail_times = fail_times
        FakeCrawler.calls = []
        return asyncio.run(crawler.crawl_events_list(0))

    attempts = len(c.LISTING_ATTEMPTS)
    check("more than one attempt is made", attempts >= 2, f"attempts={attempts}")
    timeouts = [a["page_timeout_ms"] for a in c.LISTING_ATTEMPTS]
    check("each retry allows longer", timeouts == sorted(timeouts) and len(set(timeouts)) == attempts)

    html = fetch(0)
    check("a healthy page is returned on the first attempt", bool(html) and len(FakeCrawler.calls) == 1)
    check(
        "the listing no longer waits for networkidle",
        all(call.get("wait_until") != "networkidle" for call in FakeCrawler.calls),
        str(FakeCrawler.calls),
    )

    html = fetch(attempts - 1)
    check("a timeout and a raise are retried, then the page is returned",
          bool(html) and len(FakeCrawler.calls) == attempts)

    plain["html"] = None
    html = fetch(attempts)
    check("every attempt and the plain fetch failing returns empty, not an exception",
          html == "" and len(FakeCrawler.calls) == attempts)

    plain["html"] = "<html><a href='/event/jazz-night/12345/'>Jazz</a></html>"
    html = fetch(attempts)
    check("the plain fetch is used after the renderer gives up", "/event/jazz-night/12345/" in html)

    plain["html"] = "<html><h1>Access denied</h1></html>"
    html = fetch(attempts)
    check("a plain fetch with no event links is rejected", html == "")
    plain["html"] = None

    # Counter-assertion for the above: the same fake with no failures must
    # produce HTML, so "returns empty" is the failure path and not the fake.
    check("counter: the fake succeeds when told to", bool(fetch(0)))

    lines = c.github_output_lines(None)
    check("an aborted run still writes outputs", "crawl_status=listing_failed" in lines, str(lines))
    check("an aborted run reports zero found", "events_found=0" in lines)
    ok = c.github_output_lines(
        {"total_found": 12, "inserted": 3, "duplicates": 9, "extraction_errors": 0}
    )
    check("a clean run reports ok", "crawl_status=ok" in ok and "events_found=12" in ok, str(ok))
    bad = c.github_output_lines(
        {"total_found": 12, "inserted": 3, "duplicates": 9, "extraction_errors": 2}
    )
    check("a run with extraction errors says so", "crawl_status=extraction_errors" in bad, str(bad))

    check_run_outcomes(c, check, no_sleep)

    if failures:
        print(f"\n{len(failures)} check(s) failed")
        sys.exit(1)
    print("\nall checks passed")


if __name__ == "__main__":
    main()
