package com.desmoines.aipulse.ui.screens.restaurants

import android.location.Location
import com.desmoines.aipulse.data.model.DishMatch
import com.desmoines.aipulse.data.model.Restaurant
import com.desmoines.aipulse.data.model.RestaurantArea
import com.desmoines.aipulse.data.model.RestaurantDiet
import com.desmoines.aipulse.data.model.RestaurantSortOption
import com.desmoines.aipulse.data.model.SubscriptionTier
import com.desmoines.aipulse.data.remote.BillingService
import com.desmoines.aipulse.data.remote.FavoritesException
import com.desmoines.aipulse.data.remote.RestaurantQueryBuilder
import com.desmoines.aipulse.data.remote.RestaurantsQuery
import com.desmoines.aipulse.data.remote.RestaurantsResponse
import com.desmoines.aipulse.data.repository.AuthRepository
import com.desmoines.aipulse.data.repository.FavoritesRepository
import com.desmoines.aipulse.data.repository.FavoritesState
import com.desmoines.aipulse.data.repository.RestaurantsRepository
import com.desmoines.aipulse.util.DeepLinkHandler
import com.desmoines.aipulse.util.LocationService
import com.desmoines.aipulse.util.NetworkMonitor
import io.mockk.coEvery
import io.mockk.coVerify
import io.mockk.every
import io.mockk.mockk
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.test.StandardTestDispatcher
import kotlinx.coroutines.test.advanceTimeBy
import kotlinx.coroutines.test.advanceUntilIdle
import kotlinx.coroutines.test.resetMain
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import kotlinx.coroutines.test.setMain
import kotlinx.serialization.json.Json
import org.junit.jupiter.api.AfterEach
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.BeforeEach
import org.junit.jupiter.api.Test
import java.io.IOException
import java.time.Instant

/** The Dining tab's list: what it claims while loading, how it pages, filters and searches. */
@OptIn(ExperimentalCoroutinesApi::class)
class RestaurantsViewModelTest {

    private val dispatcher = StandardTestDispatcher()
    private val repository = mockk<RestaurantsRepository>()
    private val connected = MutableStateFlow(true)
    private val location = mockk<LocationService>()
    private val deepLinks = DeepLinkHandler()
    private val savedIds = MutableStateFlow<Set<String>>(emptySet())
    private val favorites = mockk<FavoritesRepository>()
    private val auth = mockk<AuthRepository>()
    private val noon = Instant.parse("2026-12-20T18:00:00Z")

    private val daily = Json.parseToJsonElement(
        """{"timeZone":"America/Chicago","periods":[""" + (0..6).joinToString(",") {
            """{"open":{"day":$it,"hour":11,"minute":0},"close":{"day":$it,"hour":22,"minute":0}}"""
        } + "]}",
    )

    private fun places(range: IntRange, open: Boolean = false) =
        range.map { Restaurant(id = "r$it", name = "Place $it", hoursJson = daily.takeIf { open }) }

    private fun page(rows: List<Restaurant>, total: Int, hasMore: Boolean) =
        Result.success(RestaurantsResponse(rows, total, hasMore))

    /** Answers every list request; tests replace it. */
    private var answer: suspend (RestaurantsQuery) -> Result<RestaurantsResponse> = { page(places(1..3), 3, false) }
    private val asked = mutableListOf<RestaurantsQuery>()

    @BeforeEach
    fun setup() {
        Dispatchers.setMain(dispatcher)
        coEvery { repository.fetchRestaurants(any(), any()) } coAnswers {
            asked += firstArg<RestaurantsQuery>()
            answer(firstArg())
        }
        coEvery { repository.cachedRestaurants(any()) } returns null
        coEvery { repository.fetchAvailableCuisines() } returns Result.success(listOf("Thai"))
        coEvery { repository.fuzzySearchRestaurants(any(), any()) } returns Result.success(emptyList())
        coEvery { repository.searchDishes(any(), any()) } returns Result.success(null)
        every { location.hasLocationPermission() } returns false
        every { favorites.restaurantFavoriteIds } returns savedIds
        coEvery { favorites.loadFavorites(any()) } returns Result.success(FavoritesState())
        every { auth.currentUserId } returns "me"
    }

