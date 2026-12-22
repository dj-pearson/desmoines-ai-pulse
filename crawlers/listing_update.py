"""Has a listing we already store moved? (WEB-BE-082)

A re-crawled event whose day changed was inserted as a second row, and one
whose time or venue changed was skipped. The Catch Des Moines event id (the
number in source_detail_url) says which stored row a listing is, but not by
itself what happened to it: a weekly series lists every night under ONE id, so
"same id, other day" is usually another performance, not a move.

THE RULE. A listing whose id is on a stored row for the same day, with the same
title, IS that row. A listing on another day moved the row only when all of
these hold:
  - the row is the only one ever stored for that id, and is not a merged copy;
  - this run lists the id at one single date;
  - neither text says the event recurs;
  - the stored day is still ahead, the run read the listing past it, and the id
    was not there (a day the run did not reach proves nothing);
  - the event's own page states the new day.
Anything else is judged by title, venue and day, as before. The listing is read
by a model, so a change is written only when the detail page agrees with it.

Stdlib only, no I/O. The crawler does the reading and writing.
"""
import re
from datetime import datetime
from html import unescape
from typing import Optional
from zoneinfo import ZoneInfo

from event_detail import END_DATE_RULE, _has_word, _is_series, is_event_detail_url, split_title_status
from venue_match import match_known_venue

CENTRAL_TZ = ZoneInfo("America/Chicago")
NO_VENUE = {"", "tbd", "tba", "desmoinesia", "desmoines"}

# events.locked_fields keys (migration 20261222130010) and the columns each holds.
LOCK_GROUPS = {
    "date": ("date", "event_start_local", "event_start_utc", "time_tbd", "end_date"),
    "venue": ("venue", "location", "latitude", "longitude"),
    "status": ("event_status",),
}


def listing_id(url) -> Optional[str]:
    """The event id in a Catch Des Moines detail URL. The slug can be reworded."""
    if not is_event_detail_url(url):
        return None
    return re.search(r"/event/[^/?#]+/(\d+)", url, re.IGNORECASE).group(1)


def split_date(raw) -> tuple:
    """("2026-12-28", "19:00") from an extracted or stored date; time None if unstated."""
    m = re.match(r"\s*(\d{4}-\d{2}-\d{2})(?:[ T](\d{2}:\d{2})(:\d{2})?)?", raw or "")
    if not m:
        return None, None
    stated = m.group(2) and f"{m.group(2)}{m.group(3) or ':00'}" != "19:31:58"
    return m.group(1), m.group(2) if stated else None


def page_start(raw) -> tuple:
    """split_date for the page's schema.org startDate, in Central time. Midnight
    is how an all-day value is written, not a start time."""
    day, clock = split_date(raw)
    if day and re.search(r"(Z|[+-]\d{2}:?\d{2})$", raw.strip()):
        try:
            at = datetime.fromisoformat(raw.strip().replace("Z", "+00:00")).astimezone(CENTRAL_TZ)
            day, clock = at.strftime("%Y-%m-%d"), at.strftime("%H:%M")
        except ValueError:
            return None, None
    return day, None if clock == "00:00" else clock


def stored_start(row: dict) -> tuple:
    at = datetime.fromisoformat(str(row["date"]).replace("Z", "+00:00")).astimezone(CENTRAL_TZ)
    day, clock = split_date(at.strftime("%Y-%m-%d %H:%M:%S"))
    return day, None if row.get("time_tbd") else clock


def clock_times(html: str) -> set:
    """Every "7:30 PM" in the page's visible text, as HH:MM."""
    text = re.sub(r"<(script|style)\b[\s\S]*?</\1>|<[^>]+>", " ", html or "", flags=re.IGNORECASE)
    out = set()
    for h, m, half in re.findall(r"\b(1[0-2]|0?[1-9])(?::([0-5]\d))?\s*([ap])\.?m\b", unescape(text), re.IGNORECASE):
        out.add(f"{int(h) % 12 + (12 if half.lower() == 'p' else 0):02d}:{m or '00'}")
    return out


def _title_key(title) -> str:
    """The title compared without a CANCELLED notice, so the row stays the row."""
    return _plain(split_title_status(title)[1])


def _plain(text) -> str:
    return re.sub(r"[^a-z0-9]", "", (text or "").lower())


