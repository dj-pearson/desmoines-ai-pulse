package com.desmoines.aipulse.ui.screens.profile

import com.desmoines.aipulse.data.model.UserProfile
import com.desmoines.aipulse.util.InterestCatalog
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive

/** Whether the profile form can be trusted to hold what the server holds. */
sealed interface ProfileLoadState {
    data object Loading : ProfileLoadState

    /** The row was read; the form matches it apart from unsaved edits. */
    data object Loaded : ProfileLoadState

    /** The account has no profile row yet. The first save creates it. */
    data object Missing : ProfileLoadState

    /** The row could not be read, so the form is hidden and can't be saved. */
    data object Failed : ProfileLoadState

    val canSave: Boolean get() = this is Loaded || this is Missing
}

/** The editable profile fields, as text. An empty string is "not set". */
data class ProfileDraft(
    val firstName: String = "",
    val lastName: String = "",
    val phone: String = "",
    val location: String = "",
    val interests: List<String> = emptyList(),
) {

    /**
     * The columns that differ from [saved], and nothing else. A cleared field is
     * an explicit null. An untouched field is absent, so a value another client
     * wrote since this form loaded survives.
     */
    fun patchFrom(saved: ProfileDraft): JsonObject {
        val patch = linkedMapOf<String, JsonElement>()
        fun text(column: String, value: String, before: String) {
            val now = value.trim()
            if (now != before.trim()) patch[column] = if (now.isEmpty()) JsonNull else JsonPrimitive(now)
        }
        text("first_name", firstName, saved.firstName)
        text("last_name", lastName, saved.lastName)
        text("phone", phone, saved.phone)
        text("location", location, saved.location)
        val ids = InterestCatalog.normalize(interests)
        if (ids.toSet() != saved.interests.toSet()) {
            patch["interests"] = if (ids.isEmpty()) JsonNull else JsonArray(ids.map(::JsonPrimitive))
        }
        return JsonObject(patch)
    }

    /**
     * This draft moved onto a newly read row: a field still equal to [before]
     * takes the [fresh] value, and an edited one keeps the edit.
     */
    fun rebase(before: ProfileDraft, fresh: ProfileDraft): ProfileDraft = ProfileDraft(
        firstName = if (firstName == before.firstName) fresh.firstName else firstName,
        lastName = if (lastName == before.lastName) fresh.lastName else lastName,
        phone = if (phone == before.phone) fresh.phone else phone,
        location = if (location == before.location) fresh.location else location,
        interests = if (interests.toSet() == before.interests.toSet()) fresh.interests else interests,
    )

    companion object {
        fun from(profile: UserProfile): ProfileDraft = ProfileDraft(
            firstName = profile.firstName.orEmpty(),
            lastName = profile.lastName.orEmpty(),
            phone = profile.phone.orEmpty(),
            location = profile.location.orEmpty(),
            interests = InterestCatalog.normalize(profile.interests),
        )
    }
}
