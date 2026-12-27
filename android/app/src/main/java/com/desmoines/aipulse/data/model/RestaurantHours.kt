package com.desmoines.aipulse.data.model

import com.desmoines.aipulse.util.EventSlug
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.intOrNull
import java.time.DayOfWeek
import java.time.Instant
import java.util.Locale

/**
 * Whether a restaurant is open, in Des Moines time. Mirrors RestaurantOpenResult
 * in src/lib/restaurantHours.ts and iOS OpenStatus (RestaurantHours.swift).
 */
sealed class OpenStatus {
    data class Open(override val closesAt: String?) : OpenStatus()
    data class ClosingSoon(override val closesAt: String?) : OpenStatus()
    data class Closed(val nextOpensAt: String?) : OpenStatus() {
        /** The next opening is later on this same day: a label for any other day starts with its name. */
        val opensLaterToday: Boolean
            get() = nextOpensAt != null && (nextOpensAt == "noon" || nextOpensAt.first().isDigit())
    }
    data object Unknown : OpenStatus()

    val isOpen: Boolean
        get() = this is Open || this is ClosingSoon

    /** The Central closing time when open, else null. */
    open val closesAt: String?
        get() = null

    /** One short line for a card or detail row, or null when there is nothing honest to say. */
    val line: String?
        get() = when (this) {
            is Open -> closesAt?.let { "Open until $it" } ?: "Open 24 hours"
            is ClosingSoon -> closesAt?.let { "Closes at $it" } ?: "Closing soon"
            is Closed -> nextOpensAt?.let { "Closed, opens $it" } ?: "Closed"
            Unknown -> null
        }
}

/**
 * Port of the structured-hours half of src/lib/restaurantHours.ts, line for line
 * with iOS RestaurantHours (AND-AUDIT-047). Hours come from restaurants.hours_json,
 * which supabase/functions/_shared/placeHours.ts writes from Google Places:
 * `{ version, timeZone, periods: [{ open: {day, hour, minute}, close: {...} }], weekdayDescriptions }`,
 * day 0 = Sunday.
 *
 * Android used to decode `business_hours`, a column only business_profiles has, so
 * every row was unknown and Open now filtered out the whole list.
 *
 * The clock is Central whatever zone the phone is in, and it fails closed: no usable
 * periods is [OpenStatus.Unknown], which renders as no badge. Anything unreadable in
 * the JSON is skipped rather than thrown, so one bad row cannot fail a page decode.
 */
object RestaurantHours {
    const val MINUTES_PER_DAY = 24 * 60
    const val MINUTES_PER_WEEK = 7 * MINUTES_PER_DAY
    const val CLOSING_SOON_MINUTES = 60

    /** An open interval in minutes since Sunday 00:00, end exclusive, possibly past the week end. */
    data class Interval(val start: Int, val end: Int)

    private val DAY_SHORT = listOf("Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat")

    /** Lifecycle `status` values that mean you cannot eat there today (isVisitableStatus on the web). */
    val NOT_VISITABLE_STATUSES = setOf(
        "closed", "opening_soon", "announced", "permanently_closed",
        "temporarily_closed", "closed_permanently", "closed_temporarily", "coming_soon",
    )

    fun isVisitableStatus(status: String?): Boolean =
        status == null || status.trim().lowercase(Locale.US) !in NOT_VISITABLE_STATUSES

    /** The Central week minute (0 = Sunday 00:00) of [instant]. */
    fun weekMinute(instant: Instant): Int {
        val local = instant.atZone(EventSlug.CENTRAL)
        val day = if (local.dayOfWeek == DayOfWeek.SUNDAY) 0 else local.dayOfWeek.value
        return day * MINUTES_PER_DAY + local.hour * 60 + local.minute
    }

    /** The open status for a row. */
    fun status(hours: JsonElement?, businessStatus: String?, lifecycle: String?, at: Instant): OpenStatus {
        val business = businessStatus?.uppercase(Locale.US) ?: ""
        if (business == "CLOSED_PERMANENTLY" || business == "CLOSED_TEMPORARILY") return OpenStatus.Closed(null)
        if (!isVisitableStatus(lifecycle)) return OpenStatus.Closed(null)
        val intervals = intervalsFromJson(hours)
        if (intervals.isEmpty()) return OpenStatus.Unknown
        return evaluateIntervals(intervals, weekMinute(at))
    }

    /** A JSON integer, or null for a string, a fraction or anything else (iOS decodes Int strictly). */
    private fun intField(obj: JsonObject, key: String): Int? {
        val p = obj[key] as? JsonPrimitive ?: return null
        if (p.isString) return null
        return p.intOrNull
    }

