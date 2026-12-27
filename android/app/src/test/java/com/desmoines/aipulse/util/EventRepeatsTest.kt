package com.desmoines.aipulse.util

import com.desmoines.aipulse.data.model.Event
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Test
import java.time.Instant
import java.time.LocalDate

/** The foldRepeats and moreDatesLabel cases of eventsHubQuery.test.ts. */
class EventRepeatsTest {

    private val now = Instant.parse("2026-10-01T15:00:00Z")

    /** 7 PM CDT on that October day. */
    private fun trivia(id: String, day: Int) = Event(
        id = id, title = "Trivia Night", venue = "The Hall",
        date = "2026-10-${(day + 1).toString().padStart(2, '0')}T00:00:00Z",
    )

    private fun fold(vararg events: Event) = EventRepeats.fold(events.toList(), now)
    private fun EventRepeats.Folded.ids() = events.map { it.id }
    private fun oct(day: Int) = LocalDate.of(2026, 10, day)

    @Test
    fun `keeps the first of a weekly night and lists the later days`() {
        val r = fold(trivia("a", 7), trivia("x", 8).copy(title = "Opera", venue = "Hall"), trivia("b", 14), trivia("c", 21))
        assertEquals(listOf("a", "x"), r.ids())
        assertEquals(listOf(oct(14), oct(21)), r.laterDays["a"])
        assertEquals(2, r.foldedCount)
    }

    @Test
    fun `matches on the slugged title and place, using location when there is no venue`() {
        val r = fold(
            trivia("a", 7).copy(venue = null, location = "12 Main St."),
            trivia("b", 14).copy(title = "TRIVIA night!", venue = " ", location = "12 main st"),
            trivia("c", 21),
        )
        assertEquals(listOf("a", "c"), r.ids())
    }

    @Test
    fun `never folds a row with no venue and no location, or no date`() {
        assertEquals(listOf("a", "b"), fold(trivia("a", 7).copy(venue = null), trivia("b", 14).copy(venue = null)).ids())
        assertEquals(listOf("a", "b"), fold(trivia("a", 7), trivia("b", 14).copy(date = "soon")).ids())
    }

    @Test
    fun `keeps two showtimes on one Des Moines day, and counts a folded day once`() {
        val late = trivia("late", 7).copy(date = "2026-10-08T03:00:00Z") // 10 PM on the 7th
        val r = fold(trivia("a", 7), late, trivia("b", 14), trivia("b2", 14))
        assertEquals(listOf("a", "late"), r.ids())
        assertEquals(listOf(oct(14)), r.laterDays["a"])
    }

    @Test
    fun `a called-off night stays on its own and hides none that are on`() {
        val r = fold(
            trivia("off", 7).copy(eventStatus = "cancelled"),
            trivia("a", 14),
            trivia("noted", 21).copy(title = "Trivia Night (POSTPONED)"),
            trivia("b", 28),
        )
        assertEquals(listOf("off", "a", "noted"), r.ids())
        assertEquals(listOf(oct(28)), r.laterDays["a"])
        assertFalse("off" in r.laterDays)
    }

    @Test
    fun `leaves a paid listing alone until it lapses`() {
        val paid = trivia("paid", 14).copy(isSponsored = true, sponsoredUntil = "2026-11-01T00:00:00Z")
        val r = fold(trivia("a", 7), paid, trivia("b", 21))
        assertEquals(listOf("a", "paid"), r.ids())
        assertEquals(listOf(oct(21)), r.laterDays["a"])

        assertEquals(listOf("a", "paid"), fold(trivia("a", 7), paid.copy(sponsoredUntil = null)).ids())
        assertEquals(listOf("a"), fold(trivia("a", 7), paid.copy(sponsoredUntil = "2026-09-01T00:00:00Z")).ids())
    }

    @Test
    fun `names three dates at most`() {
        val days = listOf("2026-01-14", "2026-01-21", "2026-01-28", "2026-02-04").map(LocalDate::parse)
        assertEquals("+1 more date: Jan 14", EventRepeats.moreDatesLabel(days.take(1)))
        assertEquals("+3 more dates: Jan 14, Jan 21, Jan 28", EventRepeats.moreDatesLabel(days.take(3)))
        assertEquals("+4 more dates: Jan 14, Jan 21, Jan 28 and more", EventRepeats.moreDatesLabel(days))
    }
}
