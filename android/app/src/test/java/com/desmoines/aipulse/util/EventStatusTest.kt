package com.desmoines.aipulse.util

import com.desmoines.aipulse.data.model.Event
import com.desmoines.aipulse.data.model.sharedFunctionFile
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test

class EventStatusTest {

    private val json = Json { ignoreUnknownKeys = true }

    private fun event(title: String = "Jazz Night", status: String? = null, date: String = "2026-10-17T00:00:00Z") =
        Event(id = "e", title = title, date = date, eventStatus = status, venue = "Noce")

    @Test
    fun `titles answer the shared cases`() {
        val cases = json.parseToJsonElement(sharedFunctionFile("eventStatusCases.json").readText())
            .jsonObject["titles"]!!.jsonArray.map { it.jsonObject }
        assertTrue(cases.size > 10)
        cases.forEach { case ->
            val title = case["title"]!!.jsonPrimitive.content
            val split = EventStatus.splitTitle(title)
            assertEquals(case["status"]!!.jsonPrimitive.contentOrNull, split.status?.name?.lowercase(), title)
            assertEquals(case["plain"]!!.jsonPrimitive.content, split.title, title)
        }
    }

    @Test
    fun `the row's own status wins over its title, and nothing said is scheduled`() {
        assertEquals(EventStatus.SCHEDULED, event("CANCELLED: Jazz Night", "scheduled").status)
        assertEquals(EventStatus.POSTPONED, event(status = "postponed").status)
        assertEquals(EventStatus.CANCELLED, event("Jazz Night (Cancelled)", "something new").status)
        assertEquals(EventStatus.SCHEDULED, event().status)
    }

    @Test
    fun `a called-off event offers no calendar or new reminder, and a set one can be removed`() {
        val off = event(status = "cancelled")
        assertNull(EventCalendarEntry.forSavedRow(off, isPast = false))
        assertFalse(EventPastState.offersAddToCalendar(off, isPast = false))
        assertFalse(EventReminderTiming.offersReminder(off, isPast = false, isSet = false, nowMillis = 0))
        assertTrue(EventReminderTiming.offersReminder(off, isPast = false, isSet = true, nowMillis = 0))
        assertTrue(EventReminderTiming.offersReminder(event(), isPast = false, isSet = false, nowMillis = 0))
    }

    @Test
    fun `sharing says it once`() {
        assertTrue(EventShareText.text(event("Jazz Night - CANCELLED")).startsWith("Cancelled: Jazz Night - "))
        assertTrue(EventShareText.text(event()).startsWith("Jazz Night - "))
        assertTrue("Postponed" in event(status = "postponed").featuredCardAccessibilityLabel)
    }

    @Test
    fun `moved from names the last day it was on, unless it is back there`() {
        fun moved(days: String) = json.decodeFromString<Event>(
            """{"id":"e","title":"E","date":"2026-01-10T23:00:00Z","previous_days":$days}""",
        )
        assertEquals("Moved from Fri, Jan 9", EventTimeText.movedFromText(moved("""["2026-01-02","2026-01-09"]""")))
        assertNull(EventTimeText.movedFromText(moved("""["2026-01-09","2026-01-10"]""")))
        assertNull(EventTimeText.movedFromText(moved("null")))
        assertNull(EventTimeText.movedFromText(moved("""{"odd":1}""")))
        assertNull(EventTimeText.movedFromText(event()))
    }
}
