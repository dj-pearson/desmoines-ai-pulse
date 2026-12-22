#!/usr/bin/env python3
"""
CatchDesMoines Event Crawler
============================

A robust, automated crawler for extracting events from catchdesmoines.com
using Crawl4AI and Claude 4.5 Sonnet for intelligent content extraction.

Features:
- Crawls event listing pages with pagination
- Extracts individual event details including "Visit Website" URLs
- Deduplicates against existing database entries
- Inserts new events into Supabase

Usage:
    python catchdesmoines_crawler.py [--dry-run] [--max-pages N]
"""

import asyncio
import json
import logging
import os
import re
import sys
import time
from datetime import datetime, timedelta
from typing import Optional
from dateutil import parser as date_parser
from zoneinfo import ZoneInfo
from urllib.robotparser import RobotFileParser
from urllib.parse import urlsplit
from urllib.request import Request, urlopen

# Sibling modules, stdlib only (test_venue_match.py / test_event_detail.py run
# them before the dependency install).
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from event_detail import (  # noqa: E402
    EVENT_PATH_PATTERN,
    detail_fields,
    event_end_date,
    is_event_detail_url,
    runs_as_one_event,
    split_title_status,
    visit_website_url,
)
from listing_update import (  # noqa: E402
    clock_times,
    confirmed_change,
    differs,
    listing_id,
    match_listing,
    split_date,
    status_change,
    without_locked,
)
from venue_match import ingest_coordinates, match_known_venue  # noqa: E402

# Configure logging
logging.basicConfig(
    level=logging.INFO,
    format='%(asctime)s - %(levelname)s - %(message)s',
    handlers=[
        logging.StreamHandler(sys.stdout)
    ]
)
logger = logging.getLogger(__name__)

# Import Crawl4AI
try:
    from crawl4ai import AsyncWebCrawler, BrowserConfig, CrawlerRunConfig
except ImportError:
    logger.error("Crawl4AI not installed. Run: pip install crawl4ai")
    sys.exit(1)

# Import Anthropic
try:
    import anthropic
except ImportError:
    logger.error("Anthropic not installed. Run: pip install anthropic")
    sys.exit(1)

# Import Supabase
try:
    from supabase import create_client, Client
except ImportError:
    logger.error("Supabase not installed. Run: pip install supabase")
    sys.exit(1)

# Configuration
CATCHDESMOINES_BASE_URL = "https://www.catchdesmoines.com"
EVENTS_LIST_URL = f"{CATCHDESMOINES_BASE_URL}/events/"

# WEB-BE-049. The canonical event category vocabulary, read from the SAME file
# the edge functions and the browser bundle read. A fourth hand-maintained copy
# is how the vocabularies diverged in the first place: this crawler's prompt
# asked for one list, the shared prompt asked for a different one, and that
# prompt's own example used a word in neither.
_CATEGORY_JSON = os.path.join("supabase", "functions", "_shared", "eventCategories.json")


def _category_data_path() -> str:
    """The workflow runs this with cwd=crawlers, the offline tests exec the
    module source with no __file__, and a developer may run it from the repo
    root. Try all three rather than assume one."""
    candidates = []
    here = globals().get("__file__")
    if here:
        candidates.append(os.path.join(os.path.dirname(os.path.abspath(here)), "..", _CATEGORY_JSON))
    candidates.append(os.path.join("..", _CATEGORY_JSON))
    candidates.append(_CATEGORY_JSON)
    for c in candidates:
        if os.path.exists(c):
            return c
    return candidates[0]


def _load_category_vocabulary() -> tuple:
    """(categories, fallback, keyword_groups). Falls back to a bare vocabulary
    if the file is unreadable - a crawl that cannot read a JSON file should not
    stop, but it must not silently invent categories either."""
    path = _category_data_path()
    try:
        with open(path, encoding="utf-8") as fh:
            data = json.load(fh)
        return (
            list(data["categories"]),
            data["fallback"],
            [(g["category"], list(g["match"])) for g in data["keywords"]],
        )
    except Exception as e:  # noqa: BLE001
        logger.warning(f"Could not read the category vocabulary at {path}: {e}")
        return (["Other"], "Other", [])


EVENT_CATEGORIES, FALLBACK_CATEGORY, _CATEGORY_KEYWORDS = _load_category_vocabulary()
CATEGORY_VOCABULARY = "/".join(EVENT_CATEGORIES)


def sanitize_like(value: str, max_length: int = 500) -> str:
    """Escape LIKE/ILIKE wildcards in a value used as a PATTERN (WEB-BE-048).

    Port of sanitizeLikeInput in supabase/functions/_shared/validation.ts, and
    it must stay in step with it: the same titles pass through both paths.

    WHY IT MATTERS HERE. _check_duplicate passes a scraped title and venue to
    .ilike(), where they are patterns rather than values. One stored title
    already carries a literal percent ("Monday Pop Up Hours and 10% Bourbon"),
    and in an ilike that percent matches anything - so the check can report a
    duplicate that is not one. It GATES THE INSERT, so a false match silently
    drops a real event.

    APOSTROPHES ARE KEPT, for the reason the TypeScript version records:
    stripping them turned "Chef George's" into "Chef Georges" and MISSED the
    real duplicate. Many venue names here carry one.
    """
    if not isinstance(value, str):
        return ""
    return (
        value[:max_length]
        .replace("\\", "\\\\")  # backslash first, or the escapes below get escaped
        .replace("%", "\\%")
        .replace("_", "\\_")
        .replace(";", "")
        .strip()
    )


def normalize_category(raw) -> str:
    """Port of supabase/functions/_shared/eventCategories.ts normalizeCategory.
    Total: every input produces a canonical value."""
    if not isinstance(raw, str):
        return FALLBACK_CATEGORY
    trimmed = raw.strip()
    if not trimmed:
        return FALLBACK_CATEGORY
    lower = trimmed.lower()
    for canonical in EVENT_CATEGORIES:
        if canonical.lower() == lower:
            return canonical
    # Word-prefix, not substring: a plain `in` filed "Block Party" under Arts
    # because it contains "art". A keyword that is not plain letters ("trade
    # show", "stand-up") is matched whole, because the split would tear it in
    # half and it could never fire.
    words = [w for w in re.split(r"[^a-z]+", lower) if w]
    for category, matches in _CATEGORY_KEYWORDS:
        for kw in matches:
            hit = kw in lower if re.search(r"[^a-z]", kw) else any(w.startswith(kw) for w in words)
            if hit:
                return category
    return FALLBACK_CATEGORY
CENTRAL_TZ = ZoneInfo("America/Chicago")

# SEO-055: the Central wall-clock time stamped on an event whose listing gave a
# day but no time. The same sentinel as supabase/functions/_shared/eventDateTime.ts
# and src/lib/eventTime.ts. It used to be 19:00:00, which made "no time given"
# indistinguishable from a real 7 pm show; 206 of 319 upcoming rows sat at
# 19:00 Central on 2026-10-01 and the site printed "7:00 PM" on every one.
NO_TIME_MARKER = "19:31:58"

# Claude Sonnet 5.6. It always thinks (adaptive) and the thinking spends from
# max_tokens, so the reply can start with a thinking block: read the text block
# by type, never content[0]. No temperature, no prefill.
CLAUDE_MODEL = "claude-sonnet-5-6"

# Event detail links on the listing page: /event/<slug>/<id>. Used both to build
# the extraction window and to tell "the listing did not render" apart from
# "there are no events today" - two outcomes that used to look identical.
EVENT_LINK_RE = re.compile(EVENT_PATH_PATTERN)

# How the listing page is fetched (WEB-BE-078). It used wait_until="networkidle"
# with a 30s timeout, and from 2026-11-16 page 1 timed out on most days: the
# site keeps analytics and ad requests open, so the network is never idle for
# long enough (inferred from the timeout, not measured). A single timeout
# aborted the whole run. Now each attempt waits for DOMContentLoaded plus a
# fixed render delay, and a failure is retried with a growing timeout and a
# pause before giving up.
LISTING_ATTEMPTS = (
    {"page_timeout_ms": 45000, "backoff_seconds": 0},
    {"page_timeout_ms": 60000, "backoff_seconds": 15},
    {"page_timeout_ms": 90000, "backoff_seconds": 45},
)
LISTING_RENDER_DELAY_SECONDS = 4.0
PLAIN_FETCH_USER_AGENT = "Mozilla/5.0 (compatible; DesMoinesInsiderBot/1.0)"

