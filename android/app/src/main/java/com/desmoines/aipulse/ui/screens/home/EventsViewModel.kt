package com.desmoines.aipulse.ui.screens.home

import com.desmoines.aipulse.util.AppLogger
import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import com.desmoines.aipulse.data.model.DateFilterPreset
import com.desmoines.aipulse.data.model.Event
import com.desmoines.aipulse.data.model.EventCategory
import com.desmoines.aipulse.data.model.Restaurant
import com.desmoines.aipulse.data.model.SubscriptionTier
import com.desmoines.aipulse.data.remote.BillingService
import com.desmoines.aipulse.data.remote.EventsQuery
import com.desmoines.aipulse.data.model.RestaurantSortOption
import com.desmoines.aipulse.data.remote.RestaurantsQuery
import com.desmoines.aipulse.data.model.PaywallContext
import com.desmoines.aipulse.data.repository.EventsRepository
import com.desmoines.aipulse.data.repository.RestaurantsRepository
import com.desmoines.aipulse.util.Config
import com.desmoines.aipulse.util.EventRepeats
import com.desmoines.aipulse.util.EventTimeText
import com.desmoines.aipulse.util.FetchGeneration
import com.desmoines.aipulse.util.LocationService
import com.desmoines.aipulse.util.PaginationGuard
import com.desmoines.aipulse.util.NetworkMonitor
import com.desmoines.aipulse.util.RECONNECT_DEBOUNCE_MS
import com.desmoines.aipulse.util.SafeErrorText
import com.desmoines.aipulse.util.SoftPaywallService
import com.desmoines.aipulse.util.onReconnect
import com.desmoines.aipulse.util.userMessage
import dagger.hilt.android.lifecycle.HiltViewModel
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.Job
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.SharingStarted
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.flow.stateIn
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import javax.inject.Inject

/**
 * ViewModel for the Home screen / events feed.
 * Mirrors iOS EventsViewModel.swift — handles fetching, filtering, pagination, caching.
 */
