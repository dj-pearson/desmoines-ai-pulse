# Benchmark

The bar for the "differentiation" score in `README.md`. One section per module in `modules.json`. All rival facts were checked on 2026-12-27. Re-check a section before relying on it after 90 days.

## How to score with this file

- **5**: every table stake present, and every win move that needs no outside dependency shipped on every platform the module lives on.
- **4**: every table stake present and at least one win move shipped, visible to a user in the rendered screen.
- **3**: table stakes present, no win move.
- **2 or less**: a table stake is missing or false.

Reading the entries:

- `[E1]` style codes point to the source list at the end.
- **Unverified** means the research could not confirm it. Never quote it as fact.
- "Not mentioned" means the page read does not say so. It does not prove a rival lacks the feature.
- **Check** is what a reviewer looks for in code or on screen.
- **Needs** marks a move with an outside dependency: vendor account, paid API, data we lack, or an owner decision. No mark means none was found.
- Table stakes are our judgement, drawn from what the leaders do. They are not a survey of users.
- "Repo today" notes come from a text search on 2026-12-27, not an audit. The module audit decides what works.

Limits of the research. Catch Des Moines was read through a page-to-text fetcher that does not run scripts, and it refused a raw request (403). Its listing grids appear to load by script, so filters and sorting there are **unverified**; only page text is quoted. Des Moines Parent, Axios article pages, DICE's site, Tripadvisor's site, Eventbrite's help center and Des Moines listing page, CITYVIEW and SeatGeek's support page refused automated fetches. They were not retried another way; what is said about them comes from App Store listings or search excerpts, marked "excerpt" in the source list. Eat Drink DSM: no current site found, so it is not benchmarked.

## What we can do that they can't

Four advantages recur below. A move that uses none of them is a feature, not a difference.

1. **One graph.** Events, restaurants with hours, hotels, deals, attractions and venue coordinates sit in one database for one metro. On the pages read, ticketing apps show no dinner hours, restaurant apps show no show times, and the DMO publishes separate lists.
2. **Every source, no gatekeeper.** Eventbrite and DICE list what is sold through them. Catch Des Moines reviews each submission and typically declines bar and restaurant promotions, camps, school performances, garage sales, auctions and anything it deems not tourism-related [C3]. A local wants several of those.
3. **We can show when a fact was checked.** We store check and confirmation times. None of the local lists read here shows a per-entry check date.
4. **We can say no.** We hold no ticket inventory or member list, so a cancelled, closed or stale state can be shown plainly. Ads and affiliate links are our own conflict, so paid rows are always labelled.

## events
**Best rival.** Eventbrite: personal Discover feed, search and filters, follow friends and organizers, save, Wallet tickets [E1]. Since April 2026 it emails attendees when a date, time or location changes [E2]. DICE: face-value waiting list for sold-out shows, price shown upfront [D1]. Bandsintown: alerts when an artist you follow announces a show [B1]. Locally, Catch Des Moines has nine event categories, including free and family, and a submit form [C1][C3].
### Table stakes
- Filter by date (today, weekend, range), category, area and free; combine them and share the result as a URL.
- Every card shows date, start time or "time not announced", venue, and price or "price not listed". Never a guessed time.
- Cancelled and postponed events say so on card and detail, on all platforms.
- Save, add to calendar and share from the detail screen.
- Ticket link goes to the event's own page, not a listing page.
- A repeat run shows as one event with its dates, not twenty cards.
### Win moves
1. **Change alerts for events we don't sell.** When a crawl moves, cancels or postpones an event, tell everyone who saved it, and show "Moved from Fri Jan 9" on the page. Eventbrite can do this only for its own events. Check: a job reads `event_status` and `previous_days`, joins savers, sends once per change (email, then push where enabled); a test covers the double-send. Repo today: the columns exist, no saver notice was found, and neither mobile app mentions `event_status`.
2. **A complete night on the event page.** Dinner within 1.5 miles that is open 90 minutes before start, plus what is still open after. Web has the dinner half. Check: the same rule and fixtures on iOS and Android, and an "open after" list computed from the end time, or labelled as an assumption if there is none.
3. **Source and check date per event.** "From woolysdm.com, checked today", linking to the source. Check: rendered from `source_detail_url` and a crawl timestamp that moves only when the source was actually read.

