package com.desmoines.aipulse.data.remote

import com.desmoines.aipulse.util.AppLogger
import com.desmoines.aipulse.util.AuthCallbackRouter
import com.desmoines.aipulse.util.SafeErrorText
import io.github.jan.supabase.SupabaseClient
import io.github.jan.supabase.auth.OtpType
import io.github.jan.supabase.auth.SignOutScope
import io.github.jan.supabase.auth.auth
import io.github.jan.supabase.auth.providers.Apple
import io.github.jan.supabase.auth.providers.Google
import io.github.jan.supabase.auth.providers.builtin.Email
import io.github.jan.supabase.auth.providers.builtin.IDToken
import io.github.jan.supabase.auth.status.SessionStatus
import io.github.jan.supabase.postgrest.from
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.flow.Flow
import kotlinx.serialization.SerialName
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.JsonPrimitive
import io.github.jan.supabase.postgrest.query.Columns
import kotlinx.serialization.json.JsonObject
import com.desmoines.aipulse.data.model.UserProfile
import java.time.Instant
import javax.inject.Inject
import javax.inject.Singleton

/**
 * Remote data source for authentication operations.
 *
 * DOES NOT MIRROR iOS (XPLAT-003 AC4). The provider sets are:
 *
 *   web      email + apple + google
 *   Android  email + apple + google   (apple since XPLAT-012)
 *   iOS      email + apple            (no Google; XPLAT-003)
 *
 * Measured against auth.identities on 2026-08-23: 5 email-only, 3 apple-only,
 * 2 apple+google, 1 google-only. The three apple-only accounts could not reach
 * their account here before XPLAT-012; the one google-only account still
 * cannot on iOS. Counting raw_app_meta_data->>'provider' instead overstates
 * both gaps, because a linked apple+google user signs in fine everywhere.
 */
