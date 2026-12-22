"""Fields read from a Catch Des Moines event detail page.

The crawler already fetches every detail page (for the "Visit Website" link)
and then threw the rest of it away. The page carries a schema.org Event in
ld+json with the image, the end date and the venue's geo pair, which is what
the rows it inserted were missing: no image_url (every one fell back to
og-default.png, including in Event JSON-LD), no coordinates, no end_date.

A port of the relevant parts of
supabase/functions/_shared/domain-adapters/catchdesmoinesParse.ts. Stdlib only,
so test_event_detail.py runs before the dependency install in CI.
"""
import json
import logging
import os
import re
from datetime import datetime, time, timezone
from html.parser import HTMLParser
from typing import Optional
from urllib.parse import urljoin, urlsplit
from zoneinfo import ZoneInfo

CENTRAL_TZ = ZoneInfo("America/Chicago")

# Iowa, generously. A pair outside it is a Simpleview default or a typo.
IOWA_BOUNDS = {"min_lat": 40.3, "max_lat": 43.6, "min_lng": -96.7, "max_lng": -90.1}

_LD_JSON_RE = re.compile(
    r"""<script[^>]+type=["']application/ld\+json["'][^>]*>([\s\S]+?)</script>""", re.IGNORECASE
)
_OG_IMAGE_RES = (
    re.compile(r"""<meta[^>]+(?:property|name)=["']og:image(?::url)?["'][^>]*content=["']([^"']+)["']""", re.I),
    re.compile(r"""<meta[^>]+content=["']([^"']+)["'][^>]*(?:property|name)=["']og:image(?::url)?["']""", re.I),
)
_HTTP_RE = re.compile(r"^https?://", re.IGNORECASE)


def _is_event_type(t) -> bool:
    if isinstance(t, list):
        return any(_is_event_type(x) for x in t)
    if not isinstance(t, str):
        return False
    return t in ("Event", "Festival", "Hackathon") or t.endswith("Event")


def _find_event(node, depth: int = 0) -> Optional[dict]:
    if depth > 4 or not node:
        return None
    if isinstance(node, list):
        for n in node:
            found = _find_event(n, depth + 1)
            if found:
                return found
        return None
    if not isinstance(node, dict):
        return None
    if _is_event_type(node.get("@type")):
        return node
    if node.get("@graph"):
        return _find_event(node["@graph"], depth + 1)
    return None


def parse_ld_json_event(html: str) -> Optional[dict]:
    """The first schema.org Event on the page, looking inside arrays and @graph."""
    for m in _LD_JSON_RE.finditer(html or ""):
        try:
            parsed = json.loads(m.group(1))
        except (ValueError, TypeError):
            continue
        found = _find_event(parsed)
        if found:
            return found
    return None


def extract_image(image) -> Optional[str]:
    """First http(s) URL from a schema.org image: a string, an object or a list."""
    for im in image if isinstance(image, list) else [image]:
        url = im if isinstance(im, str) else (im.get("url") or im.get("contentUrl")) if isinstance(im, dict) else None
        if isinstance(url, str) and _HTTP_RE.match(url.strip()):
            return url.strip()
    return None


def extract_og_image(html: str) -> Optional[str]:
    for pattern in _OG_IMAGE_RES:
        m = pattern.search(html or "")
        if m and _HTTP_RE.match(m.group(1).strip()):
            return m.group(1).strip()
    return None


def _first_place(location) -> Optional[dict]:
    for loc in location if isinstance(location, list) else [location]:
        if isinstance(loc, dict):
            return loc
    return None


def place_coordinates(place: Optional[dict]) -> dict:
    """The page's geo pair, or {} when missing, half-filled or outside Iowa."""
    geo = (place or {}).get("geo") or {}
    try:
        lat = float(geo["latitude"])
        lng = float(geo["longitude"])
    except (KeyError, TypeError, ValueError):
        return {}
    b = IOWA_BOUNDS
    if not (b["min_lat"] <= lat <= b["max_lat"] and b["min_lng"] <= lng <= b["max_lng"]):
        return {}
    return {"latitude": lat, "longitude": lng}


