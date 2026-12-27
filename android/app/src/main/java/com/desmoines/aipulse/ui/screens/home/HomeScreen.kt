package com.desmoines.aipulse.ui.screens.home

import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.expandVertically
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.shrinkVertically
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyListScope
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.grid.GridCells
import androidx.compose.foundation.lazy.grid.GridItemSpan
import androidx.compose.foundation.lazy.grid.LazyGridScope
import androidx.compose.foundation.lazy.grid.LazyVerticalGrid
import androidx.compose.foundation.lazy.grid.items as gridItems
import androidx.compose.foundation.lazy.grid.rememberLazyGridState
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.CalendarMonth
import androidx.compose.material.icons.filled.FilterList
import androidx.compose.material.icons.filled.MoreHoriz
import androidx.compose.material.icons.filled.Restaurant
import androidx.compose.material.icons.filled.Star
import androidx.compose.material.icons.filled.Warning
import androidx.compose.material.icons.filled.WifiOff
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.FilterChip
import androidx.compose.material3.FilterChipDefaults
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.LargeTopAppBar
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.TopAppBarDefaults
import androidx.compose.material3.pulltorefresh.PullToRefreshBox
import androidx.compose.material3.pulltorefresh.rememberPullToRefreshState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.runtime.snapshotFlow
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.input.nestedscroll.nestedScroll
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.tooling.preview.Preview
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.desmoines.aipulse.data.model.DateFilterPreset
import com.desmoines.aipulse.data.model.Event
import com.desmoines.aipulse.data.model.EventCategory
import com.desmoines.aipulse.data.model.Restaurant
import com.desmoines.aipulse.data.model.SubscriptionTier
import com.desmoines.aipulse.data.remote.CampaignAdService
import com.desmoines.aipulse.ui.components.AdBannerView
import com.desmoines.aipulse.ui.components.ads.AdSlot
import com.desmoines.aipulse.ui.components.EmptyStateView
import com.desmoines.aipulse.ui.components.InlineLoadingView
import com.desmoines.aipulse.ui.components.icon
import com.desmoines.aipulse.ui.theme.BrandOrange
import com.desmoines.aipulse.util.rememberHapticPerformer
import com.desmoines.aipulse.ui.theme.DesMoinesInsiderTheme
import com.desmoines.aipulse.ui.theme.Dimens
import kotlin.math.roundToInt

/**
 * Home screen UI state. Produced by [EventsViewModel.uiState].
 */
data class HomeScreenState(
    val events: List<Event> = emptyList(),
    val featuredEvents: List<Event> = emptyList(),
    val restaurants: List<Restaurant> = emptyList(),
    val isLoading: Boolean = false,
    val isLoadingMore: Boolean = false,
    val isRefreshing: Boolean = false,
    val hasMore: Boolean = false,
    val totalCount: Int = 0,
    val errorMessage: String? = null,
    val selectedCategory: EventCategory? = null,
    val selectedDatePreset: DateFilterPreset? = null,
    val showFeaturedOnly: Boolean = false,
    val maxDistance: Double? = null,
    val activeFilterCount: Int = 0,
    val currentTier: SubscriptionTier = SubscriptionTier.FREE,
    val isConnected: Boolean = true,
) {
    /**
     * The line under the heading, or null with nothing to count. The distance
     * filter runs on the phone, so the server's total doesn't describe its list:
     * it counts what has been found, and says so while there is more to load.
     */
    val countLabel: String?
        get() = when {
            events.isEmpty() -> null
            maxDistance != null -> {
                val miles = maxDistance.roundToInt()
                "${events.size} within $miles ${if (miles == 1) "mile" else "miles"}" + if (hasMore) " so far" else ""
            }
            totalCount > 0 -> "$totalCount upcoming ${if (totalCount == 1) "event" else "events"}"
            else -> null
        }
}

