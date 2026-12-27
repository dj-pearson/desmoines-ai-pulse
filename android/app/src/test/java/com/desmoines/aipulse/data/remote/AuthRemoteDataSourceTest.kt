package com.desmoines.aipulse.data.remote

import com.desmoines.aipulse.testing.FakeSupabase
import com.desmoines.aipulse.testing.FakeSupabase.Response
import com.desmoines.aipulse.testing.TestSessions
import com.desmoines.aipulse.testing.TestSessions.USER_ID
import io.github.jan.supabase.auth.SignOutScope
import io.github.jan.supabase.auth.auth
import java.io.IOException
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.jsonObject
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertNotNull
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test

/** What this client sends, and what it makes of the answers, over a real supabase-kt client. */
class AuthRemoteDataSourceTest {

    private val row = """[{"id":"p1","user_id":"$USER_ID","email":"ada@example.com","first_name":"Ada","phone":"515",
        "created_at":"2026-01-01T00:00:00Z","updated_at":"2026-01-01T00:00:00Z"}]"""

    private suspend fun failureOf(block: suspend () -> Unit): Throwable? =
        try { block(); null } catch (error: Throwable) { error }

    // MARK: - Profile

    @Test
    fun `a failed read throws instead of looking like an empty profile`() = runTest {
        val source = AuthRemoteDataSource(FakeSupabase { Response(500, """{"message":"down"}""") }.client)
        assertNotNull(failureOf { source.fetchProfile(USER_ID) })

        val offline = AuthRemoteDataSource(FakeSupabase { throw IOException("no route") }.client)
        assertNotNull(failureOf { offline.fetchProfile(USER_ID) })
    }

    @Test
    fun `no row is null`() = runTest {
        assertNull(AuthRemoteDataSource(FakeSupabase { Response() }.client).fetchProfile(USER_ID))
    }

    @Test
    fun `an update sends the patch as given, nulls included, and returns the stored row`() = runTest {
        val fake = FakeSupabase { Response(body = row) }
        val patch = JsonObject(mapOf("first_name" to JsonPrimitive("Ada"), "location" to JsonNull))

        val stored = AuthRemoteDataSource(fake.client).updateProfile(USER_ID, patch)

        assertEquals("Ada", stored.firstName)
        val sent = fake.sent("PATCH", "/profiles").single()
        assertEquals(patch, Json.parseToJsonElement(sent.body))
        assertEquals("eq.$USER_ID", sent.url.parameters["user_id"])
    }

    @Test
    fun `an update that matched no row is a failure`() = runTest {
        val source = AuthRemoteDataSource(FakeSupabase { Response(body = "[]") }.client)
        val error = failureOf { source.updateProfile(USER_ID, JsonObject(mapOf("phone" to JsonNull))) }
        assertTrue(error is ProfileNotSavedException)
    }

    @Test
    fun `an unreadable role is not admin`() = runTest {
        assertFalse(AuthRemoteDataSource(FakeSupabase { Response(500, "{}") }.client).checkAdminRole(USER_ID))
    }

    // MARK: - Sign-out

    @Test
    fun `signing out with no connection still ends the session here`() = runTest {
        val fake = FakeSupabase { if ("/logout" in it.path) throw IOException("no route") else Response() }
        fake.signIn()

        AuthRemoteDataSource(fake.client).signOut(SignOutScope.GLOBAL)

        assertNull(fake.client.auth.currentSessionOrNull())
        assertEquals("global", fake.requests.single { "/logout" in it.path }.url.parameters["scope"])
    }

    @Test
    fun `signing out other devices keeps this session and reports a failure`() = runTest {
        var online = false
        val fake = FakeSupabase { if (online) Response(204, "") else throw IOException("no route") }
        fake.signIn()
        val source = AuthRemoteDataSource(fake.client)

        assertNotNull(failureOf { source.signOut(SignOutScope.OTHERS) })
        assertNotNull(fake.client.auth.currentSessionOrNull())

        online = true
        source.signOut(SignOutScope.OTHERS)
        assertNotNull(fake.client.auth.currentSessionOrNull())
        assertEquals("others", fake.requests.last().url.parameters["scope"])
    }