def _venue_key(venue) -> str:
    return _plain(re.sub(r"\s+-\s+.*$", "", re.sub(r"^the\s+", "", (venue or "").lower().strip())))


def _recurs(title: str, description: str) -> bool:
    return _is_series(title, description, END_DATE_RULE) or _has_word(
        (description or "").lower(), ["recurring", "daily"]
    )


def match_listing(event: dict, rows: list, listed: set, today: str, read_through: Optional[str]) -> tuple:
    """(verdict, row) for a listing against the rows stored under its id.

    "same": this row, this day. "moved": this row, now on another day. "none":
    the id decides nothing. `listed` is every date string this run gave the id.
    """
    day, _ = split_date(event.get("date"))
    title = _title_key(event.get("title"))
    if not day or not title:
        return "none", None
    for row in rows:
        if stored_start(row)[0] == day and _title_key(row.get("title")) == title:
            return "same", row
    if len(rows) != 1 or len(listed) != 1:
        return "none", None
    row = rows[0]
    old_day = stored_start(row)[0]
    if (
        row.get("is_merged")
        or _title_key(row.get("title")) != title
        or not (today < old_day and read_through and old_day < read_through)
        or day < today
        or _recurs(row.get("title"), row.get("original_description"))
        or _recurs(event.get("title"), event.get("description"))
    ):
        return "none", None
    return "moved", row


def differs(event: dict, row: dict, listed: set, known_venues: list) -> dict:
    """What the listing says differently about a "same" row: time and/or venue.
    A day listed at two times is two showings, and says nothing about either."""
    out = {}
    day, clock = split_date(event.get("date"))
    times_that_day = {split_date(d)[1] for d in listed if split_date(d)[0] == day}
    if clock and len(times_that_day) == 1 and clock != stored_start(row)[1]:
        out["time"] = clock
    venue = event.get("venue")
    if _venue_key(venue) not in NO_VENUE and _venue_key(venue) != _venue_key(row.get("venue")):
        known = match_known_venue(venue, known_venues)
        if known is None or known is not match_known_venue(row.get("venue") or "", known_venues):
            out["venue"] = venue
    return out


def confirmed_change(verdict: str, event: dict, row: dict, wanted: dict, detail: dict) -> dict:
    """The part of a change the event's own page agrees with: any of `start`
    (a date string for _parse_event_datetime) and `venue`. {} means write nothing."""
    out = {}
    day, clock = split_date(event.get("date"))
    page_day, page_clock = page_start(detail.get("start_date_raw") or "")
    times = detail.get("clock_times") or set()
    if verdict == "moved":
        if page_day != day or (page_clock and clock and page_clock != clock):
            return {}
        clock = page_clock or clock
        out["start"] = f"{day} {clock}:00" if clock else day
    elif "time" in wanted:
        old = stored_start(row)[1]
        if page_clock:
            agrees = page_day == day and page_clock == clock
        else:
            agrees = clock in times and old not in times
        if agrees:
            out["start"] = f"{day} {clock}:00"
    if "venue" in wanted and _venue_key(detail.get("place_name")) == _venue_key(wanted["venue"]):
        out["venue"] = wanted["venue"]
    return out


def status_change(event: dict, row: dict, listed: set, detail: dict, moved: bool = False) -> Optional[str]:
    """The event_status to write, or None to leave it (events.event_status,
    migration 20261223150010). `row` is {} for an event not stored yet.

    A notice in the listed title is about this day. The page's own status is
    about every night listed under the id, so it is used only when there is one.
    """
    stored = row.get("event_status")
    said = split_title_status(event.get("title"))[0]
    if not said and len(listed) == 1:
        said = detail.get("event_status")
    if not said and moved and stored == "postponed":
        said = "scheduled"  # it has its new date
    # "scheduled" is the default: written only over something else.
    if said == "scheduled" and not stored and not split_title_status(row.get("title"))[0]:
        return None
    return said if said != stored else None


def without_locked(update: dict, locked) -> dict:
    """The update minus every column a person set (events.locked_fields)."""
    names = locked if isinstance(locked, dict) else {}
    held = {column for key in names for column in LOCK_GROUPS.get(key, (key,))}
    return {k: v for k, v in update.items() if k not in held}
