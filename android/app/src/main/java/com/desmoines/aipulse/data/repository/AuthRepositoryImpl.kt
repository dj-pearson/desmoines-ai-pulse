package com.desmoines.aipulse.data.repository

import com.desmoines.aipulse.util.AppLogger
import com.desmoines.aipulse.data.model.UserProfile
import com.desmoines.aipulse.data.remote.AuthRemoteDataSource
import com.desmoines.aipulse.data.remote.CommunicationPreferences
import com.desmoines.aipulse.data.remote.SignUpOutcome
import com.desmoines.aipulse.data.remote.SignUpRequest
import com.desmoines.aipulse.data.remote.TwoStepChallenge
import com.desmoines.aipulse.util.PasswordRecoveryGate
import com.desmoines.aipulse.util.PolicyVersions
import com.desmoines.aipulse.util.SafeErrorText
import com.desmoines.aipulse.util.SignOutCleaner
import com.desmoines.aipulse.util.suspendRunCatching
import dagger.Lazy
import io.github.jan.supabase.auth.SignOutScope
import io.github.jan.supabase.auth.status.SessionStatus
import kotlinx.coroutines.flow.Flow
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import javax.inject.Inject
import javax.inject.Singleton

/**
 * Repository implementation wrapping [AuthRemoteDataSource] with error handling.
 * Returns Result<T> for all operations following the same pattern as other repositories.
 */
