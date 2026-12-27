package com.desmoines.aipulse.data.remote

import com.desmoines.aipulse.data.model.Event
import com.desmoines.aipulse.util.EventSlug
import io.github.jan.supabase.postgrest.query.filter.PostgrestFilterBuilder
import java.time.Duration
import java.time.Instant
import java.time.LocalTime
import java.time.temporal.ChronoUnit

/**
 * What every events list leaves out, in one place: merged duplicates, rows an
 * admin hid, archived rows and events that are over. The web's
 * applyEventVisibility (src/lib/eventQuery.ts), notOverFilter
 * (src/components/events/eventsHubQuery.ts) and ongoingStartFilter
 * (src/hooks/useEventLanding.ts), so the app and the site list the same rows.
 *
 * androidEventVisibilityParity.test.ts fails if a list read in
 * EventsRemoteDataSource doesn't go through [upcoming].
 */
object EventFilters {

    /** The web's RECENT_START_GRACE_MS: an event stays listed two hours after it starts. */
    val RECENT_START_GRACE: Duration = Duration.ofHours(2)

    /** Not merged into another row, not hidden by an admin, not archived. */
    fun PostgrestFilterBuilder.visible() {
        neq("is_merged", true)
        neq("is_hidden", true)
        exact("archived_at", null)
    }

    /**
     * Started in the last two hours or later; or a run whose end_date is still
     * ahead; or today's untimed marker, matched exactly, so a row with no
     * published time stays all day.
     */
    fun PostgrestFilterBuilder.notOver(now: Instant) {
        or {
            gte("date", iso(now.minus(RECENT_START_GRACE)))
            gte("end_date", iso(now))
            eq("date", iso(untimedMarkerToday(now)))
        }
    }

    /**
     * Starts at or after [from], or started earlier and still running then. The
     * value is double-quoted because it holds ":" and ".", which PostgREST
     * otherwise reads as syntax inside or().
     */
    fun PostgrestFilterBuilder.ongoingStart(from: String) {
        val at = "\"$from\""
        or {
            gte("date", at)
            and {
                lt("date", at)
                gte("end_date", at)
            }
        }
    }

    /**
     * The filter every list starts from. [groups] adds more or-groups (window,
     * kids, free); they are nested with not-over inside one and(), so they are
     * AND-ed and the request carries a single filter tree.
     */
    fun PostgrestFilterBuilder.upcoming(now: Instant, groups: PostgrestFilterBuilder.() -> Unit = {}) {
        visible()
        and {
            notOver(now)
            groups()
        }
    }

    /** [notOver] for rows already in hand: the RPCs filter the rest on the server. */
    fun isNotOver(event: Event, now: Instant): Boolean {
        val start = event.parsedDate?.toInstant()
        val end = event.parsedEndDate?.toInstant()
        if (start != null && !start.isBefore(now.minus(RECENT_START_GRACE))) return true
        if (end != null && !end.isBefore(now)) return true
        return start == untimedMarkerToday(now)
    }

    private val NO_TIME: LocalTime = LocalTime.parse(Event.NO_TIME_MARKER)

    private fun untimedMarkerToday(now: Instant): Instant =
        now.atZone(EventSlug.CENTRAL).toLocalDate().atTime(NO_TIME).atZone(EventSlug.CENTRAL).toInstant()

    /** UTC with a Z, whole seconds: an offset's "+" and a fraction both need care in a URL. */
    private fun iso(instant: Instant): String = instant.truncatedTo(ChronoUnit.SECONDS).toString()
}
