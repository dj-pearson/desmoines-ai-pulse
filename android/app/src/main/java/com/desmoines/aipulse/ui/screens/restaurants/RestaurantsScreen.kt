package com.desmoines.aipulse.ui.screens.restaurants

import android.Manifest
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyListScope
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.AccessTime
import androidx.compose.material.icons.filled.Close
import androidx.compose.material.icons.filled.FilterList
import androidx.compose.material.icons.filled.Info
import androidx.compose.material.icons.filled.Search
import androidx.compose.material.icons.filled.Warning
import androidx.compose.material.icons.outlined.Restaurant
import androidx.compose.material3.Badge
import androidx.compose.material3.BadgedBox
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.InputChip
import androidx.compose.material3.LargeTopAppBar
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Scaffold
import androidx.compose.material3.SnackbarDuration
import androidx.compose.material3.SnackbarHost
import androidx.compose.material3.SnackbarHostState
import androidx.compose.material3.SnackbarResult
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.TopAppBarDefaults
import androidx.compose.material3.pulltorefresh.PullToRefreshBox
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.derivedStateOf
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.input.nestedscroll.nestedScroll
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.unit.Density
import androidx.compose.ui.unit.dp
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.lifecycle.repeatOnLifecycle
import com.desmoines.aipulse.data.model.RestaurantSortOption
import com.desmoines.aipulse.ui.components.AdBannerView
import com.desmoines.aipulse.ui.components.EmptyStateView
import com.desmoines.aipulse.ui.components.InlineLoadingView
import com.desmoines.aipulse.util.rememberHapticPerformer
import kotlinx.coroutines.delay

/** Everything the Dining tab can ask its host or view model to do. */
data class RestaurantsActions(
    val onOpenRestaurant: (String) -> Unit = {},
    val onNavigateToSubscription: () -> Unit = {},
    val onShowFilters: () -> Unit = {},
    val onSearchTextChanged: (String) -> Unit = {},
    val onSortBySelected: (RestaurantSortOption) -> Unit = {},
    val onToggleOpenNow: () -> Unit = {},
    val onFiltersChanged: (RestaurantFilters) -> Unit = {},
    val onClearFilters: () -> Unit = {},
    val onRefresh: () -> Unit = {},
    val onRetry: () -> Unit = {},
    /** The index of the last restaurant on screen. */
    val onLoadMore: (Int) -> Unit = {},
    val onCheckMore: () -> Unit = {},
    val onRetryDishes: () -> Unit = {},
    val onTick: () -> Unit = {},
    val onLocationRequested: () -> Unit = {},
    val onLocationPermissionResult: (Boolean) -> Unit = {},
    val onToggleSaved: (String) -> Unit = {},
    val onSaveNoticeShown: () -> Unit = {},
    val onOpenLedger: () -> Unit = {},
)

