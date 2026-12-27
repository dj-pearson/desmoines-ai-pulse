package com.desmoines.aipulse.ui.screens.home

import com.desmoines.aipulse.data.model.Event
import com.desmoines.aipulse.data.model.EventCategory
import com.desmoines.aipulse.data.model.SubscriptionTier
import com.desmoines.aipulse.data.remote.BillingService
import com.desmoines.aipulse.data.remote.EventsQuery
import com.desmoines.aipulse.data.remote.EventsResponse
import com.desmoines.aipulse.data.remote.RestaurantsResponse
import com.desmoines.aipulse.data.repository.EventsRepository
import com.desmoines.aipulse.data.repository.RestaurantsRepository
import com.desmoines.aipulse.util.LocationService
import com.desmoines.aipulse.util.NetworkMonitor
import com.desmoines.aipulse.util.SoftPaywallService
import io.mockk.coEvery
import io.mockk.every
import io.mockk.mockk
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.StandardTestDispatcher
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.advanceUntilIdle
import kotlinx.coroutines.test.resetMain
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import kotlinx.coroutines.test.setMain
import org.junit.jupiter.api.AfterEach
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.BeforeEach
import org.junit.jupiter.api.Test

@OptIn(ExperimentalCoroutinesApi::class)
class EventsViewModelTest {

    private data class Request(val query: EventsQuery, val forceRefresh: Boolean)

    private val dispatcher = StandardTestDispatcher()
    private val connected = MutableStateFlow(true)
    private val requests = mutableListOf<Request>()

    /** Answers each events request; a test swaps it to fail, delay or thin a page. */
    private var answer: suspend (EventsQuery) -> Result<EventsResponse> = { page(it, total = 90) }

    private val eventsRepository = mockk<EventsRepository>()
    private val restaurantsRepository = mockk<RestaurantsRepository>()
    private val networkMonitor = mockk<NetworkMonitor>()
    private val locationService = mockk<LocationService>(relaxed = true)
    private val billingService = mockk<BillingService>()

    @BeforeEach
    fun setUp() {
        Dispatchers.setMain(dispatcher)
        coEvery { eventsRepository.fetchEvents(any(), any()) } coAnswers {
            requests += Request(firstArg(), secondArg())
            answer(firstArg())
        }
        coEvery { eventsRepository.fetchFeaturedEvents(any(), any()) } returns Result.success(emptyList())
        coEvery { restaurantsRepository.fetchRestaurants(any()) } returns
            Result.success(RestaurantsResponse(emptyList(), 0, false))
        every { networkMonitor.isConnected } returns connected
        every { billingService.currentTier } returns MutableStateFlow(SubscriptionTier.FREE)
        every { locationService.userLocation } returns MutableStateFlow(null)
    }

    @AfterEach
    fun tearDown() = Dispatchers.resetMain()

    private fun event(n: Int) = Event(id = "e$n", title = "Event $n", date = "2026-11-01T19:00:00Z")

    private fun page(query: EventsQuery, total: Int, change: (Event) -> Event = { it }) = Result.success(
        EventsResponse(
            events = (query.offset until minOf(query.offset + query.limit, total)).map { change(event(it)) },
            totalCount = total,
            hasMore = query.offset + query.limit < total,
        ),
    )

    private fun TestScope.viewModel(): EventsViewModel {
        val vm = EventsViewModel(
            eventsRepository, restaurantsRepository, networkMonitor, locationService,
            mockk<SoftPaywallService>(relaxed = true), billingService,
        )
        vm.loadInitialData()
        advanceUntilIdle()
        return vm
    }

    private val lastQuery get() = requests.last().query

    @Test
    fun `a chip's query carries the stored category, not its label`() = runTest(dispatcher) {
        val vm = viewModel()
        vm.setSelectedCategory(EventCategory.FOOD)
        advanceUntilIdle()
        assertEquals("Food", lastQuery.category)
        vm.setSelectedCategory(EventCategory.ARTS)
        advanceUntilIdle()
        assertEquals("Arts", lastQuery.category)
    }

    @Test
    fun `refresh bypasses the cache and spins until the fetch answers`() = runTest(dispatcher) {
        val vm = viewModel()
        assertFalse(requests.single().forceRefresh)
        val gate = CompletableDeferred<Unit>()
        answer = { gate.await(); page(it, total = 90) }

        vm.refresh()
        testScheduler.advanceTimeBy(5_000)
        assertTrue(vm.isRefreshing.value, "the spinner used to stop after 300 ms whatever the fetch did")
        assertTrue(requests.last().forceRefresh)

        gate.complete(Unit)
        advanceUntilIdle()
        assertFalse(vm.isRefreshing.value)
    }

    @Test
    fun `coming back online refreshes past the cache`() = runTest(dispatcher) {
        viewModel()
        connected.value = false
        advanceUntilIdle()
        connected.value = true
        advanceUntilIdle()
        assertTrue(requests.last().forceRefresh)
    }

