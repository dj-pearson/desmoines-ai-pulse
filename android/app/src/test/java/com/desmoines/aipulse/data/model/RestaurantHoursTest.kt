package com.desmoines.aipulse.data.model

import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonElement
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test
import java.time.LocalDateTime
import java.time.ZoneId

/**
 * AND-AUDIT-047: open status from restaurants.hours_json in Central time. The
 * cases are iOS RestaurantHoursTests one for one, so the two apps give the same
 * answer for the same row. Instants are built in America/Chicago, so the result
 * does not depend on the zone of the machine running the tests.
 */
class RestaurantHoursTest {

    /** Tue 2026-09-29, Sat 2026-10-03 and Sun 2026-10-04 are the days used. */
    private fun central(month: Int, day: Int, hour: Int, minute: Int = 0) =
        LocalDateTime.of(2026, month, day, hour, minute).atZone(ZoneId.of("America/Chicago")).toInstant()

    private fun period(openDay: Int, openHour: Int, closeDay: Int?, closeHour: Int): String {
        val closeDayField = closeDay?.let { "\"day\":$it," } ?: ""
        return """{"open":{"day":$openDay,"hour":$openHour},"close":{$closeDayField"hour":$closeHour}}"""
    }

    private fun hours(vararg periods: String): JsonElement =
        Json.parseToJsonElement("""{"version":1,"timeZone":"America/Chicago","periods":[${periods.joinToString(",")}]}""")

    /** Mon-Fri 11:00-22:00. */
    private val weekdayHours = hours(*(1..5).map { period(it, 11, it, 22) }.toTypedArray())

    private fun status(h: JsonElement?, at: java.time.Instant, business: String? = null, lifecycle: String? = null) =
        RestaurantHours.status(h, business, lifecycle, at)

    @Test
    fun `open mid-day says when it closes`() {
        val s = status(weekdayHours, central(9, 29, 12))
        assertEquals(OpenStatus.Open("10 PM"), s)
        assertEquals("Open until 10 PM", s.line)
    }

    @Test
    fun `the last hour is closing soon`() {
        val s = status(weekdayHours, central(9, 29, 21, 15))
        assertEquals(OpenStatus.ClosingSoon("10 PM"), s)
        assertEquals("Closes at 10 PM", s.line)
    }

    @Test
    fun `closed after hours names tomorrow's opening`() {
        val s = status(weekdayHours, central(9, 29, 22, 30))
        assertEquals(OpenStatus.Closed("tomorrow 11 AM"), s)
        assertEquals("Closed, opens tomorrow 11 AM", s.line)
    }

    @Test
    fun `past-midnight hours count on the next day`() {
        // Friday 17:00 to Saturday 02:00, asked at Saturday 01:00.
        val s = status(hours(period(5, 17, 6, 2)), central(10, 3, 1))
        assertTrue(s.isOpen)
        assertEquals("2 AM", s.closesAt)
    }

    @Test
    fun `Saturday night wraps into Sunday`() {
        // Saturday 20:00 to Sunday 02:00, asked at Sunday 01:00.
        val s = status(hours(period(6, 20, 0, 2)), central(10, 4, 1))
        assertTrue(s.isOpen)
        assertEquals("2 AM", s.closesAt)
    }

    @Test
    fun `a period with no close is unknown, not open around the clock`() {
        val h = Json.parseToJsonElement("""{"periods":[{"open":{"day":1,"hour":0}}]}""")
        assertEquals(OpenStatus.Unknown, status(h, central(9, 29, 12)))
    }

    @Test
    fun `no hours is unknown and has no line`() {
        assertEquals(OpenStatus.Unknown, status(null, central(9, 29, 12)))
        assertEquals(OpenStatus.Unknown, status(hours(), central(9, 29, 12)))
        assertNull(OpenStatus.Unknown.line)
    }

    @Test
    fun `permanently closed beats open hours`() {
        assertEquals(OpenStatus.Closed(null), status(weekdayHours, central(9, 29, 12), business = "CLOSED_PERMANENTLY"))
    }

    @Test
    fun `an unvisitable lifecycle is closed`() {
        assertEquals(OpenStatus.Closed(null), status(weekdayHours, central(9, 29, 12), lifecycle = "opening_soon"))
    }

    @Test
    fun `clock labels`() {
        assertEquals("midnight", RestaurantHours.formatClockLabel(0))
        assertEquals("noon", RestaurantHours.formatClockLabel(12 * 60))
        assertEquals("10:30 PM", RestaurantHours.formatClockLabel(22 * 60 + 30))
        assertEquals("midnight", RestaurantHours.formatClockLabel(24 * 60))
    }

    @Test
    fun `garbage and malformed hours_json are unknown, never thrown`() {
        assertEquals(OpenStatus.Unknown, status(Json.parseToJsonElement("\"garbage\""), central(9, 29, 12)))
        assertEquals(OpenStatus.Unknown, status(Json.parseToJsonElement("""{"periods":[{"open":"x"}]}"""), central(9, 29, 12)))
        // A quoted number is not an Int on iOS either.
        val quoted = Json.parseToJsonElement("""{"periods":[{"open":{"day":"2","hour":11},"close":{"day":2,"hour":22}}]}""")
        assertEquals(OpenStatus.Unknown, status(quoted, central(9, 29, 12)))
    }
}
