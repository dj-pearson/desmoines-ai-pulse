package com.desmoines.aipulse.util

import io.github.jan.supabase.auth.status.SessionStatus
import io.github.jan.supabase.auth.user.UserSession
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import java.util.Base64
import javax.inject.Inject
import javax.inject.Singleton

/**
 * Whether a session still owes the authenticator code.
 *
 * GoTrue gives an account with two-step sign-in a working session after the
 * password alone; it is marked aal1 and the client is expected to ask for the
 * code. This app never asked, so two-step protected nothing here.
 *
 * Asked of the session itself on every Authenticated status, so there is no
 * second copy of the answer to fall out of step: entering the code replaces
 * the session with an aal2 one, supabase-kt emits it, and every listener gets
 * "no" for that one. supabase-kt's getAuthenticatorAssuranceLevel() makes the
 * same two checks but only for whatever session is current when it is called,
 * which need not be the one a listener was handed.
 *
 * Fails open, as the web does: a token this build can't read must not lock
 * someone out of an account they signed in to.
 */
@Singleton
class SecondFactorGate @Inject constructor() {

    fun isOwed(status: SessionStatus): Boolean =
        status is SessionStatus.Authenticated && isOwed(status.session)

    fun isOwed(session: UserSession): Boolean {
        if (totpFactorId(session) == null) return false
        return when (assuranceLevel(session.accessToken)) {
            null -> {
                AppLogger.auth.warning("Two-step state unreadable; continuing without the code")
                false
            }
            AAL2 -> false
            else -> true
        }
    }

    /** The verified authenticator-app factor to challenge, or null when two-step is off. */
    fun totpFactorId(session: UserSession): String? =
        session.user?.factors?.firstOrNull { it.isVerified && it.factorType == TOTP }?.id

    private fun assuranceLevel(accessToken: String): String? = runCatching {
        val payload = String(Base64.getUrlDecoder().decode(accessToken.split(".")[1].trimEnd('=')))
        Json.parseToJsonElement(payload).jsonObject["aal"]?.jsonPrimitive?.contentOrNull
    }.getOrNull()

    private companion object {
        const val AAL2 = "aal2"
        const val TOTP = "totp"
    }
}
