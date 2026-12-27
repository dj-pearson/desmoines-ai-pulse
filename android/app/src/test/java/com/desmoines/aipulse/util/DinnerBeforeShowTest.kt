package com.desmoines.aipulse.util

import com.desmoines.aipulse.data.model.Event
import com.desmoines.aipulse.data.model.Restaurant
import com.desmoines.aipulse.data.remote.RecordingSupabase
import com.desmoines.aipulse.data.remote.RestaurantsRemoteDataSource
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonElement
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertNotNull
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Test
import java.time.Instant

/** The fixtures and cases of src/lib/__tests__/dinnerBeforeShow.test.ts. */
class DinnerBeforeShowTest {

    private val now = Instant.parse("2026-09-24T20:30:00Z") // Thursday 3:30 PM CDT
    private val lat = 41.5875
    private val lng = -93.6235

    /** 7:30 PM CDT at the Civic Center; dinner at 6. */
    private val show = Event(id = "show", title = "Show", date = "2026-09-25T00:30:00Z", latitude = lat, longitude = lng)

    private fun daily(open: Int, close: Int): JsonElement = Json.parseToJsonElement(
        (0..6).joinToString(",", """{"periods":[""", "]}") {
            """{"open":{"day":$it,"hour":$open,"minute":0},"close":{"day":$it,"hour":$close,"minute":0}}"""
        },
    )

    private fun r(id: String, dLat: Double, hours: JsonElement? = daily(11, 22)) = Restaurant(
        id = id, name = id, status = "active", hoursJson = hours, latitude = lat + dLat, longitude = lng,
    )

    private fun ids(vararg rows: Restaurant, event: Event = show) =
        DinnerBeforeShow.pick(DinnerBeforeShow.slot(event, now)!!, rows.toList(), now).map { it.restaurant.id }

    @Test
    fun `up to three open restaurants within range, nearest first`() {
        assertEquals(
            listOf("a", "b", "c"),
            ids(r("c", 0.012), r("a", 0.001), r("far", 0.05), r("b", 0.005), r("a", 0.001), r("d", 0.015)),
        )
        assertEquals(Instant.parse("2026-09-24T23:00:00Z"), DinnerBeforeShow.slot(show, now)!!.dinnerAt)
    }

    @Test
    fun `places closed at dinner time, not serving or not open yet are skipped`() {
        assertEquals(
            listOf("ok"),
            ids(
                r("lunch", 0.001, daily(11, 14)),
                r("closing", 0.0012, daily(11, 19)),
                r("unknown", 0.0014, null),
                r("shut", 0.002).copy(status = "temporarily_closed"),
                r("google", 0.0022).copy(businessStatus = "CLOSED_PERMANENTLY"),
                r("later", 0.0024).copy(openingDate = "2026-10-15"),
                r("nowhere", 0.0).copy(latitude = null),
                r("ok", 0.003).copy(openingDate = "2024-01-01"),
            ),
        )
    }

    @Test
    fun `no slot for an event with no time, no place, no evening or no time left`() {
        fun slot(event: Event, at: Instant = now) = DinnerBeforeShow.slot(event, at)
        assertNotNull(slot(show))
        assertNull(slot(show.copy(timeTbd = true)))
        assertNull(slot(show.copy(latitude = null)))
        assertNull(slot(show.copy(date = "2026-09-25T18:00:00Z")), "1 PM")
        assertNotNull(slot(show.copy(date = "2026-09-25T21:00:00Z")), "4 PM tomorrow")
        assertNull(slot(show, Instant.parse("2026-09-24T23:00:00Z")), "dinner time is now")
        assertNull(slot(show, Instant.parse("2026-09-25T01:00:00Z")), "started")
        assertNull(slot(show.copy(eventStatus = "cancelled")))
        assertNull(slot(show.copy(eventStatus = "postponed")))
        assertNull(slot(show.copy(archivedAt = "2026-09-01T00:00:00Z")))
    }

    @Test
    fun `the section says when and how far`() {
        assertEquals(
            "Open at 6:00 PM CT, 90 minutes before the 7:30 PM start. Straight-line distance from the venue.",
            DinnerBeforeShow.explanation(DinnerBeforeShow.slot(show, now)!!),
        )
        assertEquals("under 0.1 mi", DinnerBeforeShow.distanceLabel(0.04))
        assertEquals("0.3 mi", DinnerBeforeShow.distanceLabel(0.31))
    }

    @Test
    fun `the read is a box around the venue with hours, and all four bounds are sent`() = runTest {
        val supabase = RecordingSupabase()
        RestaurantsRemoteDataSource(supabase.client).fetchDinnerCandidates(41.5, -93.5)
        val params = supabase.params()
        assertEquals(listOf("neq.true"), params["is_merged"])
        assertEquals(listOf("not.is.null"), params["hours_json"])
        val bounds = Regex("""(latitude|longitude)\.(gte|lte)\.(-?[0-9.]+)""")
            .findAll(params["and"]!!.single()!!)
            .associate { "${it.groupValues[1]} ${it.groupValues[2]}" to it.groupValues[3].toDouble() }
        assertEquals(4, bounds.size, "$bounds")
        assertEquals(41.4783, bounds["latitude gte"]!!, 0.0001)
        assertEquals(41.5217, bounds["latitude lte"]!!, 0.0001)
        assertEquals(-93.5291, bounds["longitude gte"]!!, 0.0001)
        assertEquals(-93.4709, bounds["longitude lte"]!!, 0.0001)
    }
}
