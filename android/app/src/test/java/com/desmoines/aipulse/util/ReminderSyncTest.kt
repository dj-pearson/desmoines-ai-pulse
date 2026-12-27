package com.desmoines.aipulse.util

import com.desmoines.aipulse.data.model.Event
import com.desmoines.aipulse.data.repository.EventsRepository
import io.mockk.coEvery
import io.mockk.coVerify
import io.mockk.every
import io.mockk.mockk
import io.mockk.verify
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.test.runTest
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test
import java.time.Instant

class ReminderSyncTest {

    // Noon Central, Friday, January 2, 2026.
    private val now = Instant.parse("2026-01-02T18:00:00Z")

    // 7 PM Central, Friday, January 9.
    private val start = "2026-01-10T01:00:00Z"
    private val event = Event(id = "e", title = "Jazz Night", date = start, venue = "Noce")
    private val record = ReminderRecord("e", "Jazz Night", "Noce", Instant.parse(start).toEpochMilli())

    private fun decide(event: Event?, record: ReminderRecord = this.record) = ReminderReconciler.decide(record, event, now)
    private fun message(event: Event?, record: ReminderRecord = this.record) =
        ReminderReconciler.change(record, event, decide(event, record))?.message

    private fun reason(event: Event?) = (decide(event) as ReminderDecision.Cancel).reason

    // region decide

    @Test
    fun `an unchanged event keeps its reminder`() {
        assertEquals(ReminderDecision.Keep, decide(event))
        assertEquals(ReminderDecision.Keep, decide(event.copy(venue = " Noce ", price = "$20")))
        assertEquals(null, message(event))
    }

    @Test
    fun `called off, over and gone cancel it`() {
        assertEquals(ReminderDecision.Reason.CANCELLED, reason(event.copy(eventStatus = "cancelled")))
        assertEquals(ReminderDecision.Reason.POSTPONED, reason(event.copy(title = "Jazz Night (Postponed)")))
        assertEquals(ReminderDecision.Reason.OVER, reason(event.copy(date = "2025-12-20T01:00:00Z")))
        assertEquals(ReminderDecision.Reason.OVER, reason(event.copy(archivedAt = "2026-01-01T00:00:00Z")))
        assertEquals(ReminderDecision.Reason.GONE, reason(null))
        assertEquals("Cancelled, according to its listing. Reminder removed.", message(event.copy(eventStatus = "cancelled")))
        assertEquals("No longer listed. Reminder removed.", message(null))
        assertEquals(null, message(event.copy(date = "2025-12-20T01:00:00Z")))
    }

    @Test
    fun `a new start, a time taken away and a new venue reschedule it`() {
        val moved = event.copy(date = "2026-01-10T23:00:00Z")
        val movedStart = Instant.parse(moved.date).toEpochMilli()
        assertEquals(ReminderDecision.Reschedule(movedStart, movedStart - 3_600_000, false), decide(moved))
        assertEquals("Moved to Sat, Jan 10 at 5:00 PM. Reminder updated.", message(moved))

        val untimed = event.copy(date = "2026-01-10T01:31:58Z")
        val decision = decide(untimed) as ReminderDecision.Reschedule
        assertTrue(decision.isDayOf)
        assertEquals(Instant.parse("2026-01-09T15:00:00Z").toEpochMilli(), decision.triggerAtMillis)
        assertEquals("Its time is now to be announced. Reminder updated.", message(untimed))

        assertEquals("Now at Lefty's. Reminder updated.", message(event.copy(venue = "Lefty's")))
    }

    @Test
    fun `a time that gets published is told, a shifted placeholder is not`() {
        val tba = record.copy(eventTimeMillis = Instant.parse("2026-01-10T01:31:58Z").toEpochMilli(), isDayOf = true)
        assertEquals("Its time is set: Fri, Jan 9 at 7:00 PM. Reminder updated.", message(event, tba))
        val otherPlaceholder = tba.copy(eventTimeMillis = Instant.parse("2026-01-09T20:00:00Z").toEpochMilli())
        val stillTba = event.copy(date = "2026-01-10T01:31:58Z")
        assertTrue(decide(stillTba, otherPlaceholder) is ReminderDecision.Reschedule)
        assertEquals(null, message(stillTba, otherPlaceholder))
    }

