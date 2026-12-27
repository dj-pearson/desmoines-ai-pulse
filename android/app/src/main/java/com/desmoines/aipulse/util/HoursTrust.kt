package com.desmoines.aipulse.util

import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.contentOrNull
import java.time.DayOfWeek
import java.time.Instant
import java.time.LocalDate
import java.time.Month
import java.time.format.DateTimeFormatter
import java.time.temporal.ChronoUnit
import java.time.temporal.TemporalAdjusters
import java.util.Locale

/**
 * How far stored restaurant hours can be believed: where they came from, how
 * old they are, and whether today is a day regular hours are often wrong.
 * Pure, with the instant passed in, and on the Des Moines calendar throughout.
 */
object HoursTrust {

    /** Google hours checked longer ago than this are called old. */
    const val FRESH_DAYS = 30L

    private val DAY = DateTimeFormatter.ofPattern("MMM d, yyyy", Locale.US)

    /**
     * The provenance line under a restaurant's hours, or null when there are no
     * periods to vouch for or no date that reads.
     *
     * An owner's save carries `setAt`; a Google refresh stamps the
     * hours_checked_at column, and older rows only have `fetchedAt` inside the
     * hours themselves.
     */
    fun trustLine(hours: JsonElement?, hoursCheckedAt: String?, now: Instant): String? {
        val obj = hours as? JsonObject ?: return null
        if ((obj["periods"] as? JsonArray).isNullOrEmpty()) return null

        if (obj.text("source") == "owner") {
            val set = obj.text("setAt")?.let(EventSlug::centralDate) ?: return "Hours from the owner"
            return "Hours from the owner, updated ${set.format(DAY)}"
        }

        val raw = hoursCheckedAt?.takeIf { it.isNotBlank() } ?: obj.text("fetchedAt")
        val checked = raw?.let(EventSlug::centralDate) ?: return null
        val age = ChronoUnit.DAYS.between(checked, centralDate(now))
        return if (age <= FRESH_DAYS) {
            "Hours from Google, checked ${checked.format(DAY)}"
        } else {
            "Hours last checked ${checked.format(DAY)}, call ahead"
        }
    }

    /**
     * The seven weekday lines as stored ("Monday: 11:00 AM - 10:00 PM"), each
     * with whether it is today in Des Moines. Empty when none are stored.
     */
    fun week(hours: JsonElement?, now: Instant): List<Day> {
        val lines = ((hours as? JsonObject)?.get("weekdayDescriptions") as? JsonArray).orEmpty()
        val today = centralDate(now).dayOfWeek.getDisplayName(java.time.format.TextStyle.FULL, Locale.US)
        return lines.mapNotNull { (it as? JsonPrimitive)?.contentOrNull?.trim()?.takeIf(String::isNotEmpty) }
            .map { Day(it, isToday = it.startsWith(today, ignoreCase = true)) }
    }

    data class Day(val text: String, val isToday: Boolean)

    /** The holiday it is in Des Moines, among those that commonly change restaurant hours, or null. */
    fun holiday(now: Instant): String? {
        val day = centralDate(now)
        return when {
            day.month == Month.JANUARY && day.dayOfMonth == 1 -> "New Year's Day"
            day == easter(day.year) -> "Easter Sunday"
            day.month == Month.JULY && day.dayOfMonth == 4 -> "Fourth of July"
            day == thanksgiving(day.year) -> "Thanksgiving"
            day.month == Month.DECEMBER && day.dayOfMonth == 24 -> "Christmas Eve"
            day.month == Month.DECEMBER && day.dayOfMonth == 25 -> "Christmas Day"
            else -> null
        }
    }

    /** Whether text generated at [generatedAt] is too old to show. Undated text is kept. */
    fun isOlderThanDays(generatedAt: String?, days: Long, now: Instant): Boolean {
        val day = generatedAt?.let(EventSlug::centralDate) ?: return false
        return ChronoUnit.DAYS.between(day, centralDate(now)) > days
    }

    private fun centralDate(now: Instant): LocalDate = now.atZone(EventSlug.CENTRAL).toLocalDate()

    private fun thanksgiving(year: Int): LocalDate =
        LocalDate.of(year, Month.NOVEMBER, 1).with(TemporalAdjusters.dayOfWeekInMonth(4, DayOfWeek.THURSDAY))

    /** Gregorian Easter, the anonymous (Meeus/Jones/Butcher) algorithm. */
    private fun easter(year: Int): LocalDate {
        val a = year % 19
        val b = year / 100
        val c = year % 100
        val h = (19 * a + b - b / 4 - (b - (b + 8) / 25 + 1) / 3 + 15) % 30
        val l = (32 + 2 * (b % 4) + 2 * (c / 4) - h - c % 4) % 7
        val m = (a + 11 * h + 22 * l) / 451
        val n = h + l - 7 * m + 114
        return LocalDate.of(year, n / 31, n % 31 + 1)
    }

    private fun JsonObject.text(key: String): String? = (get(key) as? JsonPrimitive)?.contentOrNull
}
