package com.desmoines.aipulse.util

import com.desmoines.aipulse.data.model.Event
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Test

/** The cases of src/lib/__tests__/eventPrice.test.ts. */
class EventPriceTest {

    @Test
    fun `free, not free and unknown match the web`() {
        val cases = mapOf(
            null to null, "" to null, "   " to null,
            "Free" to true, "FREE admission" to true, "$0" to true, "0" to true, "$0.00" to true,
            "Free, $0 donation" to true,
            "$0-$25" to false, "$15" to false, "See website" to false,
            "$25; kids under 5 free" to false, "Free parking, $40 tickets" to false,
            "Free for members, $15 public" to false, "Free; $ 10 suggested donation" to false,
        )
        cases.forEach { (price, expected) -> assertEquals(expected, EventPrice.isFree(price), "price: $price") }
    }

    @Test
    fun `an unknown price is labelled, never called free`() {
        assertEquals("Price not listed", EventPrice.label(null))
        assertEquals("Free", EventPrice.label("free entry"))
        assertEquals("$15", EventPrice.label(" $15 "))
        val event = Event(id = "e", title = "E", date = "2026-11-01T19:00:00Z", price = " ")
        assertFalse(event.isFree)
        assertEquals("Price not listed", event.priceLabel)
    }
}