    @AfterEach
    fun tearDown() = Dispatchers.resetMain()

    private fun vm(): RestaurantsViewModel {
        val network = mockk<NetworkMonitor>()
        every { network.isConnected } returns connected
        val billing = mockk<BillingService>()
        every { billing.currentTier } returns MutableStateFlow(SubscriptionTier.FREE)
        return RestaurantsViewModel(repository, network, billing, deepLinks, location, favorites, auth).also { it.clock = { noon } }
    }

    private val RestaurantsViewModel.now get() = uiState.value
    private fun RestaurantsScreenState.ids() = restaurants.map { it.id }

    // region Loading

    @Test
    fun `it says loading, never none found, until the first answer`() = runTest(dispatcher) {
        val gate = CompletableDeferred<Unit>()
        answer = { gate.await(); page(emptyList(), 0, false) }
        val vm = vm()
        assertTrue(vm.now.isLoading)
        vm.loadInitialData()
        runCurrent()
        assertTrue(vm.now.isLoading)
        assertFalse(vm.now.isEmptyResult)
        gate.complete(Unit)
        advanceUntilIdle()
        assertFalse(vm.now.isLoading)
        assertTrue(vm.now.isEmptyResult)
    }

    @Test
    fun `starting up shows the saved page and asks the server once, for real`() = runTest(dispatcher) {
        coEvery { repository.cachedRestaurants(any()) } returns RestaurantsResponse(places(1..2), 45, true)
        answer = { delay(100); page(places(5..6), 45, true) }
        val vm = vm()
        vm.loadInitialData()
        runCurrent()
        assertEquals(listOf("r1", "r2"), vm.now.ids())
        assertFalse(vm.now.isLoading)
        advanceUntilIdle()
        assertEquals(listOf("r5", "r6"), vm.now.ids())
        coVerify(exactly = 1) { repository.fetchRestaurants(any(), true) }
        coVerify(exactly = 0) { repository.fetchRestaurants(any(), false) }
    }

    @Test
    fun `pull to refresh skips the cache`() = runTest(dispatcher) {
        val vm = vm()
        vm.loadInitialData()
        advanceUntilIdle()
        vm.refresh()
        advanceUntilIdle()
        assertFalse(vm.now.isRefreshing)
        coVerify(exactly = 2) { repository.fetchRestaurants(any(), true) }
    }

    @Test
    fun `offline a refresh keeps the longer list on screen and says so`() = runTest(dispatcher) {
        answer = { q -> page(places(q.offset + 1..q.offset + 30), 90, true) }
        val vm = vm()
        vm.loadInitialData()
        advanceUntilIdle()
        vm.loadMoreIfNeeded(29)
        advanceUntilIdle()
        answer = { Result.success(RestaurantsResponse(places(1..30), 90, true, isStale = true)) }
        vm.refresh()
        advanceUntilIdle()
        assertEquals(60, vm.now.restaurants.size)
        assertEquals(RestaurantsViewModel.STALE_ROWS, vm.now.errorMessage)
    }

    @Test
    fun `cuisines recover after a failure when the connection returns`() = runTest(dispatcher) {
        coEvery { repository.fetchAvailableCuisines() } returns Result.failure(IOException()) andThen
            Result.success(listOf("Thai"))
        val vm = vm()
        vm.loadInitialData()
        advanceUntilIdle()
        assertEquals(CuisinesState.Failed, vm.now.cuisines)
        connected.value = false
        runCurrent()
        connected.value = true
        advanceUntilIdle()
        assertEquals(CuisinesState.Ready(listOf("Thai")), vm.now.cuisines)
    }

    // endregion

