package com.desmoines.aipulse.data.remote

import com.desmoines.aipulse.testing.FakeSupabase
import com.desmoines.aipulse.testing.FakeSupabase.Response
import com.desmoines.aipulse.ui.screens.profile.AccountDeletionFailure
import com.desmoines.aipulse.ui.screens.profile.DataExportOutcome
import com.desmoines.aipulse.ui.screens.profile.DataExportResponse
import com.desmoines.aipulse.util.AuthErrorMapper
import kotlinx.coroutines.test.runTest
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test

/** supabase-kt throws for a non-2xx, so these answers used to be reported as a dropped connection. */
class AccountFunctionsTest {

    private suspend fun answer(status: Int, body: String): FunctionResponse =
        AccountFunctions(FakeSupabase { Response(status, body) }.client).invoke("any")

    @Test
    fun `every status comes back with its body`() = runTest {
        listOf(200, 400, 401, 404, 409, 500, 503).forEach { status ->
            assertEquals(FunctionResponse(status, """{"n":$status}"""), answer(status, """{"n":$status}"""))
        }
    }

    @Test
    fun `an export refusal is classified by status`() = runTest {
        fun classify(r: FunctionResponse) = DataExportResponse.classify(r.status, r.body)
        assertEquals(DataExportOutcome.NotSignedIn, classify(answer(401, """{"error":"x"}""")))
        assertEquals(DataExportOutcome.NotAvailable, classify(answer(404, """{"code":"NOT_FOUND"}""")))
        assertEquals(500, (classify(answer(500, """{"error":"x"}""")) as DataExportOutcome.Failed).status)
    }

    @Test
    fun `a billing refusal says to cancel, and offers where`() = runTest {
        val failure = AccountDeletionFailure.classify(
            answer(409, """{"error":"Stripe: No such subscription sub_123","code":"BILLING_TEARDOWN_FAILED","manage_subscription_url":"/subscription"}"""),
        )
        assertEquals(AccountDeletionFailure.BILLING_MESSAGE, failure.message)
        assertTrue(failure.offersManageSubscription)
    }

    @Test
    fun `an unreadable subscription says nothing changed, and to try again`() = runTest {
        val said = "We could not read your subscription, so the account was not deleted. Nothing has been changed. Please try again."
        val failure = AccountDeletionFailure.classify(answer(503, """{"error":"$said","code":"SUBSCRIPTION_LOOKUP_FAILED"}"""))
        assertEquals(said, failure.message)
        assertFalse(failure.offersManageSubscription)
    }

    @Test
    fun `an answer that isn't ours falls back to fixed copy`() = runTest {
        assertEquals(AccountDeletionFailure.generic, AccountDeletionFailure.classify(answer(502, "<html>Bad gateway</html>")))
        assertEquals(
            AuthErrorMapper.SESSION_EXPIRED_MESSAGE,
            AccountDeletionFailure.classify(answer(401, """{"error":"Invalid token"}""")).message,
        )
    }
}
