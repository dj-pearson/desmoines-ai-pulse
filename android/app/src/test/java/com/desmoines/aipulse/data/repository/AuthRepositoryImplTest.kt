package com.desmoines.aipulse.data.repository

import com.desmoines.aipulse.data.remote.AuthRemoteDataSource
import com.desmoines.aipulse.testing.FakeSupabase
import com.desmoines.aipulse.testing.FakeSupabase.Response
import com.desmoines.aipulse.testing.TestSessions.USER_ID
import com.desmoines.aipulse.util.PasswordRecoveryGate
import com.desmoines.aipulse.util.SignOutCleaner
import io.github.jan.supabase.auth.SignOutScope
import io.github.jan.supabase.auth.auth
import io.mockk.coEvery
import io.mockk.coVerify
import io.mockk.mockk
import java.io.IOException
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test

class AuthRepositoryImplTest {

    private val cleaner = mockk<SignOutCleaner>(relaxed = true)

    private fun repository(fake: FakeSupabase) =
        AuthRepositoryImpl(AuthRemoteDataSource(fake.client), { cleaner }, PasswordRecoveryGate())

    private fun FakeSupabase.consentRows() =
        sent("POST", "/consent_records").flatMap { Json.parseToJsonElement(it.body).jsonArray }.map { it.jsonObject }

    @Test
    fun `an offline sign-out succeeds and tears down once, after the session is gone`() = runTest {
        val fake = FakeSupabase { throw IOException("no route") }
        fake.signIn()
        var sessionAtTearDown: Any? = "not called"
        coEvery { cleaner.tearDown() } answers { sessionAtTearDown = fake.client.auth.currentSessionOrNull() }

        assertTrue(repository(fake).signOut().isSuccess)

        coVerify(exactly = 1) { cleaner.tearDown() }
        assertNull(sessionAtTearDown)
    }

    @Test
    fun `signing out other devices leaves this phone's data alone`() = runTest {
        val fake = FakeSupabase { Response(204, "") }
        fake.signIn()

        assertTrue(repository(fake).signOut(SignOutScope.OTHERS).isSuccess)

        coVerify(exactly = 0) { cleaner.tearDown() }
    }

    @Test
    fun `the weekly switch appends a marketing_email consent row`() = runTest {
        val fake = FakeSupabase { Response(201, "") }

        assertTrue(repository(fake).setWeeklyDigestEnabled(USER_ID, false).isSuccess)

        val row = fake.consentRows().single()
        assertEquals(JsonPrimitive("marketing_email"), row["consent_type"])
        assertEquals(JsonPrimitive(false), row["granted"])
        assertEquals(JsonPrimitive("weekly_digest_enabled"), row["metadata"]!!.jsonObject["key"])
    }

    @Test
    fun `a consent row that couldn't be written doesn't undo the setting`() = runTest {
        val fake = FakeSupabase { if ("consent_records" in it.path) Response(500, "{}") else Response(201, "") }
        assertTrue(repository(fake).setWeeklyDigestEnabled(USER_ID, true).isSuccess)
    }

    @Test
    fun `finishing an OAuth sign-up writes the terms, and fails if it can't`() = runTest {
        val fake = FakeSupabase { Response(if (it.method == "GET") 200 else 201, "[]") }
        assertTrue(repository(fake).finishOAuthSetup(USER_ID, marketingEmail = false, personalization = true).isSuccess)

        val rows = fake.consentRows()
        assertEquals(3, rows.size)
        assertEquals(JsonPrimitive(true), rows.first()["granted"])
        assertEquals(
            listOf(JsonPrimitive(false), JsonPrimitive(true)),
            rows.drop(1).map { it["granted"] },
        )

        val broken = FakeSupabase { Response(500, "{}") }
        assertTrue(repository(broken).finishOAuthSetup(USER_ID, false, false).isFailure)
    }

    @Test
    fun `an unticked email box is stored as a no, next to what was already there`() = runTest {
        val stored = """[{"communication_preferences":{"taste_preferences":{"music":true}}}]"""
        val fake = FakeSupabase { Response(if (it.method == "GET") 200 else 201, if (it.method == "GET") stored else "[]") }
        assertTrue(repository(fake).finishOAuthSetup(USER_ID, marketingEmail = false, personalization = false).isSuccess)

        val bag = Json.parseToJsonElement(fake.sent("PATCH", "/profiles").first().body)
            .jsonObject["communication_preferences"]!!.jsonObject
        assertEquals(JsonPrimitive(false), bag["email_notifications"])
        assertEquals(setOf("email_notifications", "taste_preferences"), bag.keys)
    }

    @Test
    fun `an email choice that couldn't be saved is asked again, with no terms row written`() = runTest {
        val fake = FakeSupabase { if (it.method == "PATCH") Response(500, "{}") else Response(200, "[]") }
        assertTrue(repository(fake).finishOAuthSetup(USER_ID, marketingEmail = false, personalization = false).isFailure)
        assertTrue(fake.consentRows().isEmpty())
    }
}
