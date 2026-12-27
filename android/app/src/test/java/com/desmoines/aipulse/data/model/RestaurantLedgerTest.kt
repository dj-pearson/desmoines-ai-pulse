package com.desmoines.aipulse.data.model

import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test
import java.time.Instant
import java.time.LocalDate

/** What an openings and closings row is allowed to say. */
class RestaurantLedgerTest {

    private val today = LocalDate.of(2026, 12, 20)
    private val now = Instant.parse("2026-12-20T18:00:00Z")

    private fun entry(
        kind: String,
        basis: String,
        date: String? = "2026-12-03",
        id: String = "x",
        city: String? = "Ankeny",
    ) = LedgerEntry(entryId = id, rawKind = kind, name = "Place", city = city, eventDate = date, dateBasis = basis)

    @Test
    fun `a date says no more than the record does`() {
        assertEquals("Opened Dec 3", entry("opened", "opening_date").dateText(today))
        assertEquals("Open by Dec 3", entry("opened", "google_open").dateText(today))
        assertEquals("Marked closed Dec 3", entry("closed", "google_closed").dateText(today))
        assertEquals("Opening Jan 9, 2027", entry("announced", "expected", "2027-01-09").dateText(today))
        assertEquals(
            "Opening Summer 2027",
            entry("announced", "timeframe", null).copy(expectedTimeframe = "Summer 2027").dateText(today),
        )
    }

    @Test
    fun `a source is named, and only a web page opens`() {
        val article = entry("opened", "opening_date").copy(sourceUrl = "https://www.example.com/story?id=1")
        assertEquals("example.com", article.sourceText)
        assertEquals("https://www.example.com/story?id=1", article.sourceLink)
        assertEquals("Google Maps", entry("closed", "google_closed").sourceText)
        assertNull(entry("closed", "marked_closed").sourceText)
        val script = article.copy(sourceUrl = "javascript:alert(1)")
        assertNull(script.sourceLink)
        assertNull(script.sourceText)
    }

    @Test
    fun `an area filter reads the entry's own city and coordinates`() {
        val inAnkeny = entry("opened", "opening_date")
        assertTrue(inAnkeny.isIn(emptySet()))
        assertTrue(inAnkeny.isIn(setOf(RestaurantArea.ANKENY, RestaurantArea.CLIVE)))
        assertFalse(inAnkeny.isIn(setOf(RestaurantArea.CLIVE)))
        assertTrue(inAnkeny.copy(latitude = 41.59, longitude = -93.61).isIn(setOf(RestaurantArea.EAST_VILLAGE)))
    }

    @Test
    fun `new means unseen and in a followed area`() {
        val entries = listOf(
            entry("opened", "opening_date", id = "a"),
            entry("closed", "marked_closed", id = "b"),
            entry("opened", "opening_date", id = "c", city = "Clive"),
        )
        assertEquals(emptySet<String>(), AreaFollows().unseen(entries))
        val follows = AreaFollows(setOf(RestaurantArea.ANKENY), seen = setOf("a:opened"))
        assertEquals(setOf("b:closed"), follows.unseen(entries))
        // Announced last time, open now: that is news.
        assertEquals(
            setOf("a:opened", "b:closed"),
            follows.copy(seen = setOf("a:announced")).unseen(entries),
        )
    }

    @Test
    fun `the Dining row counts what is new, or the last thirty days`() {
        val entries = listOf(
            entry("opened", "opening_date", "2026-12-03", "a"),
            entry("closed", "marked_closed", "2026-12-04", "b"),
            entry("closed", "marked_closed", "2026-10-04", "c"),
        )
        assertEquals("1 opening and 1 closure recorded in the last 30 days", ledgerSummary(entries, AreaFollows(), now))
        val follows = AreaFollows(setOf(RestaurantArea.ANKENY))
        assertEquals("3 new in Ankeny", ledgerSummary(entries, follows, now))
        val caughtUp = follows.copy(seen = entries.mapTo(mutableSetOf()) { it.key })
        assertEquals("Nothing new in Ankeny since you last looked", ledgerSummary(entries, caughtUp, now))
        // Not loaded, or nothing recent: no count is claimed.
        assertEquals(LEDGER_BLURB, ledgerSummary(null, caughtUp, now))
        assertEquals(LEDGER_BLURB, ledgerSummary(entries.takeLast(1), AreaFollows(), now))
    }
}
