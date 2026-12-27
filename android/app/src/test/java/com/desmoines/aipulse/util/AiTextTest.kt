package com.desmoines.aipulse.util

import com.desmoines.aipulse.data.model.Event
import com.desmoines.aipulse.util.AiText.Block
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test

/** The cases of src/lib/__tests__/aiText.test.ts. */
class AiTextTest {

    /** The stored enhanced_description of a real row, shortened. */
    private val schedule = """
        **Enhanced Event Description:**

        **Iowa Cubs Baseball at Principal Park**

        Experience the thrill of America's pastime at beautiful Principal Park!

        Don't miss this opportunity to catch future big leaguers in action!

        **Location:**
    """.trimIndent()

    @Test
    fun `labels and footers go`() {
        assertEquals(
            listOf(
                Block("Iowa Cubs Baseball at Principal Park", true),
                Block("Experience the thrill of America's pastime at beautiful Principal Park!", false),
                Block("Don't miss this opportunity to catch future big leaguers in action!", false),
            ),
            AiText.blocks(schedule),
        )
        assertEquals(
            "**Baseball**\n\nLive baseball.",
            AiText.stripLabels("**Baseball**\n\nLive baseball.\n\n**Category:** Sports\n**Location:** Principal Park"),
        )
    }

    @Test
    fun `an inline label keeps its sentence`() {
        assertEquals("Join us for trivia night.", AiText.stripLabels("Description: Join us for trivia night."))
        assertEquals("Live jazz on the patio.", AiText.stripLabels("**Event Summary:** Live jazz on the patio."))
        assertEquals("Live jazz.", AiText.stripLabels("## Enhanced Description\nLive jazz."))
        assertEquals("Live jazz.", AiText.stripLabels("Here's an enhanced description of the event:\n\nLive jazz."))
    }

    @Test
    fun `ordinary text is left alone`() {
        for (plain in listOf(
            "Description of the venue follows on the official site. Doors at 7.",
            "On September 11 we **remember, reflect, and serve.**",
            "Tickets: $20 at the door.",
            "**Location:** Principal Park",
        )) assertEquals(plain, AiText.stripLabels(plain))
    }

    @Test
    fun `headings, list items and paragraphs are blocks`() {
        val writeup = """
            # Table 128 | New American Dining in Des Moines

            Tucked inside the Gray's Landing development at 220 SW 9th Street, Table 128
            serves New American food.

            ## What to order

            - The *seasonal* menu
            - **Brunch** on weekends
        """.trimIndent()
        assertEquals(
            listOf(
                Block("Table 128 | New American Dining in Des Moines", true),
                Block(
                    "Tucked inside the Gray's Landing development at 220 SW 9th Street, Table 128 serves New American food.",
                    false,
                ),
                Block("What to order", true),
                Block("The seasonal menu", false),
                Block("Brunch on weekends", false),
            ),
            AiText.blocks(writeup),
        )
    }

    @Test
    fun `inline marks go and look-alikes stay`() {
        assertEquals(
            "See the listing for details, my_var and 5* rating.",
            AiText.plain("See [the listing](https://x.test) for `details`, my_var and 5* rating."),
        )
    }

    @Test
    fun `empty input and CRLF`() {
        assertEquals("", AiText.plain(null))
        assertEquals("", AiText.plain(""))
        assertEquals("Hello.", AiText.stripLabels("**Description:**\r\n\r\nHello."))
        assertEquals("One.\n\nTwo.", AiText.plain("One.\n\nTwo."))
    }

    @Test
    fun `only a model-written description is labelled`() {
        val event = Event(id = "e1", title = "Show", date = "2026-10-13T00:00:00Z", description = "From the venue.")
        assertFalse(event.descriptionIsAiWritten)

        val blank = event.copy(enhancedDescription = "  ")
        assertEquals("From the venue.", blank.displayDescription)
        assertFalse(blank.descriptionIsAiWritten)

        val enhanced = event.copy(enhancedDescription = "**Enhanced Description:** A night of jazz.")
        assertTrue(enhanced.descriptionIsAiWritten)
        assertEquals("A night of jazz.", enhanced.plainDescription)
        assertEquals("A night of jazz.", EventCalendarEntry.from(enhanced)!!.description)

        assertTrue(event.copy(aiWriteup = "A write-up.").descriptionIsAiWritten)
        assertFalse(event.copy(description = null).descriptionIsAiWritten)
    }

    @Test
    fun `a write-up that says what the description says is not repeated`() {
        val event = Event(
            id = "e1", title = "Show", date = "2026-10-13T00:00:00Z",
            enhancedDescription = "**Description:** A night of jazz.", aiWriteup = "A night of *jazz*.",
        )
        assertNull(EventGoodToKnow.from(event).insiderTake)
        assertNull(EventGoodToKnow.from(event.copy(aiWriteup = "---")).insiderTake)
    }
}
