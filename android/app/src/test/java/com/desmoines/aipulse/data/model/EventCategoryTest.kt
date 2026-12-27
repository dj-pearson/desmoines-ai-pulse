package com.desmoines.aipulse.data.model

import kotlinx.serialization.json.Json
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test
import kotlin.math.pow

/** The app's categories are the ones the database stores, and nothing else. */
class EventCategoryTest {

    private val stored: List<String> =
        Json.parseToJsonElement(sharedFunctionFile("eventCategories.json").readText())
            .jsonObject.getValue("categories").jsonArray.map { it.jsonPrimitive.content }

    @Test
    fun `dbValues are eventCategories_json, in its order`() {
        assertEquals(15, stored.size)
        assertEquals(stored, EventCategory.entries.map { it.dbValue })
    }

    @Test
    fun `every stored value decodes to itself, whatever its case`() {
        for (value in stored) {
            assertEquals(value, EventCategory.from(value).dbValue)
            assertEquals(value, EventCategory.from(" ${value.uppercase()} ").dbValue)
        }
    }

    @Test
    fun `names earlier builds stored still decode`() {
        val old = mapOf(
            "Food & Drink" to EventCategory.FOOD,
            "Art & Culture" to EventCategory.ARTS,
            "Nightlife" to EventCategory.ENTERTAINMENT,
            "Charity" to EventCategory.COMMUNITY,
            "Holiday" to EventCategory.FESTIVAL,
            "General" to EventCategory.OTHER,
            "Live Music" to EventCategory.MUSIC,
            "Farmers Market" to EventCategory.MARKETS,
            "Theatre" to EventCategory.ARTS,
        )
        for ((name, category) in old) assertEquals(category, EventCategory.from(name), name)
    }

    @Test
    fun `an alias has to start a word`() {
        assertEquals(EventCategory.OTHER, EventCategory.from("Halloween Party"))
        assertEquals(EventCategory.OTHER, EventCategory.from("Seafood"))
        assertEquals(EventCategory.OTHER, EventCategory.from("Transport"))
    }

    @Test
    fun `nothing and unknown text are Other`() {
        for (raw in listOf(null, "", "   ", "Zymurgy")) assertEquals(EventCategory.OTHER, EventCategory.from(raw))
    }

    @Test
    fun `white badge text keeps 4_5 to 1 on every colour`() {
        fun channel(v: Float) = if (v <= 0.03928) v / 12.92 else ((v + 0.055) / 1.055).pow(2.4)
        for (category in EventCategory.entries) {
            val c = category.color
            val luminance = 0.2126 * channel(c.red) + 0.7152 * channel(c.green) + 0.0722 * channel(c.blue)
            val ratio = 1.05 / (luminance + 0.05)
            assertTrue(ratio >= 4.5, "${category.name} is %.2f:1".format(ratio))
        }
    }

    @Test
    fun `Home leads with eight and the sheet has the rest`() {
        assertEquals(
            listOf("Music", "Food", "Family", "Arts", "Sports", "Festival", "Comedy", "Outdoor"),
            EventCategory.LEADING.map { it.dbValue },
        )
    }
}
