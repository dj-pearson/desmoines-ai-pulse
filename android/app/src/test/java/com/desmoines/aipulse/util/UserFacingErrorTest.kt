package com.desmoines.aipulse.util

import com.desmoines.aipulse.data.remote.FavoritesException
import com.desmoines.aipulse.data.remote.TripPlannerRemoteDataSource
import com.desmoines.aipulse.data.remote.TripPlannerServerError
import com.desmoines.aipulse.data.remote.TripPreferences
import com.desmoines.aipulse.testing.FakeSupabase
import com.desmoines.aipulse.testing.FakeSupabase.Response
import com.desmoines.aipulse.testing.TestSessions
import java.io.File
import java.io.IOException
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.Json
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test

class UserFacingErrorTest {

    private val fallback = "Couldn't do that."

    @Test
    fun `a request error shows the fallback and never the token`() {
        val error = TestSessions.authError("nope")
        assertTrue("SECRET" in error.message.orEmpty(), "the fixture no longer carries what this guards against")
        assertEquals(fallback, error.userMessage(fallback))
        assertFalse("SECRET" in SafeErrorText.describe(error))
    }

    @Test
    fun `a sentence written for the reader gets through`() {
        assertTrue("limit of 3" in FavoritesException.LimitReached(3).userMessage(fallback))
        assertEquals(fallback, FavoritesException.NotConfigured.userMessage(fallback))
        assertEquals(AuthErrorMapper.NETWORK_MESSAGE, IOException("https://x?user_id=1").userMessage(fallback))
    }

    @Test
    fun `a refused itinerary keeps the server's code and sentence`() = runTest {
        val body = """{"success":false,"error":"You've used all 5 trip plans included this month.","code":"quota_exceeded"}"""
        val remote = TripPlannerRemoteDataSource(FakeSupabase { Response(429, body) }.client, Json { ignoreUnknownKeys = true })
        val error = runCatching {
            remote.generate("2026-06-01", "2026-06-02", TripPreferences(emptyList(), "moderate", "moderate", 2, false))
        }.exceptionOrNull()!!

        assertEquals("quota_exceeded", (error as TripPlannerServerError).code)
        assertEquals("You've used all 5 trip plans included this month.", error.userMessage(fallback))
    }

    // MARK: - Source guard

    private val sources = generateSequence(File("").absoluteFile) { it.parentFile }
        .first { File(it, "src/main/AndroidManifest.xml").exists() }
        .let { File(it, "src/main/java") }

    /** A caught error's own text, read directly or through a cast. */
    private val rawText = Regex(
        """\b(?:it|e|ex|err|error|exception|throwable|cause)\b\)?\??\.(?:message|localizedMessage)\b""" +
            """|\bas\?\s*\w+\)\??\.(?:message|localizedMessage)\b""" +
            """|exceptionOrNull\(\)!?\??\.(?:message|localizedMessage)\b""",
    )

    /** Why each of these may read it. */
    private val allowed = mapOf(
        "SafeErrorText.kt" to "the one place that decides what is safe",
        "CrashReportingService.kt" to "describes a RestException and redacts the rest",
        "LocationService.kt" to "LocationException, whose text is the app's own and never reaches a request",
    )

    @Test
    fun `no other file reads an exception's message`() {
        val found = sources.walkTopDown().filter { it.extension == "kt" && it.name !in allowed }.flatMap { file ->
            file.readLines().withIndex()
                .filterNot { (_, line) -> line.trimStart().let { it.startsWith("*") || it.startsWith("//") } }
                .filter { (_, line) -> rawText.containsMatchIn(line) }
                .map { (index, line) -> "${file.name}:${index + 1} ${line.trim()}" }
        }.toList()
        assertEquals(
            emptyList<String>(),
            found,
            "On screen, use error.userMessage(\"what went wrong\"). In a log line, use SafeErrorText.describe(error).",
        )
    }

    @Test
    fun `the guard catches the shapes that leaked`() {
        listOf(
            "_errorMessage.value = error.message",
            ".onFailure { _favoriteError.value = it.message }",
            """errorMessage = e.message ?: "Couldn't join that session."""",
            """_errorMessage.value = error.localizedMessage ?: "Failed"""",
            "errorMessage = (error as? RestException)?.message",
            "errorMessage = result.exceptionOrNull()?.message",
            """AppLogger.ui.error("fetchEvents failed: ${'$'}{error.message}", error)""",
        ).forEach { assertTrue(rawText.containsMatchIn(it), it) }
        listOf(
            "_errorMessage.value = mapped.message",
            "text = { Text(notice.message) }",
            "BillingError.PURCHASE_FAILED.message",
            "AuthErrorMapper.message(error, AuthAction.SIGN_OUT)",
        ).forEach { assertFalse(rawText.containsMatchIn(it), it) }
    }
}
