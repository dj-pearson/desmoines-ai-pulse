package com.desmoines.aipulse.ui.screens.restaurants

import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import com.desmoines.aipulse.data.model.DishMatch
import com.desmoines.aipulse.data.model.LatLng
import com.desmoines.aipulse.data.model.OpenStatus
import com.desmoines.aipulse.data.model.Restaurant
import com.desmoines.aipulse.data.model.RestaurantSortOption
import com.desmoines.aipulse.data.remote.BillingService
import com.desmoines.aipulse.data.remote.FavoritesException
import com.desmoines.aipulse.data.remote.RestaurantQueryBuilder
import com.desmoines.aipulse.data.remote.RestaurantsQuery
import com.desmoines.aipulse.data.remote.RestaurantsResponse
import com.desmoines.aipulse.data.repository.AuthRepository
import com.desmoines.aipulse.data.repository.FavoritesRepository
import com.desmoines.aipulse.data.repository.RestaurantsRepository
import com.desmoines.aipulse.util.AppLogger
import com.desmoines.aipulse.util.Config
import com.desmoines.aipulse.util.DeepLinkHandler
import com.desmoines.aipulse.util.FetchGeneration
import com.desmoines.aipulse.util.HoursTrust
import com.desmoines.aipulse.util.LocationService
import com.desmoines.aipulse.util.NetworkMonitor
import com.desmoines.aipulse.util.RECONNECT_DEBOUNCE_MS
import com.desmoines.aipulse.util.SafeErrorText
import com.desmoines.aipulse.util.UserFacingError
import com.desmoines.aipulse.util.onReconnect
import com.desmoines.aipulse.util.suspendRunCatching
import dagger.hilt.android.lifecycle.HiltViewModel
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import kotlinx.coroutines.withTimeoutOrNull
import java.time.Instant
import javax.inject.Inject

/**
 * ViewModel for the Restaurants (Dining) tab.
 * Mirrors iOS RestaurantsViewModel.swift: same filtering, sorting, pagination, caching.
 */
