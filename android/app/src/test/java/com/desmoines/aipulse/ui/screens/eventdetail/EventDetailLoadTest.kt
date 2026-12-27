package com.desmoines.aipulse.ui.screens.eventdetail

import com.desmoines.aipulse.data.model.Event
import com.desmoines.aipulse.data.remote.EntityNotFoundException
import com.desmoines.aipulse.data.repository.AuthRepository
import com.desmoines.aipulse.data.repository.EventsRepository
import com.desmoines.aipulse.util.LocalNotificationService
import com.desmoines.aipulse.util.NetworkMonitor
import com.desmoines.aipulse.util.ReminderChange
import com.desmoines.aipulse.util.ReminderSync
import io.mockk.coEvery
import io.mockk.coVerify
import io.mockk.coVerify
import io.mockk.every
import io.mockk.mockk
import io.mockk.verify
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.test.StandardTestDispatcher
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.advanceUntilIdle
import kotlinx.coroutines.test.resetMain
import kotlinx.coroutines.test.runTest
import kotlinx.coroutines.test.setMain
import org.junit.jupiter.api.AfterEach
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.BeforeEach
import org.junit.jupiter.api.Test
import java.io.IOException

@OptIn(ExperimentalCoroutinesApi::class)
class EventDetailLoadTest {

    private val dispatcher = StandardTestDispatcher()
    private val connected = MutableStateFlow(true)
    private val notifications = mockk<LocalNotificationService>(relaxed = true)
    private val repository = mockk<EventsRepository>()
    private val restaurants = mockk<com.desmoines.aipulse.data.repository.RestaurantsRepository>()
    private val reminderSync = mockk<ReminderSync> { coEvery { check(any()) } returns emptyList() }
    private var answer: suspend () -> Result<Event> = { Result.success(event) }
    private val event = Event(id = "e1", title = "Jazz Night", date = "2026-11-01T19:00:00Z")

    @BeforeEach
    fun setUp() {
        Dispatchers.setMain(dispatcher)
        coEvery { repository.fetchEvent(any()) } coAnswers { answer() }
        coEvery { repository.fetchOtherDates(any()) } returns Result.success(emptyList())
    }

    @AfterEach
    fun tearDown() = Dispatchers.resetMain()

    private fun TestScope.loaded(): EventDetailViewModel {
        val vm = EventDetailViewModel(
            repository, mockk(relaxed = true), mockk(relaxed = true),
            mockk<AuthRepository> { every { currentUserId } returns null },
            mockk(relaxed = true), notifications,
            mockk<NetworkMonitor> { every { isConnected } returns connected },
            reminderSync, restaurants,
        )
        vm.nowMillis = { java.time.Instant.parse("2026-09-24T20:30:00Z").toEpochMilli() }
        vm.loadEvent("e1")
        advanceUntilIdle()
        return vm
    }

    private val offline: suspend () -> Result<Event> = { Result.failure(IOException("timeout")) }

    @Test
    fun `an event the server doesn't have is not found and loses its reminder`() = runTest(dispatcher) {
        answer = { Result.failure(EntityNotFoundException("No event")) }
        assertEquals(EventDetailState.NotFound, loaded().state.value)
        verify(exactly = 1) { notifications.cancelReminder("e1") }
    }

    @Test
    fun `a failed request is not a missing event and keeps the reminder`() = runTest(dispatcher) {
        answer = offline
        assertEquals(EventDetailState.Failed, loaded().state.value)
        verify(exactly = 0) { notifications.cancelReminder(any()) }
    }

    @Test
    fun `retry goes back through loading to the event`() = runTest(dispatcher) {
        answer = offline
        val vm = loaded()
        answer = { Result.success(event) }
        vm.retry()
        assertEquals(EventDetailState.Loading, vm.state.value)
        advanceUntilIdle()
        assertEquals(EventDetailState.Loaded(event), vm.state.value)
    }

    @Test
    fun `a failure leaves the event on screen`() = runTest(dispatcher) {
        val vm = loaded()
        answer = offline
        vm.loadEvent("e1")
        advanceUntilIdle()
        assertEquals(EventDetailState.Loaded(event), vm.state.value)
    }

    @Test
    fun `coming back online loads a failed event and leaves a loaded one alone`() = runTest(dispatcher) {
        answer = offline
        val vm = loaded()
        connected.value = false
        advanceUntilIdle()
        answer = { Result.success(event) }
        connected.value = true
        advanceUntilIdle()
        assertEquals(EventDetailState.Loaded(event), vm.state.value)

        connected.value = false
        advanceUntilIdle()
        connected.value = true
        advanceUntilIdle()
        coVerify(exactly = 2) { repository.fetchEvent("e1") }
    }

    @Test
    fun `a slow first request cannot replace a newer one`() = runTest(dispatcher) {
        val gate = CompletableDeferred<Unit>()
        answer = { gate.await(); Result.failure(EntityNotFoundException("old answer")) }
        val vm = loaded()
        answer = { Result.success(event) }
        vm.loadEvent("e1")
        advanceUntilIdle()
        gate.complete(Unit)
        advanceUntilIdle()
        assertEquals(EventDetailState.Loaded(event), vm.state.value)
        verify(exactly = 0) { notifications.cancelReminder(any()) }
    }

    @Test
    fun `a reminder that followed its event says so and shows the new row`() = runTest(dispatcher) {
        val moved = event.copy(date = "2026-11-02T19:00:00Z")
        coEvery { reminderSync.check("e1") } coAnswers {
            answer = { Result.success(moved) }
            listOf(ReminderChange("e1", "Jazz Night", "Moved to Mon, Nov 2 at 1:00 PM. Reminder updated.", "k"))
        } andThen emptyList()
        val vm = loaded()
        assertEquals(EventDetailState.Loaded(moved), vm.state.value)
        assertEquals("Moved to Mon, Nov 2 at 1:00 PM. Reminder updated.", vm.reminderMessage.value)
    }

    @Test
    fun `other dates come with the event, and a failure only leaves them out`() = runTest(dispatcher) {
        coEvery { repository.fetchOtherDates(event) } returns Result.success(listOf(event.copy(id = "e2")))
        assertEquals(listOf("e2"), loaded().otherDates.value.map { it.id })

        coEvery { repository.fetchOtherDates(event) } returns Result.failure(IOException("timeout"))
        val vm = loaded()
        assertEquals(emptyList<Event>(), vm.otherDates.value)
        assertEquals(EventDetailState.Loaded(event), vm.state.value)
    }

    @Test
    fun `dinner is asked for only when the show leaves time for it`() = runTest(dispatcher) {
        coEvery { restaurants.fetchDinnerCandidates(any(), any()) } returns Result.failure(IOException("timeout"))
        assertEquals(null, loaded().dinner.value) // no coordinates
        coVerify(exactly = 0) { restaurants.fetchDinnerCandidates(any(), any()) }

        // 7:30 PM CDT, four and a half hours from now.
        val show = event.copy(date = "2026-09-25T00:30:00Z", latitude = 41.5875, longitude = -93.6235)
        answer = { Result.success(show) }
        val vm = loaded()
        coVerify(exactly = 1) { restaurants.fetchDinnerCandidates(41.5875, -93.6235) }
        assertEquals(null, vm.dinner.value, "a failure leaves the section out")
        assertEquals(EventDetailState.Loaded(show), vm.state.value)

        coEvery { restaurants.fetchDinnerCandidates(any(), any()) } returns Result.success(emptyList())
        assertEquals(emptyList<Any>(), loaded().dinner.value?.picks)
    }
}
