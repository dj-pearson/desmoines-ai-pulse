package com.desmoines.aipulse.util

import com.desmoines.aipulse.data.model.Event
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertNotNull
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Test
import java.time.Instant

class EventReviewsTest {

    private val now = Instant.parse("2026-09-27T15:00:00Z") // 10am CDT

    private fun closed(date: String, status: String? = null, archivedAt: String? = null, endDate: String? = null) =
        EventReviews.closedCopy(
            Event(id = "e", title = "Show", date = date, eventStatus = status, archivedAt = archivedAt, endDate = endDate),
            now,
        )

    @Test
    fun `reviews wait for the start`() {
        assertEquals("No reviews yet. They open once the event has started.", closed("2026-09-28T00:00:00Z"))
        assertNotNull(closed("2026-09-27T15:00:01Z"))
        assertNull(closed("2026-09-27T15:00:00Z"), "at the start")
        assertNull(closed("2026-09-27T14:00:00Z"), "on right now")
        assertNull(closed("2026-09-20T14:00:00Z"), "over")
        assertNull(closed("2026-09-26T14:00:00Z", endDate = "2026-09-28T22:00:00Z"), "day two of three")
    }

    @Test
    fun `an archived event is open whatever its date says`() {
        assertNull(closed("2026-10-20T00:00:00Z", archivedAt = "2026-09-01T00:00:00Z"))
    }

    @Test
    fun `a called-off event never opens`() {
        for (status in listOf("cancelled", "postponed")) {
            assertEquals("No reviews. This event was called off.", closed("2026-09-20T14:00:00Z", status = status))
        }
    }

    @Test
    fun `an untimed event opens on its own Des Moines day`() {
        assertNull(closed("2026-09-28T00:31:58Z"), "19:31:58 CDT today, the no-time marker")
        assertNotNull(closed("2026-09-29T00:31:58Z"), "tomorrow")
    }

    @Test
    fun `an event with no readable date stays closed`() {
        assertNotNull(closed(""))
    }
}
