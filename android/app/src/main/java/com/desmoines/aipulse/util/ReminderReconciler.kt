package com.desmoines.aipulse.util

import com.desmoines.aipulse.data.model.Event
import java.time.Instant

/** What a set reminder needs now that its event has been read again. */
internal sealed interface ReminderDecision {
    data object Keep : ReminderDecision
    data class Cancel(val reason: Reason) : ReminderDecision
    data class Reschedule(val eventTimeMillis: Long, val triggerAtMillis: Long, val isDayOf: Boolean) : ReminderDecision

    enum class Reason { CANCELLED, POSTPONED, OVER, GONE, TOO_SOON }
}

/** A change to tell the user about; [key] is the event and its new value, so it is told once. */
data class ReminderChange(val eventId: String, val title: String, val message: String, val key: String)

internal object ReminderReconciler {

    /**
     * [event] is null only when the server answered that there is none. A
     * request that failed is not a decision: the caller keeps the reminder.
     */
    fun decide(record: ReminderRecord, event: Event?, now: Instant): ReminderDecision {
        if (event == null) return ReminderDecision.Cancel(ReminderDecision.Reason.GONE)
        when (event.status) {
            EventStatus.CANCELLED -> return ReminderDecision.Cancel(ReminderDecision.Reason.CANCELLED)
            EventStatus.POSTPONED -> return ReminderDecision.Cancel(ReminderDecision.Reason.POSTPONED)
            EventStatus.SCHEDULED -> Unit
        }
        if (EventPastState.isPast(event, now)) return ReminderDecision.Cancel(ReminderDecision.Reason.OVER)

        val start = event.parsedDate?.toInstant()?.toEpochMilli() ?: return ReminderDecision.Keep
        val fireAt = EventReminderTiming.fireAtMillis(event) ?: return ReminderDecision.Keep
        val isDayOf = !event.hasSpecificTime
        val unchanged = start == record.eventTimeMillis && isDayOf == record.isDayOf &&
            event.venue.orEmpty().trim() == record.venue.orEmpty().trim()
        if (unchanged) return ReminderDecision.Keep
        // Nothing left to schedule, and the old alarm would fire for the old time.
        if (fireAt <= now.toEpochMilli()) return ReminderDecision.Cancel(ReminderDecision.Reason.TOO_SOON)
        return ReminderDecision.Reschedule(start, fireAt, isDayOf)
    }

    /** What to tell the user, or null for a change they needn't hear about. */
    fun change(record: ReminderRecord, event: Event?, decision: ReminderDecision): ReminderChange? {
        val (message, value) = when (decision) {
            ReminderDecision.Keep -> return null
            is ReminderDecision.Cancel -> when (decision.reason) {
                ReminderDecision.Reason.OVER -> return null
                ReminderDecision.Reason.CANCELLED -> "Cancelled, according to its listing. Reminder removed." to "cancelled"
                ReminderDecision.Reason.POSTPONED -> "Postponed, according to its listing. Reminder removed." to "postponed"
                ReminderDecision.Reason.GONE -> "No longer listed. Reminder removed." to "gone"
                ReminderDecision.Reason.TOO_SOON ->
                    "${whatChanged(record, event!!) ?: return null} That's too soon for a reminder, so it was removed." to
                        valueOf(event)
            }
            is ReminderDecision.Reschedule ->
                "${whatChanged(record, event!!) ?: return null} Reminder updated." to valueOf(event)
        }
        val title = event?.title ?: record.title
        return ReminderChange(record.eventId, EventStatus.splitTitle(title).title, message, "${record.eventId}|$value")
    }

    private fun valueOf(event: Event) = "${event.date}|${event.hasSpecificTime}|${event.venue.orEmpty().trim()}"

    /** Null when only a placeholder moved: a time nobody published has not changed. */
    private fun whatChanged(record: ReminderRecord, event: Event): String? {
        val day = EventTimeText.dayText(event, "EEE, MMM d") ?: return null
        val oldDay = EventSlug.centralDate(Instant.ofEpochMilli(record.eventTimeMillis).toString())
        val sameDay = oldDay == EventTimeText.desMoinesDay(event)
        val sameStart = event.parsedDate?.toInstant()?.toEpochMilli() == record.eventTimeMillis
        val time = EventTimeText.timeText(event).takeIf { event.hasSpecificTime }
        return when {
            time == null && sameDay && record.isDayOf -> venueChange(record, event)
            time == null && sameDay -> "Its time is now to be announced."
            time == null -> "Moved to $day, time to be announced."
            record.isDayOf && sameDay -> "Its time is set: $day at $time."
            sameStart -> venueChange(record, event)
            else -> "Moved to $day at $time."
        }
    }

    private fun venueChange(record: ReminderRecord, event: Event): String? {
        val venue = event.venue.orEmpty().trim()
        return when {
            venue == record.venue.orEmpty().trim() -> null
            venue.isEmpty() -> "Its venue is no longer listed."
            else -> "Now at $venue."
        }
    }
}