@Singleton
class AuthRemoteDataSource @Inject constructor(
    private val supabaseClient: SupabaseClient?,
) {

    /**
     * Observe session status changes from Supabase Auth.
     * Returns null flow if client is not configured.
     */
    val sessionStatus: Flow<SessionStatus>?
        get() = supabaseClient?.auth?.sessionStatus

    /**
     * The current user ID from the active session, or null.
     */
    val currentUserId: String?
        get() = try {
            supabaseClient?.auth?.currentUserOrNull()?.id
        } catch (e: Exception) {
            null
        }

    // MARK: - Email/Password Auth

    suspend fun signIn(email: String, password: String) {
        val client = supabaseClient ?: throw AuthException.NotConfigured
        client.auth.signInWith(Email) {
            this.email = email
            this.password = password
        }
    }

    suspend fun signUp(request: SignUpRequest): SignUpOutcome {
        val client = supabaseClient ?: throw AuthException.NotConfigured
        client.auth.signUpWith(Email) {
            this.email = request.email
            this.password = request.password
            // handle_new_user builds the profile from this metadata when no
            // session comes back, so it carries everything the form collected.
            this.data = request.metadata(acceptedAt = Instant.now().toString())
        }

        // No session is what email confirmation looks like, not a failure.
        return SignUpOutcome.resolve(
            email = request.email,
            sessionUserId = client.auth.currentUserOrNull()?.id,
        ) { userId ->
            createProfile(
                userId = userId,
                email = request.email,
                firstName = request.firstName,
                lastName = request.lastName,
                interests = request.interests,
            )
        }
    }

    /**
     * Resend the sign-up confirmation mail. This is GoTrue's /resend with
     * type=signup; it used to call resetPasswordForEmail, which mailed a
     * password reset to someone who had never confirmed the account.
     */
    suspend fun resendSignUpConfirmation(email: String) {
        val client = supabaseClient ?: throw AuthException.NotConfigured
        client.auth.resendEmail(OtpType.Email.SIGNUP, email)
    }

    /**
     * End the session. Always leaves this phone signed out unless the call was
     * cancelled or the stored session could not be deleted.
     *
     * supabase-kt tells the server first and rethrows when that fails, which
     * left the account open on this phone whenever there was no signal. The
     * local session is what "sign out" means to the person holding the phone,
     * so it goes either way. The server's copy then lives until the refresh
     * token expires or is revoked from another device.
     *
     * [SignOutScope.OTHERS] keeps this session and has nothing local to fall
     * back to, so it reports its failure.
     */
    suspend fun signOut(scope: SignOutScope) {
        val client = supabaseClient ?: throw AuthException.NotConfigured
        try {
            client.auth.signOut(scope)
        } catch (cancellation: CancellationException) {
            throw cancellation
        } catch (error: Exception) {
            if (scope == SignOutScope.OTHERS) throw error
            AppLogger.auth.warning(
                "Sign-out did not reach the server, so its session may stay valid until it expires: " +
                    SafeErrorText.describe(error)
            )
            client.auth.clearSession()
        }
    }

    /**
     * Mail a reset link that comes back to this app (AND-OVH-006). Without a
     * redirect GoTrue sent the link to the Site URL, so the reset finished on
     * the website and the app never saw it. The redirect lands on
     * AuthCallbackRouter as a Recovery callback; it must stay on the hosted
     * project's redirect allowlist, which iOS shares (same scheme).
     */
    suspend fun resetPassword(email: String) {
        val client = supabaseClient ?: throw AuthException.NotConfigured
        client.auth.resetPasswordForEmail(email, redirectUrl = RECOVERY_REDIRECT_URL)
    }

    /**
     * Set a new password for the signed-in user. A recovery session needs no
     * [nonce]; changing it from Account security sends the code
     * [sendPasswordCode] emailed.
     */
    suspend fun updatePassword(newPassword: String, nonce: String? = null) {
        val client = supabaseClient ?: throw AuthException.NotConfigured
        client.auth.updateUser {
            password = newPassword
            if (nonce != null) this.nonce = nonce
        }
    }

    /** Email the signed-in user the six-digit code a password change needs. */
    suspend fun sendPasswordCode() {
        val client = supabaseClient ?: throw AuthException.NotConfigured
        client.auth.reauthenticate()
    }

    // MARK: - Two-Step Sign-In

    suspend fun startTwoStep(factorId: String): TwoStepChallenge {
        val client = supabaseClient ?: throw AuthException.NotConfigured
        val challenge = client.auth.mfa.createChallenge(factorId)
        return TwoStepChallenge(
            factorId = factorId,
            id = challenge.id,
            expiresAtMillis = challenge.expiresAt.toEpochMilliseconds(),
        )
    }

    suspend fun verifyTwoStep(challenge: TwoStepChallenge, code: String) {
        val client = supabaseClient ?: throw AuthException.NotConfigured
        client.auth.mfa.verifyChallenge(challenge.factorId, challenge.id, code, saveSession = true)
    }

    // MARK: - Google Sign-In

    suspend fun signInWithGoogle(idToken: String) {
        val client = supabaseClient ?: throw AuthException.NotConfigured
        client.auth.signInWith(IDToken) {
            provider = Google
            this.idToken = idToken
        }
    }

    // MARK: - Apple Sign-In (XPLAT-012)

    /**
     * Start Sign in with Apple in the browser. Returns once the browser is
     * open, not once the user is signed in: Apple has no native SDK on
     * Android, so this is the same OAuth provider web uses (AuthContext
     * signInWithOAuth 'apple'), through the same Supabase Apple config.
     *
     * The client is PKCE (SupabaseClientProvider), so supabase-kt stores the
     * code verifier here and the browser comes back to
     * [AuthCallbackRouter.OAUTH_REDIRECT_URL] with a code. MainActivity
     * classifies that as AuthCallback.OAuth and exchanges it through the same
     * guarded path an email confirmation takes, so a refused code becomes a
     * message instead of a crash.
     *
     * An Apple account resolves to the same auth.users row, and so the same
     * profiles row, on every client: GoTrue keys the identity on Apple's
     * stable `sub`, not on the client that asked. No auth or session shape
     * changes.
     */
    suspend fun signInWithApple() {
        val client = supabaseClient ?: throw AuthException.NotConfigured
        client.auth.signInWith(Apple, redirectUrl = AuthCallbackRouter.OAUTH_REDIRECT_URL)
    }

    // MARK: - Profile Management

    /**
     * The profile row, or null when the account has none. A failed read
     * throws: it used to come back as null too, so a dropped connection looked
     * like an empty profile and the next save wrote those blanks over the
     * stored name, phone, location and interests.
     */
    suspend fun fetchProfile(userId: String): UserProfile? {
        val client = supabaseClient ?: throw AuthException.NotConfigured
        return client.from("profiles")
            .select {
                filter {
                    eq("user_id", userId)
                }
            }
            .decodeSingleOrNull<UserProfile>()
    }

    suspend fun createProfile(
        userId: String,
        email: String,
        firstName: String?,
        lastName: String?,
        interests: List<String>?,
    ) {
        val client = supabaseClient ?: throw AuthException.NotConfigured
        client.from("profiles")
            .insert(NewProfile(
                userId = userId,
                email = email,
                firstName = firstName,
                lastName = lastName,
                interests = interests,
            ))
    }

    /**
     * Write [patch] and return the row as stored. The patch holds only the
     * columns that changed (see ProfileDraft.patchFrom), so a field this
     * client never touched can't be overwritten.
     *
     * PostgREST answers 200 with no rows when the filter matched nothing or
     * RLS hid the row, and that used to be reported as saved.
     */
    suspend fun updateProfile(userId: String, patch: JsonObject): UserProfile {
        val client = supabaseClient ?: throw AuthException.NotConfigured
        return client.from("profiles")
            .update(patch) {
                select()
                filter {
                    eq("user_id", userId)
                }
            }
            .decodeSingleOrNull<UserProfile>()
            ?: throw ProfileNotSavedException()
    }

    // MARK: - Weekly Picks Email

    @Serializable
    private data class DigestRow(
        @SerialName("weekly_digest_enabled") val weeklyDigestEnabled: Boolean? = null,
    )

    @Serializable
    private data class DigestUpsert(
        @SerialName("user_id") val userId: String,
        @SerialName("weekly_digest_enabled") val weeklyDigestEnabled: Boolean,
    )

    /**
     * Whether the Sunday digest is on. No row means off: the sender selects
     * rows where weekly_digest_enabled is true. A failed read throws, so it is
     * never shown as off.
     */
    suspend fun fetchWeeklyDigestEnabled(userId: String): Boolean {
        val client = supabaseClient ?: throw AuthException.NotConfigured
        return client.from("user_email_preferences")
            .select(Columns.list("weekly_digest_enabled")) {
                filter { eq("user_id", userId) }
            }
            .decodeSingleOrNull<DigestRow>()
            ?.weeklyDigestEnabled == true
    }

    suspend fun setWeeklyDigestEnabled(userId: String, enabled: Boolean) {
        val client = supabaseClient ?: throw AuthException.NotConfigured
        client.from("user_email_preferences")
            .upsert(DigestUpsert(userId, enabled)) { onConflict = "user_id" }
    }

    // MARK: - Communication Preferences (WEB-LEGAL-012)

    @Serializable
    private data class CommPrefRow(
        @SerialName("communication_preferences") val communicationPreferences: JsonObject? = null,
    )

    @Serializable
    private data class CommPrefUpdate(
        @SerialName("communication_preferences") val communicationPreferences: JsonObject,
    )

    /**
     * The stored bag, or an empty one when the profile has never had preferences.
     *
     * THROWS rather than returning empty on failure, and the difference decides
     * whether a stored opt-out survives. An empty bag and a bag that could not be
     * read are indistinguishable to a caller that merges into them, and merging
     * into an empty bag is exactly the write that deleted the marketing key on
     * web. See CommunicationPreferences.
     */
    suspend fun fetchCommunicationPreferences(userId: String): JsonObject {
        val client = supabaseClient ?: throw AuthException.NotConfigured
        val row = client.from("profiles")
            .select(Columns.list("communication_preferences")) {
                filter { eq("user_id", userId) }
            }
            .decodeSingleOrNull<CommPrefRow>()
        return row?.communicationPreferences ?: JsonObject(emptyMap())
    }

    /**
     * Set one key in the bag, preserving every other key.
     *
     * The read is not an optimisation. Skipping it, or swallowing its failure,
     * turns one toggle into a destructive write across three unrelated features.
     */
    suspend fun setCommunicationPreference(userId: String, key: String, value: Boolean) {
        val client = supabaseClient ?: throw AuthException.NotConfigured
        val merged = CommunicationPreferences.merge(fetchCommunicationPreferences(userId), key, value)
        client.from("profiles")
            .update(CommPrefUpdate(communicationPreferences = merged)) {
                filter { eq("user_id", userId) }
            }
    }

    // MARK: - Consent Records (XPLAT-016)

    @Serializable
    private data class NewConsentRecord(
        @SerialName("user_id") val userId: String,
        @SerialName("consent_type") val consentType: String,
        val granted: Boolean,
        val source: String,
        val metadata: JsonObject,
        @SerialName("policy_version") val policyVersion: String? = null,
    )

    @Serializable
    private data class ConsentId(val id: Long)

    /** Whether the account has ever recorded accepting the terms. */
    suspend fun hasAcceptedTerms(userId: String): Boolean {
        val client = supabaseClient ?: throw AuthException.NotConfigured
        return client.from("consent_records")
            .select(Columns.list("id")) {
                filter {
                    eq("user_id", userId)
                    eq("consent_type", CommunicationPreferences.TERMS_CONSENT_TYPE)
                    eq("granted", true)
                }
                limit(1)
            }
            .decodeList<ConsentId>()
            .isNotEmpty()
    }

    /**
     * Append one consent_records row for the signed-in user, as the web's
     * logConsent does, so the consent history on /profile shows a flip made in
     * the app with its date. RLS allows the insert only when user_id is the
     * caller. Throws on failure; the repository decides that a failed log does
     * not undo the setting itself.
     */
    suspend fun recordConsent(
        userId: String,
        consentType: String,
        granted: Boolean,
        source: String = "profile_settings",
        policyVersion: String? = null,
        metadata: Map<String, JsonPrimitive> = emptyMap(),
    ) {
        val client = supabaseClient ?: throw AuthException.NotConfigured
        client.from("consent_records").insert(
            NewConsentRecord(
                userId = userId,
                consentType = consentType,
                granted = granted,
                source = source,
                metadata = JsonObject(metadata + ("platform" to JsonPrimitive("android"))),
                policyVersion = policyVersion,
            )
        )
    }

    // MARK: - Admin Check

    suspend fun checkAdminRole(userId: String): Boolean {
        val client = supabaseClient ?: return false

        // Check user_roles table first (matches web AuthContext pattern)
        try {
            val row = client.from("user_roles")
                .select {
                    filter {
                        eq("user_id", userId)
                    }
                }
                .decodeSingle<RoleRow>()
            return row.role == "admin" || row.role == "root_admin"
        } catch (cancellation: CancellationException) {
            throw cancellation
        } catch (_: Exception) {
            // user_roles lookup failed — fall through to profile check
        }

        // Fallback: check profiles table. Not being able to read it means not
        // admin; fetchProfile throws for that now, and this answer must not.
        val profile = try {
            fetchProfile(userId)
        } catch (cancellation: CancellationException) {
            throw cancellation
        } catch (error: Exception) {
            AppLogger.auth.warning("Role fallback read failed: ${SafeErrorText.describe(error)}")
            null
        }
        if (profile != null) {
            val role = profile.userRole
            return role == "admin" || role == "root_admin"
        }

        return false
    }

    // MARK: - Helper Models

    @Serializable
    private data class NewProfile(
        @SerialName("user_id") val userId: String,
        val email: String,
        @SerialName("first_name") val firstName: String?,
        @SerialName("last_name") val lastName: String?,
        val interests: List<String>?,
    )

    @Serializable
    private data class RoleRow(val role: String)

    companion object {
        /** Where a password-reset email sends the user back to. */
        const val RECOVERY_REDIRECT_URL = "com.desmoines.aipulse://auth-callback?flow=recovery"
    }
}

/**
 * Auth-specific exceptions matching iOS AuthService.AuthError.
 */
sealed class AuthException(message: String) : Exception(message) {
    data object NotConfigured : AuthException("Supabase is not configured. Please contact support.")
    data object InvalidToken : AuthException("Invalid authentication token.")
    data object NoUser : AuthException("No user session found.")
}

/** An open two-step challenge. GoTrue refuses a code for one that has expired. */
data class TwoStepChallenge(val factorId: String, val id: String, val expiresAtMillis: Long)

/** An update matched no profile row, so nothing was stored. */
class ProfileNotSavedException : Exception("The profile update matched no row.")