    @Test
    fun `free only is asked of the server for a free user`() = runTest(dispatcher) {
        val vm = viewModel()
        vm.setShowFreeOnly(true)
        advanceUntilIdle()
        assertTrue(lastQuery.freeOnly)
        assertEquals(30, vm.events.value.size, "the phone must not thin the server's answer again")
    }

    @Test
    fun `the filter badge counts each filter that does something`() = runTest(dispatcher) {
        val vm = viewModel()
        backgroundScope.launch { vm.uiState.collect {} }
        vm.setShowFreeOnly(true)
        vm.setSelectedCategory(EventCategory.MUSIC)
        vm.setMaxDistance(5.0)
        advanceUntilIdle()
        assertEquals(3, vm.uiState.value.activeFilterCount)
        vm.clearFilters()
        advanceUntilIdle()
        assertEquals(0, vm.uiState.value.activeFilterCount)
    }

    @Test
    fun `distance leaves out events with no coordinates and counts what it found`() = runTest(dispatcher) {
        every { locationService.haversineDistanceMiles(any(), any(), any(), any()) } answers { if (thirdArg<Double>() > 42.0) 40.0 else 2.0 }
        answer = { query ->
            page(query, total = 30) {
                when (it.id) {
                    "e0", "e1" -> it.copy(latitude = 41.59, longitude = -93.62)
                    "e2" -> it.copy(latitude = 42.5, longitude = -93.62)
                    else -> it
                }
            }
        }
        val vm = viewModel()
        backgroundScope.launch { vm.uiState.collect {} }
        vm.setMaxDistance(5.0)
        advanceUntilIdle()
        assertEquals(listOf("e0", "e1"), vm.events.value.map { it.id })
        assertEquals("2 within 5 miles", vm.uiState.value.countLabel)
    }

    private val offline = Result.failure<EventsResponse>(java.io.IOException("Unable to resolve host example.supabase.co"))

    private fun TestScope.watched(): EventsViewModel = viewModel().also { vm ->
        backgroundScope.launch { vm.uiState.collect {} }
        runCurrent() // advanceUntilIdle does not wait for the background scope
    }

    @Test
    fun `a filter change that fails keeps the rows and says they are the old ones`() = runTest(dispatcher) {
        val vm = watched()
        val gate = CompletableDeferred<Unit>()
        answer = { gate.await(); offline }
        vm.setSelectedCategory(EventCategory.MUSIC)
        runCurrent()
        assertTrue(vm.uiState.value.isRefiltering, "from the tap, not after the debounce")
        assertFalse(vm.uiState.value.loadsMoreOnScroll)

        gate.complete(Unit)
        advanceUntilIdle()
        val failed = vm.uiState.value
        assertEquals("Couldn't update. These are the results from before you changed the filter.", failed.errorMessage)
        assertEquals(30, failed.events.size)
        assertFalse(failed.isRefiltering)

        answer = { page(it, total = 4) }
        vm.refresh()
        advanceUntilIdle()
        val retried = vm.uiState.value
        assertEquals("Music", lastQuery.category)
        assertEquals(null, retried.errorMessage)
        assertEquals(4, retried.events.size)
        assertEquals(1, retried.resultsVersion)
        assertEquals("That's everything: 4 events", retried.endLabel)
    }

    @Test
    fun `a failed first load never shows the exception`() = runTest(dispatcher) {
        answer = { offline }
        val state = watched().uiState.value
        assertTrue(state.events.isEmpty())
        assertFalse(state.isLoading)
        assertEquals("Something went wrong. Check your connection and try again.", state.errorMessage)
    }

    @Test
    fun `a failed next page keeps the offset and waits for a tap`() = runTest(dispatcher) {
        val vm = watched()
        answer = { offline }
        vm.loadMore()
        advanceUntilIdle()
        assertTrue(vm.uiState.value.loadMoreFailed)
        assertFalse(vm.uiState.value.loadsMoreOnScroll, "or the list would ask again forever")
        assertEquals(30, vm.uiState.value.events.size)

        answer = { page(it, total = 90) }
        vm.loadMore()
        advanceUntilIdle()
        assertEquals(30, lastQuery.offset)
        assertEquals(60, vm.uiState.value.events.size)
        assertFalse(vm.uiState.value.loadMoreFailed)
        assertTrue(vm.uiState.value.loadsMoreOnScroll)
    }

    @Test
    fun `a second ask for the same page is ignored`() = runTest(dispatcher) {
        val vm = watched()
        vm.loadMore()
        vm.loadMore()
        advanceUntilIdle()
        assertEquals(listOf(0, 30), requests.map { it.query.offset })
    }