/** Restaurants screen (Dining tab) matching iOS RestaurantsView.swift. */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun RestaurantsScreen(
    state: RestaurantsScreenState,
    actions: RestaurantsActions,
    /** The line under "Openings and closings", or null to leave the row out. */
    ledgerSummary: String? = null,
    scrollToTopTrigger: Int = 0,
) {
    val scrollBehavior = TopAppBarDefaults.exitUntilCollapsedScrollBehavior()
    val haptic = rememberHapticPerformer()
    val listState = rememberLazyListState()

    // Scroll to top when the user re-taps the active bottom nav tab (ANDP-071).
    LaunchedEffect(scrollToTopTrigger) {
        if (scrollToTopTrigger > 0) listState.animateScrollToItem(0)
    }

    // Open or closed goes stale while the screen sits there: re-answer it on
    // resume and once a minute.
    val onTick by rememberUpdatedState(actions.onTick)
    val lifecycleOwner = LocalLifecycleOwner.current
    LaunchedEffect(lifecycleOwner) {
        lifecycleOwner.lifecycle.repeatOnLifecycle(Lifecycle.State.RESUMED) {
            while (true) {
                onTick()
                delay(60_000L)
            }
        }
    }

    LoadMoreEffect(state, actions.onLoadMore) {
        val info = listState.layoutInfo
        (info.visibleItemsInfo.lastOrNull()?.index ?: 0) >= info.totalItemsCount - 5
    }

    // Location is asked for only after Nearest is chosen.
    val permissionLauncher = rememberLauncherForActivityResult(
        ActivityResultContracts.RequestMultiplePermissions(),
    ) { granted -> actions.onLocationPermissionResult(granted.values.any { it }) }
    LaunchedEffect(state.requestLocation) {
        if (state.requestLocation) {
            actions.onLocationRequested()
            permissionLauncher.launch(
                arrayOf(Manifest.permission.ACCESS_FINE_LOCATION, Manifest.permission.ACCESS_COARSE_LOCATION),
            )
        }
    }

    val snackbar = remember { SnackbarHostState() }
    LaunchedEffect(state.saveNotice) {
        val notice = state.saveNotice ?: return@LaunchedEffect
        val result = snackbar.showSnackbar(
            message = notice.message,
            actionLabel = "Upgrade".takeIf { notice.canUpgrade },
            withDismissAction = true,
            duration = SnackbarDuration.Long,
        )
        actions.onSaveNoticeShown()
        if (result == SnackbarResult.ActionPerformed) actions.onNavigateToSubscription()
    }

    Scaffold(
        snackbarHost = { SnackbarHost(snackbar) },
        topBar = {
            LargeTopAppBar(
                title = { Text("Restaurants") },
                actions = {
                    FiltersButton(state.activeFilterCount) {
                        haptic.light()
                        actions.onShowFilters()
                    }
                },
                scrollBehavior = scrollBehavior,
            )
        },
        modifier = Modifier.nestedScroll(scrollBehavior.nestedScrollConnection),
    ) { paddingValues ->
        PullToRefreshBox(
            isRefreshing = state.isRefreshing,
            onRefresh = actions.onRefresh,
            modifier = Modifier.fillMaxSize().padding(paddingValues),
        ) {
            LazyColumn(
                state = listState,
                contentPadding = PaddingValues(start = 16.dp, end = 16.dp, bottom = 16.dp),
                verticalArrangement = Arrangement.spacedBy(12.dp),
                modifier = Modifier.fillMaxSize(),
            ) {
                item(key = "search") { SearchField(state.searchText, actions.onSearchTextChanged) }
                item(key = "sort") {
                    SortPicker(
                        selectedSort = state.sortBy,
                        showOpenNowOnly = state.showOpenNowOnly,
                        onSortSelected = {
                            haptic.light()
                            actions.onSortBySelected(it)
                        },
                        onToggleOpenNow = {
                            haptic.light()
                            actions.onToggleOpenNow()
                        },
                    )
                }
                if (state.activeFilterCount > 0) {
                    item(key = "filters") { ActiveFilters(state.filters, actions) }
                }
                if (ledgerSummary != null && state.activeFilterCount == 0) {
                    item(key = "ledger") { LedgerLinkRow(ledgerSummary, actions.onOpenLedger) }
                }
                state.locationMessage?.let { message ->
                    item(key = "location") { Notice(message, Icons.Filled.Info, "Choose area", actions.onShowFilters) }
                }
                state.holiday?.let { holiday ->
                    item(key = "holiday") {
                        Notice("$holiday: places may keep different hours today. Call ahead.", Icons.Filled.Info)
                    }
                }
                item(key = "ad") {
                    AdBannerView(currentTier = state.currentTier, onUpgradeClick = actions.onNavigateToSubscription)
                }
                state.errorMessage?.let { message ->
                    item(key = "error") { Notice(message, Icons.Filled.Warning, "Retry", actions.onRetry) }
                }
                when (val dishes = state.dishes) {
                    DishSearchState.Hidden -> Unit
                    DishSearchState.Failed -> item(key = "dishes") { DishSearchFailed(actions.onRetryDishes) }
                    is DishSearchState.Shown -> item(key = "dishes") {
                        DishMatchesSection(dishes.matches, state.now, actions.onOpenRestaurant)
                    }
                }
                resultRows(state, actions) { id ->
                    haptic.light()
                    actions.onToggleSaved(id)
                }
            }
        }
    }
}