# Blocks that carry no event information and most of the bytes.
_DROP_BLOCKS = [
    re.compile(r"<script[^>]*>[\s\S]*?</script>", re.IGNORECASE),
    re.compile(r"<style[^>]*>[\s\S]*?</style>", re.IGNORECASE),
    re.compile(r"<head[\s\S]*?</head>", re.IGNORECASE),
    re.compile(r"<svg[\s\S]*?</svg>", re.IGNORECASE),
    re.compile(r"<noscript[\s\S]*?</noscript>", re.IGNORECASE),
    re.compile(r"<!--[\s\S]*?-->"),
]

# Tags that only ever carry attributes we are dropping anyway.
_VOID_TAGS = {
    "img", "source", "input", "link", "meta", "br", "hr",
    "path", "use", "picture", "iframe", "form", "button", "svg",
}

_TAG_RE = re.compile(r"<([a-zA-Z][a-zA-Z0-9]*)\b[^>]*>")
_CLOSE_VOID_RE = re.compile(r"</(?:%s)>" % "|".join(_VOID_TAGS), re.IGNORECASE)
_HREF_RE = re.compile(r'href="([^"]*)"')

# Safety net, not the mechanism. Measured 2026-08-23: the rendered listing is
# ~431,000 chars and cleans to ~34,000, so this never fires in practice - which
# is the point. It used to be 50,000 applied to the RAW html, where the first
# event link sat at character 194,134.
MAX_EXTRACTION_CHARS = 60000


# ---------------------------------------------------------------------------
# robots.txt
# ---------------------------------------------------------------------------
#
# WEB-SEC-024 built this for supabase/functions/_shared/scraper.ts, the entry
# point every EDGE ingestion path uses. This crawler is the one path that does
# not go through it - crawl4ai drives a browser directly - so it was still
# fetching without asking. WEB-LEGAL-008's Privacy Policy draft needs the
# sentence "we do not crawl a page that asks not to be crawled" to be true of
# every path, not most of them.
#
# FAIL-OPEN, matching robots.ts. No robots.txt, a 404, a 5xx, a timeout or an
# unparseable file all mean allowed. The other direction turns one flaky fetch
# into a silent ingestion halt, and this pipeline already reports "0 events" the
# same way whether it was blocked or broken.
ROBOTS_TIMEOUT_SECONDS = 5
ROBOTS_USER_AGENT = "*"  # the crawler presents a browser UA, so it matches the wildcard group
# WEB-BE-051. Five pages of twelve was about 60 events, a few days of the
# calendar, so a show months out appeared only once it was close, and the
# month pages (WEB-SEO-041) had nothing to list. Twenty pages is about 240.
DEFAULT_MAX_PAGES = 20
# The job has a hard timeout and a render plus a model call per page, plus a
# detail fetch per new event. Work that does not fit is deferred to the next
# daily run rather than lost: every run walks from page 0, and duplicates are
# skipped before any detail fetch, so tomorrow resumes where today stopped.
DEFAULT_TIME_BUDGET_MINUTES = 30
# Share of the budget the listing walk may spend before processing starts.
LIST_BUDGET_SHARE = 0.5
# Stored events whose page is read again each run for a cancellation, soonest
# first (WEB-BE-082). At robots' 2s delay plus a page load, a few minutes.
STATUS_RECHECKS = 30
# How far ahead the listing walk reads. The listing is sorted by date, so once a
# whole page starts past this day every later page does too, and reading them
# spends a render and a model call per page on events a later run will meet
# anyway. Planning-ahead coverage is the goal of WEB-BE-051, and 90 days is the
# horizon it names.
HORIZON_DAYS = 90
# Cards per listing page. A page with fewer is the last one, so a link-less page
# after it is the end of the calendar, not a render failure.
LIST_PAGE_SIZE = 12

DEFAULT_LIST_DELAY_SECONDS = 2.0
DEFAULT_DETAIL_DELAY_SECONDS = 1.0

_robots_cache: dict = {}
# origin -> what robots.txt answered: status, content type and first characters
# (WEB-BE-105). Run 50796830815 was refused by a file nobody could read back.
_robots_evidence: dict = {}
ROBOTS_BODY_LOGGED = 500


def parse_robots(text: str) -> RobotFileParser:
    """Build a parser from robots.txt CONTENT, with no network access."""
    parser = RobotFileParser()
    parser.parse(text.splitlines())
    return parser


def _robots_for(origin: str) -> Optional[RobotFileParser]:
    """Fetch and cache the origin's robots.txt. None means 'could not read'."""
    if origin in _robots_cache:
        return _robots_cache[origin]

    parser = None
    evidence = {"status": None, "content_type": None, "body": ""}
    _robots_evidence[origin] = evidence
    try:
        with urlopen(f"{origin}/robots.txt", timeout=ROBOTS_TIMEOUT_SECONDS) as response:
            evidence["status"] = response.status
            evidence["content_type"] = response.headers.get("Content-Type")
            text = response.read().decode("utf-8", errors="replace")
            evidence["body"] = text[:ROBOTS_BODY_LOGGED]
            if response.status == 200:
                parser = parse_robots(text)
    except Exception as exc:  # noqa: BLE001 - any failure means "allowed", see above
        logger.info(f"robots.txt unavailable for {origin} ({exc}) - proceeding")

    _robots_cache[origin] = parser
    return parser


def robots_allows(url: str) -> bool:
    """False only for an explicit Disallow. Anything else is allowed."""
    parts = urlsplit(url)
    origin = f"{parts.scheme}://{parts.netloc}"
    parser = _robots_for(origin)
    if parser is None:
        return True
    try:
        return parser.can_fetch(ROBOTS_USER_AGENT, url)
    except Exception:  # noqa: BLE001
        return True


def describe_robots(url: str) -> str:
    """One line saying what the origin's robots.txt answered.

    The body is JSON-encoded: it is someone else's text, and a raw newline
    would let it start a log line, which GitHub Actions reads for commands.
    """
    parts = urlsplit(url)
    seen = _robots_evidence.get(f"{parts.scheme}://{parts.netloc}")
    if not seen:
        return "robots.txt was not read"
    return (
        f"robots.txt answered HTTP {seen['status']}, content type "
        f"{json.dumps(seen['content_type'])}, starting {json.dumps(seen['body'])}"
    )


def robots_delay(url: str, default: float) -> float:
    """The site's requested Crawl-delay, or `default` - whichever is longer.

    The hardcoded 1-second gap between detail-page fetches was BELOW what
    catchdesmoines.com asks for (Crawl-delay: 2). Reading the number the site
    publishes is the difference between crawling politely and appearing to.
    """
    parts = urlsplit(url)
    parser = _robots_for(f"{parts.scheme}://{parts.netloc}")
    if parser is None:
        return default
    try:
        declared = parser.crawl_delay(ROBOTS_USER_AGENT)
    except Exception:  # noqa: BLE001
        declared = None
    return max(default, float(declared)) if declared else default


def clean_html_for_extraction(html: str) -> str:
    """Reduce a rendered listing page to the markup that carries event data.

    THE BUG THIS REPLACES, measured against the live page on 2026-08-23. The old
    version stripped <script> and <style> and then took `html[:50000]`. The
    rendered page is 430,862 characters; after that strip it is 259,164; and the
    FIRST /event/ link sits at character 194,134. So the model was handed 50,000
    characters that ended 144,134 characters before the first event, and
    correctly returned an empty array. The run logged "Extraction errors: 0" and
    exited green, because nothing had actually gone wrong - the crawler simply
    never showed Claude an event.

    The fix is not a bigger window. 194,134 characters of preamble hold 13,900
    characters of visible text; the rest is class lists, srcset, data attributes
    and inline SVG. Dropping the markup nobody needs takes the whole page from
    259,164 to about 34,000 characters, which fits with room to spare, so the
    model sees every event on the page instead of a prefix of the navigation.

    href is the one attribute kept: the prompt asks for detail_url, and that
    lives nowhere else.
    """
    cleaned = html
    for pattern in _DROP_BLOCKS:
        cleaned = pattern.sub("", cleaned)

    def _strip_attrs(match: "re.Match") -> str:
        tag = match.group(1).lower()
        if tag in _VOID_TAGS:
            return ""
        if tag == "a":
            href = _HREF_RE.search(match.group(0))
            return '<a href="%s">' % href.group(1) if href else "<a>"
        return "<%s>" % tag

    cleaned = _TAG_RE.sub(_strip_attrs, cleaned)
    cleaned = _CLOSE_VOID_RE.sub("", cleaned)
    cleaned = re.sub(r"\s+", " ", cleaned).strip()

    if len(cleaned) > MAX_EXTRACTION_CHARS:
        # Anchor the window on the events, never on the head of the document -
        # that is the mistake being fixed. Keep a little context before the first
        # link so the surrounding card markup comes along.
        first = EVENT_LINK_RE.search(cleaned)
        start = max(0, first.start() - 2000) if first else 0
        cleaned = cleaned[start:start + MAX_EXTRACTION_CHARS]

    return cleaned


