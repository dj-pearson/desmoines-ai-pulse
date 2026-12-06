package com.desmoines.aipulse.data.model

import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Test

/**
 * AND-AUDIT-047: the parts of RestaurantHours that are not a row. Every
 * hours_json row case (open, closing soon, closed with its next opening,
 * past-midnight and Saturday-into-Sunday wraps, unknown and malformed JSON, the
 * business_status and lifecycle overrides) lives in
 * tests/fixtures/restaurant-hours-cases.json and runs in
 * RestaurantHoursFixtureTest, against the same expectations the web evaluator
 * is held to. Add a row case there, not here.
 */
class RestaurantHoursTest {

    @Test
    fun `clock labels`() {
        assertEquals("midnight", RestaurantHours.formatClockLabel(0))
        assertEquals("noon", RestaurantHours.formatClockLabel(12 * 60))
        assertEquals("10:30 PM", RestaurantHours.formatClockLabel(22 * 60 + 30))
        assertEquals("midnight", RestaurantHours.formatClockLabel(24 * 60))
    }

    @Test
    fun `unknown has no line`() {
        assertNull(OpenStatus.Unknown.line)
    }

    @Test
    fun `lifecycle visitability ignores case and whitespace`() {
        assertEquals(false, RestaurantHours.isVisitableStatus(" Opening_Soon "))
        assertEquals(true, RestaurantHours.isVisitableStatus("open"))
        assertEquals(true, RestaurantHours.isVisitableStatus(null))
    }
}
