package com.desmoines.aipulse.util

import com.desmoines.aipulse.data.model.Event
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test
import java.time.Instant

/** The cases of eventRunLabel in src/lib/__tests__/eventTiming.test.ts. */
class EventRunTextTest {

    private val thursday9am = Instant.parse("2026-09-24T14:00:00Z")

    private fun event(date: String, end: String?, status: String? = null) =
        Event(id = "e", title = "Event", date = date, endDate = end, eventStatus = status)

    /** Tue Sep 22 10:00 CDT to Sun Sep 27 22:00 CDT, which is Monday in UTC. */
    private val festival = event("2026-09-22T15:00:00+00:00", "2026-09-28T03:00:00+00:00")

    @Test
    fun `a run under way names its last Des Moines day, not a start that has gone by`() {
        assertTrue(EventRunText.isRunningFromEarlierDay(festival, thursday9am))
        assertEquals("Through Sun, Sep 27", EventRunText.cardLabel(festival, thursday9am))
        assertEquals("Runs through Sun, Sep 27", EventRunText.detailLabel(festival, thursday9am))
    }

    @Test
    fun `a run not started yet is a date range on detail and plain on a card`() {
        val monday = Instant.parse("2026-09-21T14:00:00Z")
        assertEquals("Sep 22 - Sep 27", EventRunText.detailLabel(festival, monday))
        assertNull(EventRunText.cardLabel(festival, monday))
    }

    @Test
    fun `a timed single day is a time range`() {
        val evening = event("2026-09-25T00:00:00+00:00", "2026-09-25T03:00:00+00:00")
        val lunch = event("2026-09-24T16:00:00+00:00", "2026-09-24T19:00:00+00:00")
        assertEquals("7:00 - 10:00 PM CT", EventRunText.detailLabel(evening, thursday9am))
        assertEquals("11:00 AM - 2:00 PM CT", EventRunText.detailLabel(lunch, thursday9am))
        assertNull(EventRunText.cardLabel(evening, thursday9am))
    }

    @Test
    fun `nothing without an end, with an end before the start, or once over`() {
        assertNull(EventRunText.detailLabel(event("2026-09-25T00:00:00+00:00", null), thursday9am))
        assertNull(EventRunText.detailLabel(event("2026-09-25T00:00:00+00:00", "2026-09-20T00:00:00+00:00"), thursday9am))
        val after = Instant.parse("2026-09-29T00:00:00Z")
        assertNull(EventRunText.detailLabel(festival, after))
        assertNull(EventRunText.cardLabel(festival, after))
    }

    @Test
    fun `a called-off run is not shown as under way`() {
        val off = event("2026-09-22T15:00:00+00:00", "2026-09-28T03:00:00+00:00", status = "cancelled")
        assertFalse(EventRunText.isRunningFromEarlierDay(off, thursday9am))
        assertNull(EventRunText.cardLabel(off, thursday9am))
    }
}
