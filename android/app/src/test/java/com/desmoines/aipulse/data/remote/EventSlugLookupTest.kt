package com.desmoines.aipulse.data.remote

import io.github.jan.supabase.postgrest.exception.PostgrestRestException
import kotlinx.coroutines.test.runTest
import okhttp3.HttpUrl
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test
import org.junit.jupiter.api.assertThrows
import java.time.Instant
import java.time.OffsetDateTime

/**
 * The cases of src/hooks/__tests__/useEventBySlug.moved.test.ts, plus the id
 * lookup reminders use. The fake applies the filters these reads depend on, so
 * a row is found only by the read that would find it in Postgres.
 */
class EventSlugLookupTest {

    private data class Row(
        val id: String,
        val title: String,
        val date: String,
        val previousDays: List<String> = emptyList(),
        val mergedInto: String? = null,
        val archivedAt: String? = null,
        val hidden: Boolean = false,
    ) {
        fun json() = """{"id":"$id","title":"$title","date":"$date","is_merged":${mergedInto != null},""" +
            """"merged_into":${mergedInto?.let { "\"$it\"" }},"is_hidden":$hidden,""" +
            """"archived_at":${archivedAt?.let { "\"$it\"" }}}"""
    }

    private companion object {
        val WINDOW = Regex("""\(date\.gte\."([^"]+)",date\.lt\."([^"]+)"\)""")
    }

    // fetchEvent takes the id path only for a UUID.
    private fun id(n: Int) = "00000000-0000-4000-8000-00000000000$n"
    private val jazz = Row(id(1), "Jazz Night", "2026-10-16T00:00:00Z", listOf("2026-10-01"))
    private val oldLink = "jazz-night-2026-10-01"

    private var rows = listOf(jazz)
    private var movedError: Reply? = null

    private val supabase = RecordingSupabase { url -> answer(url) }
    private val source = EventsRemoteDataSource(supabase.client).apply { now = { Instant.parse("2026-09-01T12:00:00Z") } }
    private val movedReads get() = supabase.urls.count { it.queryParameter("previous_days") != null }

    private fun answer(url: HttpUrl): Reply {
        val moved = url.queryParameter("previous_days")
        if (moved != null) {
            assertTrue(moved.startsWith("cs."), moved)
            movedError?.let { return it }
        }
        fun instant(raw: String) = OffsetDateTime.parse(raw).toInstant()
        val found = rows.filter { row ->
            url.queryParameterNames.all { name ->
                url.queryParameterValues(name).all { value ->
                    val v = value.orEmpty()
                    when (name) {
                        "id" -> if (v.startsWith("in.")) row.id in v else v == "eq.${row.id}"
                        "is_merged" -> row.mergedInto == null
                        "archived_at" -> row.archivedAt == null
                        "is_hidden" -> !row.hidden
                        "or" -> row.mergedInto != null || row.archivedAt != null
                        "previous_days" -> v.removePrefix("cs.{").removeSuffix("}") in row.previousDays
                        "and" -> {
                            val (from, to) = WINDOW.matchEntire(v)?.destructured ?: return@all true
                            instant(row.date) >= instant(from) && instant(row.date) < instant(to)
                        }
                        else -> true
                    }
                }
            }
        }
        return Reply(found.joinToString(",", "[", "]") { it.json() })
    }

    private suspend fun opens(slug: String): String? = try {
        source.fetchEventBySlug(slug).id
    } catch (_: EntityNotFoundException) {
        null
    }

    @Test
    fun `finds the event at its new date`() = runTest {
        assertEquals(jazz.id, opens(oldLink))
    }

    @Test
    fun `is not handed to another event that now has that day`() = runTest {
        rows = listOf(Row(id(2), "Trivia Night", "2026-10-01T23:00:00Z"), jazz)
        assertEquals(jazz.id, opens(oldLink))
    }