    // region Paging

    @Test
    fun `an overlapping page appends only new rows and moves on by what the server sent`() = runTest(dispatcher) {
        answer = { q ->
            when (q.offset) {
                0 -> page(places(1..30), 70, true)
                30 -> page(places(25..54), 70, true)
                else -> page(places(55..64), 70, false)
            }
        }
        val vm = vm()
        vm.loadInitialData()
        advanceUntilIdle()
        vm.loadMoreIfNeeded(29)
        advanceUntilIdle()
        assertEquals((1..54).map { "r$it" }, vm.now.ids())
        assertNull(vm.now.errorMessage)
        vm.loadMoreIfNeeded(53)
        advanceUntilIdle()
        assertEquals(listOf(0, 30, 60), asked.map { it.offset })
        assertEquals(1, asked.map { it.rotationSeed }.toSet().size)
        assertFalse(vm.now.hasMore)
    }

    @Test
    fun `a page with nothing new loads the next one`() = runTest(dispatcher) {
        answer = { q -> if (q.offset < 60) page(places(1..30), 90, true) else page(places(31..60), 90, false) }
        val vm = vm()
        vm.loadInitialData()
        advanceUntilIdle()
        vm.loadMoreIfNeeded(29)
        advanceUntilIdle()
        assertEquals(60, vm.now.restaurants.size)
    }

    @Test
    fun `a failed next page waits for Retry and then resumes where it stopped`() = runTest(dispatcher) {
        answer = { q -> if (q.offset == 0) page(places(1..30), 45, true) else Result.failure(IOException()) }
        val vm = vm()
        vm.loadInitialData()
        advanceUntilIdle()
        vm.loadMoreIfNeeded(29)
        advanceUntilIdle()
        vm.loadMoreIfNeeded(29)
        advanceUntilIdle()
        assertEquals(2, asked.size, "a failed page must not retry itself in a loop")
        assertEquals(RestaurantsViewModel.NEXT_PAGE_FAILED, vm.now.errorMessage)
        answer = { page(places(31..45), 45, false) }
        vm.retry()
        advanceUntilIdle()
        assertEquals(45, vm.now.restaurants.size)
        assertNull(vm.now.errorMessage)
    }

    // endregion

    // region Filters

    @Test
    fun `a filter change marks the rows at once, before the pause`() = runTest(dispatcher) {
        val vm = vm()
        vm.loadInitialData()
        advanceUntilIdle()
        vm.setFilters(RestaurantFilters(areas = setOf(RestaurantArea.ANKENY)))
        assertTrue(vm.now.isRefiltering)
        assertNull(vm.now.countText)
        advanceUntilIdle()
        assertFalse(vm.now.isRefiltering)
        assertEquals(setOf(RestaurantArea.ANKENY), asked.last().areas)
    }

    @Test
    fun `a failed refilter keeps the rows, says so, and stops paging them`() = runTest(dispatcher) {
        answer = { page(places(1..30), 90, true) }
        val vm = vm()
        vm.loadInitialData()
        advanceUntilIdle()
        answer = { Result.failure(IOException()) }
        vm.setFilters(RestaurantFilters(minRating = 4.5))
        advanceUntilIdle()
        assertEquals(30, vm.now.restaurants.size)
        assertEquals("Couldn't update. Showing earlier results.", vm.now.errorMessage)
        assertFalse(vm.now.isRefiltering)
        assertFalse(vm.now.hasMore)
    }

    @Test
    fun `each filter counts once and has a chip that removes it`() {
        val filters = RestaurantFilters(
            cuisines = setOf("Thai", "Pho"), diets = setOf(RestaurantDiet.VEGAN), minRating = 4.0, newOpenings = true,
        )
        val state = RestaurantsScreenState(filters = filters, searchText = "x", showOpenNowOnly = true)
        assertEquals(6, state.activeFilterCount)
        assertEquals(listOf("New & coming soon", "Mentions vegan", "4+ stars", "Pho", "Thai"), filters.chips.map { it.first })
        assertEquals(setOf("Thai"), filters.chips[3].second.cuisines)
    }