def page_adds_new_events(events: list, seen_detail_urls: set) -> bool:
    """Record this page's detail links; True when at least one is new.

    An event with no detail_url cannot be compared, so it counts as new: a
    page of those is not proof the listing ended.
    """
    added = False
    for event in events:
        url = (event.get("detail_url") or "").strip().rstrip("/").lower()
        if not url:
            added = True
            continue
        if url not in seen_detail_urls:
            seen_detail_urls.add(url)
            added = True
    return added


def crawl_error(result) -> str:
    """The failure text of a crawl4ai CrawlResult.

    The field is `error_message`. Reading `result.error` raises AttributeError
    inside the failure branch, which turned one slow listing page into a crash
    that discarded every event already extracted (the 2026-11-28 run lost 24).
    """
    return getattr(result, "error_message", None) or "unknown error"


def covers_day(start_day: str, end_day: str, day: str) -> bool:
    """True when a row running from start_day to end_day (Central YYYY-MM-DD)
    covers `day`. Mirrors coversDay in _shared/eventDedup.ts (WEB-BE-082)."""
    return end_day > start_day and start_day <= day <= end_day


def central_day_start_utc(day: str) -> str:
    """Midnight at the start of a Central calendar day, as a UTC ISO string."""
    start = datetime.strptime(day, "%Y-%m-%d").replace(tzinfo=CENTRAL_TZ)
    return start.astimezone(ZoneInfo("UTC")).isoformat()


def absolute_detail_url(detail_url) -> "Optional[str]":
    """The listing's detail path as a full catchdesmoines.com URL, or None."""
    if not detail_url or not isinstance(detail_url, str):
        return None
    if detail_url.startswith("http"):
        return detail_url
    return f"{CATCHDESMOINES_BASE_URL}{detail_url}"


def plain_fetch_listing(url: str, fetch=None) -> str:
    """The listing page without the browser, or "" (WEB-BE-078).

    The last resort after every renderer attempt failed. Kept only when it
    holds event links: a block page or a script-only shell would otherwise go
    to extraction as if it were the listing and come back as zero events.
    """
    def _default_fetch(u: str) -> str:
        req = Request(u, headers={"User-Agent": PLAIN_FETCH_USER_AGENT})
        with urlopen(req, timeout=30) as resp:
            return resp.read().decode("utf-8", errors="replace")

    try:
        html = (fetch or _default_fetch)(url)
    except Exception as e:
        logger.warning(f"Plain fetch of {url} failed: {e}")
        return ""
    if not EVENT_LINK_RE.search(html or ""):
        logger.warning(f"Plain fetch of {url} returned no event links")
        return ""
    return html


def listing_ended(previous_page_count: int, link_count: int) -> bool:
    """True when a page with no event links follows a short page.

    The listing's last page carries fewer than LIST_PAGE_SIZE cards and the one
    after it carries none. That empty page is the end of the calendar. Counting
    it as an extraction error failed every daily run from 2026-10-01 while each
    run inserted its events, so the red stopped meaning anything. A link-less
    page after a FULL page is still a failure: the listing did not render.
    """
    return link_count == 0 and 0 < previous_page_count < LIST_PAGE_SIZE


_LISTED_DAY_RE = re.compile(r"^\s*(\d{4}-\d{2}-\d{2})")


def listed_days(events: list) -> list:
    """The Central calendar days ('YYYY-MM-DD') the extraction gave, sorted.

    The model is told to write `YYYY-MM-DD` or `YYYY-MM-DD HH:MM:SS` in Central
    time, so the day is the first ten characters and needs no timezone
    arithmetic. An event whose date is missing or in another shape is left out
    rather than guessed: it must never make a page look further ahead (or
    nearer) than it is. ISO days sort as strings.
    """
    days = []
    for event in events:
        m = _LISTED_DAY_RE.match(str(event.get("date") or ""))
        if m:
            days.append(m.group(1))
    return sorted(days)


def page_starts_past_horizon(events: list, horizon_day: str) -> bool:
    """True when the EARLIEST listed day on this page is after horizon_day.

    The earliest, not the first card: a featured or pinned card can sit above
    the date order, and one stray far-future card must not end the walk while
    the rest of the page is still inside the horizon. A page with no readable
    date is never past the horizon - unknown is not "far away".
    """
    days = listed_days(events)
    return bool(days) and days[0] > horizon_day


# Why a run failed, in words an issue comment can carry (WEB-BE-105). Fixed
# text only: nothing fetched from the site goes into the comment.
FAILURE_CAUSES = {
    "robots_disallowed": "robots.txt refused a page, and the crawler did not fetch it. "
    "The run log has the file's status, content type and first 500 characters",
    "timeout": "the listing page did not load; at least one attempt timed out",
    "no_event_links": "a listing page loaded but held no event links",
    "fetch_failed": "the listing page could not be fetched, and no attempt timed out",
    "extraction_error": "a listing page loaded, but reading events out of it failed",
}