    /**
     * Weekly intervals from hours_json periods, or an empty list when none is usable.
     * A period with no close is dropped, not read as open around the clock.
     */
    fun intervalsFromJson(hours: JsonElement?): List<Interval> {
        val periods = ((hours as? JsonObject)?.get("periods") as? JsonArray) ?: return emptyList()
        val out = mutableListOf<Interval>()
        for (element in periods) {
            val period = element as? JsonObject ?: continue
            val open = period["open"] as? JsonObject ?: continue
            val close = period["close"] as? JsonObject ?: continue
            val openDay = intField(open, "day")?.takeIf { it in 0..6 } ?: continue
            val openHour = intField(open, "hour")?.takeIf { it in 0..23 } ?: continue
            val closeHour = intField(close, "hour")?.takeIf { it in 0..24 } ?: continue
            val openMinute = intField(open, "minute") ?: 0
            val closeMinute = intField(close, "minute") ?: 0
            if (openMinute !in 0..59 || closeMinute !in 0..59) continue
            val closeDay = intField(close, "day") ?: openDay
            if (closeDay !in 0..6) continue
            val start = openDay * MINUTES_PER_DAY + openHour * 60 + openMinute
            var end = closeDay * MINUTES_PER_DAY + closeHour * 60 + closeMinute
            if (end <= start) end += MINUTES_PER_WEEK
            out.add(Interval(start, end))
        }
        return out
    }

    /** Sort and merge touching or overlapping intervals, wrapping Saturday night into Sunday. */
    fun mergeIntervals(intervals: List<Interval>): List<Interval> {
        if (intervals.isEmpty()) return emptyList()
        val sorted = intervals
            .map { Interval(it.start, minOf(it.end, it.start + MINUTES_PER_WEEK)) }
            .sortedBy { it.start }
        val merged = mutableListOf<Interval>()
        for (i in sorted) {
            val last = merged.lastOrNull()
            if (last != null && i.start <= last.end) {
                merged[merged.size - 1] = last.copy(end = maxOf(last.end, i.end))
            } else {
                merged.add(i)
            }
        }
        // An interval running past the week end may reach the first one.
        if (merged.size > 1) {
            val first = merged.first()
            val last = merged.last()
            if (last.end >= first.start + MINUTES_PER_WEEK) {
                merged[merged.size - 1] = last.copy(end = maxOf(last.end, first.end + MINUTES_PER_WEEK))
                merged.removeAt(0)
            }
        }
        return merged
    }

    /** Evaluate weekly intervals at week minute [t]. */
    fun evaluateIntervals(intervals: List<Interval>, t: Int): OpenStatus {
        val merged = mergeIntervals(intervals)
        if (merged.isEmpty()) return OpenStatus.Unknown

        for (i in merged) {
            for (shift in intArrayOf(0, MINUTES_PER_WEEK)) {
                val at = t + shift
                if (at < i.start || at >= i.end) continue
                if (i.end - i.start >= MINUTES_PER_WEEK) return OpenStatus.Open(null)
                val label = formatClockLabel(i.end)
                return if (i.end - at <= CLOSING_SOON_MINUTES) OpenStatus.ClosingSoon(label) else OpenStatus.Open(label)
            }
        }

        var wait = Int.MAX_VALUE
        var opensAt = 0
        for (i in merged) {
            val start = i.start % MINUTES_PER_WEEK
            val delta = (start - t + MINUTES_PER_WEEK) % MINUTES_PER_WEEK
            if (delta in 1 until wait) {
                wait = delta
                opensAt = start
            }
        }
        if (wait == Int.MAX_VALUE) return OpenStatus.Closed(null)

        val dayDelta = (t + wait) / MINUTES_PER_DAY - t / MINUTES_PER_DAY
        val clock = formatClockLabel(opensAt)
        val label = when (dayDelta) {
            0 -> clock
            1 -> "tomorrow $clock"
            else -> "${DAY_SHORT[opensAt / MINUTES_PER_DAY]} $clock"
        }
        return OpenStatus.Closed(label)
    }

    /** "10 PM", "10:30 PM", "midnight", "noon". */
    fun formatClockLabel(minutesOfDay: Int): String {
        val m = ((minutesOfDay % MINUTES_PER_DAY) + MINUTES_PER_DAY) % MINUTES_PER_DAY
        if (m == 0) return "midnight"
        if (m == 12 * 60) return "noon"
        val h24 = m / 60
        val mm = m % 60
        val suffix = if (h24 < 12) "AM" else "PM"
        val h12 = if (h24 % 12 == 0) 12 else h24 % 12
        return if (mm == 0) "$h12 $suffix" else "$h12:${String.format(Locale.US, "%02d", mm)} $suffix"
    }
}
