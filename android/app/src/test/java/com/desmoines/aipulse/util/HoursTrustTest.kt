package com.desmoines.aipulse.util

import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonElement
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test
import java.time.Instant

class HoursTrustTest {

    private val periods = """"periods":[{"open":{"day":1,"hour":11,"minute":0},"close":{"day":1,"hour":22,"minute":0}}]"""
    private fun json(text: String): JsonElement = Json.parseToJsonElement(text)
    private fun google(extra: String = "") = json("""{"source":"google-places",$periods$extra}""")

    private val now = Instant.parse("2026-12-20T18:00:00Z")

    @Test
    fun `google hours are dated and turn old after 30 days`() {
        assertEquals(
            "Hours from Google, checked Dec 20, 2026",
            HoursTrust.trustLine(google(), "2026-12-20T12:00:00Z", now),
        )
        assertEquals(
            "Hours from Google, checked Nov 20, 2026",
            HoursTrust.trustLine(google(), "2026-11-20T18:00:00Z", now),
        )
        assertEquals(
            "Hours last checked Nov 19, 2026, call ahead",
            HoursTrust.trustLine(google(), "2026-11-19T18:00:00Z", now),
        )
    }

    @Test
    fun `the date inside the hours stands in for a missing column`() {
        assertEquals(
            "Hours last checked Nov 2, 2026, call ahead",
            HoursTrust.trustLine(google(""","fetchedAt":"2026-11-02T18:00:00Z""""), null, now),
        )
    }

    @Test
    fun `owner hours name the owner, dated or not`() {
        val dated = json("""{"source":"owner","setAt":"2026-12-01T18:00:00Z",$periods}""")
        assertEquals("Hours from the owner, updated Dec 1, 2026", HoursTrust.trustLine(dated, null, now))
        val undated = json("""{"source":"owner",$periods}""")
        assertEquals("Hours from the owner", HoursTrust.trustLine(undated, "2026-01-01T00:00:00Z", now))
    }

    @Test
    fun `no periods or no readable date says nothing`() {
        assertNull(HoursTrust.trustLine(null, "2026-12-20T12:00:00Z", now))
        assertNull(HoursTrust.trustLine(json("""{"periods":[]}"""), "2026-12-20T12:00:00Z", now))
        assertNull(HoursTrust.trustLine(google(), null, now))
        assertNull(HoursTrust.trustLine(google(), "last Tuesday", now))
    }

    @Test
    fun `holidays fall on their Des Moines dates`() {
        fun noon(day: String) = HoursTrust.holiday(Instant.parse("${day}T18:00:00Z"))
        assertEquals("New Year's Day", noon("2027-01-01"))
        assertEquals("Easter Sunday", noon("2027-03-28"))
        assertEquals("Easter Sunday", noon("2026-04-05"))
        assertEquals("Fourth of July", noon("2027-07-04"))
        assertEquals("Thanksgiving", noon("2026-11-26"))
        assertEquals("Thanksgiving", noon("2027-11-25"))
        assertEquals("Christmas Eve", noon("2026-12-24"))
        assertEquals("Christmas Day", noon("2026-12-25"))
        assertNull(noon("2026-12-26"))
        assertNull(noon("2027-03-29"))
    }

    @Test
    fun `eleven thirty on New Year's Eve is not New Year's Day`() {
        assertNull(HoursTrust.holiday(Instant.parse("2027-01-01T05:30:00Z")))
        assertEquals("New Year's Day", HoursTrust.holiday(Instant.parse("2027-01-01T06:30:00Z")))
    }

    @Test
    fun `the week marks today in Des Moines`() {
        val hours = json("""{"weekdayDescriptions":["Sunday: Closed","Monday: 11:00 AM - 10:00 PM"]}""")
        // Sunday 11 PM in Des Moines, already Monday in UTC.
        val week = HoursTrust.week(hours, Instant.parse("2026-12-21T05:00:00Z"))
        assertEquals(listOf(true, false), week.map { it.isToday })
        assertTrue(HoursTrust.week(null, now).isEmpty())
    }

    @Test
    fun `text is old after its last allowed day and undated text is kept`() {
        assertFalse(HoursTrust.isOlderThanDays("2025-12-20T18:00:00Z", 365, now))
        assertTrue(HoursTrust.isOlderThanDays("2025-12-19T18:00:00Z", 365, now))
        assertFalse(HoursTrust.isOlderThanDays(null, 365, now))
    }
}