/**
 * Main Home screen matching iOS HomeView.swift (IOS-IA-001 layout).
 * Order: header, Ways-to-Explore row, the Trip Planner card while it is
 * available, date presets, category chips, For You, featured events, ad slots,
 * popular restaurants, active filters bar, then the events list. Pull-to-refresh,
 * skeleton loaders, error/empty states.
 *
 * @param state The current screen state (provided by [EventsViewModel])
 * @param onNavigateToEventDetail Navigate to event detail
 * @param onNavigateToRestaurantDetail Navigate to restaurant detail
 * @param onNavigateToSubscription Navigate to subscription screen
 * @param showTripPlanner False while the Trip Planner is paused (AND-OVH-011); hides its card
 * @param onNavigateToAskPulse Ask Pulse tile in the Ways-to-Explore row
 * @param onNavigateToDiscover Swipe tile (the Discover deck)
 * @param onNavigateToSurpriseMe Surprise Me tile
 * @param onNavigateToExplore Explore tile: the hub holding weekend, neighborhoods,
 *   topics, dashboard, guides, deals, hotels and Best Of (AND-OVH-025)
 * @param onSelectCategory Select/deselect a category filter
 * @param onSelectDatePreset Select/deselect a date preset filter
 * @param onShowFilters Open the filter sheet
 * @param onClearFilters Clear all active filters
 * @param onRefresh Trigger pull-to-refresh
 * @param onLoadMore Trigger pagination (load more events)
 * @param onFavoriteClick Toggle event favorite
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun HomeScreen(
    state: HomeScreenState = HomeScreenState(),
    scrollToTopTrigger: Int = 0,
    useWideLayout: Boolean = false,
    onNavigateToEventDetail: (String) -> Unit = {},
    onNavigateToRestaurantDetail: (String) -> Unit = {},
    onNavigateToSubscription: () -> Unit = {},
    onNavigateToTripPlanner: () -> Unit = {},
    showTripPlanner: Boolean = true,
    onNavigateToAskPulse: () -> Unit = {},
    onNavigateToDiscover: () -> Unit = {},
    onNavigateToSurpriseMe: () -> Unit = {},
    onNavigateToExplore: () -> Unit = {},
    onSelectCategory: (EventCategory?) -> Unit = {},
    onSelectDatePreset: (DateFilterPreset?) -> Unit = {},
    onShowFilters: () -> Unit = {},
    onClearFilters: () -> Unit = {},
    onRefresh: () -> Unit = {},
    onLoadMore: () -> Unit = {},
    onFavoriteClick: ((String) -> Unit)? = null,
) {
    val haptic = rememberHapticPerformer()
    val scrollBehavior = TopAppBarDefaults.exitUntilCollapsedScrollBehavior()
    val listState = rememberLazyListState()
    val gridState = rememberLazyGridState()

    // Scroll to top when the user re-taps the active bottom nav tab
    LaunchedEffect(scrollToTopTrigger) {
        if (scrollToTopTrigger > 0) {
            if (useWideLayout) {
                gridState.animateScrollToItem(0)
            } else {
                listState.animateScrollToItem(0)
            }
        }
    }

    // Trigger load more when within 5 items of end
    LaunchedEffect(listState) {
        snapshotFlow {
            val layoutInfo = listState.layoutInfo
            val totalItems = layoutInfo.totalItemsCount
            val lastVisibleIndex = layoutInfo.visibleItemsInfo.lastOrNull()?.index ?: 0
            lastVisibleIndex to totalItems
        }.collect { (lastVisible, total) ->
            if (total > 0 && lastVisible >= total - 5 && state.hasMore && !state.isLoadingMore) {
                onLoadMore()
            }
        }
    }

    // Load more trigger for grid layout
    LaunchedEffect(gridState) {
        snapshotFlow {
            val layoutInfo = gridState.layoutInfo
            val totalItems = layoutInfo.totalItemsCount
            val lastVisibleIndex = layoutInfo.visibleItemsInfo.lastOrNull()?.index ?: 0
            lastVisibleIndex to totalItems
        }.collect { (lastVisible, total) ->
            if (total > 0 && lastVisible >= total - 5 && state.hasMore && !state.isLoadingMore) {
                onLoadMore()
            }
        }
    }

    Scaffold(
        topBar = {
            LargeTopAppBar(
                title = { Text("Des Moines Insider") },
                actions = {
                    // Filter button with badge
                    FilterButton(
                        activeFilterCount = state.activeFilterCount,
                        onClick = {
                            haptic.light()
                            onShowFilters()
                        }
                    )
                },
                scrollBehavior = scrollBehavior,
                colors = TopAppBarDefaults.largeTopAppBarColors(
                    containerColor = MaterialTheme.colorScheme.surface,
                    scrolledContainerColor = MaterialTheme.colorScheme.surface,
                )
            )
        },
        modifier = Modifier.nestedScroll(scrollBehavior.nestedScrollConnection)
    ) { padding ->
        val pullToRefreshState = rememberPullToRefreshState()

        // Haptic feedback on pull-to-refresh completion
        var wasRefreshing by remember { mutableStateOf(false) }
        LaunchedEffect(state.isRefreshing) {
            if (wasRefreshing && !state.isRefreshing) {
                haptic.medium()
            }
            wasRefreshing = state.isRefreshing
        }

        PullToRefreshBox(
            isRefreshing = state.isRefreshing,
            onRefresh = onRefresh,
            state = pullToRefreshState,
            modifier = Modifier
                .fillMaxSize()
                .padding(padding)
        ) {
            // One item builder for both layouts (AND-OVH-025). The phone list
            // and the wide grid used to carry a copy each of every section.
            fun HomeItemSink.homeItems(eventPadding: Dp) {
                section("header") {
                    HeaderSection(countLabel = state.countLabel)
                }
                section("waysToExplore") {
                    WaysToExploreRow(
                        onAskPulse = onNavigateToAskPulse,
                        onSwipe = onNavigateToDiscover,
                        onSurprise = onNavigateToSurpriseMe,
                        onExplore = onNavigateToExplore,
                    )
                }
                if (showTripPlanner) {
                    section("tripPlanner") {
                        TripPlannerHomeCard(onClick = onNavigateToTripPlanner)
                    }
                }
                section("datePresets") {
                    DatePresetsRow(
                        selected = state.selectedDatePreset,
                        onSelect = { preset ->
                            haptic.light()
                            onSelectDatePreset(
                                if (state.selectedDatePreset == preset) null else preset
                            )
                        }
                    )
                }
                section("categoryChips") {
                    CategoryChipsRow(
                        selected = state.selectedCategory,
                        onSelect = { category ->
                            haptic.light()
                            onSelectCategory(
                                if (state.selectedCategory == category) null else category
                            )
                        },
                        onShowAll = {
                            haptic.light()
                            onShowFilters()
                        },
                    )
                }
                section("forYou") {
                    ForYouRail(onNavigateToEvent = onNavigateToEventDetail)
                }
                if (state.errorMessage != null) {
                    section("error") {
                        ErrorBanner(message = state.errorMessage, onRetry = onRefresh)
                    }
                }
                if (state.featuredEvents.isNotEmpty()) {
                    section("featured") {
                        FeaturedEventsSection(
                            events = state.featuredEvents,
                            onEventClick = onNavigateToEventDetail
                        )
                    }
                }
                section("adBanner") {
                    AdBannerView(
                        currentTier = state.currentTier,
                        onUpgradeClick = onNavigateToSubscription,
                        modifier = Modifier
                            .padding(horizontal = Dimens.SpacingLg)
                            .padding(vertical = 4.dp)
                    )
                }
                section("campaignAd") {
                    AdSlot(placement = CampaignAdService.BELOW_FOLD)
                }
                if (state.restaurants.isNotEmpty()) {
                    section("restaurants") {
                        val topRestaurants = remember(state.restaurants) {
                            state.restaurants.take(10)
                        }
                        RestaurantsSection(
                            restaurants = topRestaurants,
                            onRestaurantClick = onNavigateToRestaurantDetail
                        )
                    }
                }
                section("activeFilters") {
                    AnimatedVisibility(
                        visible = state.activeFilterCount > 0,
                        enter = expandVertically() + fadeIn(),
                        exit = shrinkVertically() + fadeOut(),
                    ) {
                        ActiveFiltersBar(
                            count = state.activeFilterCount,
                            onClear = {
                                haptic.light()
                                onClearFilters()
                            }
                        )
                    }
                }

                // Event cards are the only items that take one grid column;
                // the states around them span the full width.
                if (state.isLoading) {
                    skeletons(count = 6) {
                        EventCardSkeleton(
                            modifier = Modifier
                                .padding(horizontal = eventPadding)
                                .padding(vertical = 4.dp)
                        )
                    }
                } else if (state.events.isEmpty() && !state.isConnected) {
                    section("offline") {
                        EmptyStateView(
                            icon = Icons.Filled.WifiOff,
                            title = "You're Offline",
                            message = "Check your internet connection and try again.",
                            actionTitle = "Retry",
                            onAction = onRefresh,
                            modifier = Modifier.padding(top = 40.dp)
                        )
                    }
                } else if (state.events.isEmpty()) {
                    section("empty") {
                        EmptyStateView(
                            icon = Icons.Filled.CalendarMonth,
                            title = "No Events Found",
                            message = "Try adjusting your filters or check back later.",
                            actionTitle = if (state.activeFilterCount > 0) "Clear Filters" else null,
                            onAction = if (state.activeFilterCount > 0) onClearFilters else null,
                            modifier = Modifier.padding(top = 40.dp)
                        )
                    }
                } else {
                    events(state.events) { event ->
                        EventCardView(
                            event = event,
                            onFavoriteClick = onFavoriteClick,
                            modifier = Modifier
                                .padding(horizontal = eventPadding)
                                .padding(vertical = 4.dp)
                                .clickable { onNavigateToEventDetail(event.id) }
                        )
                    }
                    if (state.isLoadingMore) {
                        section("loadMore") {
                            InlineLoadingView()
                        }
                    }
                }
                section("bottomSpacer") {
                    Spacer(modifier = Modifier.height(20.dp))
                }
            }

            if (useWideLayout) {
                // Tablet / landscape: 2-column grid for event cards
                LazyVerticalGrid(
                    columns = GridCells.Fixed(2),
                    state = gridState,
                    modifier = Modifier.fillMaxSize()
                ) {
                    GridItemSink(this).homeItems(eventPadding = Dimens.SpacingMd)
                }
            } else {
                // Phone: single-column LazyColumn
                LazyColumn(
                    state = listState,
                    modifier = Modifier.fillMaxSize()
                ) {
                    ListItemSink(this).homeItems(eventPadding = Dimens.SpacingLg)
                }
            }
        }
    }
}

// region Item builder

/**
 * Where [HomeScreen]'s item builder puts things, so one function fills either
 * a LazyColumn or a LazyVerticalGrid. In the grid every section spans both
 * columns and only event cards sit side by side, which is what the two
 * hand-kept copies did before AND-OVH-025 merged them.
 */