## restaurants
**Best rival.** Yelp: filter by price, location and open status [Y1]; the Assistant books tables and orders food in chat, with dish photos over a menu [Y2]. OpenTable: live availability, Priority Notify Me for openings, points, Concierge [O1]. Beli: ranked lists, friends' activity, a taste match score [L1]. For local news the bar is dsm magazine's Restaurant Radar: a hand-kept page of future and recent openings with addresses and expected dates, entries to Nov 2, 2026 [M1].
### Table stakes
- Open now, with today's closing time; late-night and holiday cases correct.
- Filter by cuisine, price, area and diet; sort by distance.
- Tap to call, get directions, open the menu, reserve through the venue's own provider.
- Closed places are marked closed and drop out of results.
- Rating source named and dated (Google's or ours), never blended silently.
### Win moves
1. **Hours with a date on them.** "Open until 10, hours checked Dec 20", and past 30 days "call ahead" beside a call button. Check: public render of `hours_checked_at` on all three platforms. Repo today: only admin screens read it.
2. **Openings and closings ledger.** Announced, opened, closed, with dates and source, filterable by area, followable. Radar is a static page with no filter, and it does not list closings. Check: one feed built from `restaurant_openings`, `newly_opened_at` and `status_changed_at`, in both apps.
3. **Dish search across the metro.** "Who serves pho, open now", with price and menu capture date. Yelp's dish view starts from one menu [Y2]. Check: `search_menu_items` reachable from main search and both apps; menus older than 180 days show no price. Repo today: one web page only.

## home
**Best rival.** Eventbrite's Discover tab [E1] and Yelp's AI home feed on iOS, which mixes followed users, video and nearby picks [Y2]. Axios Des Moines runs a regular weekend-plans story by hand [X1].
### Table stakes
- First screen answers "what's on tonight" without a tap or a login.
- Content follows the Central-time clock: morning, evening and after midnight.
- Location is optional, and a manual area works as well.
- Cached content shows at once offline, labelled with its age.
- Each rail's "see all" opens the same filtered list it previews.
### Win moves
1. **Tonight pairs, not tiles.** Event plus an open restaurant nearby, re-ordered for weather (indoor first in rain). Needs event times, restaurant hours, indoor flags and local forecast together. Web has it. Check: same rule on iOS and Android with shared fixture cases, reason shown ("0.4 mi, open till 11").
2. **"Changed since you last looked."** New events, moved dates, newly opened places since the last visit, from stored timestamps. Works signed out using a local date. Check: the count matches the list, and the row disappears at zero.

## search
**Best rival.** Yelp Assistant answers natural-language questions from listings, business sites and reviews, and hands off to booking [Y3]. Google Ask Maps answers questions such as whether a lit tennis court is open tonight, and personalizes from saves [G1].
### Table stakes
- One box over events, restaurants, attractions and hotels, tolerant of typos.
- Understands "free", "tonight", "this weekend", "with kids", a suburb and a cuisine, and shows the parsed filters as removable chips.
- Zero results offer the nearest relaxation and name what was dropped.
- Keyword results still appear when the AI parser is slow or down.
- Recent searches, clearable; saved searches with alerts that can be turned off.
### Win moves
1. **Standing search.** Type it once, then get it as email and as a calendar feed that fills itself. The personal feed exists on web. No rival page read here mentions a per-search calendar feed (absence unverified). Check: the natural-language query saves as structured filters, and both apps can create the search and subscribe to its feed.
2. **Cross-type constraints.** "Live music tonight with dinner before under $$ in Ankeny" returns pairs with both halves verified. Check: a test where the event matches, no restaurant is open, and the answer says so.

## map
**Best rival.** Google Maps: filters for cuisine, hours, price and rating, crowd levels, offline maps, shareable lists [G2]. Fever has an events-near-you map and date filters [F1].
### Table stakes
- Pins cluster, and list and map stay in step.
- "Search this area" after a pan; current position works without an account.
- Type and time filters on the map; tapping a pin gives a card with directions.
- Works with location denied.
- A list equivalent exists for screen-reader and keyboard users.
### Win moves
1. **Time scrubber over the whole city.** Drag to 9 pm Friday and see events running and kitchens open at that moment. Google can filter place hours; our edge is event start and end times on the same axis. Check: one time value drives both layers. Repo today: iOS has it (`MapTimeSlider` counts both); no equivalent was found on web or Android.

## discover
**Best rival.** Yelp Assistant [Y2] and Fever's AI helper for weekend ideas [F1] for chat. Partiful for groups: date polls, guest list, text blasts, and an Explore page showing what friends attend [P1]. DICE lets you follow friends and invite them [D1].
### Table stakes
- Answers name real, current, tappable listings and never an ended event.
- A group joins by link or code without installing anything.
- Swipes and dismissals visibly affect later picks, and can be reset.
- AI limits are stated before they are hit.
- The user can see why something was suggested.
### Win moves
1. **Group vote on a real plan.** Friends vote on event-plus-dinner pairs that are all feasible that night; the winner becomes a shared plan. Partiful polls dates for a party the host already has in mind. Check: options are filtered by feasibility before voting, anonymous votes work, a tie has a defined outcome. Repo today: web share polls take In, Maybe or Out on one item, and neither app mentions them.
2. **Surprise Me with hard limits.** Budget, radius, "home by 10", kids; one answer, with the reason and what was ruled out. Check: every limit is a filter on stored fields, and "nothing fits" is an allowed answer.

## trips
**Best rival.** Wanderlog: shared editing, budget, map, import from a pasted link or reel; Google Maps export is Pro [W1]. Mindtrip: day plans refined by chat, live events, group comments and votes, offline trip info [T1]. Tripadvisor adds AI itineraries and saves on a map (excerpt) [A2].
### Table stakes
- Edit, reorder, add and remove stops, by hand as well as by AI.
- Each day on a map in order; share as a link that opens without an account.
- Export to calendar, and view offline once opened.
- Nothing scheduled when it is closed or after it has ended.
- Generation failure leaves the user's inputs and draft intact.
### Win moves
1. **A plan that re-checks itself.** Before the trip, re-verify every stop against status, hours and event changes, and offer a nearby swap. Generic planners get events through booking partners; we hold the rows. Check: a job or on-open check produces typed problems (closed, moved, cancelled) with one-tap replacements, plus tests for each type.
2. **Feasible by construction.** Every stop passes hours, event time and distance gates in code after the model answers. Check: a validator rejects a stop at a closed restaurant whatever the model said.

## saved
**Best rival.** Beli: been and want-to-try lists on a map, tags, notes, taste match, and a paid weekly streak restore ($0.99) [L1]. DICE and Eventbrite show friends' plans [D1][E1].
### Table stakes
- Save works signed out and survives sign-in; same list on web and both apps.
- Upcoming, past and places are separated; ended events leave "upcoming".
- Lists or tags, sort by date and distance, and undo on remove.
- Reminder timing is the user's choice.
- Social is opt-in, with a clear view of who sees what.
### Win moves
1. **Saved list as a live agenda.** Flag conflicts (two saves at 7 pm), changes and "last weekend of the run". Check: a pure function over saved rows with fixture tests, rendered on all platforms.
2. **Passports built from listings.** Any themed trail with check-ins, not one app per theme. Catch Des Moines' Brew Moines passport covers breweries, with GPS check-ins and a prize draw (excerpt) [C6]. Check: trail stops are rows; no per-trail code. Prizes: **Needs** partner agreements (LEAP-019).

## account
**Best rival.** Yelp's App Store page declares VoiceOver, Voice Control, Larger Text, Sufficient Contrast and Reduced Motion [Y1]. Eventbrite, OpenTable, Resy, Booking.com, Tripadvisor and Google Maps have not declared any accessibility features there [E1][O1][R1][K1][A1][G2].
### Table stakes
- Browse without an account; ask for one only when an action needs it.
- The same sign-in methods on every platform, so no account is stranded.
- Delete account and export data inside the app, with a stated timeline.
- Sessions listed and revocable; password reset works end to end.
- Support replies visible in the product, not just by email.
### Win moves
1. **Preferences you can read.** One screen lists what we inferred ("you like jazz: 6 saves"), each removable, with an off switch. Check: every personalization input appears there, and removing one changes ranking.
2. **Declare accessibility, and prove it.** Publish Apple's accessibility labels only for features covered by a test. Check: each declared label maps to a test. **Needs** App Store Connect access to publish.

## subscription
**Best rival.** AllTrails: free tier keeps discovery and reviews, Plus sells offline maps and wrong-turn alerts, Peak sells custom routes [N1]; $35.99 and $79.99 a year (excerpt) [N2]. Wanderlog Pro is about $39.99 a year (excerpt) [W2]. Both sell a tool, not access to listings. Our yearly prices are $49.99 and $129.99.
### Table stakes
- Price, period, renewal date and trial end shown before purchase, matching the store or Stripe.
- Cancel is as easy to find as upgrade; paid time remains after cancelling.
- One purchase works on web, iOS and Android; restore purchases works.
- Each paywall names the exact limit hit, and core browsing stays free.
- Billing trouble shows a fix, not a silent downgrade.
### Win moves
1. **Receipt of value.** "This year: 9 alerts led to 4 saved events", computed from real rows and shown before renewal. Check: every number traces to a query, and zero is shown as zero.
2. **Local perks with a proof of use.** Partner discounts valid at named venues, with a redemption log. A national app has no local sales effort here; the Fun Pass is the local comparison [C4]. **Needs** signed venues.

## attractions
**Best rival.** AllTrails: filters for dog-, kid-, stroller- and wheelchair- friendly trails, recent reviews and conditions [N1]. Tripadvisor: reviews with AI summaries, bookable experiences [A1]. For families, Des Moines Parent has a free calendar plus splash pad and playground guides (excerpt) [H1]. Catch Des Moines' attractions page is descriptive text with seasons noted [C5].
### Table stakes
- Hours or season, cost, address, parking and official link per place.
- Filters: free, indoor, kid-friendly, near me.
- Playgrounds filter by restrooms, shade, surface and age range.
- Trails show length, surface and trailhead directions.
- Accessibility notes shown, or stated as not known.
### Win moves
1. **"Right now" outdoors.** Combine season, hours and local forecast: ice rink open, splash pads closed, 3 dry hours left. Check: a function of season dates, hours and forecast; unknown season says unknown.
2. **Attribute provenance.** Each amenity shows source and date, and a visitor can confirm it in one tap. Guides on parenting blogs are prose. Check: per-field source rows, and a confirmation updates the date only (LEAP-009).

## stay
**Best rival.** Booking.com: large inventory, filters, free cancellation at most properties [K1]. Its partner API supports landmark-distance filtering and distance sorting [K2]; the consumer page could not be read (unverified). Catch Des Moines' stay page features four hotels and says places are "conveniently located nearby" with no distances [C7].
### Table stakes
- Photos, amenities, price band and check-in times, and a working booking link.
- Affiliate relationship disclosed beside the button.
- Sort by distance; filter by area and amenity.
- No live-price claim unless the price is live and dated.
### Win moves
1. **Hotel by event, both ways.** From an event: nearest hotels to that venue, with check-in time against the start. From a hotel: what is on within two miles on your dates. Booking sites lack the local calendar. Check: web `/stay/near/:venue` logic also in both apps, dates carried into the booking link. Repo today: no near-venue logic found on Android.
2. **"Is that weekend busy?"** Show large events on chosen dates (State Fair, tournaments, arena shows) as the reason to book early. Check: counts from `events` with venue capacity; no claim about hotel prices or availability.

Out of scope, as decided in the SEO strategy: competing on inventory or rates.

## deals
**Best rival.** Local lists. Catch Des Moines' happy hour guide has venue, days, times and specials, is dated Sep 3, 2025, and shows no filter, map or verification date [C2]. dsm magazine's guide is from May 2024 and Axios' from March 2022 (excerpts) [M2][X2]. The Fun Pass page describes savings; how it works was not readable [C4].
### Table stakes
- Filter by today, right now, area and type.
- Days, hours and terms on the card; expired deals vanish.
- "Last confirmed" date on every deal, on every platform.
- One tap to directions or call; report a wrong deal.
### Win moves
1. **On right now, and for how long.** "Ends in 40 min, 0.6 mi, kitchen open". Requires deal hours, restaurant hours and position. Check: Central-time tests across midnight; a closed venue never shows an active deal.
2. **Confirmed or gone.** Open-ended deals leave after 90 days without confirmation, and the owner confirms from one link. Web hides them already. Check: iOS and Android apply the same rule. Repo today: neither app mentions `last_confirmed_at`.

## guides
**Best rival.** CITYVIEW's Best of Des Moines: more than 12,000 votes in the 2026 results, fill-in-the-blank ballot, open Sep 1 to Nov 22, results in February (excerpts) [V1]. Axios for weekend picks [X1]. Resy's Hit List for editorial that leads straight to booking [R2].
### Table stakes
- Byline or AI disclosure, publish date, update date.
- Every place or event named in a guide links to its listing.
- One vote per person per category; rules, dates and vote totals published.
- Closed places are flagged inside old articles.
- Readable offline and at 200% text size.
### Win moves
1. **Articles that can't go stale quietly.** A listing named in an article carries live state (closed, moved, cancelled) into the text. Print and newsletters can't. Check: article links resolve to entity ids, and a closed entity renders a notice.
2. **Best Of with an audit trail.** Show turnout, margin and method, and hide a winner below a minimum count. Check: a threshold constant, a test, and "not enough votes yet" as a rendered state.

## city
**Best rival.** The Partnership's neighborhoods story covers about 18 named areas in prose, with no map, event dates or restaurant hours [S1]. Its events page lists business events, with chambers on a separate calendar [S2]. Catch Des Moines offers itineraries and a regions map [C8].
### Table stakes
- Each area has events, food and attractions of its own, not a copy of downtown.
- Map boundary or centre, parking and transit facts with a source and date.
- Hubs (music, sports, breweries, State Fair) lead with the next date.
- Off-season hubs say when they return.
### Win moves
1. **Live area pages.** "Ankeny tonight: 3 events, 14 kitchens open". Check: one shared match rule for web, iOS and Android; zero is displayed as zero.
2. **Follow a suburb.** One tap gives a weekly digest and calendar feed for Waukee, Johnston or Ankeny. A tourism bureau markets the region; a national app targets the metro. Check: area is a stored filter on the saved search, no new system (LEAP-011).

## advertise
**Best rival.** Yelp for Business: free claim, page visits, and leads by action (calls, website clicks), with repeats inside an hour counted once [Y4]; ad previews and performance summaries [Y5]. Eventbrite Ads: daily budget, with impressions, clicks, tickets sold, gross sales and spend per campaign (excerpt) [E3], and sales attribution including the app [E2]. Catch Des Moines sells partner advertising without public prices on the page found (excerpt) [C9].
### Table stakes
- Claim a listing, prove ownership, and correct facts quickly.
- Total price before payment, and the same number on the invoice.
- Live preview of the ad in its real placement.
- Impressions, clicks and spend by day, with bots and own views excluded.
- Pause, cancel, renew and refund rules visible and self-serve.
- Every paid placement labelled "Sponsored".
### Win moves
1. **Demand an owner can act on.** "212 people searched ramen near you on Friday nights; 61 viewed you". It needs local search and listing data together. Yelp may show similar data to advertisers (unverified). Check: aggregates with a minimum group size, no individual exposed.
2. **Event-night ads.** Buy the restaurants-nearby slot for one venue on show nights. Check: targeting uses venue id and date, priced by the server RPC, and paid rows never displace the honest nearest-open list unlabelled.
3. **Proof with its limits.** Report calls, directions and saves next to impressions, and state what is not measured. Check: no blended "reach" number, and small samples say so.

## messaging
**Best rival.** Axios Des Moines: daily local newsletter with recurring weekend plans (excerpt) [X1]. Eventbrite: automatic change emails [E2]. Bandsintown: followed-artist alerts and reminders [B1]. OpenTable: reminders and updates when a reservation changes [O1].
### Table stakes
- Choose topics, frequency and channel; one-click unsubscribe that sticks.
- Reminders arrive before the event in Central time, and never for a cancelled one.
- Nothing twice across email, push and local notifications.
- Permission is asked after an action that needs it, not at launch.
- Every alert opens the exact item, signed out included.
### Win moves
1. **Only send when something is true for you.** A new match, a change to a saved item, or the last chance on a run. If nothing qualifies, nothing is sent. Check: the sender logs "skipped, nothing new", with a test. An advertising- funded daily newsletter cannot skip a day.
2. **"Leave by" reminder with dinner in it.** Uses the event time, saved pairing and chosen area. Check: a local notification on both apps, rescheduled if the event moves. Travel time: a stated allowance only; real routing **Needs** a source.

iOS push is off in `Config.swift` today, so email and local notifications must carry this module until it is on. **Needs** Apple push credentials (assumed from the flag, not checked).

## landing
**Best rival.** Eventbrite's city and date pages; its Des Moines page refused the fetch (405), so content is unverified. Eventbrite events now surface when people search a city in ChatGPT [E2]. Catch Des Moines' weekend page has intro text and links but no stated dates or update time in its readable text [C10]. Current search rankings are in `docs/SEO_GEO_COMPETITIVE_STRATEGY.md`.
### Table stakes
- Useful HTML without scripts: dates, venues, prices, links.
- Valid `Event` data; cancelled events keep their date and location and change only `eventStatus`, as Google asks [G3].
- One canonical page per intent; thin pages are not indexed.
- Sitemap reflects what exists today; ended events are handled.
- LCP under 2.5 s on mid-range phones.
### Win moves
1. **Pages that exist only when the data does.** "Free events this weekend in Ankeny" publishes at the row threshold and says when it was last true. Check: threshold constants, generated page list, visible absolute date.
2. **An answer source for assistants.** A public MCP server or feed over the deduplicated metro calendar, covering all sources; Eventbrite can expose only its own. Check: a read-only endpoint with source links and a status field (LEAP-006). Listing in an assistant's directory: **Needs** vendor approval.

## admin
**Best rival.** Yelp's inbox labels leads as contacted, scheduled, in progress or completed, and an AI bot answers billing questions [Y5]. Eventbrite shows which ads drive sales [E2]. No local rival's back office is visible, so the bar is what an owner needs each morning.
### Table stakes
- One queue of things needing a decision, oldest and most harmful first.
- Every edit has an actor, a before and after, and an undo or restore.
- Roles enforced on the server; destructive actions confirm the exact count.
- Job failures visible, with "last succeeded" times.
- Tables work by keyboard and on a phone.
### Win moves
1. **Rank fixes by reader harm.** Wrong hours on a page seen 900 times this week beat a missing photo nobody sees. Check: queue score = severity times recent views, with the formula shown.
2. **Fix once, stays fixed.** A human correction locks the field against crawlers and shows who and when. Columns exist for events and restaurants. Check: the same guarantee for hotels, attractions, playgrounds and deals, tested per table.

## ingestion
**Best rival.** PredictHQ, the commercial event-data feed: says it normalizes and de-duplicates records from many upstream sources, and carries active, postponed and cancelled states (excerpts; its own pages give conflicting source counts) [Q1]. Google applies owner and user edits to business hours, usually reviewed within 10 minutes but up to 30 days (excerpt) [G4].
### Table stakes
- The same show from three sources is one event.
- No invented times, prices or descriptions; missing is stored as missing.
- Dates in Central time; coordinates inside the metro.
- Moves and cancellations update the existing row and keep its URL.
- A source that returns nothing raises an alarm; robots.txt is respected.
### Win moves
1. **Venue-first coverage score.** For each known venue: events we hold against events on the venue's own calendar, weekly. A national aggregator can't audit every small Iowa room by name. Check: a stored per-venue ratio, with "unavailable" distinct from zero.
2. **Field-level provenance.** Keep which source gave the time, price and venue, and prefer the venue over an aggregator. Check: precedence rules in one shared file with conflict fixtures.
3. **Freshness budget by date.** Re-check tonight's events hourly and next month's weekly. Check: the schedule derives from days-to-event, and stale rows for tonight are counted on the health page. Added crawl load: confirm hosting cost.

## platform
**Best rival.** Google Maps for offline areas [G2]; Yelp for declared accessibility [Y1]. See the next section for system surfaces.
### Table stakes
- Works on a poor connection: cached content, clear offline state, retry.
- Every error says what happened and what to do; no blank screens.
- WCAG 2.1 AA, dark mode, text scaling, reduced motion.
- Links open the same item on web and in the app; old links redirect.
- Privacy choices honoured before any tracker loads.
### Win moves
1. **Weekend offline.** Saved items and this weekend's events, addresses and hours sync automatically and work in a basement venue. Google's offline maps hold places, not the calendar. Check: an airplane-mode test on both apps, with the sync time shown.
2. **One rulebook on three clients.** Open-now, tonight, price and status rules share a fixture file run by web, iOS and Android tests. Users see the same answer everywhere. Check: the fixtures exist and all three suites load them.

## iOS surfaces

What the best apps in the category really do:

| Surface | Evidence | Us today |
|---|---|---|
| Home widget | Google Maps: traffic, search and frequent trips, home and Lock Screen [G5]. OpenTable: bookable tables and upcoming reservations (excerpt of an older listing) [O2]. Yelp: rotating restaurants, 2021 (excerpt) [Y6] | None (XPLAT-014) |
| Live Activity | Luma: starts 1 hour before, countdown, Directions and Ticket buttons, up to four hours [U1]. SeatGeek: event-day tickets, seat and directions (excerpt) [U2] | None |
| App Intents and Shortcuts | No rival's intents could be confirmed. **Unverified** | Restaurants, Events, Tonight, Ask Pulse |
| Wallet | Eventbrite, OpenTable and Resy list it [E1][O1][R1] | Not needed until we sell tickets |

The App Store pages for Eventbrite, Partiful, Bandsintown, Beli, AllTrails, Resy, DICE and Wanderlog do not mention widgets or Live Activities. That is silence, not proof, but it suggests good widgets still stand out here.

**Table stakes**: a Tonight widget in small and medium; a Lock Screen widget with the next saved event; both open the exact item; "no events" and "no network" look different; App Intents return results in place. All four of ours set `openAppWhenRun = true` today.
### Win moves
1. **Night Out Live Activity.** Dinner, then show, then "open after": one activity that advances through the evening. Luma and SeatGeek know only the ticketed event. It must fit Apple's eight-hour limit and 4 KB payload [I1]. Check: starts from a saved pairing, ends itself, sets a stale date, works without push.
2. **Tonight widget with a tap to skip.** Uses the existing Tonight intent to rotate picks in place. Check: an intent-backed button, Central-time timeline entries that drop events once started.

## Android surfaces

| Surface | Evidence | Us today |
|---|---|---|
| Home widget | Songkick had one in 2013 (excerpt) [U3]. No current rival widget could be confirmed. **Unverified** | None |
| Live Update (Android 16) | Google defines `ProgressStyle` and promoted ongoing notifications; its named uses are rideshare, delivery and navigation [J2]. No rival events use confirmed | None |
| App shortcuts | Rivals **unverified** | Ask Pulse, restaurants, events |
| Predictive back | On by default when targeting API 36 [J1]; Google's Apps Experience Program requires it for back-to-home [J3] | Target is 36; animations not checked |
| AppFunctions (Gemini) | Private preview with trusted testers from May 2026 (excerpt) [J4] | Not worth building yet |

Luma's own help says its Android app trails iOS (excerpt) [U4]. Equal quality on Android is itself a difference.

**Table stakes**: a Tonight widget that resizes; saved items as dynamic shortcuts; predictive back with no custom interception on root screens; verified App Links; per-topic notification channels; edge-to-edge and themed icon.
### Win moves
1. **Tonight widget with area and mood set per widget**: "Ankeny, family" and "Downtown, music" side by side. Check: a configuration activity, cached rows, stated update time.
2. **Night Out as a Live Update**, same stages as iOS. Check: a standard notification below Android 16. The promotion rules must be confirmed to allow it (unverified; see [J2]).

## Sources

All checked 2026-12-27. "Page" means the page itself was read through a text fetcher; "excerpt" means only a search-result excerpt was, so confirm it before quoting it outside this repo.

- [A1] https://apps.apple.com/us/app/tripadvisor-plan-book-trips/id284876795 (page); [A2] https://www.tripadvisor.com/AIAssistant (excerpt (403))
- [B1] https://apps.apple.com/us/app/bandsintown-concerts/id471394851 (page)
- [C1] https://www.catchdesmoines.com/events/ (page text); [C2] https://www.catchdesmoines.com/blog/stories/post/best-happy-hours-in-greater-des-moines/ (page text); [C3] https://www.catchdesmoines.com/events/submit-your-event/ (page text); [C4] https://www.catchdesmoines.com/fun-pass/ (page text, deals not loaded); [C5] https://www.catchdesmoines.com/things-to-do/attractions/ (page text); [C6] https://www.catchdesmoines.com/blog/stories/post/brew-moines-101/ (excerpt); [C7] https://www.catchdesmoines.com/places-to-stay/ (page text); [C8] https://www.catchdesmoines.com/plan/ and the attractions page [C5] (page text); [C9] https://www.catchdesmoines.com/partners (excerpt); [C10] https://www.catchdesmoines.com/events/events-this-weekend/ (page text)
- [D1] https://apps.apple.com/us/app/dice-live-shows/id898358948 (page)
- [E1] https://apps.apple.com/us/app/eventbrite/id487922291 (page); [E2] https://www.eventbrite.ca/product-updates/roadmap-2026/ (page); [E3] https://www.eventbrite.com/help/en-us/articles/692484/understand-the-performance-of-your-eventbrite-ads-campaign/ (excerpt (403))
- [F1] https://apps.apple.com/us/app/fever-local-events-tickets/id497702817 (page)
- [G1] https://blog.google/products-and-platforms/products/maps/ask-maps-immersive-navigation/ (page); [G2] https://apps.apple.com/us/app/google-maps/id585027354 (page); [G3] https://developers.google.com/search/docs/appearance/structured-data/event (excerpt); [G4] https://support.google.com/business/answer/3038311 (excerpt); [G5] https://support.google.com/maps/answer/6399646 and https://blog.google/products/google-on-ios/customize-your-lock-screen-with-google-apps-in-ios-16/ (excerpt)
- [H1] https://desmoinesparent.com/tour-of-wading-pools (excerpt (403 on calendar))
- [I1] https://developer.apple.com/documentation/activitykit/displaying-live-data-with-live-activities (page)
- [J1] https://developer.android.com/about/versions/16/behavior-changes-16 (excerpt); [J2] https://developer.android.com/develop/ui/views/notifications/live-update (excerpt); [J3] https://developer.android.com/distribute/aep/aep-req-predictive-background (page); [J4] https://developer.android.com/ai/appfunctions (excerpt)
- [K1] https://apps.apple.com/us/app/booking-com-hotels-travel/id367003839 (page); [K2] https://developers.booking.com/demand/docs/accommodations/filter-sorting (excerpt)
- [L1] https://apps.apple.com/us/app/beli/id1478375386 (page)
- [M1] https://dsmmagazine.com/2025/01/28/dsm-dish-restaurant-openings/ (page); [M2] https://dsmmagazine.com/2024/05/22/your-guide-to-the-best-happy-hours-in-des-moines (excerpt)
- [N1] https://apps.apple.com/us/app/alltrails-hike-bike-run/id405075943 (page); [N2] https://recurdash.com/subscription-pricing/alltrails (excerpt, third party)
- [O1] https://apps.apple.com/us/app/opentable/id296581815 (page); [O2] https://apps.apple.com/bo/app/opentable/id296581815 (excerpt, may be out of date)
- [P1] https://apps.apple.com/us/app/partiful-invites/id1662982304 (page)
- [Q1] https://www.predicthq.com/platform and https://docs.predicthq.com/ (excerpt)
- [R1] https://apps.apple.com/us/app/resy/id866163372 (page); [R2] https://blog.resy.com/newsroom/resy-launches-discover-tab/ (excerpt)
- [S1] https://www.greaterdsmusa.com/stories/des-moines-neighborhoods (page); [S2] https://www.dsmpartnership.com/events (page)
- [T1] https://mindtrip.ai/what-mindtrip-does (page)
- [U1] https://help.luma.com/p/live-activities (page); [U2] https://support.seatgeek.com/hc/en-us/articles/49668461643795 (excerpt (403)); [U3] https://techland.time.com/2013/07/01/50-best-android-apps-for-2013/slide/songkick/ (excerpt); [U4] https://help.luma.com/p/luma-android-app (excerpt)
- [V1] https://www.dmcityview.com/publisher/2026/02/04/a-poll-for-the-decades/ and https://www.surveymonkey.com/r/GTCHG9T (excerpt, poll now closed)
- [W1] https://apps.apple.com/us/app/wanderlog-travel-planner/id1476732439 (page); [W2] https://usefulai.com/tools/wanderlog (excerpt, third party)
- [X1] https://axios.com/local/des-moines/2026/12/10/des-moines-weekend-plans-a-santa-run-music-and-mistletoe (excerpt (403)); [X2] https://www.axios.com/local/des-moines/2022/03/05/budget-friendly-des-moines (excerpt)
- [Y1] https://apps.apple.com/us/app/yelp-food-delivery-reviews/id284910350 (page); [Y2] https://www.yelp-ir.com/news/press-releases/news-release-details/2026/Yelp-Launches-the-New-Yelp-Assistant-Transforming-Local-Discovery-from-Search-to-Answers-and-Actions/default.aspx (page); [Y3] https://techcrunch.com/2026/04/21/yelps-updated-ai-assistant-can-answer-questions-and-book-a-restaurant-or-service-in-one-conversation/ (page); [Y4] https://biz.yelp.com/support-center/article/How-do-you-measure-Yelp-page-visits-and-leads-on-Yelp-for-Business (page); [Y5] https://ppc.land/yelp-assistant-goes-full-service-book-order-and-schedule-in-one-chat/ (page, third party); [Y6] https://9to5mac.com/2021/02/23/yelp-updates-ios-apps-for-restaurant-takeout/ (excerpt)
