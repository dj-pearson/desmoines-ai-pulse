package com.desmoines.aipulse.ui.screens.profile

import com.desmoines.aipulse.util.Config
import com.desmoines.aipulse.data.remote.FunctionResponse
import com.desmoines.aipulse.util.AuthAction
import com.desmoines.aipulse.util.AuthErrorMapper
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.contentOrNull

/**
 * Why delete-user-account refused, in words the person can act on. Mirrors ios
 * AccountDeletionService.swift.
 *
 * The function refuses with `{ error, code }`. 409 BILLING_TEARDOWN_FAILED
 * means the card could still be charged, so the way forward is to cancel the
 * subscription. 503 SUBSCRIPTION_LOOKUP_FAILED means nothing was read and
 * nothing changed, so the way forward is to try again.
 */
data class AccountDeletionFailure(
    val message: String,
    val offersManageSubscription: Boolean = false,
) {
    companion object {
        const val BILLING_TEARDOWN_FAILED = "BILLING_TEARDOWN_FAILED"

        // Where the function points for this refusal. The subscription that
        // couldn't be cancelled was bought on the website, so Google Play has
        // nothing to manage.
        val MANAGE_URL = "${Config.SITE_URL}/subscription"

        // The server's own text for this one names a Stripe id and quotes
        // Stripe's error, which tells the reader nothing they can do.
        const val BILLING_MESSAGE =
            "We couldn't cancel your subscription, so your account was not deleted. " +
                "Cancel the subscription, then delete your account."

        val generic = AccountDeletionFailure(AuthAction.DELETE_ACCOUNT.fallback)

        fun classify(response: FunctionResponse): AccountDeletionFailure {
            val body = runCatching { Json.parseToJsonElement(response.body) }.getOrNull() as? JsonObject
            if (body.text("code") == BILLING_TEARDOWN_FAILED) {
                return AccountDeletionFailure(BILLING_MESSAGE, offersManageSubscription = true)
            }
            if (response.status == 401) return AccountDeletionFailure(AuthErrorMapper.SESSION_EXPIRED_MESSAGE)
            // Everything else the function returns is written for the reader,
            // e.g. "Nothing has been changed. Please try again."
            val said = body.text("error")?.takeIf { it.isNotBlank() && it.length <= MAX_LENGTH && !it.contains("://") }
            return said?.let { AccountDeletionFailure(it) } ?: generic
        }

        private const val MAX_LENGTH = 300

        private fun JsonObject?.text(key: String): String? =
            (this?.get(key) as? JsonPrimitive)?.contentOrNull
    }
}
