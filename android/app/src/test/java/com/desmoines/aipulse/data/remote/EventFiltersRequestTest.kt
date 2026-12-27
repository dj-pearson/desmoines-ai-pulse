package com.desmoines.aipulse.data.remote

import com.desmoines.aipulse.data.model.Event
import com.desmoines.aipulse.util.DateNightFilter
import com.desmoines.aipulse.util.KidsEventsFilter
import kotlinx.coroutines.test.runTest
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test
import java.time.Instant

/** The request each events list sends, read off the wire. */
class EventFiltersRequestTest {

    // 3:00 PM Central on Friday, July 10, 2026.
    private val now = Instant.parse("2026-07-10T20:00:00Z")
    private val notOver =
        "or(date.gte.2026-07-10T18:00:00Z,date.eq.2026-07-11T00:31:58Z,end_date.gte.2026-07-10T20:00:00Z)"

    private val supabase = RecordingSupabase()
    private val source = EventsRemoteDataSource(supabase.client).apply { now = { this@EventFiltersRequestTest.now } }

    private fun assertVisible(params: Map<String, List<String?>>) {
        assertEquals(listOf("neq.true"), params["is_merged"])
        assertEquals(listOf("neq.true"), params["is_hidden"])
        assertEquals(listOf("is.null"), params["archived_at"])
        assertEquals(listOf("date.asc,id.asc"), params["order"]?.map { it?.replace(".nullslast", "") })
        assertNull(params["or"], "an or= param beside and= would be a second filter tree")
        assertEquals(1, params["and"]?.size)
    }

    @Test
    fun `a plain list asks for visible events that are not over`() = runTest {
        source.fetchEvents(EventsQuery())
        val params = supabase.params()
        assertVisible(params)
        assertEquals("($notOver)", params["and"]?.single())
        assertNull(params["date"], "the bare date floor is what hid a festival on day two")
    }

    @Test
    fun `a window with kids nests all three groups and keeps the end bound`() = runTest {
        source.fetchEvents(
            EventsQuery(
                dateStart = "2026-07-10T00:00:00-05:00",
                dateEnd = "2026-07-11T00:00:00-05:00",
                kidsOnly = true,
            ),
        )
        val params = supabase.params()
        assertVisible(params)
        val from = "\"2026-07-10T00:00:00-05:00\""
        val tree = params["and"]!!.single()!!
        // supabase-kt writes repeated or-groups newest first; the order means nothing to PostgREST.
        assertTrue(notOver in tree, tree)
        assertTrue("or(date.gte.$from,and(date.lt.$from,end_date.gte.$from))" in tree, tree)
        assertEquals(3, Regex("(?<=[(,])or\\(").findAll(tree).count(), tree)
        KidsEventsFilter.ARMS.forEach { assertTrue("${it.column}.imatch.${it.pattern}" in tree, "${it.column} in $tree") }
        assertEquals(listOf("lt.2026-07-11T00:00:00-05:00"), params["date"])
    }

    @Test
    fun `date night and kids together are both applied`() = runTest {
        source.fetchEvents(EventsQuery(dateNightOnly = true, kidsOnly = true))
        val tree = supabase.params()["and"]!!.single()!!
        assertTrue("category.in.(" in tree && "title.imatch.${DateNightFilter.TITLE_PATTERN}" in tree, tree)
        assertEquals(3, Regex("(?<=[(,])or\\(").findAll(tree).count(), tree)
    }

    @Test
    fun `free only sends the web's price filter inside the one tree`() = runTest {
        source.fetchEvents(EventsQuery(freeOnly = true))
        assertVisible(supabase.params())
        val tree = supabase.params()["and"]!!.single()!!
        assertTrue("or(and(price.ilike.%free%,price.not.match.[$] *[1-9]),price.eq.\$0,price.eq.0)" in tree, tree)
        assertTrue(notOver in tree, tree)
    }

    @Test
    fun `featured and related send the same filters`() = runTest {
        source.fetchFeaturedEvents()
        assertVisible(supabase.params())
        assertEquals(listOf("eq.true"), supabase.params()["is_featured"])
        supabase.urls.clear()

        source.fetchRelatedEvents("e1", "Music")
        val related = supabase.params()
        assertVisible(related)
        assertEquals("($notOver)", related["and"]?.single())
        assertEquals(listOf("eq.Music"), related["category"])
        assertEquals(listOf("neq.e1"), related["id"])
    }

    @Test
    fun `other dates ask by title and keep the same event at the same place`() = runTest {
        fun row(id: String, title: String, venue: String, status: String? = null) =
            """{"id":"$id","title":"$title","venue":"$venue","date":"2026-07-15T00:00:00Z","event_status":${status?.let { "\"$it\"" }}}"""
        val answering = RecordingSupabase {
            Reply(
                listOf(
                    row("e2", "TRIVIA Night!", "The Hall"),
                    row("e3", "Trivia Night Finals", "The Hall"),
                    row("e4", "Trivia Night", "Elsewhere"),
                    row("e5", "Trivia Night", "The Hall", "cancelled"),
                    row("e6", "Trivia Night", "The Hall"),
                ).joinToString(",", "[", "]"),
            )
        }
        val other = EventsRemoteDataSource(answering.client).apply { now = { this@EventFiltersRequestTest.now } }
        val event = Event(id = "e1", title = "Trivia Night (Postponed)", date = "2026-07-08T00:00:00Z", venue = "The Hall")

        assertEquals(listOf("e2", "e6"), other.fetchOtherDates(event).map { it.id })
        val params = answering.params()
        assertVisible(params)
        assertEquals(listOf("ilike.%trivia%night%"), params["title"])
        assertEquals(listOf("neq.e1"), params["id"])
        assertEquals(listOf("60"), params["limit"])

        assertEquals(emptyList<Event>(), other.fetchOtherDates(event.copy(venue = null)))
        assertEquals(1, answering.urls.size, "nothing to match on, nothing asked")
    }

    @Test
    fun `the nearby table fallback sends them too`() = runTest {
        source.fetchNearbyEvents(41.58, -93.62)
        assertEquals(2, supabase.urls.size)
        assertEquals("($notOver)", supabase.urls.last().queryParameter("and"))
        assertEquals("neq.true", supabase.urls.last().queryParameter("is_hidden"))
    }

    @Test
    fun `isNotOver keeps running and untimed events and drops finished ones`() {
        fun event(date: String, end: String? = null) = Event(id = "e", title = "E", date = date, endDate = end)
        assertTrue(EventFilters.isNotOver(event("2026-07-10T18:30:00Z"), now))
        assertTrue(EventFilters.isNotOver(event("2026-07-08T18:30:00Z", "2026-07-12T00:00:00Z"), now))
        // This evening's marker (19:31:58 Central) is still ahead at 3 PM and after it at 11 PM.
        assertTrue(EventFilters.isNotOver(event("2026-07-11T00:31:58Z"), Instant.parse("2026-07-11T04:00:00Z")))
        assertFalse(EventFilters.isNotOver(event("2026-07-10T14:00:00Z"), now))
        assertFalse(EventFilters.isNotOver(event("not a date"), now))
    }
}
