package com.desmoines.aipulse.util

import com.desmoines.aipulse.data.model.Event

/**
 * Whether an event is still on. A port of eventStatusOf and splitTitleStatus in
 * supabase/functions/_shared/eventStatus.ts; EventStatusTest answers the same
 * eventStatusCases.json. Nothing said means scheduled.
 */
enum class EventStatus(val label: String?, val notice: String?) {
    SCHEDULED(null, null),
    CANCELLED("Cancelled", "This event has been cancelled, according to its listing."),
    POSTPONED(
        "Postponed",
        "This event has been postponed, according to its listing. The date below is the original one.",
    );

    val isCalledOff: Boolean get() = this != SCHEDULED

    data class TitleStatus(val status: EventStatus?, val title: String)

    private class Notice(val pattern: Regex, val status: Int, val title: Int)

    companion object {
        /** The row's own event_status first, then a notice in its title. */
        fun of(event: Event): EventStatus = when (event.eventStatus) {
            "scheduled" -> SCHEDULED
            "cancelled" -> CANCELLED
            "postponed" -> POSTPONED
            else -> splitTitle(event.title).status ?: SCHEDULED
        }

        // In capitals and set off by punctuation, or in brackets. Anything
        // looser reads a show called "Cancelled: A Comedy" as called off.
        private const val SEPARATOR = """(?:[:|]|/+|[-\u2013\u2014*]+)"""
        private val NOTICES = listOf(
            Notice(Regex("""^\s*[\[(]\s*(cancell?ed|postponed)\s*[\])][\s:-]*(\S.*)$""", RegexOption.IGNORE_CASE), 1, 2),
            Notice(Regex("""^\W*(CANCELL?ED|POSTPONED)\s*$SEPARATOR\s*(\w.*)$"""), 1, 2),
            Notice(Regex("""^(.*\S)\s*[\[(]\s*(cancell?ed|postponed)\s*[\])]\W*$""", RegexOption.IGNORE_CASE), 2, 1),
            Notice(Regex("""^(.*\w\W*?)\s*$SEPARATOR\s*(CANCELL?ED|POSTPONED)\W*$"""), 2, 1),
        )

        /** The status a title announces, and the title without the notice. */
        fun splitTitle(title: String): TitleStatus {
            for (notice in NOTICES) {
                val groups = notice.pattern.find(title)?.groupValues ?: continue
                val status = if (groups[notice.status].equals("postponed", ignoreCase = true)) POSTPONED else CANCELLED
                return TitleStatus(status, groups[notice.title].trim())
            }
            return TitleStatus(null, title)
        }
    }
}
