package com.desmoines.aipulse.data.repository

import com.desmoines.aipulse.data.model.UserProfile
import com.desmoines.aipulse.data.remote.SignUpOutcome
import com.desmoines.aipulse.data.remote.SignUpRequest
import com.desmoines.aipulse.data.remote.TwoStepChallenge
import io.github.jan.supabase.auth.SignOutScope
import io.github.jan.supabase.auth.status.SessionStatus
import kotlinx.coroutines.flow.Flow
import kotlinx.serialization.json.JsonObject

/**
 * Repository interface for authentication operations.
 * Mirrors iOS AuthService interface pattern.
 */
interface AuthRepository {

    /** Observe Supabase session status changes. */
    val sessionStatus: Flow<SessionStatus>?

    /** Current user ID from the active session, or null. */
    val currentUserId: String?

    /** Sign in with email and password. */
    suspend fun signIn(email: String, password: String): Result<Unit>

    /**
     * Create an account. Success says whether the user is signed in or has to
     * confirm their email first.
     */
    suspend fun signUp(request: SignUpRequest): Result<SignUpOutcome>

    /** Resend the sign-up confirmation email (not a password reset). */
    suspend fun resendSignUpConfirmation(email: String): Result<Unit>

    /**
     * Sign out. [SignOutScope.GLOBAL], the default, ends every session the
     * account has, as the web's Sign out does. LOCAL ends only this phone's
     * (the admin timeout, the lock screen, leaving the two-step prompt). Both
     * succeed without a connection. OTHERS keeps this phone signed in and
     * fails when the server can't be reached.
     */
    suspend fun signOut(scope: SignOutScope = SignOutScope.GLOBAL): Result<Unit>

    /** Send password reset email. */
    suspend fun resetPassword(email: String): Result<Unit>

    /**
     * Set a new password. A recovery session needs no [nonce]; any other
     * session sends the code from [sendPasswordCode].
     */
    suspend fun updatePassword(newPassword: String, nonce: String? = null): Result<Unit>

    /** Email the signed-in user the code a password change asks for. */
    suspend fun sendPasswordCode(): Result<Unit>

    /** Ask for a two-step challenge on [factorId]. */
    suspend fun startTwoStep(factorId: String): Result<TwoStepChallenge>

    /** Answer it. Success replaces the session, so [sessionStatus] emits again. */
    suspend fun verifyTwoStep(challenge: TwoStepChallenge, code: String): Result<Unit>

    /** Sign in with Google ID token. */
    suspend fun signInWithGoogle(idToken: String): Result<Unit>

    /**
     * Open Sign in with Apple in the browser. Success means the browser
     * opened; the session arrives later through the auth-callback link.
     */
    suspend fun signInWithApple(): Result<Unit>

    /** The profile row, null when there is none, or a failure when it couldn't be read. */
    suspend fun fetchProfile(userId: String): Result<UserProfile?>

    /** Create a new user profile. */
    suspend fun createProfile(
        userId: String,
        email: String,
        firstName: String?,
        lastName: String?,
        interests: List<String>?,
    ): Result<Unit>

    /**
     * Write only the changed columns in [patch] and return the stored row.
     * Matching no row is a failure.
     */
    suspend fun updateProfile(userId: String, patch: JsonObject): Result<UserProfile>

    /**
     * Whether marketing email is allowed for this user, read from the server.
     *
     * WEB-LEGAL-012: absence means opted IN, because every sender tests
     * `!== false`. A failed read returns the failure rather than a default, so a
     * caller never shows "opted out" it cannot back up.
     */
    suspend fun isEmailMarketingAllowed(userId: String): Result<Boolean>

    /** Persist the email opt-in/out into profiles.communication_preferences. */
    suspend fun setEmailMarketingAllowed(userId: String, allowed: Boolean): Result<Unit>

    /**
     * Whether "Personalized suggestions" is on for this account (XPLAT-016).
     * Opt-in: only an explicit true in communication_preferences counts, which
     * is what get_personalized_recommendations_v2 checks.
     */
    suspend fun isPersonalizationEnabled(userId: String): Result<Boolean>

    /**
     * Persist the switch into profiles.communication_preferences (merged,
     * never replaced) and log a personalization_ai consent_records row.
     */
    suspend fun setPersonalizationEnabled(userId: String, enabled: Boolean): Result<Unit>

    /** Whether the Sunday "Weekly picks" email is on. No stored row means off. */
    suspend fun isWeeklyDigestEnabled(userId: String): Result<Boolean>

    suspend fun setWeeklyDigestEnabled(userId: String, enabled: Boolean): Result<Unit>

    /** Whether the account has a record of accepting the terms. */
    suspend fun hasAcceptedTerms(userId: String): Result<Boolean>

    /**
     * Record what a Google or Apple sign-in didn't ask: age and terms, and the
     * two optional choices. Fails only when the terms record couldn't be
     * written.
     */
    suspend fun finishOAuthSetup(
        userId: String,
        marketingEmail: Boolean,
        personalization: Boolean,
    ): Result<Unit>

    /** Check if user has admin role. */
    suspend fun checkAdminRole(userId: String): Result<Boolean>
}
