package com.desmoines.aipulse.util

import com.desmoines.aipulse.data.model.Event
import kotlinx.serialization.json.Json
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test

class EventGoodToKnowTest {

    private val json = Json { ignoreUnknownKeys = true; coerceInputValues = true; isLenient = true }

    private fun decode(extra: String) =
        json.decodeFromString<Event>("""{"id":"e","title":"E","date":"2026-11-01T19:00:00Z"$extra}""")

    @Test
    fun `reads facts and questions and skips the odd entries`() {
        val content = EventGoodToKnow.from(
            decode(
                ""","geo_key_facts":[" Doors at 6 ","",null,7],
                "geo_faq":[{"question":"Parking?","answer":"Ramp on 3rd."},{"question":"Blank?","answer":" "},"x",null]""",
            ),
        )
        assertEquals(listOf("Doors at 6"), content.keyFacts)
        assertEquals(listOf(EventFaq("Parking?", "Ramp on 3rd.")), content.faq)
    }

    @Test
    fun `a wrong shape or a missing column is empty and never fails the event`() {
        listOf("", ""","geo_key_facts":{"a":1},"geo_faq":"text"""", ""","geo_key_facts":null,"geo_faq":null""").forEach {
            assertTrue(EventGoodToKnow.from(decode(it)).isEmpty, it)
        }
    }

    @Test
    fun `the write-up shows only when it isn't already the description`() {
        // No enhanced description, so the write-up is what the About section prints.
        assertNull(EventGoodToKnow.from(decode(""","ai_writeup":"A write-up."""")).insiderTake)
        assertEquals(
            "A write-up.",
            EventGoodToKnow.from(decode(""","enhanced_description":"About.","ai_writeup":" A write-up. """")).insiderTake,
        )
    }
}