/**
 * Keyed on what a load changes, so a page that leaves the end in view asks for
 * the next. The old effect captured the first state it saw, whose hasMore was
 * false, and never fired.
 */
@Composable
private fun LoadMoreEffect(state: RestaurantsScreenState, onLoadMore: (Int) -> Unit, isNearEnd: () -> Boolean) {
    val nearEnd by remember { derivedStateOf(isNearEnd) }
    LaunchedEffect(nearEnd, state.hasMore, state.isLoadingMore, state.isCheckingMore, state.isRefiltering, state.restaurants.size) {
        if (nearEnd && state.hasMore && !state.isLoadingMore) onLoadMore(state.restaurants.lastIndex)
    }
}

private fun LazyListScope.resultRows(
    state: RestaurantsScreenState,
    actions: RestaurantsActions,
    onToggleSaved: (String) -> Unit,
) {
    if (state.isRefiltering) {
        item(key = "refiltering") {
            LinearProgressIndicator(
                modifier = Modifier.fillMaxWidth().semantics { contentDescription = "Updating results" },
            )
        }
    }
    if (state.isLoading) {
        items(4) { RestaurantCardSkeleton() }
        return
    }
    state.countText?.let { count ->
        item(key = "count") {
            Text(
                count,
                style = MaterialTheme.typography.bodyMedium,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
                modifier = Modifier.semantics { liveRegion = LiveRegionMode.Polite },
            )
        }
    }
    items(state.restaurants, key = { it.id }) { restaurant ->
        Box(modifier = Modifier.alpha(if (state.isRefiltering) 0.5f else 1f)) {
            RestaurantCard(
                restaurant = restaurant,
                now = state.now,
                isFavorited = restaurant.id in state.savedIds,
                onFavoriteClick = { onToggleSaved(restaurant.id) },
                onClick = { actions.onOpenRestaurant(restaurant.id) },
            )
        }
    }
    when {
        state.isCheckingMore -> item(key = "checking") { CheckingMoreRow() }
        state.isLoadingMore -> item(key = "more") { InlineLoadingView() }
        state.isEmptyResult -> item(key = "empty") {
            EmptyStateView(
                icon = Icons.Outlined.Restaurant,
                title = if (state.showOpenNowOnly) "No open restaurants found" else "No restaurants found",
                message = state.emptyMessage,
                actionTitle = when {
                    state.canCheckMore -> "Check more"
                    state.activeFilterCount > 0 -> "Clear filters"
                    else -> null
                },
                onAction = if (state.canCheckMore) actions.onCheckMore else actions.onClearFilters,
                modifier = Modifier.padding(top = 24.dp),
            )
        }
        state.canCheckMore && !state.isRefiltering && state.errorMessage == null -> item(key = "check") {
            OutlinedButton(onClick = actions.onCheckMore, modifier = Modifier.fillMaxWidth()) {
                Text("Check more", color = MaterialTheme.colorScheme.onSurface)
            }
        }
    }
}

@Composable
private fun CheckingMoreRow() {
    Row(
        modifier = Modifier.fillMaxWidth().padding(vertical = 12.dp),
        horizontalArrangement = Arrangement.spacedBy(12.dp, Alignment.CenterHorizontally),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        CircularProgressIndicator(modifier = Modifier.size(20.dp), strokeWidth = 2.dp)
        Text("Checking more restaurants...", style = MaterialTheme.typography.bodyMedium)
    }
}

@Composable
private fun FiltersButton(count: Int, onClick: () -> Unit) {
    IconButton(onClick = onClick) {
        BadgedBox(badge = { if (count > 0) FilterCount(count) }) {
            Icon(
                Icons.Filled.FilterList,
                contentDescription = if (count > 0) "Filters, $count active" else "Filters",
            )
        }
    }
}