private interface HomeItemSink {
    fun section(key: String, content: @Composable () -> Unit)
    fun skeletons(count: Int, content: @Composable () -> Unit)
    fun events(events: List<Event>, content: @Composable (Event) -> Unit)
}

private class ListItemSink(private val scope: LazyListScope) : HomeItemSink {
    override fun section(key: String, content: @Composable () -> Unit) {
        scope.item(key = key) { content() }
    }

    override fun skeletons(count: Int, content: @Composable () -> Unit) {
        scope.items(count) { content() }
    }

    override fun events(events: List<Event>, content: @Composable (Event) -> Unit) {
        scope.items(items = events, key = { it.id }) { content(it) }
    }
}

private class GridItemSink(private val scope: LazyGridScope) : HomeItemSink {
    override fun section(key: String, content: @Composable () -> Unit) {
        scope.item(key = key, span = { GridItemSpan(maxLineSpan) }) { content() }
    }

    override fun skeletons(count: Int, content: @Composable () -> Unit) {
        scope.items(count) { content() }
    }

    override fun events(events: List<Event>, content: @Composable (Event) -> Unit) {
        scope.gridItems(items = events, key = { it.id }) { content(it) }
    }
}

// endregion

// region Sub-sections

@Composable
private fun HeaderSection(countLabel: String?) {
    Column(
        modifier = Modifier
            .fillMaxWidth()
            .padding(horizontal = Dimens.SpacingLg)
            .padding(top = 4.dp)
    ) {
        Text(
            text = "What's happening in Des Moines",
            style = MaterialTheme.typography.bodyMedium,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
            modifier = Modifier.semantics { heading() }
        )
        if (countLabel != null) {
            Text(
                text = countLabel,
                style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant
            )
        }
    }
}