def parse_end_date(raw, start_utc: datetime) -> Optional[str]:
    """endDate as a UTC ISO string, or None.

    A bare date means the event runs through that day in Des Moines, so it
    ends at 23:59:59 Central. A value with no offset is Central time. Anything
    at or before the start is dropped: an end_date equal to the start says
    nothing, and one before it is wrong.
    """
    if not isinstance(raw, str) or not raw.strip():
        return None
    raw = raw.strip()
    try:
        if re.fullmatch(r"\d{4}-\d{2}-\d{2}", raw):
            end = datetime.combine(datetime.strptime(raw, "%Y-%m-%d").date(), time(23, 59, 59), CENTRAL_TZ)
        else:
            end = datetime.fromisoformat(raw.replace("Z", "+00:00"))
            if end.tzinfo is None:
                end = end.replace(tzinfo=CENTRAL_TZ)
    except ValueError:
        return None
    end_utc = end.astimezone(timezone.utc)
    if end_utc <= start_utc:
        return None
    return end_utc.isoformat()


_END_RULE_PATH = os.path.join(
    os.path.dirname(os.path.abspath(__file__)), "..", "supabase", "functions", "_shared", "eventEndDateRule.json"
)


# Used only when the JSON is unreadable, as in crawlers/Dockerfile, whose build
# context is crawlers/ alone. Stricter than the file: no title words, so an
# exhibit loses its end date rather than a weekly series keeping a 2028 one.
_STRICT_END_RULE = {
    "maxSpanDays": 14,
    "maxRunningSpanDays": 14,
    "multiDayCategories": ["Festival"],
    "multiDayTitleWords": [],
    "seriesWords": [],
    "seriesTitleWeekdays": [],
    "cases": [],
}


def load_end_date_rule(path: str = _END_RULE_PATH) -> dict:
    """The shared series-end rule (WEB-BE-079), or the strict fallback."""
    try:
        with open(path, encoding="utf-8") as fh:
            return json.load(fh)
    except (OSError, ValueError) as e:
        logging.getLogger(__name__).warning(
            f"Could not read the end-date rule at {path}: {e}; using the strict fallback"
        )
        return dict(_STRICT_END_RULE)


END_DATE_RULE = load_end_date_rule()


def _has_word(text: str, words) -> bool:
    return any(re.search(rf"\b{re.escape(word)}s?\b", text) for word in words)


def _is_multi_day(title: str, category: str, rule: dict) -> bool:
    if (category or "") in rule["multiDayCategories"]:
        return True
    return _has_word((title or "").lower(), rule["multiDayTitleWords"])


def _is_series(title: str, description: str, rule: dict) -> bool:
    """Weekly, monthly or 'Trivia Thursdays': occurrences, not one long event."""
    text = f"{title or ''} {description or ''}".lower()
    words = rule.get("seriesWords", [])
    weekdays = rule.get("seriesTitleWeekdays", [])
    return _has_word(text, words) or _has_word((title or "").lower(), weekdays)


def keeps_end_date(
    span_days: float, title: str, category: str, description: str = "", rule: dict = None
) -> bool:
    """False when an end this far after the start is a series end, not the event's.

    In order: up to maxSpanDays is kept for anything; a Festival or a title
    naming an exhibit, festival, fair or season is kept at any span; a weekly
    or monthly series loses it; anything else is kept up to maxRunningSpanDays.
    """
    rule = rule or END_DATE_RULE
    if span_days <= rule["maxSpanDays"]:
        return True
    if _is_multi_day(title, category, rule):
        return True
    if _is_series(title, description, rule):
        return False
    return span_days <= rule.get("maxRunningSpanDays", rule["maxSpanDays"])


_WEEKDAYS = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"]
_DAY = "|".join(_WEEKDAYS)


def _recurs_nearly_every_day(description: str, rule: dict) -> bool:
    """recursNearlyEveryDay in eventEndDateRule.ts."""
    for clause in re.findall(r"\bweekly\b([^.]*)", (description or "").lower()):
        text = re.split(r"\buntil\b", clause)[0]
        if re.search(r"\bevery day\b", text):
            return True
        days = set()
        for first, last in re.findall(rf"\b({_DAY})\b(?:\s*(?:through|thru|to|-)\s*({_DAY})\b)?", text):
            start = _WEEKDAYS.index(first)
            steps = (_WEEKDAYS.index(last) - start) % 7 if last else 0
            days.update((start + i) % 7 for i in range(steps + 1))
        if len(days) >= rule.get("minRunWeekdays", 6):
            return True
    return False