    @Test
    fun `a landing link sets its filter alone, once, in one request`() = runTest(dispatcher) {
        deepLinks.publish(
            DeepLinkHandler.Destination.RestaurantsFiltered(DeepLinkHandler.RestaurantFilterLink.NewOpenings),
        )
        val vm = vm()
        runCurrent()
        vm.loadInitialData()
        advanceUntilIdle()
        assertEquals(RestaurantFilters(newOpenings = true), vm.now.filters)
        assertNull(deepLinks.pendingRestaurantFilter.value)
        assertEquals(listOf(RestaurantQueryBuilder.OPENING_STATUSES), asked.map { it.statuses })

        deepLinks.publish(
            DeepLinkHandler.Destination.RestaurantsFiltered(
                DeepLinkHandler.RestaurantFilterLink.Diet(RestaurantDiet.VEGAN),
            ),
        )
        advanceUntilIdle()
        assertEquals(RestaurantFilters(diets = setOf(RestaurantDiet.VEGAN)), vm.now.filters)
    }

    @Test
    fun `a dietary link with no diet opens the sheet and keeps the list`() = runTest(dispatcher) {
        deepLinks.publish(
            DeepLinkHandler.Destination.RestaurantsFiltered(DeepLinkHandler.RestaurantFilterLink.ChooseDiet),
        )
        val vm = vm()
        advanceUntilIdle()
        assertTrue(vm.now.openFilterSheet)
        vm.onFilterSheetOpened()
        assertFalse(vm.now.openFilterSheet)
    }

    // endregion

    // region Open now

    @Test
    fun `open now reads five more pages and stops, then Check more goes on`() = runTest(dispatcher) {
        answer = { q -> page(places(q.offset + 1..q.offset + 30), 900, true) }
        val vm = vm()
        vm.loadInitialData()
        advanceUntilIdle()
        vm.toggleOpenNowOnly()
        assertTrue(vm.now.isCheckingMore)
        assertFalse(vm.now.isEmptyResult)
        advanceUntilIdle()
        assertEquals(6, asked.size)
        assertEquals("0 open now of 180 checked", vm.now.countText)
        assertTrue(vm.now.isEmptyResult)
        assertTrue(vm.now.canCheckMore)
        assertEquals(
            "We checked 180 restaurants and found none open now. 180 of them list no hours.",
            vm.now.emptyMessage,
        )
        vm.startOpenNowFill()
        advanceUntilIdle()
        assertEquals(11, asked.size)
    }

    @Test
    fun `open now stops once ten places are open`() = runTest(dispatcher) {
        answer = { q -> page(places(q.offset + 1..q.offset + 30, open = q.offset == 30), 900, true) }
        val vm = vm()
        vm.loadInitialData()
        advanceUntilIdle()
        vm.toggleOpenNowOnly()
        advanceUntilIdle()
        assertEquals(2, asked.size)
        assertEquals("30 open now of 60 checked", vm.now.countText)
    }

    @Test
    fun `a filter change ends the open now search`() = runTest(dispatcher) {
        answer = { q -> delay(100); page(places(q.offset + 1..q.offset + 30), 900, true) }
        val vm = vm()
        vm.loadInitialData()
        advanceUntilIdle()
        vm.toggleOpenNowOnly()
        advanceTimeBy(150)
        answer = { q -> delay(100); page(places(q.offset + 1001..q.offset + 1005), 5, false) }
        vm.setFilters(RestaurantFilters(minRating = 4.0))
        assertFalse(vm.now.isCheckingMore)
        advanceUntilIdle()
        assertEquals(5, vm.now.checkedCount)
        assertEquals(4.0, asked.last().minRating)
        assertFalse(vm.now.isLoadingMore)
    }

