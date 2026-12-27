package com.desmoines.aipulse.util

import com.desmoines.aipulse.data.model.Event
import java.time.Instant
import java.time.LocalDate
import java.time.format.DateTimeFormatter

/**
 * One card per repeating event. A port of foldRepeats and moreDatesLabel in
 * src/components/events/eventsHubQuery.ts.
 */
object EventRepeats {

    data class Folded(
        val events: List<Event>,
        /** Kept row id -> the later Des Moines days folded into it. */
        val laterDays: Map<String, List<LocalDate>>,
        /** How many rows went into another card. */
        val foldedCount: Int,
    )

    /** The same name at the same place, or null when either is missing. */
    fun key(event: Event): String? {
        val title = titleSlug(event)
        val place = EventSlug.slugify(event.venue?.trim()?.ifEmpty { null } ?: event.location)
        return if (title.isEmpty() || place.isEmpty()) null else "$title|$place"
    }

    /** The title as a slug, without its "CANCELLED" notice. */
    fun titleSlug(event: Event): String = EventSlug.slugify(EventStatus.splitTitle(event.title).title)

    /**
     * The first row stays and later rows with the same name and place on
     * another day fold into it. Two rows on one day are separate showtimes and
     * both stay. A called-off row never folds and never hides a night that is
     * on, and a paid listing is never folded away.
     */
    fun fold(events: List<Event>, now: Instant = Instant.now()): Folded {
        class Head(val id: String, val day: LocalDate)

        val kept = mutableListOf<Event>()
        val heads = HashMap<String, Head>()
        val laterDays = LinkedHashMap<String, MutableList<LocalDate>>()
        for (event in events) {
            val key = key(event)
            val day = EventTimeText.desMoinesDay(event)
            if (key == null || day == null || event.status.isCalledOff || isSponsored(event, now)) {
                kept += event
                continue
            }
            val head = heads[key]
            if (head == null || head.day == day) {
                if (head == null) heads[key] = Head(event.id, day)
                kept += event
                continue
            }
            val days = laterDays.getOrPut(head.id) { mutableListOf() }
            if (day !in days) days += day
        }
        return Folded(kept, laterDays, events.size - kept.size)
    }

    /** The web's isSponsoredActive: a listing with no readable end date runs on. */
    private fun isSponsored(event: Event, now: Instant): Boolean {
        if (event.isSponsored != true) return false
        val until = event.sponsoredUntil?.let { Event.parseTimestamp(it) } ?: return true
        return until.toInstant().isAfter(now)
    }

    private const val NAMED_DAYS = 3
    private val DAY: DateTimeFormatter = DateTimeFormatter.ofPattern("MMM d", UiFormatLocale)

    /** "+3 more dates: Jan 14, Jan 21, Jan 28", naming three at most. */
    fun moreDatesLabel(days: List<LocalDate>): String {
        val named = days.take(NAMED_DAYS).joinToString(", ") { it.format(DAY) }
        val rest = if (days.size > NAMED_DAYS) " and more" else ""
        return "+${days.size} more ${if (days.size == 1) "date" else "dates"}: $named$rest"
    }
}
