package com.desmoines.aipulse.data.remote

import kotlinx.coroutines.test.runTest
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertNotNull
import org.junit.jupiter.api.Assertions.assertThrows
import org.junit.jupiter.api.Test
import kotlinx.coroutines.runBlocking

class EventListingTest {

    private fun uuid(n: Int) = "00000000-0000-4000-8000-%012d".format(n)

    private fun json(n: Int, extra: String = "") =
        """[{"id":"${uuid(n)}","title":"Event $n","date":"2026-07-10T20:00:00Z"$extra}]"""

    private fun source(rows: Map<Int, String>) = RecordingSupabase { url ->
        val n = url.queryParameter("id")!!.takeLast(12).toInt()
        Reply(rows[n] ?: "[]")
    }

    @Test
    fun `classify follows the web's order`() {
        assertEquals(EventListing.Gone, EventListing.classify(null))
        assertEquals(EventListing.Listed, EventListing.classify(EventListingRow("a")))
        assertEquals(EventListing.Archived, EventListing.classify(EventListingRow("a", archivedAt = "2026-01-01")))
        assertEquals(
            EventListing.Merged("b"),
            EventListing.classify(EventListingRow("a", isMerged = true, mergedInto = "b", archivedAt = "2026-01-01")),
        )
        assertEquals(EventListing.Gone, EventListing.classify(EventListingRow("a", isMerged = true)))
        assertEquals(EventListing.Gone, EventListing.classify(EventListingRow("a", isMerged = true, mergedInto = "a")))
        assertEquals(
            EventListing.Gone,
            EventListing.classify(EventListingRow("a", isMerged = true, mergedInto = "b", isHidden = true)),
        )
    }

    @Test
    fun `an archived row opens and says so`() = runTest {
        val supabase = source(mapOf(1 to json(1, ""","archived_at":"2026-08-01T00:00:00Z"""")))
        assertNotNull(EventsRemoteDataSource(supabase.client).fetchEvent(uuid(1)).archivedAt)
    }

    @Test
    fun `a merged row opens the row that replaced it`() = runTest {
        val supabase = source(
            mapOf(
                1 to json(1, ""","is_merged":true,"merged_into":"${uuid(2)}""""),
                2 to json(2, ""","is_merged":true,"merged_into":"${uuid(3)}""""),
                3 to json(3),
            ),
        )
        assertEquals("Event 3", EventsRemoteDataSource(supabase.client).fetchEvent(uuid(1)).title)
    }

    @Test
    fun `hidden, missing and circular rows are not found`() {
        val supabase = source(
            mapOf(
                1 to json(1, ""","is_hidden":true"""),
                3 to json(3, ""","is_merged":true,"merged_into":"${uuid(4)}""""),
                4 to json(4, ""","is_merged":true,"merged_into":"${uuid(3)}""""),
            ),
        )
        val source = EventsRemoteDataSource(supabase.client)
        for (n in 1..3) {
            assertThrows(EntityNotFoundException::class.java, { runBlocking { source.fetchEvent(uuid(n)) } }, "row $n")
        }
        // 1 for the hidden row, 1 for the missing one, 4 for the cycle.
        assertEquals(6, supabase.urls.size)
    }
}
