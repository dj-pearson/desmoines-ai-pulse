package com.desmoines.aipulse.data.remote

import com.desmoines.aipulse.util.PolicyVersions
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import kotlinx.serialization.json.putJsonObject

/**
 * An email sign-up as the form collected it. The form only builds one once
 * both required boxes are ticked, which is what lets [metadata] say so.
 */
data class SignUpRequest(
    val email: String,
    val password: String,
    val firstName: String? = null,
    val lastName: String? = null,
    val interests: List<String>? = null,
    /** "Email me about events and offers": optional, off unless ticked. */
    val marketingEmail: Boolean = false,
) {

    /**
     * raw_user_meta_data for the new user, in the shape web's Auth.tsx sends.
     *
     * handle_new_user reads names, interests and communication_preferences
     * from it, and record_signup_consent writes the consent_records rows from
     * `consent`. Doing it there means the record exists even when there is no
     * session to insert it with, which is the normal case with email
     * confirmation on.
     */
    fun metadata(acceptedAt: String): JsonObject = buildJsonObject {
        put("account_type", "personal")
        firstName?.let { put("first_name", it) }
        lastName?.let { put("last_name", it) }
        interests?.let { list -> put("interests", JsonArray(list.map(::JsonPrimitive))) }
        putJsonObject("communication_preferences") {
            put(CommunicationPreferences.EMAIL_NOTIFICATIONS, marketingEmail)
            put("sms_notifications", false)
            // The app doesn't ask at sign-up; the switch in Settings does.
            put(CommunicationPreferences.EVENT_RECOMMENDATIONS, false)
        }
        putJsonObject("consent") {
            put("terms_accepted", true)
            put("terms_accepted_at", acceptedAt)
            put("terms_version", PolicyVersions.TERMS)
            put("privacy_version", PolicyVersions.PRIVACY)
            put("at_least_13", true)
            put("email_marketing_consent", marketingEmail)
            put("sms_marketing_consent", false)
            put("personalization_consent", false)
        }
    }

    // The generated toString would print the password.
    override fun toString(): String = "SignUpRequest(marketingEmail=$marketingEmail)"
}