@HiltViewModel
class RestaurantsViewModel @Inject constructor(
    private val restaurantsRepository: RestaurantsRepository,
    private val networkMonitor: NetworkMonitor,
    private val billingService: BillingService,
    private val deepLinkHandler: DeepLinkHandler,
    private val locationService: LocationService,
    private val favoritesRepository: FavoritesRepository,
    private val authRepository: AuthRepository,
) : ViewModel() {

    /** The clock behind every open or closed answer; tests set it. */
    internal var clock: () -> Instant = Instant::now

    private val _uiState = MutableStateFlow(RestaurantsScreenState(isLoading = true))
    val uiState: StateFlow<RestaurantsScreenState> = _uiState.asStateFlow()

    private val pageSize = Config.DEFAULT_PAGE_SIZE

    /** Every row loaded for [loadedQuery], in server order. */
    private var allRestaurants: List<Restaurant> = emptyList()

    /** The first-page query the rows on screen answer. */
    private var loadedQuery: RestaurantsQuery? = null

    /** Rows the server has returned, which is where the next page starts. Rows dropped as repeats count. */
    private var nextOffset = 0

    /** What Retry repeats: a failed next page, or the list itself. */
    private var nextPageFailed = false

    /** Open rows on screen when scrolling last loaded a page, so an all-closed page doesn't load the next. */
    private var openShownAtLastScrollLoad = -1

    private var near: LatLng? = null
    private var dishMatches: List<DishMatch>? = null
    private var hasLoadedInitialData = false

    private var filterJob: Job? = null
    private var fillJob: Job? = null
    private var dishJob: Job? = null
    private var locateJob: Job? = null
    private var cuisinesJob: Job? = null

    // Stale-result guard: a reset supersedes any in-flight restaurants fetch (ANDP-061).
    private val restaurantsFetch = FetchGeneration()

    init {
        // A /restaurants/open-now link: turn Open now on once this screen
        // exists, then consume it so returning to the tab keeps the user's
        // own choice. It used to open the tab unfiltered.
        viewModelScope.launch {
            deepLinkHandler.pendingRestaurantsOpenNow.collect { pending ->
                if (pending && deepLinkHandler.consumeRestaurantsOpenNow()) setOpenNow(true)
            }
        }

        // /restaurants/new and /restaurants/dietary, the same way.
        viewModelScope.launch {
            deepLinkHandler.pendingRestaurantFilter.collect { pending ->
                if (pending != null) deepLinkHandler.consumeRestaurantFilter()?.let(::applyLink)
            }
        }

        // Auto-refetch the visible first page when connectivity returns (ANDP-069).
        viewModelScope.launch {
            networkMonitor.isConnected.onReconnect().collect {
                delay(RECONNECT_DEBOUNCE_MS)
                if (hasLoadedInitialData && networkMonitor.isConnected.value) refresh()
            }
        }

        // Mirror the live entitlement. This flow was a MutableStateFlow pinned
        // to FREE with no writer, so paying subscribers were shown the
        // free-tier UI (locked advanced filters, ad banners, the save cap).
        viewModelScope.launch {
            billingService.currentTier.collect { tier -> _uiState.update { it.copy(currentTier = tier) } }
        }

        // One shared set, so a heart tapped on a restaurant's page or in Saved
        // is right here too, and sign-out empties it.
        viewModelScope.launch {
            favoritesRepository.restaurantFavoriteIds.collect { ids -> _uiState.update { it.copy(savedIds = ids) } }
        }
    }

    // region Loading

    /** Shows the saved first page if there is one, then asks the server once. */
    fun loadInitialData() {
        if (hasLoadedInitialData) return
        hasLoadedInitialData = true
        val token = restaurantsFetch.bump()

        viewModelScope.launch {
            val query = firstPageQuery()
            val saved = restaurantsRepository.cachedRestaurants(query)
            if (!restaurantsFetch.isCurrent(token)) return@launch
            if (saved != null && saved.restaurants.isNotEmpty()) {
                applyFirstPage(query, saved)
                _uiState.update { it.copy(isLoading = false) }
            }
            loadFirstPage(forceRefresh = true)
        }
        loadCuisines()
    }

    /** Pull to refresh, and what a reconnect does. Always reaches the network. */
    fun refresh() {
        filterJob?.cancel()
        _uiState.update { it.copy(isRefreshing = true) }
        viewModelScope.launch { loadFirstPage(forceRefresh = true) }
        loadSaved()
        if (_uiState.value.cuisines !is CuisinesState.Ready) loadCuisines()
        if (_uiState.value.dishes is DishSearchState.Failed) searchDishes()
    }

    fun retry() {
        if (nextPageFailed) {
            viewModelScope.launch { loadNextPage() }
        } else {
            refresh()
        }
    }

    /**
     * Called as the end of the list comes into view. With Open now on, a page
     * with nothing open in it does not load another by itself; the "Check more"
     * row does that.
     */
    fun loadMoreIfNeeded(currentIndex: Int) {
        val state = _uiState.value
        if (!state.hasMore || state.isLoadingMore || state.isCheckingMore || nextPageFailed) return
        if (state.isLoading || state.isRefiltering || state.isRefreshing) return
        if (currentIndex < state.restaurants.size - 5) return
        if (state.showOpenNowOnly) {
            val shown = state.restaurants.size
            if (shown < OPEN_NOW_FILL_TARGET || shown == openShownAtLastScrollLoad) return
            openShownAtLastScrollLoad = shown
        }
        viewModelScope.launch { loadNextPage() }
    }

    private suspend fun loadFirstPage(forceRefresh: Boolean) {
        val token = restaurantsFetch.bump()
        fillJob?.cancel()
        nextPageFailed = false
        _uiState.update {
            it.copy(
                isLoading = it.restaurants.isEmpty(),
                isLoadingMore = false,
                isCheckingMore = false,
                errorMessage = null,
            )
        }

        val query = firstPageQuery()
        val result = restaurantsRepository.fetchRestaurants(query, forceRefresh)
        if (!restaurantsFetch.isCurrent(token)) return // superseded: drop the stale result

        val response = result.getOrNull()
        val sameList = loadedQuery?.copy(rotationSeed = null) == query.copy(rotationSeed = null)
        when {
            response == null -> {
                val error = result.exceptionOrNull()
                AppLogger.ui.error("fetchRestaurants failed: ${error?.let(SafeErrorText::describe)}", error)
                // The rows on screen answer other filters; scrolling must not
                // add this query's second page to them.
                if (!sameList) _uiState.update { it.copy(hasMore = false) }
                recordFailure()
            }
            // Offline: keep the longer list already on screen over its saved first page.
            response.isStale && sameList && allRestaurants.isNotEmpty() -> recordFailure()
            else -> {
                applyFirstPage(query, response)
                if (response.isStale) {
                    recordFailure()
                } else if (allRestaurants.isEmpty()) {
                    showCloseMatches(token)
                    if (!restaurantsFetch.isCurrent(token)) return
                }
            }
        }

        _uiState.update { it.copy(isLoading = false, isRefiltering = false, isRefreshing = false) }
        if (_uiState.value.errorMessage == null) startOpenNowFill()
    }

    /**
     * Appends the next page, skipping rows already loaded, and carries on past
     * a page that held nothing new. False when it failed or was superseded.
     */
    private suspend fun loadNextPage(): Boolean {
        val base = loadedQuery ?: return false
        if (_uiState.value.isLoadingMore) return false
        val token = restaurantsFetch.current()
        nextPageFailed = false
        _uiState.update { it.copy(isLoadingMore = true, errorMessage = null) }

        try {
            return appendPages(base, token)
        } finally {
            // Also when Open now is switched off mid-page and this job is cancelled.
            if (restaurantsFetch.isCurrent(token)) _uiState.update { it.copy(isLoadingMore = false) }
        }
    }

    private suspend fun appendPages(base: RestaurantsQuery, token: Int): Boolean {
        var added = false
        while (!added && _uiState.value.hasMore) {
            val result = restaurantsRepository.fetchRestaurants(base.copy(offset = nextOffset))
            if (!restaurantsFetch.isCurrent(token)) return false

            val response = result.getOrNull()
            if (response == null) {
                val error = result.exceptionOrNull()
                AppLogger.ui.error("fetchRestaurants page failed: ${error?.let(SafeErrorText::describe)}", error)
                nextPageFailed = true
                _uiState.update { it.copy(errorMessage = NEXT_PAGE_FAILED) }
                return false
            }
            val known = allRestaurants.mapTo(HashSet()) { it.id }
            val fresh = response.restaurants.filter { known.add(it.id) }
            allRestaurants = allRestaurants + fresh
            nextOffset += response.restaurants.size
            added = fresh.isNotEmpty()
            _uiState.update {
                it.copy(
                    totalCount = response.totalCount,
                    // An empty page would ask for the same offset for ever.
                    hasMore = response.hasMore && response.restaurants.isNotEmpty(),
                )
            }
        }
        showRows()
        return true
    }

    private fun applyFirstPage(query: RestaurantsQuery, response: RestaurantsResponse) {
        loadedQuery = query
        allRestaurants = response.restaurants.distinctBy { it.id }
        nextOffset = response.restaurants.size
        openShownAtLastScrollLoad = -1
        _uiState.update {
            it.copy(
                totalCount = response.totalCount,
                hasMore = response.hasMore,
                nearestPool = response.nearestPool,
                isCloseMatches = false,
            )
        }
        showRows()
    }

    /** A search with nothing else narrowing it, and no exact match, falls back to fuzzy matching. */
    private suspend fun showCloseMatches(token: Int) {
        val state = _uiState.value
        val text = state.searchText.trim()
        if (text.length < MIN_FUZZY_LENGTH || state.filters.activeCount > 0) return
        if (state.sortBy == RestaurantSortOption.NEAREST) return
        val matches = restaurantsRepository.fuzzySearchRestaurants(text).getOrNull().orEmpty()
            .filter { it.mergedInto == null }
        if (!restaurantsFetch.isCurrent(token) || matches.isEmpty()) return
        allRestaurants = matches.distinctBy { it.id }
        _uiState.update { it.copy(isCloseMatches = true, hasMore = false, totalCount = allRestaurants.size) }
        showRows()
    }

    private fun recordFailure() = _uiState.update {
        it.copy(errorMessage = if (allRestaurants.isEmpty()) FIRST_PAGE_FAILED else STALE_ROWS)
    }

    private fun firstPageQuery(): RestaurantsQuery =
        _uiState.value.query(pageSize, RestaurantQueryBuilder.rotationSeed(clock()), near)

    fun loadCuisines() {
        if (cuisinesJob?.isActive == true) return
        _uiState.update { it.copy(cuisines = CuisinesState.Loading) }
        cuisinesJob = viewModelScope.launch {
            val result = restaurantsRepository.fetchAvailableCuisines()
            _uiState.update {
                it.copy(cuisines = result.fold({ list -> CuisinesState.Ready(list) }, { CuisinesState.Failed }))
            }
        }
    }

    // endregion

    // region Open now

    fun toggleOpenNowOnly() = setOpenNow(!_uiState.value.showOpenNowOnly)

    private fun setOpenNow(on: Boolean) {
        fillJob?.cancel()
        openShownAtLastScrollLoad = -1
        _uiState.update { it.copy(showOpenNowOnly = on, isCheckingMore = false) }
        showRows()
        startOpenNowFill()
    }

    /** Re-answers open or closed. The screen calls this on resume and once a minute. */
    fun onTick() = showRows()

    /** Reads up to five more pages while Open now has fewer than ten places to show. Also "Check more". */
    fun startOpenNowFill() {
        fillJob?.cancel()
        val state = _uiState.value
        if (!wantsMoreOpen(state) || state.isLoading || state.isRefiltering) return
        _uiState.update { it.copy(isCheckingMore = true) }
        fillJob = viewModelScope.launch {
            val token = restaurantsFetch.current()
            var pages = 0
            while (pages < OPEN_NOW_FILL_PAGES && restaurantsFetch.isCurrent(token) && wantsMoreOpen(_uiState.value)) {
                // A page the user scrolled for may still be on its way.
                _uiState.first { !it.isLoadingMore }
                if (!loadNextPage()) break
                pages++
            }
            if (restaurantsFetch.isCurrent(token)) _uiState.update { it.copy(isCheckingMore = false) }
        }
    }

    private fun wantsMoreOpen(state: RestaurantsScreenState): Boolean =
        state.showOpenNowOnly && state.hasMore && state.restaurants.size < OPEN_NOW_FILL_TARGET

    private fun showRows() {
        val now = clock()
        val openOnly = _uiState.value.showOpenNowOnly
        val statuses = if (openOnly) allRestaurants.map { it to it.openStatus(now) } else emptyList()
        _uiState.update {
            it.copy(
                now = now,
                holiday = HoursTrust.holiday(now),
                restaurants = if (openOnly) statuses.filter { (_, s) -> s.isOpen }.map { (r, _) -> r } else allRestaurants,
                checkedCount = allRestaurants.size,
                noHoursCount = statuses.count { (_, status) -> status is OpenStatus.Unknown },
                dishes = dishMatches?.let { matches -> dishesFor(matches, it, now) } ?: it.dishes,
            )
        }
    }

    // endregion

    // region Filters, search and sort

    fun setFilters(filters: RestaurantFilters) = changeList { it.copy(filters = filters, locationMessage = null) }

    fun setSearchText(text: String) {
        val changed = text.trim() != _uiState.value.searchText.trim()
        if (!changed) {
            _uiState.update { it.copy(searchText = text) }
            return
        }
        changeList { it.copy(searchText = text) }
        searchDishes()
    }

    fun setSortBy(option: RestaurantSortOption) {
        locateJob?.cancel()
        _uiState.update { it.copy(locationMessage = null, requestLocation = false) }
        if (_uiState.value.sortBy == option) return
        if (option == RestaurantSortOption.NEAREST) {
            if (locationService.hasLocationPermission()) locate() else _uiState.update { it.copy(requestLocation = true) }
            return
        }
        changeList { it.copy(sortBy = option) }
    }

    fun clearFilters() {
        locateJob?.cancel()
        changeList {
            it.copy(
                filters = RestaurantFilters(),
                searchText = "",
                sortBy = RestaurantSortOption.POPULARITY,
                showOpenNowOnly = false,
                locationMessage = null,
            )
        }
        searchDishes()
    }

    private fun applyLink(link: DeepLinkHandler.RestaurantFilterLink) {
        val filters = when (link) {
            DeepLinkHandler.RestaurantFilterLink.NewOpenings -> RestaurantFilters(newOpenings = true)
            is DeepLinkHandler.RestaurantFilterLink.Diet -> RestaurantFilters(diets = setOf(link.diet))
            DeepLinkHandler.RestaurantFilterLink.ChooseDiet -> {
                _uiState.update { it.copy(openFilterSheet = true) }
                return
            }
        }
        // The link's filter alone: left-over filters would answer another question.
        clearFilters()
        setFilters(filters)
    }

    fun onFilterSheetOpened() = _uiState.update { it.copy(openFilterSheet = false) }

    /**
     * Changes what the list shows, then loads it after a pause. The list says
     * so at once, so the old rows are never read as the new answer.
     */
    private fun changeList(change: (RestaurantsScreenState) -> RestaurantsScreenState) {
        filterJob?.cancel()
        fillJob?.cancel()
        restaurantsFetch.bump()
        nextPageFailed = false
        _uiState.update {
            change(it).copy(
                isLoading = allRestaurants.isEmpty(),
                isRefiltering = allRestaurants.isNotEmpty(),
                isLoadingMore = false,
                isCheckingMore = false,
                isRefreshing = false,
                errorMessage = null,
            )
        }
        showRows()
        // Before the first load there is nothing to redo: loadInitialData reads this state.
        if (!hasLoadedInitialData) return
        filterJob = viewModelScope.launch {
            delay(FILTER_PAUSE_MS) // matches iOS
            loadFirstPage(forceRefresh = false)
        }
    }

    // endregion

    // region Nearest

    fun onLocationRequested() = _uiState.update { it.copy(requestLocation = false) }

    fun onLocationPermissionResult(granted: Boolean) {
        if (granted) locate() else locationFailed()
    }

    private fun locate() {
        locateJob?.cancel()
        locateJob = viewModelScope.launch {
            val location = suspendRunCatching {
                withTimeoutOrNull(LOCATION_TIMEOUT_MS) { locationService.getCurrentLocation() }
            }.getOrNull()
            if (location == null) {
                locationFailed()
            } else {
                near = LatLng(location.latitude, location.longitude)
                changeList { it.copy(sortBy = RestaurantSortOption.NEAREST) }
            }
        }
    }

    /** The sort never changed, so the list on screen is still the right one. */
    private fun locationFailed() = _uiState.update { it.copy(locationMessage = LOCATION_FAILED) }

    // endregion

    // region Saving

    /** Reads which restaurants are saved. The screen calls this each time it appears, sign-in included. */
    fun loadSaved() {
        val userId = authRepository.currentUserId ?: return
        viewModelScope.launch { favoritesRepository.loadFavorites(userId) }
    }

    /** The heart fills at once; the repository undoes it if the server does not take the save. */
    fun toggleSaved(restaurantId: String) {
        val userId = authRepository.currentUserId
        if (userId == null) {
            _uiState.update { it.copy(requestSignIn = true) }
            return
        }
        viewModelScope.launch {
            favoritesRepository.toggleRestaurantFavorite(
                userId = userId,
                restaurantId = restaurantId,
                currentIds = favoritesRepository.restaurantFavoriteIds.value,
                tier = billingService.currentTier.value,
            ).onFailure { error ->
                val notice = SaveNotice(
                    message = (error as? UserFacingError)?.userMessage ?: SAVE_FAILED,
                    canUpgrade = error is FavoritesException.LimitReached,
                )
                _uiState.update { it.copy(saveNotice = notice) }
            }
        }
    }

    fun onSaveNoticeShown() = _uiState.update { it.copy(saveNotice = null) }

    fun onSignInRequested() = _uiState.update { it.copy(requestSignIn = false) }

    // endregion

    // region Dishes

    fun retryDishes() = searchDishes()

    /** Runs beside the restaurant list and never holds it up. */
    private fun searchDishes() {
        dishJob?.cancel()
        dishMatches = null
        _uiState.update { it.copy(dishes = DishSearchState.Hidden) }
        val text = _uiState.value.searchText.trim()
        if (text.length < MIN_DISH_LENGTH) return
        dishJob = viewModelScope.launch {
            delay(DISH_PAUSE_MS)
            val result = restaurantsRepository.searchDishes(text)
            if (_uiState.value.searchText.trim() != text) return@launch
            result
                .onSuccess { matches ->
                    dishMatches = matches
                    if (matches != null) showRows()
                }
                .onFailure { _uiState.update { it.copy(dishes = DishSearchState.Failed) } }
        }
    }

    private fun dishesFor(matches: List<DishMatch>, state: RestaurantsScreenState, now: Instant): DishSearchState {
        val shown = DishMatch.shown(matches, state.filters.areas, now)
        return if (shown.isEmpty()) DishSearchState.Hidden else DishSearchState.Shown(shown)
    }

    // endregion

    companion object {
        const val OPEN_NOW_FILL_TARGET = 10
        const val OPEN_NOW_FILL_PAGES = 5
        const val STALE_ROWS = "Couldn't update. Showing earlier results."
        const val FIRST_PAGE_FAILED = "Couldn't load restaurants. Check your connection and try again."
        const val NEXT_PAGE_FAILED = "Couldn't load more restaurants."
        const val SAVE_FAILED = "Couldn't update your saved restaurants. Try again."
        const val LOCATION_FAILED = "We couldn't get your location. Pick an area instead."
        private const val FILTER_PAUSE_MS = 300L
        private const val DISH_PAUSE_MS = 400L
        private const val MIN_FUZZY_LENGTH = 3
        private const val MIN_DISH_LENGTH = 3
        private const val LOCATION_TIMEOUT_MS = 15_000L
    }
}