    @Test
    fun `switching open now off mid page leaves nothing spinning`() = runTest(dispatcher) {
        answer = { q -> delay(100); page(places(q.offset + 1..q.offset + 30), 900, true) }
        val vm = vm()
        vm.loadInitialData()
        advanceUntilIdle()
        vm.toggleOpenNowOnly()
        advanceTimeBy(50)
        vm.toggleOpenNowOnly()
        advanceUntilIdle()
        assertFalse(vm.now.isLoadingMore)
        assertFalse(vm.now.isCheckingMore)
        assertEquals(30, vm.now.restaurants.size)
    }

    @Test
    fun `a tick answers open now again`() = runTest(dispatcher) {
        answer = { page(places(1..3, open = true), 3, false) }
        val vm = vm()
        vm.loadInitialData()
        advanceUntilIdle()
        vm.toggleOpenNowOnly()
        assertEquals(3, vm.now.restaurants.size)
        vm.clock = { Instant.parse("2026-12-21T09:00:00Z") } // 3 AM
        vm.onTick()
        assertTrue(vm.now.restaurants.isEmpty())
    }

    // endregion

    // region Search

    @Test
    fun `a bare search with no match shows close matches`() = runTest(dispatcher) {
        val vm = vm()
        vm.loadInitialData()
        advanceUntilIdle()
        answer = { page(emptyList(), 0, false) }
        coEvery { repository.fuzzySearchRestaurants("harbnger", any()) } returns Result.success(places(9..9))
        vm.setSearchText("harbnger")
        advanceUntilIdle()
        assertEquals("Close matches", vm.now.countText)
        assertEquals(listOf("r9"), vm.now.ids())

        vm.setFilters(RestaurantFilters(minRating = 4.0))
        advanceUntilIdle()
        assertTrue(vm.now.isEmptyResult, "fuzzy matches ignore filters, so a filtered search shows none")
    }

    private fun dish(id: String) = DishMatch(id, Restaurant(id = id, name = id), "Pho")

    @Test
    fun `a missing dish search shows nothing, and a failure can be retried`() = runTest(dispatcher) {
        val vm = vm()
        vm.loadInitialData()
        vm.setSearchText("pho")
        advanceUntilIdle()
        assertEquals(DishSearchState.Hidden, vm.now.dishes)

        coEvery { repository.searchDishes("phoo", any()) } returns Result.failure(IOException()) andThen
            Result.success(listOf(dish("a")))
        vm.setSearchText("phoo")
        advanceUntilIdle()
        assertEquals(DishSearchState.Failed, vm.now.dishes)
        vm.retryDishes()
        advanceUntilIdle()
        assertEquals(DishSearchState.Shown(listOf(dish("a"))), vm.now.dishes)
    }

    @Test
    fun `a dish answer for an older search is dropped`() = runTest(dispatcher) {
        coEvery { repository.searchDishes("pho", any()) } coAnswers { delay(5_000); Result.success(listOf(dish("old"))) }
        coEvery { repository.searchDishes("ramen", any()) } returns Result.success(listOf(dish("new")))
        val vm = vm()
        vm.loadInitialData()
        vm.setSearchText("pho")
        advanceTimeBy(1_000)
        assertFalse(vm.now.isLoading, "the list never waits for the dishes")
        vm.setSearchText("ramen")
        advanceUntilIdle()
        assertEquals(DishSearchState.Shown(listOf(dish("new"))), vm.now.dishes)
        vm.setSearchText("ra")
        assertEquals(DishSearchState.Hidden, vm.now.dishes)
        advanceUntilIdle()
        coVerify(exactly = 0) { repository.searchDishes("ra", any()) }
    }

    // endregion

    // region Nearest