def runs_as_one_event(
    span_days: float, title: str, category: str, description: str = "", rule: dict = None
) -> bool:
    """runsAsOneEvent in eventEndDateRule.ts: one event running over the span,
    so a later day is a copy of it, rather than a series near its end."""
    rule = rule or END_DATE_RULE
    if span_days <= rule.get("maxOneNightDays", 0.5):
        return False
    if span_days <= rule["maxSpanDays"] and _recurs_nearly_every_day(description, rule):
        return True
    return keeps_end_date(max(span_days, rule["maxSpanDays"] + 1), title, category, description, rule)


def event_end_date(raw, start_utc: datetime, title: str, category: str, description: str = "") -> Optional[str]:
    """parse_end_date, then the series-end rule. What the crawler stores."""
    end = parse_end_date(raw, start_utc)
    if end is None:
        return None
    span_days = (datetime.fromisoformat(end) - start_utc).total_seconds() / 86400
    return end if keeps_end_date(span_days, title, category, description) else None


_SCHEMA_STATUS = {
    "eventscheduled": "scheduled", "eventrescheduled": "scheduled", "eventmovedonline": "scheduled",
    "eventcancelled": "cancelled", "eventpostponed": "postponed",
}
_SEPARATOR = r"(?:[:|]|/+|[-\u2013\u2014*]+)"
_TITLE_NOTICES = (
    re.compile(r"^\s*[\[(]\s*(?P<s>cancell?ed|postponed)\s*[\])][\s:-]*(?P<t>\S.*)$", re.IGNORECASE),
    re.compile(rf"^\W*(?P<s>CANCELL?ED|POSTPONED)\s*{_SEPARATOR}\s*(?P<t>\w.*)$"),
    re.compile(r"^(?P<t>.*\S)\s*[\[(]\s*(?P<s>cancell?ed|postponed)\s*[\])]\W*$", re.IGNORECASE),
    re.compile(rf"^(?P<t>.*\w\W*?)\s*{_SEPARATOR}\s*(?P<s>CANCELL?ED|POSTPONED)\W*$"),
)


def schema_event_status(raw) -> Optional[str]:
    """scheduled, cancelled or postponed from schema.org eventStatus, or None.
    A port of _shared/eventStatus.ts; eventStatusCases.json holds both to it."""
    value = raw[0] if isinstance(raw, list) and raw else raw
    if not isinstance(value, str):
        return None
    return _SCHEMA_STATUS.get(value.strip().split("/")[-1].lower())


def split_title_status(title) -> tuple:
    """(status or None, the title without its CANCELLED or POSTPONED notice)."""
    for pattern in _TITLE_NOTICES:
        m = pattern.match(title or "")
        if m:
            return "postponed" if m["s"].lower() == "postponed" else "cancelled", m["t"].strip()
    return None, title or ""


def detail_fields(html: str) -> dict:
    """What the detail page adds to a row: image_url, the raw dates, the
    status and venue name the page states, and the page's own geo pair."""
    ev = parse_ld_json_event(html) or {}
    place = _first_place(ev.get("location"))
    out = {}
    image = extract_image(ev.get("image")) or extract_og_image(html)
    if image:
        out["image_url"] = image
    if isinstance(ev.get("endDate"), str):
        out["end_date_raw"] = ev["endDate"]
    if isinstance(ev.get("startDate"), str):
        out["start_date_raw"] = ev["startDate"]
    status = schema_event_status(ev.get("eventStatus"))
    if status:
        out["event_status"] = status
    if place and isinstance(place.get("name"), str) and place["name"].strip():
        out["place_name"] = place["name"].strip()
    coords = place_coordinates(place)
    if coords:
        out["source_coordinates"] = coords
    return out


_DENY_LIST_PATH = os.path.join(
    os.path.dirname(os.path.abspath(__file__)),
    "..", "supabase", "functions", "_shared", "sourceLinkDenyList.json",
)