class CatchDesMoinesCrawler:
    """Crawler for catchdesmoines.com events."""

    # A key of FAILURE_CAUSES once something has failed the run.
    failure_cause: Optional[str] = None
    # Why the last listing page came back empty; only fails the run on page 1.
    listing_failure: Optional[str] = None
    # Pages on the source's own site that robots.txt refused.
    robots_refused: int = 0

    def __init__(
        self,
        dry_run: bool = False,
        max_pages: int = DEFAULT_MAX_PAGES,
        time_budget_minutes: float = DEFAULT_TIME_BUDGET_MINUTES,
    ):
        self.dry_run = dry_run
        self.max_pages = max_pages
        self.time_budget_seconds = time_budget_minutes * 60
        # Events extracted but left for the next run because the budget ran out.
        self.events_deferred: int = 0
        # How far ahead this run's listing walk got, and why it stopped. Both go
        # to the run ledger, because "coverage stops at a few days" (WEB-BE-051)
        # was invisible: nothing recorded how far a run had read.
        self.horizon_day: Optional[str] = None
        self.latest_listed_day: Optional[str] = None
        self.pages_read: int = 0
        self.listing_stop: str = "max_pages"
        self.supabase: Optional[Client] = None
        self.anthropic_client: Optional[anthropic.Anthropic] = None
        self.events_found: list = []
        self.events_inserted: int = 0
        self.duplicates_skipped: int = 0
        # Keys of events already inserted during THIS run. _check_duplicate only
        # ever asked the database, so two extractions of one event inside one
        # batch both passed when neither was in the table at check time - the
        # same shape scripts/check-duplicate-entities.ts was written for on
        # restaurants (WEB-SEO-017).
        self._seen_keys: set = set()
        # (title, venue) -> [(first Central day, last Central day)] of the rows
        # this run wrote with an end date (WEB-BE-082).
        self._running: dict = {}
        # Catch Des Moines event id -> stored rows, and id -> the dates this run
        # listed it at (listing_update.py). Empty means nothing is ever updated.
        self._stored: dict = {}
        self._listed: dict = {}
        self._details: dict = {}
        # events.event_status exists, and (listing, row) pairs whose page was
        # not read this run.
        self._status_ready: bool = False
        self._unread: list = []
        self.events_updated: int = 0
        self.update_errors: int = 0
        # Extraction failures are counted, not swallowed. A run that extracts
        # nothing because the API call blew up must not exit 0 looking healthy.
        self.extraction_errors: int = 0
        # Items skipped because their duplicate check could not be completed
        # (WEB-BE-048). Kept apart from duplicates_skipped: "the event was
        # already there" and "we could not find out" are different facts.
        self.duplicate_check_errors: int = 0
        # Set at the top of run(); the heartbeat row needs a start as well as a
        # finish or "how long did this take" is unanswerable after the fact.
        self.started_at: Optional[str] = None
        # known_venues rows (46 today), loaded once per run in _init_clients.
        # Empty means no venue coordinates this run, never a crash.
        self.known_venues: list = []

    def _init_clients(self):
        """Initialize Supabase and Anthropic clients."""
        # Get environment variables
        supabase_url = os.environ.get("SUPABASE_URL")
        supabase_key = os.environ.get("SUPABASE_SERVICE_ROLE_KEY")
        anthropic_key = os.environ.get("ANTHROPIC_API_KEY") or os.environ.get("CLAUDE_API")

        if not supabase_url or not supabase_key:
            raise ValueError("SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY must be set")

        if not anthropic_key:
            raise ValueError("ANTHROPIC_API_KEY or CLAUDE_API must be set")

        self.supabase = create_client(supabase_url, supabase_key)
        self.anthropic_client = anthropic.Anthropic(api_key=anthropic_key)
        logger.info("Initialized Supabase and Anthropic clients")
        self._load_known_venues()
        self._load_stored_listings()

    def _load_stored_listings(self) -> None:
        """Rows by Catch Des Moines event id, so a moved event is recognised.

        Two months back, because a second night already stored is what shows an
        id to be a series. Any failure leaves the map empty and the run inserts
        and skips as it did before: until 20261222130010 is applied the
        locked_fields read is a 42703, and without it nobody can tell a field an
        admin corrected from one the crawl wrote.
        """
        columns = (
            "id, title, venue, date, time_tbd, original_description, is_merged, "
            "source_detail_url, locked_fields"
        )
        # Its own probe: a missing event_status must cost the status alone.
        try:
            self.supabase.table("events").select("event_status").limit(1).execute()
            self._status_ready = True
            columns += ", event_status"
        except Exception as e:  # noqa: BLE001 - 42703 until 20261223150010 is applied
            logger.warning(f"events.event_status is not readable; no cancellation will be stored: {e}")
        since = (datetime.now(ZoneInfo("UTC")) - timedelta(days=60)).isoformat()
        stored: dict = {}
        try:
            offset = 0
            while True:
                page = self.supabase.table("events").select(columns).like(
                    "source_detail_url", "%catchdesmoines.com/event/%"
                ).gte("date", since).order("id").range(offset, offset + 999).execute().data or []
                if not page:
                    break
                for row in page:
                    key = listing_id(row.get("source_detail_url"))
                    if key:
                        stored.setdefault(key, []).append(row)
                offset += len(page)
        except Exception as e:  # noqa: BLE001 - see the docstring
            logger.warning(f"Could not read stored listings; no event will be updated this run: {e}")
            return
        self._stored = stored
        logger.info(f"Loaded stored rows for {len(stored)} Catch Des Moines listing(s)")

    def _load_known_venues(self) -> None:
        """Load known_venues once. A failed read is logged and leaves the list
        empty: the rows still insert, just without venue coordinates, which is
        what happened on every run before this existed."""
        try:
            result = self.supabase.table("known_venues").select(
                "id, name, aliases, latitude, longitude"
            ).eq("is_active", True).execute()
            self.known_venues = result.data or []
            logger.info(f"Loaded {len(self.known_venues)} known venue(s)")
        except Exception as e:
            logger.warning(f"Could not load known_venues; no venue coordinates this run: {e}")
            self.known_venues = []

    def _detail_record_fields(self, event: dict, parsed_dt: datetime) -> dict:
        """image_url, end_date and coordinates for the row (WEB-BE-050).

        CLAUDE.md requires every ingestion path to match a known venue and
        take its coordinates at ingest. The edge scrapers did; this crawler,
        the one that runs daily, wrote none of these, so its rows had no map
        pin, no image (Event JSON-LD fell back to og-default.png) and no end.
        """
        detail = event.get("_detail") or {}
        out = {}
        if detail.get("image_url"):
            out["image_url"] = detail["image_url"]
        # A weekly series' run end is not this occurrence's end (WEB-BE-079).
        end_date = event_end_date(
            detail.get("end_date_raw"),
            parsed_dt,
            self._record_title(event),
            normalize_category(event.get("category")),
            event.get("description") or "",
        )
        if end_date:
            out["end_date"] = end_date
        venue = match_known_venue(self._record_venue(event), self.known_venues)
        if venue is None and detail.get("place_name"):
            venue = match_known_venue(detail["place_name"], self.known_venues)
        out.update(ingest_coordinates(venue, detail.get("source_coordinates")))
        return out

    def _refused_by_robots(self, url: str) -> bool:
        """True when robots.txt refuses url. Logs the file and records the refusal."""
        if robots_allows(url):
            return False
        logger.error(f"robots.txt disallows {url} - not fetching. {describe_robots(url)}")
        if (urlsplit(url).hostname or "").endswith("catchdesmoines.com"):
            self.robots_refused += 1
            self.failure_cause = "robots_disallowed"
        return True

    async def crawl_events_list(self, page: int = 0) -> str:
        """Crawl the events listing page."""
        url = EVENTS_LIST_URL
        if page > 0:
            url = f"{EVENTS_LIST_URL}?skip={page * 12}&bounds=false&view=grid&sort=date"

        logger.info(f"Crawling events list page {page + 1}: {url}")

        self.listing_failure = None
        if self._refused_by_robots(url):
            self.listing_failure = "robots_disallowed"
            return ""

        browser_config = BrowserConfig(
            headless=True,
            verbose=False,
        )

        timed_out = False
        for attempt, plan in enumerate(LISTING_ATTEMPTS, start=1):
            if plan["backoff_seconds"]:
                await asyncio.sleep(plan["backoff_seconds"])
            crawler_config = CrawlerRunConfig(
                wait_until="domcontentloaded",
                page_timeout=plan["page_timeout_ms"],
                # A fixed pause for script-rendered cards instead of waiting for
                # an event link: the page past the end of the listing has none,
                # and listing_ended() needs it back quickly, not after retries.
                delay_before_return_html=LISTING_RENDER_DELAY_SECONDS,
            )
            try:
                async with AsyncWebCrawler(config=browser_config) as crawler:
                    result = await crawler.arun(url, config=crawler_config)
            except Exception as e:
                timed_out = timed_out or "timeout" in str(e).lower()
                logger.warning(
                    f"Listing attempt {attempt}/{len(LISTING_ATTEMPTS)} raised for {url}: {e}"
                )
                continue

            if result.success and result.html:
                logger.info(
                    f"Crawled {len(result.html)} characters from events list "
                    f"(attempt {attempt})"
                )
                return result.html

            timed_out = timed_out or "timeout" in crawl_error(result).lower()
            logger.warning(
                f"Listing attempt {attempt}/{len(LISTING_ATTEMPTS)} failed for {url}: "
                f"{crawl_error(result)}"
            )

        html = plain_fetch_listing(url)
        if html:
            logger.info(
                f"Renderer failed {len(LISTING_ATTEMPTS)} times; the plain fetch "
                f"returned {len(html)} characters with event links"
            )
            return html

        logger.error(
            f"Failed to crawl {url} after {len(LISTING_ATTEMPTS)} renderer attempts "
            f"and a plain fetch"
        )
        self.listing_failure = "timeout" if timed_out else "fetch_failed"
        return ""

    async def crawl_event_detail(self, event_url: str) -> dict:
        """Crawl an individual event detail page to get the 'Visit Website' URL."""
        logger.info(f"Crawling event detail: {event_url}")

        if self._refused_by_robots(event_url):
            return {"source_url": event_url}

        browser_config = BrowserConfig(
            headless=True,
            verbose=False,
        )

        crawler_config = CrawlerRunConfig(
            wait_until="networkidle",
            page_timeout=20000,
        )

        try:
            async with AsyncWebCrawler(config=browser_config) as crawler:
                result = await crawler.arun(event_url, config=crawler_config)

                if not result.success:
                    logger.warning(f"Failed to crawl event detail {event_url}: {crawl_error(result)}")
                    return {"source_url": event_url}

                html = result.html

                website = visit_website_url(html, event_url)
                if website:
                    logger.info(f"Found Visit Website URL: {website}")
                else:
                    logger.warning(f"No Visit Website URL found, using fallback: {event_url}")

                return {
                    "source_url": website or event_url,
                    "html": html
                }
        except Exception as e:
            logger.error(f"Error crawling event detail {event_url}: {e}")
            return {"source_url": event_url}

    async def extract_events_with_claude(self, html: str, page_url: str) -> list:
        """Use Claude 4.5 Sonnet to extract events from HTML."""
        logger.info(f"Extracting events from {page_url} using Claude {CLAUDE_MODEL}")

        clean_html = clean_html_for_extraction(html)
        link_count = len(EVENT_LINK_RE.findall(clean_html))
        logger.info(
            f"Cleaned {len(html)} chars to {len(clean_html)} for extraction; "
            f"{link_count} event link(s) visible to the model"
        )

        # No links means the listing did not render or its URL shape changed -
        # a crawler failure. An empty result from a page that DID carry links is
        # a quiet day. Conflating the two is how six months of green runs
        # ingested nothing.
        if link_count == 0:
            self.extraction_errors += 1
            self.failure_cause = self.failure_cause or "no_event_links"
            logger.error(
                "No /event/<slug>/<id> links in the cleaned listing HTML - "
                "the page did not render or its markup changed. Not calling the "
                "model; there is nothing on this page to extract."
            )
            return []

        today = datetime.now(CENTRAL_TZ).strftime("%Y-%m-%d")

        prompt = f"""You are an expert at extracting event information from CatchDesMoines.com.
Your task is to find EVERY EVENT on this page.

CURRENT DATE: {today}
WEBSITE CONTENT:
{clean_html}

CRITICAL EXTRACTION RULES:

1. FIND ALL EVENTS - Look for:
   - Event titles/names
   - Event cards, articles, list items
   - Links to event detail pages (format: /event/event-name/12345/)

2. DATE FORMAT - All dates must be in Central Time:
   - Format: YYYY-MM-DD HH:MM:SS when the listing states a start time
   - Format: YYYY-MM-DD (date only) when it does not. Never invent a time.
   - Only include FUTURE events (on or after {today})

3. EXTRACT the event detail URL path (e.g., /event/chef-georges-steak-bar/53924/)
   - This is CRITICAL for fetching the actual source URL later

For EACH event, extract:
- title: Event name, keeping any CANCELLED or POSTPONED notice it carries
- description: Brief description
- date: YYYY-MM-DD HH:MM:SS (Central Time), or YYYY-MM-DD if no time is listed
- location: City/venue (default: "Des Moines, IA")
- venue: Specific venue name
- category: EXACTLY ONE OF {CATEGORY_VOCABULARY} - not a word of your own
- price: Price or "See website"
- detail_url: The event detail page path (e.g., /event/event-name/12345/)

FORMAT AS JSON ARRAY ONLY:
[
  {{
    "title": "Event Name",
    "description": "Event details",
    "date": "2025-MM-DD HH:MM:SS",
    "location": "Des Moines, IA",
    "venue": "Venue Name",
    "category": "Music",
    "price": "Price",
    "detail_url": "/event/event-name/12345/"
  }}
]

Return ONLY the JSON array. No other text."""

        try:
            message = self.anthropic_client.messages.create(
                model=CLAUDE_MODEL,
                max_tokens=16000,
                messages=[
                    {"role": "user", "content": prompt}
                ]
            )

            if message.stop_reason == "refusal":
                self.extraction_errors += 1
                logger.error("Claude refused the extraction request")
                return []
            text_blocks = [b.text for b in message.content if getattr(b, "type", None) == "text"]
            if not text_blocks:
                self.extraction_errors += 1
                logger.error(f"Claude returned no text block (stop_reason={message.stop_reason})")
                return []
            response_text = "".join(text_blocks).strip()

            # Extract JSON array from response
            json_match = re.search(r'\[[\s\S]*\]', response_text)
            if not json_match:
                logger.error(f"No JSON array found in Claude response")
                return []

            events = json.loads(json_match.group())

            if not isinstance(events, list):
                logger.error(f"Parsed data is not a list: {type(events)}")
                return []

            logger.info(f"Claude extracted {len(events)} events")
            return events

        except json.JSONDecodeError as e:
            self.extraction_errors += 1
            logger.error(f"JSON parse error: {e}")
            return []
        except Exception as e:
            self.extraction_errors += 1
            logger.error(f"Claude API error: {e}")
            return []

    def _parse_event_datetime(self, date_str: str) -> Optional[datetime]:
        """Parse event datetime string to UTC datetime."""
        if not date_str:
            return None

        try:
            # Parse the datetime
            if re.match(r'^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$', date_str):
                dt = datetime.strptime(date_str, "%Y-%m-%d %H:%M:%S")
            elif re.match(r'^\d{4}-\d{2}-\d{2}$', date_str):
                # Day only: stamp the no-time sentinel, never a plausible time.
                # Spelled out rather than built from NO_TIME_MARKER because
                # supabase/functions/_tests/no-time-marker.test.ts reads this
                # literal to keep the crawler and eventDateTime.ts in step.
                dt = datetime.strptime(date_str, "%Y-%m-%d").replace(hour=19, minute=31, second=58)
            else:
                dt = date_parser.parse(date_str)

            # Assume Central Time and convert to UTC
            dt_central = dt.replace(tzinfo=CENTRAL_TZ)
            dt_utc = dt_central.astimezone(ZoneInfo("UTC"))

            return dt_utc

        except Exception as e:
            logger.warning(f"Could not parse date '{date_str}': {e}")
            return None

    @staticmethod
    def _is_date_only(date_str: str) -> bool:
        """True when the extraction carried a day but no stated start time."""
        s = (date_str or "").strip()
        return bool(re.match(r'^\d{4}-\d{2}-\d{2}$', s)) or s.endswith(f" {NO_TIME_MARKER}")

    @staticmethod
    def _central_local(parsed_dt: datetime) -> str:
        """The Central wall clock written to event_start_local."""
        return parsed_dt.astimezone(CENTRAL_TZ).strftime("%Y-%m-%d %H:%M:%S")

    @staticmethod
    def _record_title(event: dict) -> str:
        """The title as it is written to public.events."""
        return (event.get("title") or "Untitled Event")[:200]

    @staticmethod
    def _record_venue(event: dict) -> str:
        """The venue as it is written to public.events.

        The insert falls back to location when the extraction carries no venue.
        The duplicate check used to read event["venue"] raw, so every event
        without a venue was compared against "" - which matches no stored row,
        so it was never a duplicate no matter how many times it was crawled.
        Both paths now derive the value the same way.
        """
        return (event.get("venue") or event.get("location") or "TBD")[:100]

    def _dedupe_key(self, event: dict, parsed_dt: Optional[datetime]) -> Optional[tuple]:
        """title + CENTRAL calendar date + venue, the key where a match is
        genuinely one event stored twice. Title alone collapses a weekly trivia
        night. Central, not UTC: parsed_dt is UTC, and an evening show is
        already tomorrow there, while events_title_venue_date_unique and
        _shared/eventDedup.ts both key on the Des Moines date."""
        if not parsed_dt:
            return None
        return (
            self._record_title(event).strip().lower(),
            parsed_dt.astimezone(CENTRAL_TZ).date().isoformat(),
            self._record_venue(event).strip().lower(),
        )

    def _remember_running(self, key: tuple, event: dict, parsed_dt: datetime, end_date: Optional[str]) -> None:
        """Note a row written with an end date that is one run, so a later day of the same
        listing in this run is recognised as the same event (WEB-BE-082)."""
        if not end_date or not self._runs_as_one_event({
            "title": self._record_title(event), "category": normalize_category(event.get("category")),
            "original_description": event.get("description"),
            "date": parsed_dt.isoformat(), "end_date": end_date,
        }):
            return
        end_day = datetime.fromisoformat(end_date).astimezone(CENTRAL_TZ).date().isoformat()
        if end_day > key[1]:
            self._running.setdefault((key[0], key[2]), []).append((key[1], end_day))

    def _running_in_run(self, key: tuple) -> bool:
        return any(covers_day(start, end, key[1]) for start, end in self._running.get((key[0], key[2]), []))

    @staticmethod
    def _runs_as_one_event(row: dict) -> bool:
        """runs_as_one_event for a stored row; False when it cannot be judged."""
        try:
            start = datetime.fromisoformat(str(row["date"]).replace("Z", "+00:00"))
            end = datetime.fromisoformat(str(row["end_date"]).replace("Z", "+00:00"))
        except (KeyError, TypeError, ValueError):
            return False
        span_days = (end - start).total_seconds() / 86400
        return runs_as_one_event(
            span_days, row.get("title") or "", row.get("category") or "", row.get("original_description") or ""
        )

    async def _check_duplicate(self, event: dict) -> bool:
        """Check if the event was already inserted, in this batch or earlier."""
        parsed_dt = self._parse_event_datetime(event.get("date", ""))
        key = self._dedupe_key(event, parsed_dt)

        # An unparseable date cannot be keyed. _insert_event drops it anyway.
        if key is None:
            return False

        if key in self._seen_keys:
            logger.info(
                f"Already inserted in this run: {self._record_title(event)}"
            )
            return True

        if self._running_in_run(key):
            logger.info(
                f"Already running from an earlier day in this run: {self._record_title(event)}"
            )
            return True

        if self.dry_run or not self.supabase:
            return False

        try:
            # Same Central calendar day, read from the column the unique index
            # is built on (event_local_date, generated from `date`). This was a
            # UTC-day range on `date`, which split one evening across two days.
            result = self.supabase.table("events").select("id").ilike(
                "title", sanitize_like(self._record_title(event))
            ).ilike(
                "venue", sanitize_like(self._record_venue(event))
            ).eq(
                "event_local_date", key[1]
            ).execute()

            if len(result.data) > 0:
                return True

            # WEB-BE-082. Catch Des Moines lists an ongoing event under every
            # day it runs, so the same-day check above let each daily crawl add
            # another row, all carrying one end_date and all shown as running:
            # 364 running rows for 81 events on 2026-12-19. A row that started
            # on an earlier day and runs through this one is this event.
            # Same rule as tier 5 of supabase/functions/_shared/eventDedup.ts.
            # The row must run as one event: a weekly trivia night can carry its
            # series end, and its later nights are not copies of this one.
            running = self.supabase.table("events").select(
                "id, title, category, original_description, date, end_date"
            ).ilike(
                "title", sanitize_like(self._record_title(event))
            ).ilike(
                "venue", sanitize_like(self._record_venue(event))
            ).lt(
                "event_local_date", key[1]
            ).gte(
                "end_date", central_day_start_utc(key[1])
            ).limit(10).execute()

            if any(self._runs_as_one_event(row) for row in running.data or []):
                logger.info(f"Already running from an earlier day: {self._record_title(event)}")
                return True
            return False

        except Exception as e:
            # WEB-BE-048. TREAT AS A DUPLICATE, i.e. skip. Returning False here
            # meant "not a duplicate", so one PostgREST hiccup re-inserted every
            # event in the batch - and this check is the only thing between a
            # re-crawl and a duplicate row. A skip costs one cycle of latency
            # and the next scheduled run re-crawls the event; a wrong insert has
            # to be found and cleaned up by hand. Counted as an extraction error
            # so the run does not report success while flying blind.
            logger.warning(
                f"Error checking duplicate for {self._record_title(event)}; "
                f"skipping rather than risking a duplicate insert: {e}"
            )
            self.duplicate_check_errors += 1
            return True

    async def _read_detail(self, event: dict) -> None:
        """Set source_url and _detail from the event's own page. A page listed
        under several days is fetched once per run."""
        detail_url = absolute_detail_url(event.get("detail_url"))
        if detail_url in self._details:
            event.update(self._details[detail_url])
            return
        if not is_event_detail_url(detail_url):
            # No page of its own is known. The listing URL is not the event's
            # link, so the row gets none (WEB-BE-081).
            logger.warning(f"No detail page for {event.get('title')}; storing no source link")
            event["source_url"] = ""
            return
        result = await self.crawl_event_detail(detail_url)
        event["source_url"] = result.get("source_url", detail_url)
        event["_detail"] = {}
        if result.get("html"):
            event["_detail"] = {**detail_fields(result["html"]), "clock_times": clock_times(result["html"])}
        self._details[detail_url] = {"source_url": event["source_url"], "_detail": event["_detail"]}
        # Was a hardcoded 1s, which is below the Crawl-delay: 2
        # catchdesmoines.com publishes.
        await asyncio.sleep(robots_delay(detail_url, DEFAULT_DETAIL_DELAY_SECONDS))

    async def _reconcile_listing(self, event: dict, is_duplicate: bool) -> str:
        """Bring a stored row up to date with its listing (listing_update.py).

        "updated", "known" (this row, nothing to write) or "unknown": not a
        listing we can tie to one row, so the duplicate check decides.
        """
        key = listing_id(absolute_detail_url(event.get("detail_url")))
        rows = self._stored.get(key) if key else None
        if not rows:
            return "unknown"
        if split_title_status(event.get("title"))[0] and not self._status_ready:
            # Nowhere to record it, so the noticed title is stored as its own
            # row, which is at least visible.
            return "unknown"
        listed = self._listed.get(key, set())
        today = datetime.now(CENTRAL_TZ).date().isoformat()
        verdict, row = match_listing(event, rows, listed, today, self.latest_listed_day)
        # Something already holds the new day: moving onto it would break the
        # (title, venue, day) key.
        if verdict == "none" or (verdict == "moved" and is_duplicate):
            return "unknown"
        settled = "known" if verdict == "same" else "unknown"
        wanted = differs(event, row, listed, self.known_venues)
        if verdict == "same" and not wanted:
            self._unread.append((event, row))
            return self._store_update(row, self._status_update(event, row)) or settled

        await self._read_detail(event)
        change = confirmed_change(verdict, event, row, wanted, event.get("_detail") or {})
        if not change and verdict == "moved":
            return settled
        update = self._status_update(event, row, moved=verdict == "moved")
        if not change:
            return self._store_update(row, update) or settled
        fields = self._detail_record_fields(event, self._parse_event_datetime(change.get("start") or event["date"]))
        if "start" in change:
            start = self._parse_event_datetime(change["start"])
            update.update({
                "date": start.isoformat(),
                "event_start_local": self._central_local(start),
                "event_start_utc": start.isoformat(),
                "time_tbd": self._is_date_only(change["start"]),
                "end_date": fields.get("end_date"),
            })
        if "venue" in change:
            update.update({
                "venue": change["venue"][:100],
                "location": (event.get("location") or "Des Moines, IA")[:100],
                # Null rather than the old venue's pin; the nightly heal fills it.
                "latitude": fields.get("latitude"),
                "longitude": fields.get("longitude"),
            })
        # A move a lock refused is still this row, not a new event.
        return self._store_update(row, update) or "known"

    def _status_update(self, event: dict, row: dict, moved: bool = False) -> dict:
        if not self._status_ready:
            return {}
        key = listing_id(absolute_detail_url(event.get("detail_url")))
        listed = self._listed.get(key, set())
        status = status_change(event, row, listed, event.get("_detail") or {}, moved)
        return {"event_status": status} if status else {}

    def _store_update(self, row: dict, update: dict) -> Optional[str]:
        """Write the unlocked part of an update. "updated", "known" when the
        write failed, None when there was nothing to write."""
        update = without_locked(update, row.get("locked_fields"))
        if not update:
            return None
        changed = ", ".join(sorted(update))
        if self.dry_run:
            logger.info(f"[DRY RUN] Would update {row.get('title')} ({row['id']}): {changed}")
            return "known"
        update["updated_at"] = datetime.now(ZoneInfo("UTC")).isoformat()
        try:
            result = self.supabase.table("events").update(update).eq("id", row["id"]).execute()
            if not result.data:
                raise RuntimeError("the update matched no row")
        except Exception as e:  # noqa: BLE001 - one event must not stop the run
            self.update_errors += 1
            logger.error(f"Could not update {row.get('title')} ({row['id']}): {e}")
            return "known"
        logger.info(f"Updated {row.get('title')} ({row['id']}): {changed}")
        row.update(update)
        return "updated"

    async def _recheck_status(self, deadline: float) -> None:
        """Read the soonest unread stored events' pages for a cancellation.

        A cancelled show usually keeps its listing word for word, and the page
        of a stored event is otherwise read only when the listing changed. Last
        in the run, so new events never wait for it.
        """
        if not self._status_ready:
            return
        soonest = sorted(self._unread, key=lambda pair: str(pair[1].get("date")))
        for event, row in soonest[:STATUS_RECHECKS]:
            if time.monotonic() > deadline:
                logger.warning("Time budget spent; the remaining status checks wait for the next run")
                return
            await self._read_detail(event)
            if self._store_update(row, self._status_update(event, row)) == "updated":
                self.events_updated += 1

    async def _insert_event(self, event: dict) -> bool:
        """Insert event into Supabase."""
        if self.dry_run:
            # Record the key here too, or a dry run reports duplicates it would
            # not actually have created - which is the number the run is for.
            key = self._dedupe_key(event, self._parse_event_datetime(event.get("date", "")))
            if key:
                self._seen_keys.add(key)
            logger.info(f"[DRY RUN] Would insert: {event.get('title')}")
            # The row's identifying fields, one JSON line each, so a dry run
            # can be checked against the live listing by hand.
            parsed = self._parse_event_datetime(event.get("date", ""))
            try:
                detail = self._detail_record_fields(event, parsed) if parsed else {}
            except Exception as e:  # noqa: BLE001 - a log line must not fail the run
                logger.warning(f"[DRY RUN] could not compute detail fields: {e}")
                detail = {}
            logger.info("[DRY RUN ROW] " + json.dumps({
                "title": self._record_title(event),
                "date_raw": event.get("date"),
                "date_central": self._central_local(parsed) if parsed else None,
                "venue": self._record_venue(event),
                "category": normalize_category(event.get("category")),
                "detail_url": event.get("detail_url"),
                "source_url": event.get("source_url"),
                "end_date": detail.get("end_date"),
                "has_coordinates": "latitude" in detail,
            }, default=str))
            if key:
                self._remember_running(key, event, parsed, detail.get("end_date"))
            return True

        if not self.supabase:
            logger.error("Supabase client not initialized")
            return False

        try:
            # Parse datetime
            parsed_dt = self._parse_event_datetime(event.get("date", ""))
            if not parsed_dt:
                logger.warning(f"Skipping event with invalid date: {event.get('title')}")
                return False

            # Skip past events
            if parsed_dt < datetime.now(ZoneInfo("UTC")):
                logger.info(f"Skipping past event: {event.get('title')}")
                return False

            # Build event record
            now = datetime.now(ZoneInfo("UTC")).isoformat()
            event_record = {
                "title": self._record_title(event),
                "original_description": event.get("description", "")[:500],
                "enhanced_description": event.get("description", "")[:500],
                "date": parsed_dt.isoformat(),
                "event_start_local": self._central_local(parsed_dt),
                "time_tbd": self._is_date_only(event.get("date", "")),
                "event_timezone": "America/Chicago",
                "event_start_utc": parsed_dt.isoformat(),
                "location": event.get("location", "Des Moines, IA")[:100],
                "venue": self._record_venue(event),
                # WEB-BE-049: normalized here as well as prompted for, because a
                # prompt is a request and this is the write.
                "category": normalize_category(event.get("category")),
                "price": event.get("price", "See website")[:50],
                "source_url": event.get("source_url", ""),
                # The Catch Des Moines page the row came from, so a later run
                # can recognise it by id rather than by wording (WEB-BE-060).
                "source_detail_url": absolute_detail_url(event.get("detail_url")),
                "is_featured": False,
                "is_enhanced": False,
                "created_at": now,
                "updated_at": now,
            }
            event_record.update(self._detail_record_fields(event, parsed_dt))
            event_record.update(self._status_update(event, {}))

            result = self.supabase.table("events").insert(event_record).execute()

            if result.data:
                key = self._dedupe_key(event, parsed_dt)
                if key:
                    self._seen_keys.add(key)
                    self._remember_running(key, event, parsed_dt, event_record.get("end_date"))
                logger.info(f"Inserted event: {event.get('title')}")
                return True
            else:
                logger.error(f"Failed to insert event: {event.get('title')}")
                return False

        except Exception as e:
            logger.error(f"Error inserting event '{event.get('title')}': {e}")
            return False

    def post_heartbeat(self, result: Optional[dict]) -> None:
        """Record this run in automation_job_runs (WEB-BE-043).

        WHY A PYTHON WRITE AND NOT AN EDGE FUNCTION. This crawler is a GitHub
        Actions job. Nothing inside Supabase schedules it, so nothing inside
        Supabase can tell the difference between "ran and found nothing" and
        "has not run since February" - which is exactly what happened: the
        workflow failed on a missing secret every day for six months and the
        only place that was visible was the Actions tab (WEB-SEO-017). The
        watchdog reads automation_job_runs, so the crawler has to post there
        itself.

        BEST EFFORT, ALWAYS. A ledger write that fails must never fail the
        crawl or change its exit code - the events are already in the table.
        """
        if self.dry_run or not self.supabase:
            return

        found = result["total_found"] if result else 0
        inserted = result["inserted"] if result else 0
        duplicates = result["duplicates"] if result else 0
        errors = (
            result["extraction_errors"]
            + result.get("duplicate_check_errors", 0)
            + result.get("update_errors", 0)
            if result
            else 1
        )

        # `result is None` means run() aborted on the first page, which is a
        # failure however few errors were counted.
        if result is None:
            status = "failed"
            error = "crawl aborted: " + FAILURE_CAUSES.get(
                self.failure_cause, "the first listing page returned no HTML"
            )
        elif result.get("robots_refused"):
            status = "failed"
            error = FAILURE_CAUSES["robots_disallowed"]
        elif errors:
            status = "failed"
            error = f"{errors} extraction error(s)"
        else:
            status = "success"
            error = None

        row = {
            "job_name": "github-event-crawler",
            "started_at": self.started_at,
            "finished_at": datetime.now(tz=ZoneInfo("UTC")).isoformat(),
            "status": status,
            "items_processed": inserted,
            "items_failed": errors,
            "error": error,
            "metadata": {
                "runner": "github-actions",
                "maxPages": self.max_pages,
                "deferred": self.events_deferred,
                # WEB-BE-051: how far ahead the listing walk got. A run that
                # stops on "list_budget" or "max_pages" with latestListedDay a
                # few days out is the short-horizon shape, now visible per run.
                "pagesRead": self.pages_read,
                "latestListedDay": self.latest_listed_day,
                "horizonDay": self.horizon_day,
                "listingStop": self.listing_stop,
                "crawlStatus": crawl_status(result, self.failure_cause),
                "failureCause": self.failure_cause,
                "robots": describe_robots(EVENTS_LIST_URL) if self.robots_refused else None,
                # The shape supabase/functions/_shared/ingestionHealth.ts reads.
                "sources": {
                    "catchdesmoines.com": {
                        "fetched": found,
                        "inserted": inserted,
                        "updated": self.events_updated,
                        "duplicates": duplicates,
                        "errors": errors,
                    }
                },
            },
        }

        try:
            self.supabase.table("automation_job_runs").insert(row).execute()
            logger.info("Posted heartbeat row to automation_job_runs")
        except Exception as e:  # noqa: BLE001 - never let the ledger fail the crawl
            logger.warning(f"Could not post heartbeat row: {e}")

    async def run(self):
        """Run the crawler."""
        self.started_at = datetime.now(tz=ZoneInfo("UTC")).isoformat()
        logger.info("=" * 60)
        logger.info("CatchDesMoines Event Crawler")
        logger.info(f"Dry Run: {self.dry_run}")
        logger.info(f"Max Pages: {self.max_pages}")
        logger.info("=" * 60)

        # Initialize clients
        self._init_clients()

        all_events = []
        seen_detail_urls: set = set()
        previous_page_count = 0
        run_start = time.monotonic()
        list_deadline = run_start + self.time_budget_seconds * LIST_BUDGET_SHARE
        run_deadline = run_start + self.time_budget_seconds
        self.horizon_day = (
            datetime.now(CENTRAL_TZ).date() + timedelta(days=HORIZON_DAYS)
        ).isoformat()
        logger.info(f"Listing horizon: {self.horizon_day} ({HORIZON_DAYS} days)")

        # Crawl event listing pages
        for page in range(self.max_pages):
            if page > 0 and time.monotonic() > list_deadline:
                logger.info(f"Listing budget spent after {page} page(s); processing what was found")
                self.listing_stop = "list_budget"
                break

            html = await self.crawl_events_list(page)

            if not html:
                logger.warning(f"No HTML returned for page {page + 1}")
                if page == 0:
                    logger.error("First page failed, aborting")
                    self.failure_cause = self.listing_failure
                    return
                self.listing_stop = (
                    "robots_disallowed" if self.listing_failure == "robots_disallowed" else "page_failed"
                )
                break

            if page > 0 and listing_ended(
                previous_page_count,
                len(EVENT_LINK_RE.findall(clean_html_for_extraction(html))),
            ):
                logger.info(
                    f"Page {page + 1} has no event links after a short page "
                    f"({previous_page_count} events); end of the listing"
                )
                self.listing_stop = "end_of_listing"
                break

            # Extract events using Claude
            events = await self.extract_events_with_claude(html, f"{EVENTS_LIST_URL}?page={page}")

            if not events:
                if self.extraction_errors:
                    self.failure_cause = self.failure_cause or "extraction_error"
                    logger.error(
                        f"Extraction failed on page {page + 1} - stopping. "
                        "This is a failure, not an empty page."
                    )
                else:
                    logger.info(f"No more events found on page {page + 1}")
                self.listing_stop = (
                    "extraction_error" if self.extraction_errors else "end_of_listing"
                )
                break

            # Past the end of the calendar the listing repeats or empties. A
            # page that adds no detail link this run has not already seen is
            # the end, whatever max_pages says.
            if page > 0 and not page_adds_new_events(events, seen_detail_urls):
                logger.info(f"Page {page + 1} added no new events; end of the listing")
                self.listing_stop = "end_of_listing"
                break

            # Sorted by date, so a page that starts past the horizon means every
            # later page does too. Its events are not processed: a later run
            # reaches them while they are inside the horizon.
            if page_starts_past_horizon(events, self.horizon_day):
                logger.info(
                    f"Page {page + 1} starts on {listed_days(events)[0]}, past the "
                    f"{HORIZON_DAYS}-day horizon ({self.horizon_day}); stopping the listing walk"
                )
                self.listing_stop = "horizon"
                break

            all_events.extend(events)
            previous_page_count = len(events)
            self.pages_read = page + 1
            page_days = listed_days(events)
            if page_days and (
                self.latest_listed_day is None or page_days[-1] > self.latest_listed_day
            ):
                self.latest_listed_day = page_days[-1]
            logger.info(f"Total events found so far: {len(all_events)}")

            # Delay between pages, at least what the site asks for
            if page < self.max_pages - 1:
                await asyncio.sleep(robots_delay(EVENTS_LIST_URL, DEFAULT_LIST_DELAY_SECONDS))

        logger.info(
            f"Extracted {len(all_events)} total events from {self.pages_read} page(s); "
            f"listing read through {self.latest_listed_day or 'no readable date'}, "
            f"stopped by {self.listing_stop}"
        )

        for event in all_events:
            key = listing_id(absolute_detail_url(event.get("detail_url")))
            if key and split_date(event.get("date"))[0]:
                self._listed.setdefault(key, set()).add(event["date"].strip())

        # Process each event
        for i, event in enumerate(all_events):
            if time.monotonic() > run_deadline:
                self.events_deferred = len(all_events) - i
                logger.warning(
                    f"Time budget spent; deferring {self.events_deferred} event(s) to the next run"
                )
                break

            logger.info(f"Processing event {i + 1}/{len(all_events)}: {event.get('title')}")

            # Check for duplicates
            is_duplicate = await self._check_duplicate(event)
            outcome = await self._reconcile_listing(event, is_duplicate)
            if outcome == "updated":
                self.events_updated += 1
                continue
            if is_duplicate or outcome == "known":
                logger.info(f"Skipping duplicate: {event.get('title')}")
                self.duplicates_skipped += 1
                continue

            # Get source URL from event detail page
            await self._read_detail(event)

            # Insert event
            success = await self._insert_event(event)
            if success:
                self.events_inserted += 1
                self.events_found.append(event)

        await self._recheck_status(run_deadline)

        # Summary
        logger.info("=" * 60)
        logger.info("CRAWL SUMMARY")
        logger.info("=" * 60)
        logger.info(f"Total events extracted: {len(all_events)}")
        logger.info(f"Events inserted: {self.events_inserted}")
        logger.info(f"Events updated: {self.events_updated} ({self.update_errors} failed)")
        logger.info(f"Duplicates skipped: {self.duplicates_skipped}")
        logger.info(f"Duplicate-check errors (skipped): {self.duplicate_check_errors}")
        logger.info(f"Extraction errors: {self.extraction_errors}")
        logger.info(f"Deferred to next run: {self.events_deferred}")
        logger.info("=" * 60)

        return {
            "total_found": len(all_events),
            "inserted": self.events_inserted,
            "duplicates": self.duplicates_skipped,
            "extraction_errors": self.extraction_errors,
            # Reported apart from duplicates so an operator can tell "already
            # there" from "could not find out" (WEB-BE-048).
            "duplicate_check_errors": self.duplicate_check_errors,
            "updated": self.events_updated,
            "update_errors": self.update_errors,
            "deferred": self.events_deferred,
            "robots_refused": self.robots_refused,
        }