    @Test
    fun `belongs to the row on that day under that title, with no extra request`() = runTest {
        rows = listOf(jazz, Row(id(2), "Jazz Night", "2026-10-01T23:00:00Z"))
        assertEquals(id(2), opens(oldLink))
        assertEquals(0, movedReads)
        assertEquals(2, supabase.urls.size)
    }

    @Test
    fun `a merged or archived row on that day comes before a moved one`() = runTest {
        rows = listOf(jazz, Row(id(2), "Jazz Night", "2026-10-01T23:00:00Z", archivedAt = "2026-11-01T00:00:00Z"))
        assertEquals(id(2), opens(oldLink))
        assertEquals(0, movedReads)
    }

    @Test
    fun `stays not found when two same-title events left that day for different days`() = runTest {
        rows = listOf(jazz, jazz.copy(id = id(2), date = "2026-10-23T00:00:00Z"))
        assertNull(opens(oldLink))
    }

    @Test
    fun `does not match a different title that left the same day`() = runTest {
        assertNull(opens("jazz-2026-10-01"))
    }

    @Test
    fun `follows a moved row that was then merged or archived`() = runTest {
        rows = listOf(jazz.copy(mergedInto = id(3)), Row(id(3), "Jazz Night at Noce", jazz.date))
        assertEquals(id(3), opens(oldLink))
        rows = listOf(jazz.copy(archivedAt = "2026-11-20T00:00:00Z"))
        val event = source.fetchEventBySlug(oldLink)
        assertEquals(jazz.id, event.id)
        assertEquals("2026-11-20T00:00:00Z", event.archivedAt)
    }

    @Test
    fun `is only a miss before the migration, and an error when the read fails`() = runTest {
        movedError = Reply("""{"code":"42703","message":"column events.previous_days does not exist"}""", 400)
        assertNull(opens(oldLink))
        movedError = Reply("""{"code":"57014","message":"statement timeout"}""", 500)
        val error = assertThrows<PostgrestRestException> { source.fetchEventBySlug(oldLink) }
        assertEquals("57014", error.code)
    }

    @Test
    fun `does not send Postgres a day that is not on the calendar`() = runTest {
        opens("jazz-night-2026-02-31")
        assertEquals(0, movedReads)
    }

    @Test
    fun `the candidate window has both its ends`() = runTest {
        opens(oldLink)
        assertTrue(WINDOW.matches(supabase.urls.first().queryParameter("and").orEmpty()))
    }

    @Test
    fun `an undated slug still finds a run that has started`() = runTest {
        opens("jazz-night")
        val floor = "\"2026-09-01T00:00:00-05:00\""
        assertTrue("date.gte.$floor" in supabase.urls.first().queryParameter("and").orEmpty())
        assertTrue("end_date.gte.$floor" in supabase.urls.first().queryParameter("and").orEmpty())
    }

    @Test
    fun `ids answer with the event, its survivor, or null for one that is gone`() = runTest {
        rows = listOf(
            jazz,
            Row(id(2), "Copy", jazz.date, mergedInto = id(1)),
            Row(id(3), "Hidden", jazz.date, hidden = true),
        )
        val answers = source.fetchEventsById(listOf(id(1), id(2), id(3), id(4)))
        assertEquals(mapOf(id(1) to id(1), id(2) to id(1), id(3) to null, id(4) to null), answers.mapValues { it.value?.id })
    }

    @Test
    fun `ids go in chunks of 100, and a failed chunk answers for none of its ids`() = runTest {
        val ids = (1..101).map { "id$it" }
        val failing = RecordingSupabase { url ->
            if ("id101" in url.queryParameter("id").orEmpty()) Reply("""{"code":"57014","message":"timeout"}""", 500) else Reply()
        }
        val answers = EventsRemoteDataSource(failing.client).fetchEventsById(ids)
        assertEquals(2, failing.urls.size)
        assertEquals(100, answers.size)
        assertFalse("id101" in answers)
    }
}
