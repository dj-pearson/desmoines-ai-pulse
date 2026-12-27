package com.desmoines.aipulse.data.remote

import kotlinx.serialization.SerialName
import kotlinx.serialization.Serializable

/** The columns that decide whether an event's page opens. */
@Serializable
data class EventListingRow(
    val id: String,
    @SerialName("is_merged") val isMerged: Boolean? = null,
    @SerialName("merged_into") val mergedInto: String? = null,
    @SerialName("is_hidden") val isHidden: Boolean? = null,
    @SerialName("archived_at") val archivedAt: String? = null,
)

/** What a link to one row should open. */
sealed interface EventListing {
    /** On the lists; open it. */
    data object Listed : EventListing

    /** The event happened and the archive sweep retired it; open it as a past event. */
    data object Archived : EventListing

    /** A duplicate; open the row that replaced it. */
    data class Merged(val survivorId: String) : EventListing

    /** Hidden by an admin, or merged with no survivor recorded. */
    data object Gone : EventListing

    companion object {
        /** Merge chains are short; this only stops a cycle in bad data. */
        const val MAX_MERGE_HOPS = 3

        /**
         * The web's classifyUnlisted (src/hooks/useEventBySlug.ts), with the
         * listed case added because this read doesn't pre-filter. Hidden wins
         * over everything: neither sweep overrides an admin.
         */
        fun classify(row: EventListingRow?): EventListing = when {
            row == null || row.isHidden == true -> Gone
            row.isMerged == true ->
                if (!row.mergedInto.isNullOrBlank() && row.mergedInto != row.id) Merged(row.mergedInto) else Gone
            !row.archivedAt.isNullOrBlank() -> Archived
            else -> Listed
        }
    }
}
