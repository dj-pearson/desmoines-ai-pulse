package com.desmoines.aipulse.util

import com.desmoines.aipulse.data.model.Event
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test

/** The directions cases of iOS EventOutboundLinkTests. */
class EventDirectionsTest {

    private fun event(venue: String?, location: String?, city: String?) =
        Event(id = "e1", title = "Show", date = "2026-10-13T00:00:00Z", venue = venue, location = location, city = city)

    private fun search(venue: String?, location: String?, city: String?) =
        EventDirections.searchText(event(venue, location, city))

    @Test
    fun `a venue goes with its address and city`() {
        assertEquals(
            "Lefty's Live & Loud, 2307 University Ave #1, Des Moines",
            search("Lefty's Live & Loud", "2307 University Ave #1", "Des Moines"),
        )
        assertEquals("Noce, Des Moines", search("Noce", null, "Des Moines"))
        assertEquals("Noce, Iowa", search("Noce", " ", null))
    }

    @Test
    fun `the place is said once`() {
        assertEquals(
            "Principal Park, Des Moines, IA",
            search("Principal Park", "Principal Park, Des Moines, IA", "Des Moines"),
        )
    }

    @Test
    fun `no directions to nowhere in particular`() {
        assertNull(search("Des Moines", "Des Moines", "Des Moines"))
        assertNull(search(null, "Des Moines, IA", null))
        assertNull(search("TBA", null, "Ankeny"))
        assertNull(search(null, null, null))
        assertFalse(EventDirections.isOffered(event("TBA", null, "Ankeny")))
    }

    @Test
    fun `a pin is enough on its own`() {
        assertTrue(EventDirections.isOffered(event(null, null, null).copy(latitude = 41.58, longitude = -93.62)))
        assertTrue(EventDirections.isOffered(event("Noce", null, null)))
    }
}