def crawl_status(result: Optional[dict], cause: Optional[str]) -> str:
    """robots_disallowed, listing_failed (page 1 never loaded), extraction_errors or ok."""
    if cause == "robots_disallowed":
        return cause
    if result is None:
        return "listing_failed"
    return "extraction_errors" if result["extraction_errors"] else "ok"


def run_failed(result: Optional[dict]) -> bool:
    """Whether the process should exit non-zero."""
    return result is None or bool(result["extraction_errors"] or result.get("robots_refused"))


def github_output_lines(result: Optional[dict], cause: Optional[str] = None) -> list:
    """The step outputs for a run result."""
    outcome = [
        f"crawl_status={crawl_status(result, cause)}",
        f"failure_cause={FAILURE_CAUSES.get(cause, '')}",
    ]
    if result is None:
        return [
            "events_found=0",
            "events_inserted=0",
            "duplicates_skipped=0",
            "extraction_errors=0",
            *outcome,
        ]
    return [
        f"events_found={result['total_found']}",
        f"events_inserted={result['inserted']}",
        f"duplicates_skipped={result['duplicates']}",
        f"extraction_errors={result['extraction_errors']}",
        *outcome,
    ]


async def main():
    """Main entry point."""
    import argparse

    parser = argparse.ArgumentParser(description="CatchDesMoines Event Crawler")
    parser.add_argument("--dry-run", action="store_true", help="Don't insert into database")
    parser.add_argument("--max-pages", type=int, default=DEFAULT_MAX_PAGES, help="Maximum pages to crawl")
    parser.add_argument(
        "--time-budget-minutes",
        type=float,
        default=DEFAULT_TIME_BUDGET_MINUTES,
        help="Stop starting new work after this long; the rest waits for the next run",
    )
    args = parser.parse_args()

    # Load environment variables from .env file if present
    try:
        from dotenv import load_dotenv
        load_dotenv()
    except ImportError:
        pass

    crawler = CatchDesMoinesCrawler(
        dry_run=args.dry_run,
        max_pages=args.max_pages,
        time_budget_minutes=args.time_budget_minutes,
    )
    try:
        result = await crawler.run()
    except Exception:
        # A crash mid-crawl is the case the ledger most needs to record, and it
        # is the one an early return would miss. Re-raised immediately after, so
        # the exit code is unchanged.
        crawler.post_heartbeat(None)
        raise

    # Posted before the GITHUB_OUTPUT write and outside any success check, so a
    # failed crawl leaves a failed row rather than no row at all.
    crawler.post_heartbeat(result)

    # Output for GitHub Actions
    # result is None when the first listing page failed. Writing the outputs
    # from it raised TypeError, which hid the real failure behind a traceback
    # in every run log from 2026-11-16 (WEB-BE-078).
    if os.environ.get("GITHUB_OUTPUT"):
        with open(os.environ["GITHUB_OUTPUT"], "a") as f:
            for line in github_output_lines(result, crawler.failure_cause):
                f.write(f"{line}\n")
            f.write(f"latest_listed_day={crawler.latest_listed_day or 'none'}\n")
            f.write(f"listing_stop={crawler.listing_stop}\n")

    return result


if __name__ == "__main__":
    _result = asyncio.run(main())
    # Exit non-zero when extraction failed. Without this the crawler reported
    # success while extracting zero events, so a green daily run proved nothing.
    # run() returns None when the first page fails and it aborts early - that
    # path is already a failure.
    if run_failed(_result):
        if _result:
            logger.error(
                f"{_result['extraction_errors']} extraction error(s), "
                f"{_result['robots_refused']} robots.txt refusal(s) - failing the run"
            )
        sys.exit(1)