@Composable
private fun DatePresetsRow(
    selected: DateFilterPreset?,
    onSelect: (DateFilterPreset) -> Unit
) {
    LazyRow(
        contentPadding = PaddingValues(horizontal = Dimens.SpacingLg),
        horizontalArrangement = Arrangement.spacedBy(10.dp),
        modifier = Modifier.padding(vertical = 10.dp)
    ) {
        items(DateFilterPreset.entries.toList()) { preset ->
            val isSelected = selected == preset
            FilterChip(
                selected = isSelected,
                onClick = { onSelect(preset) },
                label = { Text(preset.displayName) },
                shape = CircleShape,
                border = null,
                colors = FilterChipDefaults.filterChipColors(
                    containerColor = MaterialTheme.colorScheme.surfaceVariant,
                    labelColor = MaterialTheme.colorScheme.onSurface,
                    selectedContainerColor = MaterialTheme.colorScheme.primary,
                    selectedLabelColor = MaterialTheme.colorScheme.onPrimary,
                ),
                modifier = Modifier.semantics { contentDescription = "Filter by ${preset.displayName}" },
            )
        }
    }
}

@Composable
private fun CategoryChipsRow(
    selected: EventCategory?,
    onSelect: (EventCategory) -> Unit,
    onShowAll: () -> Unit,
) {
    LazyRow(
        contentPadding = PaddingValues(horizontal = Dimens.SpacingLg),
        horizontalArrangement = Arrangement.spacedBy(10.dp),
    ) {
        items(EventCategory.LEADING) { category ->
            CategoryChip(
                category = category,
                label = category.displayName,
                spoken = "Filter by ${category.displayName}",
                isSelected = selected == category,
                onClick = { onSelect(category) },
            )
        }
        item(key = "more") {
            // A category picked in the sheet that isn't one of the eight shows
            // here, so a filtered list never has every chip looking off.
            val other = selected?.takeIf { it !in EventCategory.LEADING }
            CategoryChip(
                category = other,
                label = other?.displayName ?: "More",
                spoken = if (other != null) "Filter by ${other.displayName}, show all categories" else "More categories",
                isSelected = other != null,
                onClick = onShowAll,
            )
        }
    }
}