@Singleton
class AuthRepositoryImpl @Inject constructor(
    private val remoteDataSource: AuthRemoteDataSource,
    // Lazy breaks the DI cycle (cleaner → swipe/ad services → AuthRepository).
    private val signOutCleaner: Lazy<SignOutCleaner>,
    private val passwordRecoveryGate: PasswordRecoveryGate,
) : AuthRepository {

    override val sessionStatus: Flow<SessionStatus>?
        get() = remoteDataSource.sessionStatus

    override val currentUserId: String?
        get() = remoteDataSource.currentUserId

    override suspend fun signIn(email: String, password: String): Result<Unit> =
        suspendRunCatching { remoteDataSource.signIn(email, password) }
            .onFailure { AppLogger.auth.warning("Sign in failed: ${SafeErrorText.describe(it)}") }

    override suspend fun signUp(request: SignUpRequest): Result<SignUpOutcome> =
        suspendRunCatching { remoteDataSource.signUp(request) }
            .onFailure { AppLogger.auth.warning("Sign up failed: ${SafeErrorText.describe(it)}") }

    override suspend fun resendSignUpConfirmation(email: String): Result<Unit> =
        suspendRunCatching { remoteDataSource.resendSignUpConfirmation(email) }
            .onFailure { AppLogger.auth.warning("Resend confirmation failed: ${SafeErrorText.describe(it)}") }

    override suspend fun signOut(scope: SignOutScope): Result<Unit> =
        suspendRunCatching { remoteDataSource.signOut(scope) }
            .onFailure { AppLogger.auth.warning("Sign out failed: ${SafeErrorText.describe(it)}") }
            // The remote call needs the token, so it runs before anything local
            // is wiped. It fails now only when this phone's session is still
            // there, and wiping saves and settings under a live session would
            // leave the account open with its data gone.
            .onSuccess {
                if (scope != SignOutScope.OTHERS) {
                    signOutCleaner.get().tearDown()
                    // Signing out is the other way off the set-new-password screen.
                    passwordRecoveryGate.clear()
                }
            }

    override suspend fun resetPassword(email: String): Result<Unit> =
        suspendRunCatching { remoteDataSource.resetPassword(email) }
            .onFailure { AppLogger.auth.warning("Reset password failed: ${SafeErrorText.describe(it)}") }

    override suspend fun updatePassword(newPassword: String, nonce: String?): Result<Unit> =
        suspendRunCatching { remoteDataSource.updatePassword(newPassword, nonce) }
            .onFailure { AppLogger.auth.warning("Update password failed: ${SafeErrorText.describe(it)}") }

    override suspend fun sendPasswordCode(): Result<Unit> =
        suspendRunCatching { remoteDataSource.sendPasswordCode() }
            .onFailure { AppLogger.auth.warning("Password code failed: ${SafeErrorText.describe(it)}") }

    override suspend fun startTwoStep(factorId: String): Result<TwoStepChallenge> =
        suspendRunCatching { remoteDataSource.startTwoStep(factorId) }
            .onFailure { AppLogger.auth.warning("Two-step challenge failed: ${SafeErrorText.describe(it)}") }

    override suspend fun verifyTwoStep(challenge: TwoStepChallenge, code: String): Result<Unit> =
        suspendRunCatching { remoteDataSource.verifyTwoStep(challenge, code) }
            .onFailure { AppLogger.auth.warning("Two-step code failed: ${SafeErrorText.describe(it)}") }

    override suspend fun signInWithGoogle(idToken: String): Result<Unit> =
        suspendRunCatching { remoteDataSource.signInWithGoogle(idToken) }
            .onFailure { AppLogger.auth.warning("Google sign in failed: ${SafeErrorText.describe(it)}") }

    override suspend fun signInWithApple(): Result<Unit> =
        suspendRunCatching { remoteDataSource.signInWithApple() }
            .onFailure { AppLogger.auth.warning("Apple sign in failed to start: ${SafeErrorText.describe(it)}") }

    override suspend fun fetchProfile(userId: String): Result<UserProfile?> =
        suspendRunCatching { remoteDataSource.fetchProfile(userId) }
            .onFailure { AppLogger.auth.warning("Fetch profile failed: ${SafeErrorText.describe(it)}") }

    override suspend fun createProfile(
        userId: String,
        email: String,
        firstName: String?,
        lastName: String?,
        interests: List<String>?,
    ): Result<Unit> =
        suspendRunCatching { remoteDataSource.createProfile(userId, email, firstName, lastName, interests) }
            .onFailure { AppLogger.auth.warning("Create profile failed: ${SafeErrorText.describe(it)}") }

    override suspend fun updateProfile(userId: String, patch: JsonObject): Result<UserProfile> =
        suspendRunCatching { remoteDataSource.updateProfile(userId, patch) }
            .onFailure { AppLogger.auth.warning("Update profile failed: ${SafeErrorText.describe(it)}") }

    override suspend fun isEmailMarketingAllowed(userId: String): Result<Boolean> =
        suspendRunCatching {
            CommunicationPreferences.isOptedIn(
                remoteDataSource.fetchCommunicationPreferences(userId),
                CommunicationPreferences.EMAIL_NOTIFICATIONS,
            )
        }.onFailure { AppLogger.auth.warning("Read email preference failed: ${SafeErrorText.describe(it)}") }

    override suspend fun setEmailMarketingAllowed(userId: String, allowed: Boolean): Result<Unit> =
        suspendRunCatching {
            remoteDataSource.setCommunicationPreference(
                userId,
                CommunicationPreferences.EMAIL_NOTIFICATIONS,
                allowed,
            )
            logConsent(
                userId,
                CommunicationPreferences.MARKETING_EMAIL_CONSENT_TYPE,
                allowed,
                CommunicationPreferences.EMAIL_NOTIFICATIONS,
            )
        }.onFailure { AppLogger.auth.warning("Write email preference failed: ${SafeErrorText.describe(it)}") }

    override suspend fun isPersonalizationEnabled(userId: String): Result<Boolean> =
        suspendRunCatching {
            CommunicationPreferences.isExplicitlyOn(
                remoteDataSource.fetchCommunicationPreferences(userId),
                CommunicationPreferences.EVENT_RECOMMENDATIONS,
            )
        }.onFailure { AppLogger.auth.warning("Read personalization preference failed: ${SafeErrorText.describe(it)}") }

    override suspend fun setPersonalizationEnabled(userId: String, enabled: Boolean): Result<Unit> =
        suspendRunCatching {
            remoteDataSource.setCommunicationPreference(
                userId,
                CommunicationPreferences.EVENT_RECOMMENDATIONS,
                enabled,
            )
            logConsent(
                userId,
                CommunicationPreferences.PERSONALIZATION_CONSENT_TYPE,
                enabled,
                CommunicationPreferences.EVENT_RECOMMENDATIONS,
            )
        }.onFailure { AppLogger.auth.warning("Write personalization preference failed: ${SafeErrorText.describe(it)}") }

    override suspend fun isWeeklyDigestEnabled(userId: String): Result<Boolean> =
        suspendRunCatching { remoteDataSource.fetchWeeklyDigestEnabled(userId) }
            .onFailure { AppLogger.auth.warning("Read weekly picks preference failed: ${SafeErrorText.describe(it)}") }

    override suspend fun setWeeklyDigestEnabled(userId: String, enabled: Boolean): Result<Unit> =
        suspendRunCatching {
            remoteDataSource.setWeeklyDigestEnabled(userId, enabled)
            logConsent(
                userId,
                CommunicationPreferences.MARKETING_EMAIL_CONSENT_TYPE,
                enabled,
                "weekly_digest_enabled",
            )
        }.onFailure { AppLogger.auth.warning("Write weekly picks preference failed: ${SafeErrorText.describe(it)}") }

    /**
     * Append the consent_records row for a setting that has already been saved.
     * A failed audit row is logged and not reported as a failed save, as on the
     * web (logConsent never throws): rolling the switch back would show the old
     * state while the server holds the new one. [key] says which switch it was,
     * since both email switches share a consent type.
     */
    private suspend fun logConsent(userId: String, consentType: String, granted: Boolean, key: String) {
        suspendRunCatching {
            remoteDataSource.recordConsent(
                userId,
                consentType,
                granted,
                metadata = mapOf("key" to JsonPrimitive(key)),
            )
        }.onFailure { AppLogger.auth.warning("Consent record failed: ${SafeErrorText.describe(it)}") }
    }

    override suspend fun hasAcceptedTerms(userId: String): Result<Boolean> =
        suspendRunCatching { remoteDataSource.hasAcceptedTerms(userId) }
            .onFailure { AppLogger.auth.warning("Terms check failed: ${SafeErrorText.describe(it)}") }

    // The same rows and email choice AuthCallback.tsx writes for a Google or
    // Apple sign-in.
    override suspend fun finishOAuthSetup(
        userId: String,
        marketingEmail: Boolean,
        personalization: Boolean,
    ): Result<Unit> =
        suspendRunCatching {
            val writer = "writer" to JsonPrimitive("oauth_finish_setup")
            // First, and not optional: the lifecycle emails read this key and
            // take a missing one as yes, so an unticked box has to be stored as
            // a "no" before the terms row stops us from asking again. Writing it
            // twice is harmless; the consent rows below are append-only.
            remoteDataSource.setCommunicationPreference(
                userId,
                CommunicationPreferences.EMAIL_NOTIFICATIONS,
                marketingEmail,
            )
            remoteDataSource.recordConsent(
                userId,
                CommunicationPreferences.TERMS_CONSENT_TYPE,
                granted = true,
                source = SIGNUP_SOURCE,
                policyVersion = PolicyVersions.TERMS,
                metadata = mapOf(
                    "privacy_version" to JsonPrimitive(PolicyVersions.PRIVACY),
                    "at_least_13" to JsonPrimitive(true),
                    writer,
                ),
            )
            // The log of both choices. The choices themselves can be changed in
            // Settings, so losing a row isn't a reason to ask for the terms again.
            listOf(
                CommunicationPreferences.MARKETING_EMAIL_CONSENT_TYPE to marketingEmail,
                CommunicationPreferences.PERSONALIZATION_CONSENT_TYPE to personalization,
            ).forEach { (type, granted) ->
                suspendRunCatching {
                    remoteDataSource.recordConsent(
                        userId, type, granted, source = SIGNUP_SOURCE, metadata = mapOf(writer),
                    )
                }.onFailure { AppLogger.auth.warning("Consent record failed: ${SafeErrorText.describe(it)}") }
            }
            suspendRunCatching {
                remoteDataSource.setCommunicationPreference(
                    userId,
                    CommunicationPreferences.EVENT_RECOMMENDATIONS,
                    personalization,
                )
            }.onFailure { AppLogger.auth.warning("Write personalization preference failed: ${SafeErrorText.describe(it)}") }
            Unit
        }.onFailure { AppLogger.auth.warning("Finish setup failed: ${SafeErrorText.describe(it)}") }

    override suspend fun checkAdminRole(userId: String): Result<Boolean> =
        suspendRunCatching { remoteDataSource.checkAdminRole(userId) }
            .onFailure { AppLogger.auth.warning("Admin role check failed: ${SafeErrorText.describe(it)}") }

    private companion object {
        const val SIGNUP_SOURCE = "signup"
    }
}