@HiltViewModel
class EventsViewModel @Inject constructor(
    private val eventsRepository: EventsRepository,
    private val restaurantsRepository: RestaurantsRepository,
    private val networkMonitor: NetworkMonitor,
    private val locationService: LocationService,
    private val softPaywallService: SoftPaywallService,
    private val billingService: BillingService,
) : ViewModel() {

    // region State

    /** Every row loaded; [uiState] folds the repeats among them. */
    private val _events = MutableStateFlow<List<Event>>(emptyList())
    val events: StateFlow<List<Event>> = _events.asStateFlow()

    private val _featuredEvents = MutableStateFlow<List<Event>>(emptyList())
    val featuredEvents: StateFlow<List<Event>> = _featuredEvents.asStateFlow()

    private val _restaurants = MutableStateFlow<List<Restaurant>>(emptyList())
    val restaurants: StateFlow<List<Restaurant>> = _restaurants.asStateFlow()

    private val _isLoading = MutableStateFlow(false)
    val isLoading: StateFlow<Boolean> = _isLoading.asStateFlow()

    private val _isLoadingMore = MutableStateFlow(false)
    val isLoadingMore: StateFlow<Boolean> = _isLoadingMore.asStateFlow()

    private val _isRefreshing = MutableStateFlow(false)
    val isRefreshing: StateFlow<Boolean> = _isRefreshing.asStateFlow()

    private val _hasMore = MutableStateFlow(false)
    val hasMore: StateFlow<Boolean> = _hasMore.asStateFlow()

    private val _totalCount = MutableStateFlow(0)
    val totalCount: StateFlow<Int> = _totalCount.asStateFlow()

    private val _errorMessage = MutableStateFlow<String?>(null)
    val errorMessage: StateFlow<String?> = _errorMessage.asStateFlow()

    /** The next page failed; the list ends with a row that asks for it again. */
    private val _loadMoreFailed = MutableStateFlow(false)

    /** Five pages running added no card to the list; the user decides whether to go on. */
    private val _loadMorePaused = MutableStateFlow(false)

    /** A first page is on its way, from the filter change until its answer lands. */
    private val _isResetting = MutableStateFlow(false)

    /** The filters the rows on screen were loaded with; null before the first page. */
    private val _shownFilters = MutableStateFlow<FeedFilters?>(null)

    /** Goes up each time a filter change has replaced the rows. */
    private val _resultsVersion = MutableStateFlow(0)

    // endregion

    // region Filters

    private val _searchText = MutableStateFlow("")
    val searchText: StateFlow<String> = _searchText.asStateFlow()

    private val _selectedCategory = MutableStateFlow<EventCategory?>(null)
    val selectedCategory: StateFlow<EventCategory?> = _selectedCategory.asStateFlow()

    private val _selectedDatePreset = MutableStateFlow<DateFilterPreset?>(null)
    val selectedDatePreset: StateFlow<DateFilterPreset?> = _selectedDatePreset.asStateFlow()

    private val _showFeaturedOnly = MutableStateFlow(false)
    val showFeaturedOnly: StateFlow<Boolean> = _showFeaturedOnly.asStateFlow()

    private val _showFreeOnly = MutableStateFlow(false)
    val showFreeOnly: StateFlow<Boolean> = _showFreeOnly.asStateFlow()

    // Insider+ only, and applied on the phone.
    private val _maxDistance = MutableStateFlow<Double?>(null)
    val maxDistance: StateFlow<Double?> = _maxDistance.asStateFlow()

    // Current subscription tier (set externally when subscription state changes)
    private val _currentTier = MutableStateFlow(SubscriptionTier.FREE)
    val currentTier: StateFlow<SubscriptionTier> = _currentTier.asStateFlow()

    // endregion

    // region Derived State

    /**
     * Combined UI state for HomeScreen. Mirrors iOS approach of computed properties
     * exposed to the view, but uses Compose-friendly StateFlow.
     */
    @Suppress("UNCHECKED_CAST")
    val uiState: StateFlow<HomeScreenState> = combine(
        _events, _featuredEvents, _restaurants,
        _isLoading, _isLoadingMore, _isRefreshing,
        _hasMore, _totalCount, _errorMessage,
        _loadMoreFailed, _loadMorePaused, _isResetting, _shownFilters, _resultsVersion,
    ) { values: Array<Any?> ->
        val shown = values[12] as FeedFilters?
        val rows = values[0] as List<Event>
        val folded = if (shown?.foldsRepeats == true) EventRepeats.fold(rows) else null
        val state = HomeScreenState(
            events = folded?.events ?: rows,
            laterDays = folded?.laterDays.orEmpty(),
            foldedCount = folded?.foldedCount ?: 0,
            featuredEvents = values[1] as List<Event>,
            restaurants = values[2] as List<Restaurant>,
            isLoading = values[3] as Boolean,
            isLoadingMore = values[4] as Boolean,
            isRefreshing = values[5] as Boolean,
            hasMore = values[6] as Boolean,
            totalCount = values[7] as Int,
            errorMessage = values[8] as String?,
            loadMoreFailed = values[9] as Boolean,
            loadMorePaused = values[10] as Boolean,
            isResetting = values[11] as Boolean,
            shownMaxDistance = shown?.maxDistance,
            resultsVersion = values[13] as Int,
        )
        state to shown
    }.combine(
        combine(
            _selectedCategory, _selectedDatePreset, _showFeaturedOnly,
            _searchText, _showFreeOnly, _maxDistance, _currentTier,
            networkMonitor.isConnected,
        ) { filterValues: Array<Any?> ->
            Triple(
                FeedFilters(
                    category = filterValues[0] as EventCategory?,
                    datePreset = filterValues[1] as DateFilterPreset?,
                    featuredOnly = filterValues[2] as Boolean,
                    searchText = filterValues[3] as String,
                    freeOnly = filterValues[4] as Boolean,
                    maxDistance = filterValues[5] as Double?,
                ),
                filterValues[6] as SubscriptionTier,
                filterValues[7] as Boolean,
            )
        }
    ) { (state, shown), (filters, tier, isConnected) ->
        state.copy(
            selectedCategory = filters.category,
            selectedDatePreset = filters.datePreset,
            showFeaturedOnly = filters.featuredOnly,
            activeFilterCount = filters.activeCount,
            currentTier = tier,
            isConnected = isConnected,
            // A failed change has stopped updating; the banner speaks for it.
            isRefiltering = state.events.isNotEmpty() && shown != null && shown != filters &&
                state.errorMessage == null,
        )
    }.stateIn(
        scope = viewModelScope,
        started = SharingStarted.WhileSubscribed(5_000),
        initialValue = HomeScreenState(),
    )

    // endregion

    // region Pagination

    private var currentOffset = 0
    private val pageSize = Config.DEFAULT_PAGE_SIZE
    private var debounceJob: Job? = null
    private var refreshJob: Job? = null
    private var hasLoadedInitialData = false

    // Stale-result guard: a reset supersedes any in-flight events fetch (ANDP-061).
    private val eventsFetch = FetchGeneration()

    // Raw (pre-premium-filter) ids seen this query, for pagination overlap detection (ANDP-062).
    private val seenEventIds = HashSet<String>()

    // endregion

    // region Public API

    /**
     * Load initial data — serve cached data immediately, fetch fresh in background.
     * Skip network if offline with cache hit. Mirrors iOS loadInitialData().
     */
    init {
        // Auto-refetch the visible first page when connectivity returns (ANDP-069).
        viewModelScope.launch {
            networkMonitor.isConnected.onReconnect().collect {
                delay(RECONNECT_DEBOUNCE_MS)
                if (hasLoadedInitialData && networkMonitor.isConnected.value) refresh()
            }
        }

        // Mirror the live entitlement. This flow was a MutableStateFlow pinned
        // to FREE with no writer, so paying subscribers were shown the
        // free-tier UI (a locked distance filter, ad banners, the save cap).
        viewModelScope.launch {
            billingService.currentTier.collect { _currentTier.value = it }
        }
    }

    fun loadInitialData() {
        if (hasLoadedInitialData) return
        hasLoadedInitialData = true

        viewModelScope.launch {
            _isLoading.value = _events.value.isEmpty()

            // Fetch events and featured events in parallel
            launch { fetchFirstPage() }
            launch { fetchFeaturedEvents() }
            launch { fetchPopularRestaurants() }
        }
    }

    /**
     * Pull-to-refresh and reconnect: skips the fresh cache, so the rows are the
     * server's. The spinner stays until the three fetches have answered.
     */
    fun refresh() {
        refreshJob?.cancel()
        debounceJob?.cancel() // this fetch already carries the filters it was waiting to send
        val job = viewModelScope.launch(start = CoroutineStart.LAZY) {
            try {
                coroutineScope {
                    launch { fetchFirstPage(forceRefresh = true) }
                    launch { fetchFeaturedEvents(forceRefresh = true) }
                    launch { fetchPopularRestaurants() }
                }
            } finally {
                // A newer refresh owns the spinner once it has replaced this one.
                if (refreshJob === coroutineContext[Job]) _isRefreshing.value = false
            }
        }
        refreshJob = job
        _isRefreshing.value = true
        job.start()
    }

    fun setSearchText(text: String) {
        _searchText.value = text
        resetAndFetch()
    }

    fun setSelectedCategory(category: EventCategory?) {
        _selectedCategory.value = category
        resetAndFetch()
    }

    fun setSelectedDatePreset(preset: DateFilterPreset?) {
        _selectedDatePreset.value = preset
        resetAndFetch()
    }

    fun setShowFeaturedOnly(featured: Boolean) {
        _showFeaturedOnly.value = featured
        resetAndFetch()
    }

    fun setShowFreeOnly(freeOnly: Boolean) {
        _showFreeOnly.value = freeOnly
        resetAndFetch()
    }

    fun setMaxDistance(distance: Double?) {
        _maxDistance.value = distance
        resetAndFetch()
    }

    /**
     * Overrides the entitlement mirrored from [BillingService]. Only for tests
     * and previews; production state comes from the collector in `init`.
     */
    internal fun setCurrentTier(tier: SubscriptionTier) {
        _currentTier.value = tier
    }

    /**
     * A free user tapped a locked premium filter — open the contextual soft
     * paywall (ANDP-043/074) rather than jumping straight to the store screen.
     */
    fun requestFilterUpgrade() {
        softPaywallService.present(PaywallContext.PREMIUM_FILTERS)
    }

    fun clearFilters() {
        _selectedCategory.value = null
        _selectedDatePreset.value = null
        _showFeaturedOnly.value = false
        _searchText.value = ""
        _showFreeOnly.value = false
        _maxDistance.value = null
        resetAndFetch()
    }

    /**
     * The next page: from the list nearing its end, or a tap on the last row
     * after a failure or a pause. Ignored while a page or a first page is due.
     */
    fun loadMore() {
        if (!_hasMore.value || _isLoadingMore.value || _isResetting.value) return
        _isLoadingMore.value = true
        _loadMoreFailed.value = false
        _loadMorePaused.value = false
        val token = eventsFetch.current()
        val filters = _shownFilters.value ?: currentFilters()

        viewModelScope.launch {
            val pages = fetchPages(filters, currentOffset, seenEventIds, _events.value, forceRefresh = false)
            if (!eventsFetch.isCurrent(token)) return@launch
            seenEventIds.addAll(pages.ids)
            _events.update { it + pages.visible }
            currentOffset = pages.nextOffset
            pages.total?.let { _totalCount.value = it }
            when (pages.stop) {
                Stop.FAILED -> _loadMoreFailed.value = true
                Stop.DESYNCED -> {
                    _hasMore.value = false
                    _errorMessage.value = "The list changed while you were scrolling. Refresh to see it."
                }
                Stop.DONE -> {
                    _hasMore.value = pages.hasMore
                    _loadMorePaused.value = pages.hasMore && !pages.addsCards
                }
            }
            _isLoadingMore.value = false
        }
    }

    // endregion

    // region Private Implementation

    private fun currentFilters() = FeedFilters(
        category = _selectedCategory.value,
        datePreset = _selectedDatePreset.value,
        featuredOnly = _showFeaturedOnly.value,
        searchText = _searchText.value,
        freeOnly = _showFreeOnly.value,
        maxDistance = _maxDistance.value,
    )

    /** Supersedes whatever is in flight. The rows on screen stay until an answer lands. */
    private fun beginReset(): Int {
        _isResetting.value = true
        _isLoadingMore.value = false
        _loadMoreFailed.value = false
        _loadMorePaused.value = false
        _errorMessage.value = null
        if (_events.value.isEmpty()) _isLoading.value = true
        return eventsFetch.bump()
    }

    private suspend fun fetchFirstPage(forceRefresh: Boolean = false) {
        val token = beginReset()
        val filters = currentFilters()
        val pages = fetchPages(filters, startOffset = 0, seen = emptySet(), loaded = emptyList(), forceRefresh)
        if (!eventsFetch.isCurrent(token)) return // superseded: the newer fetch owns the state

        val shown = _shownFilters.value
        if (pages.stop == Stop.DONE) {
            seenEventIds.clear()
            seenEventIds.addAll(pages.ids)
            _events.value = pages.visible
            pages.total?.let { _totalCount.value = it }
            _hasMore.value = pages.hasMore
            _loadMorePaused.value = pages.hasMore && !pages.addsCards
            currentOffset = pages.nextOffset
            _shownFilters.value = filters
            if (shown != null && shown != filters) _resultsVersion.update { it + 1 }
        } else {
            _errorMessage.value = when {
                _events.value.isEmpty() -> "Something went wrong. Check your connection and try again."
                shown != filters -> "Couldn't update. These are the results from before you changed the filter."
                else -> "Couldn't refresh. These are the events from the last update."
            }
        }
        _isLoading.value = false
        _isResetting.value = false
    }

    private enum class Stop { DONE, FAILED, DESYNCED }

    /** What a run of pages added; [nextOffset] is past the pages that arrived. */
    private class Pages(
        val visible: List<Event>,
        /** False when the rows were all filtered out or folded into cards already listed. */
        val addsCards: Boolean,
        val ids: Set<String>,
        val total: Int?,
        val hasMore: Boolean,
        val nextOffset: Int,
        val stop: Stop,
    )

    /**
     * Fetches a page, and up to [MAX_PAGES_PER_TRIGGER] while they add no card
     * to [loaded]: the distance filter dropped their rows, or every row is a
     * later date of an event already listed.
     */
    private suspend fun fetchPages(
        filters: FeedFilters,
        startOffset: Int,
        seen: Set<String>,
        loaded: List<Event>,
        forceRefresh: Boolean,
    ): Pages {
        // Central midnights with an offset: a bare local timestamp is read as UTC (AND-AUDIT-031).
        val bounds = filters.datePreset?.let { EventTimeText.presetBounds(it) }
        val ids = LinkedHashSet<String>()
        var visible = emptyList<Event>()
        fun cards(rows: List<Event>) = if (filters.foldsRepeats) EventRepeats.fold(rows).events.size else rows.size
        val cardsBefore = cards(loaded)
        var addsCards = false
        var total: Int? = null
        var hasMore = true
        var offset = startOffset
        var stop = Stop.DONE
        var fetched = 0

        while (hasMore && !addsCards && fetched < MAX_PAGES_PER_TRIGGER) {
            val query = EventsQuery(
                searchText = filters.searchText.ifEmpty { null },
                category = filters.category?.dbValue,
                dateStart = bounds?.first,
                dateEnd = bounds?.second,
                isFeatured = if (filters.featuredOnly) true else null,
                freeOnly = filters.freeOnly,
                limit = pageSize,
                offset = offset,
            )
            val response = eventsRepository.fetchEvents(query, forceRefresh).getOrElse { error ->
                AppLogger.ui.error("fetchEvents failed: ${SafeErrorText.describe(error)}", error)
                stop = Stop.FAILED
                null
            } ?: break
            // Reject a desynced page (oversized, or overlapping the loaded list) rather
            // than corrupting the feed. Overlap is checked on raw ids since the distance
            // filter thins the displayed list. (ANDP-062)
            val check = PaginationGuard.validatePage(response.events, pageSize, seen + ids) { it.id }
            if (check is PaginationGuard.Result.Invalid) {
                AppLogger.ui.warning("events pagination guard tripped: ${check.reason}")
                stop = Stop.DESYNCED
                break
            }
            ids += response.events.map { it.id }
            visible = visible + withinDistance(response.events, filters.maxDistance)
            addsCards = cards(loaded + visible) > cardsBefore
            total = response.totalCount
            hasMore = response.hasMore
            // By the page asked for, not the rows returned: a short page used
            // to leave the next request starting inside this one.
            offset += pageSize
            fetched++
        }
        return Pages(visible, addsCards, ids, total, hasMore, offset, stop)
    }

    /**
     * Fetch featured events. Mirrors iOS fetchFeaturedEvents().
     */
    private suspend fun fetchFeaturedEvents(forceRefresh: Boolean = false) {
        eventsRepository.fetchFeaturedEvents(forceRefresh = forceRefresh)
            .onSuccess { featured ->
                _featuredEvents.value = featured
            }
            .onFailure { error ->
                AppLogger.ui.error("fetchFeaturedEvents failed: ${SafeErrorText.describe(error)}", error)
                // Keep existing cached featured events on failure
            }
    }

    /**
     * Fetch popular restaurants for the home screen carousel.
     * Uses default query sorted by popularity.
     */
    private suspend fun fetchPopularRestaurants() {
        restaurantsRepository.fetchRestaurants(
            RestaurantsQuery(
                sortBy = RestaurantSortOption.POPULARITY,
                isFeatured = true,
                limit = 10,
            )
        ).onSuccess { response ->
            _restaurants.value = response.restaurants
        }.onFailure { error ->
            AppLogger.ui.error("fetchPopularRestaurants failed: ${SafeErrorText.describe(error)}", error)
        }
    }

    /**
     * The distance filter, on the phone. An event with no coordinates is left
     * out: it can't be shown to be within the limit.
     */
    private fun withinDistance(events: List<Event>, maxDistance: Double?): List<Event> {
        if (maxDistance == null) return events
        val userLoc = locationService.userLocation.value
        val userLat = userLoc?.latitude ?: Config.DEFAULT_LATITUDE
        val userLng = userLoc?.longitude ?: Config.DEFAULT_LONGITUDE
        return events.filter { event ->
            val coord = event.coordinate ?: return@filter false
            locationService.haversineDistanceMiles(userLat, userLng, coord.latitude, coord.longitude) <= maxDistance
        }
    }

    /**
     * Debounced reset and fetch. Mirrors iOS resetAndFetch().
     * Cancels any pending fetch and waits 300ms before fetching.
     */
    private fun resetAndFetch() {
        debounceJob?.cancel()
        // Now, not after the debounce: nothing still in flight may land on the new filters.
        beginReset()
        debounceJob = viewModelScope.launch {
            delay(Config.SEARCH_DEBOUNCE_MS)
            fetchFirstPage()
        }
    }

    private companion object {
        const val MAX_PAGES_PER_TRIGGER = 5
    }

    // endregion
}

/** Every filter the feed is loaded with. */
private data class FeedFilters(
    val category: EventCategory? = null,
    val datePreset: DateFilterPreset? = null,
    val featuredOnly: Boolean = false,
    val searchText: String = "",
    val freeOnly: Boolean = false,
    val maxDistance: Double? = null,
) {
    /**
     * The web's rule: a date window, a search and a distance ask about
     * particular dates, so those list every one.
     */
    val foldsRepeats: Boolean
        get() = datePreset == null && searchText.isBlank() && maxDistance == null

    val activeCount: Int
        get() = listOf(
            category != null, datePreset != null, featuredOnly, searchText.isNotEmpty(), freeOnly, maxDistance != null,
        ).count { it }
}
