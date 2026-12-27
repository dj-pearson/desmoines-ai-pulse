package com.desmoines.aipulse.data.model

import com.desmoines.aipulse.util.EventSlug
import com.desmoines.aipulse.util.UiFormatLocale
import java.time.OffsetDateTime
import java.time.format.DateTimeFormatter
import kotlinx.serialization.SerialName
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive

// The words and rules here are src/lib/supportThread.ts's, so a request reads
// the same on both.

/** One support_messages row. */
@Serializable
data class SupportMessage(
    val id: String,
    /** user, agent, admin or system. */
    val sender: String,
    val body: String,
    val metadata: JsonElement? = null,
    @SerialName("created_at") val createdAt: String,
) {
    val isFromOwner: Boolean get() = sender == SENDER_USER

    val senderName: String
        get() = when (sender) {
            SENDER_USER -> "You"
            SENDER_AGENT -> "Support assistant"
            else -> "Des Moines Insider"
        }

    /**
     * The policy on support_messages hides the same rows. It is repeated here
     * because an admin's session reads every row through another policy, and
     * because a server without the newer policy still sends them.
     */
    val isVisibleToOwner: Boolean
        get() = sender != SENDER_SYSTEM && !flag("internal") && !flag("draft")

    private fun flag(key: String): Boolean =
        ((metadata as? JsonObject)?.get(key) as? JsonPrimitive)?.content == "true"

    companion object {
        const val SENDER_USER = "user"
        const val SENDER_AGENT = "agent"
        const val SENDER_SYSTEM = "system"
    }
}

/** One support_tickets row with its thread. */
@Serializable
data class SupportRequest(
    val id: String,
    val subject: String? = null,
    val body: String,
    val status: String,
    @SerialName("created_at") val createdAt: String,
    @SerialName("csat_score") val csatScore: Int? = null,
    val messages: List<SupportMessage> = emptyList(),
) {
    /** Only what the owner may see, oldest first. */
    fun forOwner(): SupportRequest = copy(
        messages = messages.filter { it.isVisibleToOwner }.sortedBy { instant(it.createdAt) },
    )

    /** "In-app chat: How do I..." is our label, not something they wrote. */
    val title: String
        get() = subject.orEmpty().replace(OUR_PREFIX, "").trim().ifEmpty { "Support request" }

    val isFinished: Boolean get() = status == "resolved" || status == "closed"

    val statusText: String
        get() = when {
            status == "resolved" -> "Resolved"
            status == "closed" -> "Closed"
            status == "awaiting_user" && messages.lastOrNull()?.isFromOwner == false -> "We replied"
            status == "escalated" -> "With our team"
            else -> "We have it"
        }

    /** When it was last answered, or that nobody has answered yet. */
    val activityText: String
        get() = messages.lastOrNull { !it.isFromOwner }?.let { "Last reply ${timeText(it.createdAt)}" }
            ?: "Sent ${timeText(createdAt)}, no reply yet"

    /** The thread, starting with the question even when only the ticket holds it. */
    val conversation: List<SupportMessage>
        get() = if (messages.any { it.isFromOwner }) messages
        else listOf(SupportMessage("opening", SupportMessage.SENDER_USER, body, createdAt = createdAt)) + messages

    companion object {
        /** support_messages_user_insert refuses a longer body. */
        const val MAX_REPLY_LENGTH = 4000

        private val OUR_PREFIX = Regex("^(In-app chat|Contact): ")
        private val TIME = DateTimeFormatter.ofPattern("MMM d, h:mm a", UiFormatLocale)

        private fun instant(raw: String) = runCatching { OffsetDateTime.parse(raw).toInstant() }.getOrNull()

        /** "Mar 1, 9:30 AM CT", or the raw value if it isn't a timestamp. */
        fun timeText(raw: String): String =
            instant(raw)?.atZone(EventSlug.CENTRAL)?.let { "${it.format(TIME)} CT" } ?: raw
    }
}

/** What support-csat-submit answered. */
@Serializable
data class SupportRatingResult(
    val alreadyRated: Boolean = false,
    val commentSaved: Boolean = false,
    val reEscalated: Boolean = false,
)
