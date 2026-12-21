# Venue calendars we do not read yet

Measured 2026-12-21 for WEB-BE-106, from a cloud container, with one or two
plain requests per site. robots.txt was read first, and a site that answered 403
was not tried again. "Found" is upcoming entries in the feed or on the page that
day; a dash means the page did not show a count without running its scripts.

## Ranking

Ordered by what a new source adds: events nobody else gives us, then how exact
and cheap the feed is.

| # | Source | Feed | robots.txt for us | Found | Status |
|---|---|---|---|---|---|
| 1 | Greater Des Moines Botanical Garden | Tribe REST | Allows everything | 220 (123 within 90 days) | **Added** |
| 2 | Des Moines Art Center | Tribe REST | Blocks only wp-admin | 16 | **Added** |
| 3 | Living History Farms | Tribe REST | Blocks only wp-admin | 3, closed for the season until May | **Added** |
| 4 | Capital City Pride | Tribe REST | Allows everything | 59 through 2028; about half are board meetings and most of the rest a monthly game night | Next. An organizer, not a venue: most of its locations are not in `known_venues`, so rows would have no coordinates |
| 5 | State Historical Museum of Iowa | HTML list with start and end times, detail pages | Allows `/events/` | 9 | Next. Small, but it had a Dec 29 event no other source carried |
| 6 | Iowa Events Center | RSS at `/events/rss` | Allows everything | 60 | Mostly Wild, Wolves and arena shows SeatGeek already sends. Dates carry no start time, and one entry's title is not the matchup its link names. Best use is filling gaps, not a full source |
| 7 | Des Moines Performing Arts | HTML, 48 detail links, no JSON-LD | Allows `/whats-on` | 48 | Broadway and Civic Center shows overlap SeatGeek. Needs its own parser |
| 8 | Stephens Auditorium, Ames | HTML, 22 detail links | Allows it | 22 | 35 miles out; overlaps SeatGeek |
| 9 | Polk County Conservation | HTML by month | No robots.txt | - | Needs a parser |
| 10 | Urbandale, Ankeny, Waukee city calendars | CivicPlus HTML; iCal exists | Pages allowed, **iCal disallowed**, crawl-delay 10 | 56 / - / 4 in December | HTML only, and mixed with public meetings |
| 11 | Iowa State Fairgrounds | HTML filled in by script | Allows it | - | Needs a render |
| 12 | Salisbury House | HTML, no feed | Allows it | - | Needs a parser |
| 13 | Varsity Cinema | JSON-LD, 4 blocks | Allows it | 4 | Film showtimes rather than events |

## Not available

| Source | Why |
|---|---|
| The Brenton Arboretum | Tribe REST, 166 entries on the first read; a later read the same day answered 403. Stopped there. Ask them before adding it |
| The Rook Room | Runs Tribe, but robots.txt disallows the REST path |
| Des Moines Public Library, West Des Moines and Altoona libraries | robots.txt disallows the pages |
| Mainframe Studios, Pyramid Theatre | Squarespace; robots.txt disallows `?format=json` |
| xBk Live, Drake Athletics | 403 on the page |
| Drake University calendar, Des Moines Playhouse, Valley Junction, West Des Moines city, Adventureland, Funny Bone, Tallgrass Theatre, Terrace Hill | 403 on robots.txt itself |
| Science Center of Iowa, Blank Park Zoo, Prairie Meadows, dsm.city | No dated event list in the page a plain request returns |
| Lefty's, Gas Lamp | 114-byte page with nothing on it |

The Des Moines Playhouse is already a source; this container being refused says
nothing about Supabase's addresses.

## Upcoming events by source

Before, from an anonymous read of `events` on 2026-12-21 (`date` from midnight
Central, 433 rows):

| Source | Upcoming |
|---|---|
| seatgeek.com | 219 (51%) |
| firstfleetconcerts.com | 69 |
| hoytsherman.org | 27 |
| catchdesmoines.com | 26 |
| ticketmaster.com | 19 |
| desmoines.funnybone.com | 16 |
| blankparkzoo.speakcreative.com | 12 |
| everything else | 45 |

**After: not measured.** Nothing is ingested until the functions deploy and the
jobs in migration `20261221160010` run. What follows is a dry run that same day:
the real adapter against the live feeds, then the shared venue matcher and
dedup against the 433 rows above. It wrote nothing.

| Source | Feed entries kept | New rows | With coordinates |
|---|---|---|---|
| Botanical Garden | 119 | 117 | 117 |
| Art Center | 16 | 16 | 16 |
| Living History Farms | 3 | 3 | 3 |

That would make 569 upcoming rows with SeatGeek at 38%. December 26 goes from 1
event to 5.

To measure it once the jobs have run, count rows by host:

```bash
curl -s -H "apikey: $VITE_SUPABASE_ANON_KEY" \
  "$VITE_SUPABASE_URL/rest/v1/events?select=source_url&date=gte.$(date -u +%F)&limit=1000" \
  | jq -r '.[].source_url // "" | split("/")[2] // "none"' | sort | uniq -c | sort -rn
```

## Adding the next Tribe site

1. A profile in `_shared/eventSourceProfiles.ts` with `tribe-rest` first, and
   `tribeFeed` if the calendar lists closures, camps or years of a weekly class.
2. The host in `DEFAULT_CRAWL_ALLOWLIST` (`_shared/fetchGuard.ts`).
3. A `scraping_jobs` row **with `next_run` set**; the dispatcher never picks up
   a NULL.