# Used when the file is missing: crawlers/Dockerfile copies crawlers/ only.
_FALLBACK_DENY_LIST = {
    "hostSubstrings": ["simpleview"],
    "domains": {"fallback": [
        "catchdesmoines.com", "web.archive.org", "facebook.com", "twitter.com", "x.com",
        "instagram.com", "youtube.com", "vimeo.com", "google.com", "cookieyes.com",
    ]},
    "cases": [],
}


def load_deny_list(path: str = _DENY_LIST_PATH) -> dict:
    """Hosts that are never an event's own site (WEB-BE-081), shared with the
    edge functions through _shared/sourceLinks.ts."""
    try:
        with open(path, encoding="utf-8") as fh:
            return json.load(fh)
    except (OSError, ValueError) as e:
        logging.getLogger(__name__).warning(
            f"Could not read the source-link deny list at {path}: {e}; using the short fallback"
        )
        return _FALLBACK_DENY_LIST


SOURCE_LINK_DENY_LIST = load_deny_list()


def is_denied_source_url(url: str, deny: dict = None) -> bool:
    """True for a denied host and for anything that is not an http(s) URL."""
    deny = deny or SOURCE_LINK_DENY_LIST
    try:
        parts = urlsplit(url)
        host = (parts.hostname or "").lower()
    except ValueError:
        return True
    if parts.scheme not in ("http", "https") or not host:
        return True
    if any(s in host for s in deny["hostSubstrings"]):
        return True
    return any(
        host == d or host.endswith(f".{d}") for group in deny["domains"].values() for d in group
    )


class _AnchorParser(HTMLParser):
    """Every <a href> with its own text. Script contents are never text here."""

    def __init__(self):
        super().__init__(convert_charrefs=True)
        self.anchors = []
        self._href = None
        self._text = []

    def _close(self):
        if self._href is not None:
            self.anchors.append((self._href, " ".join(" ".join(self._text).split())))
        self._href = None
        self._text = []

    def handle_starttag(self, tag, attrs):
        if tag == "a":
            self._close()
            self._href = dict(attrs).get("href")

    def handle_endtag(self, tag):
        if tag == "a":
            self._close()

    def handle_data(self, data):
        if self._href is not None and self.cdata_elem is None:
            self._text.append(data)


_VISIT_WEBSITE_RE = re.compile(r"visit website(\s*\([^)]*\))?", re.IGNORECASE)


def visit_website_url(html: str, page_url: str) -> Optional[str]:
    """The link behind the page's "Visit Website" button, or None.

    Only an anchor whose own text says so counts. The patterns this replaces
    could run past one anchor's closing tag to a later "Visit Website", and
    took any "linkUrl" in the page's JSON.
    """
    parser = _AnchorParser()
    parser.feed(html or "")
    parser.close()
    for href, text in parser.anchors:
        if not _VISIT_WEBSITE_RE.fullmatch(text):
            continue
        url = urljoin(page_url, href.strip())
        if not is_denied_source_url(url):
            return url
    return None


# /event/<slug>/<id>. The slug is anything up to the next slash: the site keeps
# the title's punctuation ("trivia-night-%40-the-merc", "live!"), and on
# 2026-12-22 160 of its 540 sitemap event URLs had some (WEB-BE-106). The
# TypeScript copy is CATCH_EVENT_PATH in supabase/functions/_shared/sourceLinks.ts;
# both are tested against _tests/fixtures/catchdesmoines-event-paths.json.
EVENT_PATH_PATTERN = r"/event/[^/?#\"'<>\s]+/\d+"

# A whole URL may hold an apostrophe, as CATCH_EVENT_PATH allows. Only the scan of
# raw HTML must stop at one, because it may close the href.
_DETAIL_URL_RE = re.compile(
    r"https?://(?:www\.)?catchdesmoines\.com" + EVENT_PATH_PATTERN.replace("'", ""), re.IGNORECASE)


def is_event_detail_url(url) -> bool:
    """True for /event/<slug>/<id>/ on Catch Des Moines; False for the listing."""
    return isinstance(url, str) and bool(_DETAIL_URL_RE.match(url))
