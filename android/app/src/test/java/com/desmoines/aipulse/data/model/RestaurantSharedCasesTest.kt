package com.desmoines.aipulse.data.model

import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.doubleOrNull
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test
import java.io.File
import java.time.LocalDate
import java.time.OffsetDateTime

/**
 * The cases the web reads too, from tests/fixtures: what a ledger row is
 * printed as, which areas it is in, and what a card says on a holiday.
 * build.gradle.kts declares both files as test inputs.
 */
class RestaurantSharedCasesTest {

    private fun cases(file: String, group: String): List<JsonObject> {
        val moduleRoot = generateSequence(File("").absoluteFile) { it.parentFile }
            .first { File(it, "src/main/AndroidManifest.xml").exists() }
        val root = Json.parseToJsonElement(File(moduleRoot, "../../tests/fixtures/$file").readText()).jsonObject
        return root.getValue(group).jsonArray.map { it.jsonObject }.also { assertTrue(it.isNotEmpty()) }
    }

    private fun JsonObject.text(key: String): String? = (get(key) as? JsonPrimitive)?.contentOrNull

    private fun kindOf(basis: String) = when (basis) {
        "expected", "timeframe" -> "announced"
        "google_closed", "marked_closed" -> "closed"
        else -> "opened"
    }

    @Test
    fun `a ledger row prints the web's line and source`() {
        for (c in cases("restaurant-ledger-cases.json", "lines")) {
            val basis = c.text("date_basis")!!
            val entry = LedgerEntry(
                entryId = "x", rawKind = kindOf(basis), name = "Place", eventDate = c.text("event_date"),
                expectedTimeframe = c.text("expected_timeframe"), dateBasis = basis, sourceUrl = c.text("source_url"),
            )
            assertEquals(c.text("line"), entry.dateText(LocalDate.parse(c.text("today")!!)), c.text("name"))
            assertEquals(c.text("source"), entry.sourceText, c.text("name"))
        }
    }

    @Test
    fun `a ledger row is in the web's areas`() {
        for (c in cases("restaurant-ledger-cases.json", "areas")) {
            val entry = LedgerEntry(
                entryId = "x", rawKind = "opened", name = "Place", city = c.text("city"), location = c.text("location"),
                latitude = c["latitude"]?.jsonPrimitive?.doubleOrNull, longitude = c["longitude"]?.jsonPrimitive?.doubleOrNull,
            )
            assertEquals(
                c.getValue("in").jsonArray.map { it.jsonPrimitive.content }.toSet(),
                RestaurantArea.entries.filter { entry.isIn(setOf(it)) }.map { it.slug }.toSet(),
                c.text("name"),
            )
        }
    }

    @Test
    fun `a card says what the web's does on and around a holiday`() {
        for (c in cases("restaurant-hours-trust-cases.json", "cards")) {
            val hours: JsonElement = c.getValue("hours_json")
            val at = OffsetDateTime.parse(c.text("now")!!).toInstant()
            val restaurant = Restaurant(id = "x", name = "Place", hoursJson = hours)
            assertEquals(c.text("line"), RestaurantStatusText.card(restaurant, at)?.text, c.text("name"))
        }
    }
}