@Composable
private fun CategoryChip(
    category: EventCategory?,
    label: String,
    spoken: String,
    isSelected: Boolean,
    onClick: () -> Unit,
) {
    FilterChip(
        selected = isSelected,
        onClick = onClick,
        label = { Text(label) },
        leadingIcon = {
            Icon(
                imageVector = category?.icon ?: Icons.Filled.MoreHoriz,
                contentDescription = null,
                modifier = Modifier.size(16.dp),
            )
        },
        shape = CircleShape,
        border = null,
        colors = FilterChipDefaults.filterChipColors(
            containerColor = MaterialTheme.colorScheme.surfaceVariant,
            labelColor = MaterialTheme.colorScheme.onSurfaceVariant,
            iconColor = MaterialTheme.colorScheme.onSurfaceVariant,
            selectedContainerColor = category?.color ?: MaterialTheme.colorScheme.primary,
            selectedLabelColor = Color.White,
            selectedLeadingIconColor = Color.White,
        ),
        modifier = Modifier.semantics { contentDescription = spoken },
    )
}

@Composable
private fun FeaturedEventsSection(
    events: List<Event>,
    onEventClick: (String) -> Unit
) {
    Column(
        modifier = Modifier.padding(vertical = 8.dp)
    ) {
        Row(
            verticalAlignment = Alignment.CenterVertically,
            modifier = Modifier
                .padding(horizontal = Dimens.SpacingLg)
                .semantics { heading() }
        ) {
            Icon(
                imageVector = Icons.Filled.Star,
                contentDescription = null,
                modifier = Modifier.size(20.dp),
                tint = BrandOrange
            )
            Spacer(modifier = Modifier.width(6.dp))
            Text(
                text = "Featured",
                style = MaterialTheme.typography.titleMedium,
                fontWeight = FontWeight.Bold,
                color = BrandOrange
            )
        }

        Spacer(modifier = Modifier.height(Dimens.SpacingMd))

        LazyRow(
            contentPadding = PaddingValues(horizontal = Dimens.SpacingLg),
            horizontalArrangement = Arrangement.spacedBy(14.dp)
        ) {
            items(events, key = { it.id }) { event ->
                FeaturedEventCard(
                    event = event,
                    modifier = Modifier
                        .clickable { onEventClick(event.id) }
                        .semantics {
                            contentDescription = event.featuredCardAccessibilityLabel
                        }
                )
            }
        }
    }
}

@Composable
private fun RestaurantsSection(
    restaurants: List<Restaurant>,
    onRestaurantClick: (String) -> Unit
) {
    Column(
        modifier = Modifier.padding(vertical = 8.dp)
    ) {
        Row(
            verticalAlignment = Alignment.CenterVertically,
            modifier = Modifier
                .padding(horizontal = Dimens.SpacingLg)
                .semantics { heading() }
        ) {
            Icon(
                imageVector = Icons.Filled.Restaurant,
                contentDescription = null,
                modifier = Modifier.size(20.dp),
                tint = BrandOrange
            )
            Spacer(modifier = Modifier.width(6.dp))
            Text(
                text = "Popular Restaurants",
                style = MaterialTheme.typography.titleMedium,
                fontWeight = FontWeight.Bold,
                color = BrandOrange
            )
        }

        Spacer(modifier = Modifier.height(Dimens.SpacingMd))

        LazyRow(
            contentPadding = PaddingValues(horizontal = Dimens.SpacingLg),
            horizontalArrangement = Arrangement.spacedBy(14.dp)
        ) {
            items(restaurants, key = { it.id }) { restaurant ->
                CompactRestaurantCard(
                    restaurant = restaurant,
                    modifier = Modifier
                        .clickable { onRestaurantClick(restaurant.id) }
                        .semantics {
                            contentDescription = restaurant.compactCardAccessibilityLabel
                        }
                )
            }
        }
    }
}

