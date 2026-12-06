package com.desmoines.aipulse.data.model

import kotlinx.serialization.json.Json
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Test
import java.time.Instant

/**
 * AND-AUDIT-047 on the model: a restaurants row decodes hours_json and
 * business_status, and isOpenAt reads them on the Central clock (AND-AUDIT-036)
 * whatever zone the phone is in.
 *
 * The row is the Fixture Corner Bistro restaurant from tests/business-hub.spec.ts
 * (Monday 11 AM - 9 PM), with the shape supabase/functions/_shared/placeHours.ts
 * writes, including keys the app does not read (source, fetchedAt).
 */
class RestaurantOpenNowTest {

    private val json = Json { ignoreUnknownKeys = true }

    private fun row(status: String = "open", businessStatus: String = "OPERATIONAL") = json.decodeFromString<Restaurant>(
        """
        {"id":"r1","name":"Fixture Corner Bistro","slug":"fixture-corner-bistro",
         "status":"$status","business_status":"$businessStatus",
         "hours_json":{"version":1,"timeZone":"America/Chicago","source":"google-places",
           "fetchedAt":"2026-11-01T09:41:00Z",
           "periods":[{"open":{"day":1,"hour":11,"minute":0},"close":{"day":1,"hour":21,"minute":0}}],
           "weekdayDescriptions":["Monday: 11:00 AM - 9:00 PM"]},
         "business_hours":{"monday":"00:00 - 23:59"}}
        """.trimIndent(),
    )

    @Test
    fun `hours_json decides, not the old business_hours key`() {
        // 2026-11-09 is a Monday. 02:00 UTC Tuesday is 8pm Monday in CST: open.
        assertEquals(true, row().isOpenAt(Instant.parse("2026-11-10T02:00:00Z")))
        // 04:00 UTC Tuesday is 10pm Monday Central: shut at 9pm. A business_hours
        // reader would have said open all day.
        assertEquals(false, row().isOpenAt(Instant.parse("2026-11-10T04:00:00Z")))
    }

    @Test
    fun `the Central weekday decides, not the UTC one`() {
        // 2026-11-09T16:30Z is 10:30am Monday Central: not open yet, opens at 11.
        val r = row()
        assertEquals(OpenStatus.Closed("11 AM"), r.openStatus(Instant.parse("2026-11-09T16:30:00Z")))
        // 2026-11-09T03:00Z is 9pm Sunday Central; the UTC Monday must not count.
        assertEquals(false, r.isOpenAt(Instant.parse("2026-11-09T03:00:00Z")))
    }

    @Test
    fun `a closed business_status or lifecycle overrides the hours`() {
        val monday8pm = Instant.parse("2026-11-10T02:00:00Z")
        assertEquals(false, row(businessStatus = "CLOSED_TEMPORARILY").isOpenAt(monday8pm))
        assertEquals(false, row(status = "permanently_closed").isOpenAt(monday8pm))
    }

    @Test
    fun `a row with no hours is unknown`() {
        val r = Restaurant(id = "r2", name = "No Hours")
        assertNull(r.isOpenAt(Instant.parse("2026-11-10T02:00:00Z")))
        assertEquals("Hours unknown", r.openStatusText)
    }

    @Test
    fun `a garbage hours_json still decodes the row`() {
        val r = json.decodeFromString<Restaurant>("""{"id":"r3","name":"Place","hours_json":"garbage"}""")
        assertEquals("Place", r.name)
        assertNull(r.isOpenAt(Instant.parse("2026-11-10T02:00:00Z")))
    }
}
