package com.desmoines.aipulse.util

import com.desmoines.aipulse.data.remote.FunctionResponse
import com.desmoines.aipulse.testing.TestSessions
import com.desmoines.aipulse.ui.screens.profile.AccountDeletionFailure
import io.github.jan.supabase.exceptions.RestException
import io.github.jan.supabase.exceptions.UnknownRestException
import java.io.IOException
import java.net.UnknownHostException
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test
import org.junit.jupiter.params.ParameterizedTest
import org.junit.jupiter.params.provider.CsvSource

class AuthErrorMapperTest {

    @ParameterizedTest
    @CsvSource(
        "invalid_credentials, don't match",
        "email_not_confirmed, has not been confirmed",
        "over_request_rate_limit, Too many attempts",
        "over_email_send_rate_limit, several emails",
        "weak_password, a symbol",
        "same_password, differ from your current",
        "user_banned, cannot be used",
        "insufficient_aal, two-step",
        "user_already_exists, already registered",
        "mfa_verification_failed, didn't match",
        "mfa_challenge_expired, expired",
        quoteCharacter = '"',
    )
    fun `each code has its own sentence`(code: String, expected: String) {
        val message = AuthErrorMapper.message(TestSessions.authError(code), AuthAction.SIGN_IN)
        assertTrue(expected in message, "$code said: $message")
    }

    @Test
    fun `an unknown address gets the same answer as a wrong password`() {
        assertEquals(
            AuthErrorMapper.message(TestSessions.authError("invalid_credentials"), AuthAction.SIGN_IN),
            AuthErrorMapper.message(TestSessions.authError("user_not_found"), AuthAction.SIGN_IN),
        )
    }

    @Test
    fun `older servers without a code are read from the description`() {
        val error = TestSessions.authError("400", "Invalid login credentials")
        assertTrue(AuthErrorMapper.isInvalidCredentials(error))
    }

    @Test
    fun `no answer is a connection problem whatever was being done`() {
        AuthAction.entries.forEach { action ->
            assertEquals(AuthErrorMapper.NETWORK_MESSAGE, AuthErrorMapper.message(UnknownHostException("x"), action))
        }
        assertFalse(AuthErrorMapper.isInvalidCredentials(IOException("Invalid login credentials")))
    }

    @Test
    fun `an unrecognised failure says what didn't happen`() {
        assertEquals(
            AuthAction.SAVE_PROFILE.fallback,
            AuthErrorMapper.message(IllegalStateException("http://secret Bearer abc"), AuthAction.SAVE_PROFILE),
        )
    }

    @Test
    fun `nothing shown or logged carries the request`() {
        val errors: List<RestException> = listOf(
            UnknownRestException("boom", TestSessions.response(500)),
            UnknownRestException("denied", TestSessions.response(403)),
            TestSessions.authError("unheard_of_code", "Something", status = 422),
            TestSessions.authError("invalid_credentials"),
        )
        // The premise: supabase-kt's own message does carry it.
        assertTrue(errors.first().message.orEmpty().contains("SECRET"), "the fixture leaks nothing, so this test proves nothing")

        val outputs = errors.flatMap { error ->
            AuthAction.entries.map { AuthErrorMapper.message(error, it) } +
                SafeErrorText.describe(error) +
                AccountDeletionFailure.classify(FunctionResponse(error.statusCode, error.error)).message
        }
        // A log line may keep the address, never the credentials in it.
        errors.map { SafeErrorText.redact(it.message.orEmpty()) }.forEach { line ->
            listOf("Bearer", "SECRET").forEach { assertFalse(line.contains(it, ignoreCase = true), line) }
        }
        outputs.forEach { output ->
            listOf("Bearer", "apikey", "http", "SECRET").forEach { leak ->
                assertFalse(output.contains(leak, ignoreCase = true), "'$leak' in: $output")
            }
        }
    }
}
