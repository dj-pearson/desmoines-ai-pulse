package com.desmoines.aipulse.util

import com.desmoines.aipulse.data.repository.EventsRepository
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import java.time.Instant
import javax.inject.Inject
import javax.inject.Singleton

/**
 * Keeps set reminders true to their events. A reminder stores the start it was
 * set for, so without this an alarm goes off for a show that moved or was
 * called off.
 *
 * It always asks the server: the caches hold yesterday's answer, which would
 * put a corrected reminder back.
 */
@Singleton
class ReminderSync @Inject constructor(
    private val eventsRepository: EventsRepository,
    private val notifications: LocalNotificationService,
    private val networkMonitor: NetworkMonitor,
) {
    internal var nowMillis: () -> Long = { System.currentTimeMillis() }

    private val running = Mutex()
    private val checkedAt = mutableMapOf<String, Long>()

    private val _messages = MutableStateFlow<List<String>>(emptyList())

    /** Foreground changes that could not be posted as notifications, for MainScreen's snackbar. */
    val messages: StateFlow<List<String>> = _messages.asStateFlow()

    fun consumeMessage(message: String) = _messages.update { it - message }

    /** Every reminder, when the app comes to the front. */
    suspend fun onForeground() {
        check().forEach { change ->
            if (!notifications.postChange(change)) _messages.update { it + "${change.title}: ${change.message}" }
        }
    }

    /**
     * Reads the events behind the set reminders, or just [only], and applies
     * [ReminderReconciler]. Each reminder is read at most every 15 minutes and
     * never offline; one the server didn't answer for is kept and asked again.
     *
     * @return the changes the caller should show, each returned once ever
     */
    suspend fun check(only: String? = null): List<ReminderChange> = running.withLock {
        if (!networkMonitor.isConnected.value) return emptyList()
        val now = nowMillis()
        val due = notifications.activeReminders()
            .map { it.eventId }
            .filter { only == null || it == only }
            .filter { id -> checkedAt[id]?.let { now - it < CHECK_INTERVAL_MILLIS } != true }
        if (due.isEmpty()) return emptyList()

        val answers = eventsRepository.fetchEventsById(due)
        // Read again: one may have been cancelled by hand during the request.
        notifications.activeReminders()
            .filter { it.eventId in answers }
            .mapNotNull { record ->
                checkedAt[record.eventId] = now
                val event = answers[record.eventId]
                val decision = ReminderReconciler.decide(record, event, Instant.ofEpochMilli(now))
                when (decision) {
                    ReminderDecision.Keep -> return@mapNotNull null
                    is ReminderDecision.Cancel -> notifications.cancelReminder(record.eventId)
                    // The same event id is the same alarm, so this replaces it.
                    is ReminderDecision.Reschedule -> {
                        val moved = notifications.scheduleReminder(
                            eventId = record.eventId,
                            title = event!!.title,
                            venue = event.venue,
                            eventTimeMillis = decision.eventTimeMillis,
                            triggerAtMillis = decision.triggerAtMillis,
                            isDayOf = decision.isDayOf,
                        )
                        // Refused: say nothing that isn't so, and try again next time.
                        if (!moved) {
                            checkedAt.remove(record.eventId)
                            return@mapNotNull null
                        }
                    }
                }
                ReminderReconciler.change(record, event, decision)?.takeIf { notifications.rememberChange(it.key) }
            }
    }

    private companion object {
        const val CHECK_INTERVAL_MILLIS = 15 * 60 * 1000L
    }
}
