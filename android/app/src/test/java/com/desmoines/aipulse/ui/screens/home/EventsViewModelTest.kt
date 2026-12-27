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
}