@Composable
private fun ErrorBanner(
    message: String,
    onRetry: () -> Unit
) {
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .padding(horizontal = Dimens.SpacingLg, vertical = 4.dp)
            .clip(RoundedCornerShape(10.dp))
            .background(MaterialTheme.colorScheme.surfaceVariant)
            .padding(12.dp)
            .semantics { contentDescription = "Error: $message. Tap retry to try again." },
        verticalAlignment = Alignment.CenterVertically
    ) {
        Icon(
            imageVector = Icons.Filled.Warning,
            contentDescription = null,
            modifier = Modifier.size(20.dp),
            tint = Color(0xFFFFC107) // yellow
        )
        Spacer(modifier = Modifier.width(10.dp))
        Text(
            text = message,
            style = MaterialTheme.typography.bodySmall,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
            maxLines = 2,
            modifier = Modifier.weight(1f)
        )
        TextButton(onClick = onRetry) {
            Text(
                text = "Retry",
                style = MaterialTheme.typography.labelMedium,
                fontWeight = FontWeight.Bold,
                color = MaterialTheme.colorScheme.primary
            )
        }
    }
}

@Composable
private fun ActiveFiltersBar(
    count: Int,
    onClear: () -> Unit
) {
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .padding(horizontal = Dimens.SpacingLg, vertical = 6.dp)
            .semantics {
                contentDescription = "$count ${if (count == 1) "filter" else "filters"} active"
            },
        horizontalArrangement = Arrangement.SpaceBetween,
        verticalAlignment = Alignment.CenterVertically
    ) {
        Text(
            text = "$count filter${if (count > 1) "s" else ""} active",
            style = MaterialTheme.typography.labelMedium,
            fontWeight = FontWeight.Medium,
            color = MaterialTheme.colorScheme.onSurfaceVariant
        )
        TextButton(onClick = onClear) {
            Text(
                text = "Clear All",
                style = MaterialTheme.typography.labelMedium,
                fontWeight = FontWeight.SemiBold,
                color = MaterialTheme.colorScheme.primary
            )
        }
    }
}

@Composable
private fun FilterButton(
    activeFilterCount: Int,
    onClick: () -> Unit
) {
    IconButton(onClick = onClick) {
        Box {
            Icon(
                imageVector = Icons.Filled.FilterList,
                contentDescription = if (activeFilterCount > 0)
                    "Filters, $activeFilterCount active"
                else "Filters, no active filters"
            )
            if (activeFilterCount > 0) {
                Box(
                    modifier = Modifier
                        .align(Alignment.TopEnd)
                        .offset(x = 4.dp, y = (-4).dp)
                        .size(16.dp)
                        .clip(CircleShape)
                        .background(Color.Red),
                    contentAlignment = Alignment.Center
                ) {
                    Text(
                        text = "$activeFilterCount",
                        fontSize = 10.sp,
                        fontWeight = FontWeight.Bold,
                        color = Color.White
                    )
                }
            }
        }
    }
}

// endregion

@Preview(showBackground = true)
@Composable
private fun HomeScreenPreview() {
    DesMoinesInsiderTheme {
        HomeScreen(
            state = HomeScreenState(
                events = Event.previewList,
                featuredEvents = Event.previewList.filter { it.isFeatured == true },
                restaurants = listOf(Restaurant.preview),
                totalCount = 42,
                isConnected = true,
            )
        )
    }
}

@Preview(showBackground = true)
@Composable
private fun HomeScreenLoadingPreview() {
    DesMoinesInsiderTheme {
        HomeScreen(
            state = HomeScreenState(isLoading = true)
        )
    }
}

@Preview(showBackground = true)
@Composable
private fun HomeScreenEmptyPreview() {
    DesMoinesInsiderTheme {
        HomeScreen(
            state = HomeScreenState(
                activeFilterCount = 2,
                selectedCategory = EventCategory.MUSIC
            )
        )
    }
}
