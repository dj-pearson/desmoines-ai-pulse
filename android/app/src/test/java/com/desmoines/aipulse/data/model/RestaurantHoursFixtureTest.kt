package com.desmoines.aipulse.data.model

import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Named
import org.junit.jupiter.api.Test
import org.junit.jupiter.params.ParameterizedTest
import org.junit.jupiter.params.provider.MethodSource
import java.io.File
import java.time.OffsetDateTime

/**
 * AND-AUDIT-047 AC3: every row of tests/fixtures/restaurant-hours-cases.json,
 * decoded as the app decodes hours_json and judged by [RestaurantHours.status].
 *
 * The same file is read by src/lib/__tests__/restaurantHoursFixture.test.ts
 * against the web evaluator, so the expected values are the web's answers, not
 * this port's. A case added there is a case here, with no Kotlin edit; that is
 * what keeps the two from drifting. The file sits outside the module, so
 * build.gradle.kts declares it a test input (otherwise an edit to it would
 * leave testDebugUnitTest UP-TO-DATE).
 */
class RestaurantHoursFixtureTest {

    data class Case(
        val hours: JsonElement?,
        val businessStatus: String?,
        val lifecycle: String?,
        val at: String,
        val expected: List<String?>,
    )

    companion object {
        private val fixtureFile: File by lazy {
            val moduleRoot = generateSequence(File("").absoluteFile) { it.parentFile }
                .first { File(it, "src/main/AndroidManifest.xml").exists() }
            File(moduleRoot, "../../tests/fixtures/restaurant-hours-cases.json").canonicalFile
        }

        private val cases: List<Named<Case>> by lazy {
            val root = Json.parseToJsonElement(fixtureFile.readText()).jsonObject
            root.getValue("cases").jsonArray.map { element ->
                val c = element.jsonObject
                val expected = c.getValue("expected").jsonObject
                Named.of(
                    c.text("name")!!,
                    Case(
                        hours = c["hours_json"]?.takeUnless { it is JsonNull },
                        businessStatus = c.text("business_status"),
                        lifecycle = c.text("lifecycle"),
                        at = c.text("at")!!,
                        expected = listOf(
                            expected.text("status"),
                            expected.text("closesAt"),
                            expected.text("nextOpensAt"),
                            expected.text("line"),
                        ),
                    ),
                )
            }
        }

        private fun JsonObject.text(key: String): String? = (get(key) as? JsonPrimitive)?.contentOrNull

        @JvmStatic
        fun fixtureCases(): List<Named<Case>> = cases
    }

    /** The web's names for the four states, so the fixture has one vocabulary. */
    private fun OpenStatus.webName() = when (this) {
        is OpenStatus.Open -> "open"
        is OpenStatus.ClosingSoon -> "closing-soon"
        is OpenStatus.Closed -> "closed"
        OpenStatus.Unknown -> "unknown"
    }

    private fun OpenStatus.nextOpensAt() = (this as? OpenStatus.Closed)?.nextOpensAt

    @ParameterizedTest(name = "{0}")
    @MethodSource("fixtureCases")
    fun `matches the shared fixture`(case: Case) {
        val instant = OffsetDateTime.parse(case.at).toInstant()
        val s = RestaurantHours.status(case.hours, case.businessStatus, case.lifecycle, instant)
        assertEquals(case.expected, listOf(s.webName(), s.closesAt, s.nextOpensAt(), s.line))
    }

    @Test
    fun `the fixture was found and covers every state`() {
        // A parameterized test over an empty source fails on its own in JUnit 5,
        // but a fixture trimmed to one state would not; this pins both.
        assertTrue(cases.size >= 20, "only ${cases.size} cases read from $fixtureFile")
        assertEquals(
            setOf("open", "closing-soon", "closed", "unknown"),
            cases.map { it.payload.expected[0] }.toSet(),
        )
        assertTrue(cases.any { it.payload.businessStatus != null || it.payload.lifecycle != null })
    }
}
