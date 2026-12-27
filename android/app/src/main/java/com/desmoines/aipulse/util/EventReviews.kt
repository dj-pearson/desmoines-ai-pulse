package com.desmoines.aipulse.util

import com.desmoines.aipulse.data.model.Event
import java.time.Instant

/** When an event's reviews open. iOS Event.reviewsClosedCopy, src/pages/EventDetails.tsx on the web. */
object EventReviews {

    /**
     * Why a review can't be written yet, or null when it can. An untimed event
     * counts from the start of its Des Moines day, because its stored hour is a
     * placeholder. A called-off event never took place.
     */
    fun closedCopy(event: Event, now: Instant = Instant.now()): String? {
        if (event.status.isCalledOff) return "No reviews. This event was called off."
        if (EventPastState.isPast(event, now)) return null
        val opens = if (event.hasSpecificTime) {
            event.parsedDate?.toInstant()
        } else {
            EventSlug.centralDate(event.date)?.atStartOfDay(EventSlug.CENTRAL)?.toInstant()
        }
        return if (opens != null && !opens.isAfter(now)) null else "No reviews yet. They open once the event has started."
    }
}
