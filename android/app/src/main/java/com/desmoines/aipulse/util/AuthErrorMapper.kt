package com.desmoines.aipulse.util

import com.desmoines.aipulse.data.remote.AuthException
import com.desmoines.aipulse.data.remote.ProfileNotSavedException
import io.github.jan.supabase.auth.exception.AuthRestException
import io.github.jan.supabase.exceptions.RestException
import java.io.IOException
import java.util.concurrent.TimeoutException
import kotlinx.coroutines.TimeoutCancellationException

/**
 * What the person was doing when an account call failed. The fallback is the
 * whole message when the failure isn't one we recognise.
 */
enum class AuthAction(val fallback: String) {
    SIGN_IN("Couldn't sign you in. Try again in a moment."),
    SIGN_UP("Couldn't create your account. Try again in a moment."),
    GOOGLE_SIGN_IN("Couldn't sign you in with Google. Try again, or use your email."),
    SIGN_OUT("Couldn't sign you out. Try again in a moment."),
    RESET_PASSWORD("Couldn't send the reset email. Try again in a moment."),
    RESEND_CONFIRMATION("Couldn't send the confirmation email. Try again in a moment."),
    SET_PASSWORD("Couldn't save your new password. Try again in a moment."),
    SEND_PASSWORD_CODE("Couldn't send the code. Try again in a moment."),
    LOAD_PROFILE("Couldn't load your profile. Try again in a moment."),
    SAVE_PROFILE("Your changes were not saved. Try again in a moment."),
    DELETE_ACCOUNT("Your account was not deleted. Please try again or contact privacy@desmoinesinsider.com."),
    EXPORT_DATA("Could not export your data. Try again in a moment."),
    TWO_STEP("Couldn't check that code. Try again in a moment."),
    FINISH_SETUP("Couldn't save that. Try again in a moment."),
}

/**
 * Turns a failed account call into a sentence for the person looking at it.
 *
 * Decides from the machine code GoTrue sends, then the HTTP status, then the
 * exception type. It never returns Throwable.message: supabase-kt fills that
 * with the request URL and headers, including the bearer token (see
 * [SafeErrorText]). GoTrue versions without error_code are matched on the
 * error and description fields, which hold only what the server said.
 *
 * Wording follows src/lib/authErrorMessages.ts so both clients say the same
 * thing about the same failure.
 */
object AuthErrorMapper {

    data class AuthError(
        val message: String,
        val recoveryAction: RecoveryAction? = null,
    )

    enum class RecoveryAction {
        RESEND_VERIFICATION,
        FORGOT_PASSWORD,
        WAIT_AND_RETRY,
        CHECK_NETWORK,
        CONTACT_SUPPORT,
    }

    const val INVALID_CREDENTIALS = "invalid_credentials"
    const val EMAIL_NOT_CONFIRMED = "email_not_confirmed"
    const val MFA_CHALLENGE_EXPIRED = "mfa_challenge_expired"

    const val NETWORK_MESSAGE = "Couldn't reach Des Moines Insider. Check your connection and try again."
    const val WEAK_PASSWORD_MESSAGE =
        "Use at least 8 characters, with an uppercase letter, a lowercase letter, a number and a symbol, like ! or -."
    const val SESSION_EXPIRED_MESSAGE = "Your session has expired. Sign in again."

    fun map(error: Throwable, action: AuthAction): AuthError =
        when {
            isNetwork(error) -> AuthError(NETWORK_MESSAGE, RecoveryAction.CHECK_NETWORK)
            error is RestException -> mapRest(error, action)
            error is AuthException.NotConfigured -> AuthError(
                "This build can't reach Des Moines Insider. Contact support.",
                RecoveryAction.CONTACT_SUPPORT,
            )
            error is AuthException.NoUser -> AuthError(SESSION_EXPIRED_MESSAGE)
            error is ProfileNotSavedException -> AuthError(AuthAction.SAVE_PROFILE.fallback)
            else -> AuthError(action.fallback)
        }

    fun message(error: Throwable, action: AuthAction): String = map(error, action).message