    @Test
    fun `moved to within the hour cancels, since the old alarm would be wrong`() {
        val soon = event.copy(date = "2026-01-02T18:30:00Z")
        assertEquals(ReminderDecision.Reason.TOO_SOON, reason(soon))
        assertEquals(
            "Moved to Fri, Jan 2 at 12:30 PM. That's too soon for a reminder, so it was removed.",
            message(soon),
        )
    }

    // endregion

    // region sync

    private val connected = MutableStateFlow(true)
    private var records = listOf(record)
    private val told = mutableSetOf<String>()
    private var answers: Map<String, Event?> = mapOf("e" to event)
    private var canPost = true
    private var clock = now.toEpochMilli()

    private val repository = mockk<EventsRepository> { coEvery { fetchEventsById(any()) } answers { answers } }
    private val notifications = mockk<LocalNotificationService> {
        every { activeReminders() } answers { records }
        every { rememberChange(any()) } answers { told.add(firstArg()) }
        every { postChange(any()) } answers { canPost }
        every { cancelReminder(any()) } answers { records = records.filterNot { it.eventId == firstArg<String>() } }
        every { scheduleReminder(any(), any(), any(), any(), any(), any()) } answers {
            records = records.filterNot { it.eventId == firstArg<String>() } +
                ReminderRecord(firstArg(), secondArg(), thirdArg(), arg(3), arg(4), arg(5))
            true
        }
    }
    private val sync = ReminderSync(repository, notifications, mockk { every { isConnected } returns connected })
        .apply { nowMillis = { clock } }

    private fun later() { clock += 16 * 60_000 }
    private val moved = event.copy(date = "2026-01-10T23:00:00Z")

    @Test
    fun `a move replaces the alarm under the same id and is posted once`() = runTest {
        answers = mapOf("e" to moved)
        sync.onForeground()
        later()
        sync.onForeground()
        assertEquals(listOf("e"), records.map { it.eventId })
        assertEquals(Instant.parse(moved.date).toEpochMilli(), records.single().eventTimeMillis)
        verify(exactly = 1) { notifications.postChange(any()) }
        verify(exactly = 0) { notifications.cancelReminder(any()) }
        assertTrue(sync.messages.value.isEmpty())
    }

    @Test
    fun `the same change is never told twice, even if the reminder is set again`() = runTest {
        answers = mapOf("e" to event.copy(eventStatus = "cancelled"))
        assertEquals(1, sync.check().size)
        records = listOf(record)
        later()
        assertTrue(sync.check().isEmpty())
        assertTrue(records.isEmpty(), "told once, but still cancelled")
    }

    @Test
    fun `no answer keeps the reminder and is asked again at once`() = runTest {
        answers = emptyMap()
        assertTrue(sync.check().isEmpty())
        assertEquals(listOf(record), records)
        answers = mapOf("e" to moved)
        assertEquals(1, sync.check().size)
    }

    @Test
    fun `asks at most every 15 minutes, never offline, and not with nothing set`() = runTest {
        sync.check()
        sync.check(only = "e")
        coVerify(exactly = 1) { repository.fetchEventsById(listOf("e")) }
        later()
        connected.value = false
        sync.check()
        connected.value = true
        records = emptyList()
        sync.check()
        coVerify(exactly = 1) { repository.fetchEventsById(any()) }
    }

    @Test
    fun `with notifications off the change waits for the snackbar`() = runTest {
        canPost = false
        answers = mapOf("e" to moved)
        sync.onForeground()
        val message = "Jazz Night: Moved to Sat, Jan 10 at 5:00 PM. Reminder updated."
        assertEquals(listOf(message), sync.messages.value)
        sync.consumeMessage(message)
        assertTrue(sync.messages.value.isEmpty())
    }

    // endregion
}
