# Top-10 initiative: owner setup, in order

Written 2026-12-22. The code is on `claude/trusting-goldberg-yiodkf`. Nothing
below has been done yet, and nothing from this work is live. Do the parts in
order. Never paste a key, password or connection string into an issue or chat.

Links used below:
[SQL editor](https://supabase.com/dashboard/project/wtkhfqpmcegzcbngroui/sql/new),
[GitHub secrets](https://github.com/dj-pearson/desmoines-ai-pulse/settings/secrets/actions),
[Actions](https://github.com/dj-pearson/desmoines-ai-pulse/actions).

## Part 1. Before the release

1. **Deploy hook.** Follow [#507](https://github.com/dj-pearson/desmoines-ai-pulse/issues/507).
   The daily rebuild deploys nothing until it is done.
2. **Tag the December 20 release.** Edit the title of
   [PR #505](https://github.com/dj-pearson/desmoines-ai-pulse/pull/505) to
   `Release 1.1.3` (no `v`), then re-run the failed job in
   [run 50669054850](https://github.com/dj-pearson/desmoines-ai-pulse/actions/runs/50669054850).
   Skipped, the next release proposes the wrong version.
3. **Check for new API keys.** Open
   [API keys](https://supabase.com/dashboard/project/wtkhfqpmcegzcbngroui/settings/api-keys).
   If keys named `default` already exist, run the test in step 2 of
   "Retiring the leaked legacy keys" in `docs/SECRETS_ROTATION.md` first,
   because this release starts using them. If there are none, carry on.

## Part 2. The release

1. Merge the branch into `develop` and run `/release` (an agent can do both when
   you say so).
2. Decide on restaurant discovery. `20261221080011` starts a weekly Google Places
   sweep, estimated at $6.40 a week once the free allowance is used. To leave it
   off, tell the agent before step 3.
3. Run `supabase db push`. It applies 28 migrations, in filename order. Do it
   before merging, and merge within two days: a job added by `20261224100010`
   starts two days later and needs the new code.
4. Merge the release PR with a merge commit.
5. About 20 minutes later, check in Actions that **Post-deploy check** and
   **Deploy Edge Functions** are green.
6. Open
   <https://wtkhfqpmcegzcbngroui.supabase.co/functions/v1/track-ad-event?sponsor=test>.
   It should land on the site's home page. A 401 means sponsor links would fail.

## Part 3. Data repairs, after the release

Each script has a PREVIEW block and a REPAIR block. Run them in `psql`, one at a
time. Run PREVIEW, compare the count, then REPAIR, and COMMIT only if the count
matches. Counts are from December and will have moved a little.

| Order | Script in `scripts/` | What it does | Expected |
|---|---|---|---|
| 1 | `web-be-079-repair-series-end-dates.sql` | Removes series end dates from weekly events | about 354 |
| 2 | `web-be-082-merge-running-event-copies.sql` | Merges daily copies of one running event | about 350 |
| 3 | `web-be-081-repair-source-urls.sql` | Fixes links to a cookie vendor and archive copies | about 224 looked at |
| 4 | `web-be-081-repair-listing-urls.sql` | Fixes links to the listing page | 358 |
| 5 | `web-be-083-repair-event-coordinates.sql` | Moves events to the right map pin | about 380 |
| 6 | `web-be-083-backfill-seatgeek-categories.sql` | Corrects SeatGeek categories | about 162 |
| 7 | `web-be-088-repair-restaurant-coordinates.sql` | Moves three restaurants back to Des Moines | exactly 3 |

Skip `web-be-080-unhide-running-events.sql`; it brings back one row.

Then run this in the SQL editor. The restaurant is announced, not open:

```sql
update public.restaurants set opening_timeframe = '2027', business_status = null
where slug = 'san-miguel-eatery' and status = 'announced';
```

And this, which lists approved ads with no artwork (if it returns rows, ask an agent):

```sql
SELECT id, campaign_id, placement_type FROM campaign_creatives
WHERE is_approved AND image_url IS NULL AND review_path IS NOT NULL;
```

## Part 4. End the leaked key's access

Follow the 9 steps in `docs/SECRETS_ROTATION.md`, "Retiring the leaked legacy
keys". Use those, not the steps in #478, which would break the installed apps.
Step 8 is the one that ends the exposure. Step 5 waits two weeks for app updates.

**Making the repo private is optional and needs a paid GitHub plan.** On GitHub
Free, a private repo's environment secrets and protection rules are ignored
([GitHub docs](https://docs.github.com/en/actions/reference/workflows-and-actions/deployments-and-environments)),
which would stop the crawler and the edge deploys. Actions minutes would also start
counting. The week of December 14 used at least 350, before the new
half-hourly uptime check. It doesn't disable the key either.

## Part 5. Turn on what waits for you

1. **Weekend article.** It needs the secret `SUPABASE_DB_URL`. In
   [Supabase](https://supabase.com/dashboard/project/wtkhfqpmcegzcbngroui) press
   Connect, choose **Session pooler** (port 5432), put the database password in
   (percent-encode characters such as `@` and `#`), and save it under GitHub
   secrets. Don't press Reset database password. Then Actions > Weekend article >
   Run workflow.
2. **Backups.** The full steps are in `prd.json`, story WEB-OPS-031 (bucket, two
   key pairs, two GitHub environments, first copy). Ask an agent to file them as an
   issue for an assistant.
3. **Alerts.** Run the uptime workflow once with `also_path` set to
   `/uptime-negative-control`, check that GitHub notifies you, then run it with that
   box empty to close the issue.
4. **Weekly digest sponsor.** Confirm `ADMIN_ALERT_EMAIL` and `ANTHROPIC_API_KEY`
   are in the edge function secrets. Then Admin > ad rates > "Weekly digest sponsor
   (per issue)", enter a price and turn on "On sale on /advertise". Suggested: about
   $40 per 1,000 confirmed subscribers, $50 minimum.
5. **Sponsored Listing price.** It can't be quoted today because it has no rate. Set a
   daily price on the same page, or say to remove it.
6. **Ticket links.** Join SeatGeek's partner program and save the numeric id in
   Cloudflare Pages as `VITE_SEATGEEK_PARTNER_ID`. Review SeatGeek's API terms at the
   same time.
7. **Hotel links.** Ship an Android build with this release first; it adds the
   commission notice. Then save the tracking URLs from impact.com as
   `HOTEL_IMPACT_LINK_CHOICE`, `_HILTON`, `_HYATT`, `_IHG` and `_MARRIOTT` in the edge
   function secrets, and use Admin > Hotels > Regen affiliates.
8. **Venue owners.** Approve claims at `/admin/business-claims`. An approved owner can
   publish at that venue without review.

## Part 6. Decisions

- Keep the name Wells Fargo Arena, or change it to Casey's Center, which
  OpenStreetMap now uses?
- Is The Stuffed Olive still open? Judge's is listed at the same address.
- Which row to keep for the 6 pairs of duplicate restaurants (WEB-BE-088 notes)?
- Are `business_plans` and `event_hotels` meant to be publicly readable? The security
  audit stays red until this is settled.
- Should the privacy policy mention that signups record which campaign they came from?