    // MARK: - Password and two-step

    @Test
    fun `changing a password sends the emailed code`() = runTest {
        val fake = FakeSupabase { Response(body = """{"id":"$USER_ID","aud":"authenticated"}""") }
        fake.signIn()

        AuthRemoteDataSource(fake.client).updatePassword("Abcdefg1!", nonce = "123456")

        val body = Json.parseToJsonElement(fake.requests.last { it.method == "PUT" }.body).jsonObject
        assertEquals(JsonPrimitive("123456"), body["nonce"])
        assertEquals(JsonPrimitive("Abcdefg1!"), body["password"])
    }

    @Test
    fun `a two-step challenge is opened on the factor and answered with the code`() = runTest {
        val fake = FakeSupabase { request ->
            when {
                request.path.endsWith("/challenge") -> Response(body = """{"id":"c1","type":"totp","expires_at":1900000000}""")
                else -> Response(
                    body = """{"access_token":"${TestSessions.token("aal2")}","refresh_token":"r2","expires_in":3600,
                        "token_type":"bearer","user":{"id":"$USER_ID","aud":"authenticated"}}""",
                )
            }
        }
        fake.signIn(TestSessions.session(factors = listOf(TestSessions.factor())))
        val source = AuthRemoteDataSource(fake.client)

        val challenge = source.startTwoStep("factor-1")
        source.verifyTwoStep(challenge, "123456")

        assertEquals(1_900_000_000_000, challenge.expiresAtMillis)
        val verify = fake.sent("POST", "/factors/factor-1/verify").single()
        assertTrue("\"123456\"" in verify.body && "\"c1\"" in verify.body)
        assertEquals("r2", fake.client.auth.currentSessionOrNull()?.refreshToken)
    }

    // MARK: - Weekly picks

    @Test
    fun `weekly picks is off without a row, and unreadable is not off`() = runTest {
        assertFalse(AuthRemoteDataSource(FakeSupabase { Response() }.client).fetchWeeklyDigestEnabled(USER_ID))
        assertTrue(
            AuthRemoteDataSource(FakeSupabase { Response(body = """[{"weekly_digest_enabled":true}]""") }.client)
                .fetchWeeklyDigestEnabled(USER_ID),
        )
        val broken = AuthRemoteDataSource(FakeSupabase { Response(500, "{}") }.client)
        assertNotNull(failureOf { broken.fetchWeeklyDigestEnabled(USER_ID) })
    }

    @Test
    fun `weekly picks is upserted on user_id`() = runTest {
        val fake = FakeSupabase { Response(201, "") }
        AuthRemoteDataSource(fake.client).setWeeklyDigestEnabled(USER_ID, false)

        val sent = fake.sent("POST", "/user_email_preferences").single()
        assertEquals("user_id", sent.url.parameters["on_conflict"])
        assertTrue("\"weekly_digest_enabled\":false" in sent.body, sent.body)
    }

    // MARK: - Sign-up metadata

    @Test
    fun `sign-up records age, terms and versions, and leaves personalization off`() {
        val metadata = SignUpRequest(
            email = "a@b.co", password = "Abcdefg1!", firstName = "Ada", lastName = null,
            interests = listOf("music"), marketingEmail = false,
        ).metadata(acceptedAt = "2026-01-02T03:04:05Z")

        val consent = metadata["consent"]!!.jsonObject
        assertEquals(JsonPrimitive(true), consent["terms_accepted"])
        assertEquals(JsonPrimitive(true), consent["at_least_13"])
        val preferences = metadata["communication_preferences"]!!.jsonObject
        assertEquals(JsonPrimitive(false), preferences["event_recommendations"])
        assertFalse("Abcdefg1!" in metadata.toString())
    }
}