/** Kept at its normal size: larger text pushes it past the button's edge, which cuts it off. The button says the count. */
@Composable
private fun FilterCount(count: Int) {
    CompositionLocalProvider(LocalDensity provides Density(LocalDensity.current.density, fontScale = 1f)) {
        Badge { Text("$count") }
    }
}

@Composable
private fun SearchField(text: String, onChange: (String) -> Unit) {
    val focus = LocalFocusManager.current
    OutlinedTextField(
        value = text,
        onValueChange = onChange,
        label = { Text("Search restaurants or dishes") },
        leadingIcon = { Icon(Icons.Filled.Search, contentDescription = null) },
        trailingIcon = if (text.isEmpty()) {
            null
        } else {
            {
                IconButton(onClick = { onChange("") }) {
                    Icon(Icons.Filled.Close, contentDescription = "Clear search")
                }
            }
        },
        singleLine = true,
        shape = RoundedCornerShape(12.dp),
        keyboardOptions = KeyboardOptions(imeAction = ImeAction.Search),
        keyboardActions = KeyboardActions(onSearch = { focus.clearFocus() }),
        modifier = Modifier.fillMaxWidth(),
    )
}

@Composable
private fun SortPicker(
    selectedSort: RestaurantSortOption,
    showOpenNowOnly: Boolean,
    onSortSelected: (RestaurantSortOption) -> Unit,
    onToggleOpenNow: () -> Unit,
) {
    LazyRow(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
        item {
            DiningChip(
                text = "Open Now",
                selected = showOpenNowOnly,
                leadingIcon = {
                    Icon(Icons.Filled.AccessTime, contentDescription = null, modifier = Modifier.size(16.dp))
                },
                onClick = onToggleOpenNow,
            )
        }
        items(RestaurantSortOption.entries.toList()) { option ->
            DiningChip(
                text = option.displayName,
                selected = selectedSort == option,
                spoken = "Sort by ${option.displayName}",
                onClick = { onSortSelected(option) },
            )
        }
    }
}

/** One chip per filter, each removed with a tap, and Clear all at the end. */
@Composable
private fun ActiveFilters(filters: RestaurantFilters, actions: RestaurantsActions) {
    LazyRow(
        horizontalArrangement = Arrangement.spacedBy(8.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        items(filters.chips) { (label, without) ->
            InputChip(
                selected = false,
                onClick = { actions.onFiltersChanged(without) },
                label = { Text(label, modifier = Modifier.padding(vertical = 4.dp)) },
                trailingIcon = { Icon(Icons.Filled.Close, contentDescription = null, modifier = Modifier.size(16.dp)) },
                modifier = Modifier.semantics { contentDescription = "Remove filter: $label" },
            )
        }
        item {
            TextButton(onClick = actions.onClearFilters) {
                Text("Clear all", color = MaterialTheme.colorScheme.onSurface)
            }
        }
    }
}

@Composable
private fun Notice(message: String, icon: ImageVector, actionLabel: String? = null, onAction: () -> Unit = {}) {
    Surface(shape = RoundedCornerShape(12.dp), color = MaterialTheme.colorScheme.surfaceVariant) {
        Row(
            modifier = Modifier.fillMaxWidth().padding(horizontal = 12.dp, vertical = 8.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(10.dp),
        ) {
            Icon(
                icon,
                contentDescription = null,
                tint = MaterialTheme.colorScheme.onSurfaceVariant,
                modifier = Modifier.size(20.dp),
            )
            Column(modifier = Modifier.weight(1f).semantics { liveRegion = LiveRegionMode.Polite }) {
                Text(message, style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurface)
            }
            if (actionLabel != null) {
                TextButton(onClick = onAction) { Text(actionLabel, color = MaterialTheme.colorScheme.onSurface) }
            }
        }
    }
}