    /** Whether the server said the email and password don't match. Nothing else counts toward the lockout. */
    fun isInvalidCredentials(error: Throwable): Boolean =
        (error as? RestException)?.let(::codeFrom) == INVALID_CREDENTIALS

    fun isEmailNotConfirmed(error: Throwable): Boolean =
        (error as? RestException)?.let(::codeFrom) == EMAIL_NOT_CONFIRMED

    /**
     * No answer came back. HttpRequestException is an IOException, and so are
     * ktor's request and connect timeouts.
     */
    fun isNetwork(error: Throwable): Boolean =
        error is IOException || error is TimeoutException || error is TimeoutCancellationException

    private fun mapRest(error: RestException, action: AuthAction): AuthError {
        byCode(codeFrom(error))?.let { return it }
        return when (error.statusCode) {
            401 -> AuthError(SESSION_EXPIRED_MESSAGE)
            429 -> tooMany
            else -> AuthError(action.fallback)
        }
    }

    private val tooMany = AuthError(
        "Too many attempts from this device. Wait a minute and try again.",
        RecoveryAction.WAIT_AND_RETRY,
    )

    private fun byCode(code: String?): AuthError? = when (code) {
        // Covers "no such account" too: GoTrue answers both the same way on
        // purpose, and a message that told them apart would say which
        // addresses have accounts.
        INVALID_CREDENTIALS, "user_not_found" -> AuthError(
            "That email and password don't match. Check for typos, or reset your password.",
            RecoveryAction.FORGOT_PASSWORD,
        )
        EMAIL_NOT_CONFIRMED -> AuthError(
            "Your account exists but the email address has not been confirmed yet. " +
                "Check your inbox and spam folder, or send yourself a new confirmation link.",
            RecoveryAction.RESEND_VERIFICATION,
        )
        "over_request_rate_limit" -> tooMany
        "over_email_send_rate_limit" -> AuthError(
            "We have sent several emails to this address recently. Wait a few minutes before asking for another.",
            RecoveryAction.WAIT_AND_RETRY,
        )
        "weak_password" -> AuthError(WEAK_PASSWORD_MESSAGE)
        "same_password" -> AuthError("The new password has to differ from your current one.")
        "user_already_exists", "email_exists" -> AuthError(
            "That address is already registered. Sign in instead, or reset your password if you have forgotten it.",
        )
        "user_banned" -> AuthError(
            "This account cannot be used right now. Contact support if you think that is wrong.",
            RecoveryAction.CONTACT_SUPPORT,
        )
        "insufficient_aal" -> AuthError(
            "Your account has two-step sign-in on. Sign out, sign in again and enter your code, then retry.",
        )
        "reauthentication_not_valid", "reauth_nonce_missing", "reauthentication_needed" ->
            AuthError("That code didn't match or has expired. Send a new one.")
        "mfa_verification_failed", "mfa_verification_rejected" ->
            AuthError("That code didn't match. Check your authenticator app and try again.")
        MFA_CHALLENGE_EXPIRED -> AuthError("That code expired. Enter the one showing now.")
        "signup_disabled", "email_provider_disabled" ->
            AuthError("New accounts are closed right now. Try again later.")
        "session_expired", "session_not_found", "refresh_token_not_found", "bad_jwt", "no_authorization" ->
            AuthError(SESSION_EXPIRED_MESSAGE)
        else -> null
    }

    /**
     * GoTrue's error_code, or the code its older text implies. Reads the error
     * and description fields only, never message.
     */
    private fun codeFrom(error: RestException): String? {
        SafeErrorText.codeOf(error)?.takeIf { byCode(it) != null }?.let { return it }
        // An edge function's or PostgREST's text says nothing about sign-in.
        if (error !is AuthRestException && error.statusCode !in 400..429) return null
        val said = "${error.error} ${error.description.orEmpty()}".lowercase()
        return when {
            "invalid login credentials" in said -> INVALID_CREDENTIALS
            "email not confirmed" in said -> EMAIL_NOT_CONFIRMED
            "user already registered" in said -> "user_already_exists"
            "password should" in said -> "weak_password"
            "rate limit" in said -> "over_request_rate_limit"
            else -> SafeErrorText.codeOf(error)
        }
    }
}