    @Test
    fun `nearest asks for location only when chosen, and denial keeps the old sort`() = runTest(dispatcher) {
        val vm = vm()
        vm.loadInitialData()
        advanceUntilIdle()
        assertFalse(vm.now.requestLocation)
        vm.setSortBy(RestaurantSortOption.NEAREST)
        assertTrue(vm.now.requestLocation)
        vm.onLocationRequested()
        vm.onLocationPermissionResult(granted = false)
        advanceUntilIdle()
        assertEquals(RestaurantSortOption.POPULARITY, vm.now.sortBy)
        assertEquals("We couldn't get your location. Pick an area instead.", vm.now.locationMessage)
        assertEquals(1, asked.size)
    }

    @Test
    fun `nearest counts out of the pool it filtered`() = runTest(dispatcher) {
        every { location.hasLocationPermission() } returns true
        coEvery { location.getCurrentLocation() } returns mockk<Location> {
            every { latitude } returns 41.6
            every { longitude } returns -93.6
        }
        val vm = vm()
        vm.loadInitialData()
        advanceUntilIdle()
        answer = { Result.success(RestaurantsResponse(places(1..3), 3, false, nearestPool = 200)) }
        vm.setSortBy(RestaurantSortOption.NEAREST)
        advanceUntilIdle()
        assertEquals(41.6, asked.last().near?.latitude)
        assertEquals("3 of the 200 nearest", vm.now.countText)
    }

    // endregion

    // region Saving

    @Test
    fun `a tap on the heart saves, and a second one removes`() = runTest(dispatcher) {
        coEvery { favorites.toggleRestaurantFavorite("me", "r1", any(), SubscriptionTier.FREE) } coAnswers {
            val saving = "r1" !in thirdArg<Set<String>>()
            savedIds.value = if (saving) setOf("r1") else emptySet()
            Result.success(saving)
        }
        val vm = vm()
        vm.toggleSaved("r1")
        advanceUntilIdle()
        assertEquals(setOf("r1"), vm.now.savedIds)
        vm.toggleSaved("r1")
        advanceUntilIdle()
        assertEquals(emptySet<String>(), vm.now.savedIds)
        assertNull(vm.now.saveNotice)
    }

    @Test
    fun `a place saved on another screen shows as saved here`() = runTest(dispatcher) {
        val vm = vm()
        savedIds.value = setOf("r2")
        advanceUntilIdle()
        assertEquals(setOf("r2"), vm.now.savedIds)
    }

    @Test
    fun `signed out, the heart asks for sign-in and saves nothing`() = runTest(dispatcher) {
        every { auth.currentUserId } returns null
        val vm = vm()
        vm.loadSaved()
        vm.toggleSaved("r1")
        advanceUntilIdle()
        assertTrue(vm.now.requestSignIn)
        coVerify(exactly = 0) { favorites.toggleRestaurantFavorite(any(), any(), any(), any()) }
        coVerify(exactly = 0) { favorites.loadFavorites(any()) }
        vm.onSignInRequested()
        assertFalse(vm.now.requestSignIn)
    }

    @Test
    fun `the free limit says so and offers an upgrade`() = runTest(dispatcher) {
        coEvery { favorites.toggleRestaurantFavorite(any(), any(), any(), any()) } returns
            Result.failure(FavoritesException.LimitReached(3))
        val vm = vm()
        vm.toggleSaved("r1")
        advanceUntilIdle()
        assertTrue(vm.now.saveNotice!!.canUpgrade)
        assertTrue("limit of 3" in vm.now.saveNotice!!.message)
        vm.onSaveNoticeShown()
        assertNull(vm.now.saveNotice)
    }

    @Test
    fun `a failed save says so without the request's own error text`() = runTest(dispatcher) {
        coEvery { favorites.toggleRestaurantFavorite(any(), any(), any(), any()) } returns
            Result.failure(IOException("https://example.supabase.co timed out"))
        val vm = vm()
        vm.toggleSaved("r1")
        advanceUntilIdle()
        assertEquals(SaveNotice(RestaurantsViewModel.SAVE_FAILED), vm.now.saveNotice)
    }

    // endregion
}