    @Test
    fun `a next page answered after a filter change is dropped`() = runTest(dispatcher) {
        val vm = watched()
        val gate = CompletableDeferred<Unit>()
        answer = { query ->
            if (query.category == null) gate.await()
            page(query, total = 90) { it.copy(id = "${query.category}-${it.id}") }
        }
        vm.loadMore()
        runCurrent()
        vm.setSelectedCategory(EventCategory.MUSIC)
        gate.complete(Unit)
        runCurrent()
        assertEquals(30, vm.uiState.value.events.size, "still the old page alone")
        advanceUntilIdle()
        assertEquals(30, vm.uiState.value.events.size)
        assertTrue(vm.uiState.value.events.all { it.id.startsWith("Music-") })
        assertFalse(vm.uiState.value.isLoadingMore)
    }

    @Test
    fun `pages with nothing in range stop after five and wait for the user`() = runTest(dispatcher) {
        val vm = watched()
        answer = { page(it, total = 900) } // no row carries coordinates
        vm.setMaxDistance(5.0)
        advanceUntilIdle()
        assertEquals(listOf(0, 30, 60, 90, 120), requests.drop(1).map { it.query.offset })
        assertTrue(vm.uiState.value.loadMorePaused)
        assertFalse(vm.uiState.value.loadsMoreOnScroll)

        vm.loadMore()
        advanceUntilIdle()
        assertEquals(11, requests.size)
        assertEquals(270, lastQuery.offset)
    }

    @Test
    fun `an empty page is passed over for the next one with a match`() = runTest(dispatcher) {
        val vm = watched()
        answer = { query ->
            page(query, total = 90) { if (it.id == "e31") it.copy(latitude = 41.59, longitude = -93.62) else it }
        }
        vm.setMaxDistance(5.0)
        advanceUntilIdle()
        assertEquals(listOf("e31"), vm.uiState.value.events.map { it.id })
        assertEquals("1 within 5 miles so far", vm.uiState.value.countLabel)
        assertTrue(vm.uiState.value.loadsMoreOnScroll)
    }

    /** Every row the same weekly night; row n is n days after November 1. */
    private fun nightly(event: Event) = event.copy(
        title = "Trivia Night",
        venue = "The Hall",
        date = java.time.OffsetDateTime.parse(event.date).plusDays(event.id.drop(1).toLong()).toString(),
    )

    @Test
    fun `a repeating event is one card with its other dates`() = runTest(dispatcher) {
        answer = { page(it, total = 5) { row -> if (row.id == "e2") row else nightly(row) } }
        val state = watched().uiState.value
        assertEquals(listOf("e0", "e2"), state.events.map { it.id })
        assertEquals(listOf(2, 4, 5), state.laterDays["e0"]?.map { it.dayOfMonth })
        assertEquals("5 upcoming dates", state.countLabel)
        assertEquals("That's everything: 2 events on 5 dates", state.endLabel)
    }

    @Test
    fun `a next page that only repeats what is listed is passed over`() = runTest(dispatcher) {
        answer = { page(it, total = 900) { row -> if (row.id == "e95") row else nightly(row) } }
        val vm = watched()
        assertEquals(1, vm.uiState.value.events.size)

        vm.loadMore()
        advanceUntilIdle()
        assertEquals(listOf(0, 30, 60, 90), requests.map { it.query.offset })
        assertEquals(listOf("e0", "e95"), vm.uiState.value.events.map { it.id })
        assertEquals(118, vm.uiState.value.laterDays["e0"]?.size, "every page read is counted, not only the last")
        assertTrue(vm.uiState.value.loadsMoreOnScroll)

        vm.loadMore()
        advanceUntilIdle()
        assertEquals(9, requests.size)
        assertTrue(vm.uiState.value.loadMorePaused, "five more pages of the same night wait for a tap")
    }

    @Test
    fun `a date, a search or a distance lists every date, and a category does not`() = runTest(dispatcher) {
        answer = { page(it, total = 5, ::nightly) }
        every { locationService.haversineDistanceMiles(any(), any(), any(), any()) } returns 1.0
        val vm = watched()
        suspend fun cards(change: () -> Unit): Int {
            vm.clearFilters()
            change()
            advanceUntilIdle()
            return vm.uiState.value.events.size
        }
        assertEquals(1, cards { vm.setSelectedCategory(EventCategory.MUSIC) })
        assertEquals(1, cards { vm.setShowFreeOnly(true) })
        assertEquals(5, cards { vm.setSearchText("trivia") })
        assertEquals("5 upcoming events", vm.uiState.value.countLabel)
        assertEquals(5, cards { vm.setSelectedDatePreset(com.desmoines.aipulse.data.model.DateFilterPreset.TODAY) })
        answer = { page(it, total = 5) { row -> nightly(row).copy(latitude = 41.59, longitude = -93.62) } }
        assertEquals(5, cards { vm.setMaxDistance(5.0) })
    }
}
