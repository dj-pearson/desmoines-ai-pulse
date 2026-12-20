#!/usr/bin/env python3
"""Offline checks for how the listing page is fetched (WEB-BE-078).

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


class FakeResult:
    def __init__(self, ok):
        self.success = ok
        self.html = "<a href='/event/x/1/'>x</a>" if ok else ""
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


def main():
    failures = []

    def check(name, cond, detail=""):
        print(f"  {'ok  ' if cond else 'FAIL'}  {name} {detail if not cond else ''}")
        if not cond:
            failures.append(name)

    install_stubs()
    import catchdesmoines_crawler as c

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

    if failures:
        print(f"\n{len(failures)} check(s) failed")
        sys.exit(1)
    print("\nall checks passed")


if __name__ == "__main__":
    main()
