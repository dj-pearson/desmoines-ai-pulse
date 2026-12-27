package com.desmoines.aipulse.ui.screens.favorites

import com.desmoines.aipulse.ui.components.EventStatusLabel
import androidx.compose.animation.animateColorAsState
import androidx.compose.animation.animateContentSize
import androidx.compose.animation.core.tween
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Delete
import androidx.compose.material.icons.filled.Event
import androidx.compose.material.icons.filled.MoreVert
import androidx.compose.material.icons.filled.CalendarMonth
import androidx.compose.material.icons.filled.Favorite
import androidx.compose.material.icons.filled.FavoriteBorder
import androidx.compose.material.icons.filled.History
import androidx.compose.material.icons.filled.LocationOn
import androidx.compose.material.icons.filled.Notifications
import androidx.compose.material.icons.filled.NotificationsNone
import androidx.compose.material.icons.filled.Restaurant
import androidx.compose.material.icons.filled.Share
import androidx.compose.material.icons.filled.Star
import androidx.compose.material.icons.filled.WifiOff
import androidx.compose.material.icons.outlined.FavoriteBorder
import androidx.compose.material3.Card
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.LargeTopAppBar
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Scaffold
import androidx.compose.material3.SnackbarHost
import androidx.compose.material3.SnackbarHostState
import androidx.compose.material3.SwipeToDismissBox
import androidx.compose.material3.SwipeToDismissBoxValue
import androidx.compose.material3.rememberSwipeToDismissBoxState
import androidx.compose.material3.Text
import androidx.compose.material3.TopAppBarDefaults
import androidx.compose.material3.pulltorefresh.PullToRefreshBox
import androidx.compose.runtime.Composable
import androidx.compose.foundation.lazy.LazyListState
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.input.nestedscroll.nestedScroll
import androidx.compose.ui.semantics.CustomAccessibilityAction
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.customActions
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.tooling.preview.Preview
import androidx.compose.ui.unit.dp
import com.desmoines.aipulse.data.model.Event
import com.desmoines.aipulse.data.model.Restaurant
import com.desmoines.aipulse.data.model.SubscriptionTier
import com.desmoines.aipulse.ui.components.CachedAsyncImage
import com.desmoines.aipulse.ui.components.EmptyStateView
import com.desmoines.aipulse.ui.components.FavoritesLimitBanner
import com.desmoines.aipulse.ui.components.SubscriptionBanner
import com.desmoines.aipulse.ui.components.BannerStyle
import com.desmoines.aipulse.ui.theme.DesMoinesInsiderTheme
import com.desmoines.aipulse.util.EventCalendarEntry
import com.desmoines.aipulse.util.EventReminderTiming
import com.desmoines.aipulse.util.EventRunText
import com.desmoines.aipulse.util.EventTimeText
import com.desmoines.aipulse.util.minHitTarget
import com.desmoines.aipulse.util.rememberHapticPerformer
import java.time.OffsetDateTime
import java.util.Locale

/**
 * Favorites/Saved screen matching iOS FavoritesView.swift.
 * Shows saved events (upcoming + past) and restaurants with sections.
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun FavoritesScreen(
    state: FavoritesScreenState,
    onNavigateToEventDetail: (String) -> Unit = {},
    onNavigateToRestaurantDetail: (String) -> Unit = {},
    onNavigateToAuth: () -> Unit = {},
    onNavigateToSubscription: () -> Unit = {},
    onRemoveEventFavorite: (String) -> Unit = {},
    onRemoveRestaurantFavorite: (String) -> Unit = {},
    onAddEventToCalendar: (Event) -> Unit = {},
    onShareEvent: (Event) -> Unit = {},
    onToggleEventReminder: (Event) -> Unit = {},
    onReminderMessageShown: () -> Unit = {},
    onRefresh: () -> Unit = {},
    scrollToTopTrigger: Int = 0,
) {
    val scrollBehavior = TopAppBarDefaults.exitUntilCollapsedScrollBehavior()
    val listState = rememberLazyListState()
    val snackbarHostState = remember { SnackbarHostState() }

    // A reminder that did not take says why (too soon, 9am passed, permission
    // denied), as event detail does, instead of the tap looking ignored.
    LaunchedEffect(state.reminderMessage) {
        state.reminderMessage?.let {
            snackbarHostState.showSnackbar(it)
            onReminderMessageShown()
        }
    }

    // Scroll to top when the user re-taps the active bottom nav tab (ANDP-071).
    LaunchedEffect(scrollToTopTrigger) {
        if (scrollToTopTrigger > 0) listState.animateScrollToItem(0)
    }

    Scaffold(
        snackbarHost = { SnackbarHost(snackbarHostState) },
        topBar = {
            LargeTopAppBar(
                title = { Text("Saved") },
                scrollBehavior = scrollBehavior,
            )
        },
        modifier = Modifier.nestedScroll(scrollBehavior.nestedScrollConnection),
    ) { padding ->
        PullToRefreshBox(
            isRefreshing = state.isRefreshing,
            onRefresh = onRefresh,
            modifier = Modifier
                .fillMaxSize()
                .padding(padding),
        ) {
            when {
                !state.isAuthenticated -> {
                    SignInPrompt(onNavigateToAuth = onNavigateToAuth)
                }
                state.isLoading && !state.isRefreshing -> {
                    LoadingView()
                }
                !state.hasAnyFavorites -> {
                    NoFavoritesView(
                        currentTier = state.currentTier,
                        onNavigateToSubscription = onNavigateToSubscription,
                    )
                }
                else -> {
                    SavedContent(
                        state = state,
                        listState = listState,
                        onNavigateToEventDetail = onNavigateToEventDetail,
                        onNavigateToRestaurantDetail = onNavigateToRestaurantDetail,
                        onNavigateToSubscription = onNavigateToSubscription,
                        onRemoveEventFavorite = onRemoveEventFavorite,
                        onRemoveRestaurantFavorite = onRemoveRestaurantFavorite,
                        onAddEventToCalendar = onAddEventToCalendar,
                        onShareEvent = onShareEvent,
                        onToggleEventReminder = onToggleEventReminder,
                    )
                }
            }
        }
    }
}

@Composable
private fun SavedContent(
    state: FavoritesScreenState,
    listState: LazyListState,
    onNavigateToEventDetail: (String) -> Unit,
    onNavigateToRestaurantDetail: (String) -> Unit,
    onNavigateToSubscription: () -> Unit,
    onRemoveEventFavorite: (String) -> Unit,
    onRemoveRestaurantFavorite: (String) -> Unit,
    onAddEventToCalendar: (Event) -> Unit,
    onShareEvent: (Event) -> Unit,
    onToggleEventReminder: (Event) -> Unit,
) {
    LazyColumn(
        state = listState,
        modifier = Modifier.fillMaxSize(),
        verticalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        // Favorites limit banner for free users
        item {
            FavoritesLimitBanner(
                currentCount = state.totalFavoriteCount,
                currentTier = state.currentTier,
                onUpgradeClick = onNavigateToSubscription,
                modifier = Modifier.padding(horizontal = 16.dp, vertical = 8.dp),
            )
        }

        // Header count
        item {
            Text(
                text = "${state.totalFavoriteCount} saved item${if (state.totalFavoriteCount == 1) "" else "s"}",
                style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
                modifier = Modifier.padding(horizontal = 16.dp),
            )
        }

        // Upcoming Events Section
        if (state.upcomingEvents.isNotEmpty()) {
            item {
                SectionHeader(
                    title = "Upcoming Events",
                    icon = Icons.Filled.CalendarMonth,
                    count = state.upcomingEvents.size,
                )
            }
            items(
                items = state.upcomingEvents,
                key = { "event-${it.id}" },
            ) { event ->
                SwipeToDismissItem(
                    onDismiss = { onRemoveEventFavorite(event.id) },
                ) {
                    FavoriteEventRow(
                        event = event,
                        isPast = false,
                        onClick = { onNavigateToEventDetail(event.id) },
                        onRemove = { onRemoveEventFavorite(event.id) },
                        onAddToCalendar = { onAddEventToCalendar(event) },
                        onShare = { onShareEvent(event) },
                        isReminderSet = state.isReminderSet(event.id),
                        onToggleReminder = { onToggleEventReminder(event) },
                        modifier = Modifier.padding(horizontal = 16.dp),
                    )
                }
            }
        }

        // Restaurants Section
        if (state.favoriteRestaurants.isNotEmpty()) {
            item {
                SectionHeader(
                    title = "Restaurants",
                    icon = Icons.Filled.Restaurant,
                    count = state.favoriteRestaurants.size,
                )
            }
            items(
                items = state.favoriteRestaurants,
                key = { "restaurant-${it.id}" },
            ) { restaurant ->
                SwipeToDismissItem(
                    onDismiss = { onRemoveRestaurantFavorite(restaurant.id) },
                ) {
                    FavoriteRestaurantRow(
                        restaurant = restaurant,
                        onClick = { onNavigateToRestaurantDetail(restaurant.id) },
                        onRemove = { onRemoveRestaurantFavorite(restaurant.id) },
                        modifier = Modifier.padding(horizontal = 16.dp),
                    )
                }
            }
        }

        // Past Events Section
        if (state.pastEvents.isNotEmpty()) {
            item {
                SectionHeader(
                    title = "Past Events",
                    icon = Icons.Filled.History,
                    count = state.pastEvents.size,
                )
            }
            items(
                items = state.pastEvents,
                key = { "past-event-${it.id}" },
            ) { event ->
                SwipeToDismissItem(
                    onDismiss = { onRemoveEventFavorite(event.id) },
                ) {
                    FavoriteEventRow(
                        event = event,
                        isPast = true,
                        onClick = { onNavigateToEventDetail(event.id) },
                        onRemove = { onRemoveEventFavorite(event.id) },
                        onShare = { onShareEvent(event) },
                        modifier = Modifier.padding(horizontal = 16.dp),
                    )
                }
            }
        }

        // Bottom spacer
        item { Spacer(modifier = Modifier.height(16.dp)) }
    }
}

// ================================================================
// Swipe to Dismiss
// ================================================================

@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun SwipeToDismissItem(
    onDismiss: () -> Unit,
    content: @Composable () -> Unit,
) {
    val haptic = rememberHapticPerformer()
    val dismissState = rememberSwipeToDismissBoxState(
        confirmValueChange = { value ->
            if (value == SwipeToDismissBoxValue.EndToStart) {
                haptic.medium()
                onDismiss()
                true
            } else {
                false
            }
        },
    )

    SwipeToDismissBox(
        state = dismissState,
        backgroundContent = {
            val color by animateColorAsState(
                targetValue = when (dismissState.targetValue) {
                    SwipeToDismissBoxValue.EndToStart -> MaterialTheme.colorScheme.errorContainer
                    else -> Color.Transparent
                },
                animationSpec = tween(200),
                label = "dismiss-bg",
            )
            Box(
                modifier = Modifier
                    .fillMaxSize()
                    .padding(horizontal = 16.dp)
                    .background(color, RoundedCornerShape(14.dp))
                    .padding(end = 24.dp),
                contentAlignment = Alignment.CenterEnd,
            ) {
                if (dismissState.targetValue == SwipeToDismissBoxValue.EndToStart) {
                    Icon(
                        imageVector = Icons.Filled.Delete,
                        contentDescription = "Remove from saved",
                        tint = MaterialTheme.colorScheme.onErrorContainer,
                        modifier = Modifier
                            .size(28.dp)
                            .background(
                                MaterialTheme.colorScheme.error.copy(alpha = 0.15f),
                                CircleShape,
                            )
                            .padding(4.dp),
                    )
                }
            }
        },
        enableDismissFromStartToEnd = false,
        enableDismissFromEndToStart = true,
        modifier = Modifier.semantics {
            contentDescription = "Swipe left to remove from saved"
        },
    ) {
        content()
    }
}

// ================================================================
// Section Header
// ================================================================

@Composable
private fun SectionHeader(
    title: String,
    icon: ImageVector,
    count: Int,
) {
    Row(
        modifier = Modifier
            .padding(horizontal = 16.dp, vertical = 4.dp)
            .semantics {
                heading()
                contentDescription = "$title, $count ${if (count == 1) "item" else "items"}"
            },
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        Icon(
            imageVector = icon,
            contentDescription = null,
            tint = MaterialTheme.colorScheme.primary,
            modifier = Modifier.size(18.dp),
        )
        Text(
            text = title,
            style = MaterialTheme.typography.titleSmall,
            fontWeight = FontWeight.SemiBold,
        )
        Text(
            text = "($count)",
            style = MaterialTheme.typography.labelSmall,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
        )
    }
}

// ================================================================
// Favorite Event Row
// ================================================================

@Composable
private fun FavoriteEventRow(
    event: Event,
    isPast: Boolean,
    onClick: () -> Unit,
    onRemove: () -> Unit,
    modifier: Modifier = Modifier,
    onAddToCalendar: () -> Unit = {},
    onShare: () -> Unit = {},
    isReminderSet: Boolean = false,
    onToggleReminder: () -> Unit = {},
) {
    val haptic = rememberHapticPerformer()
    val opacity = if (isPast) 0.6f else 1f
    // Past rows and rows with no parseable date offer no calendar action
    // (AND-AUDIT-028), the same rule as iOS showsAddToCalendar.
    val offersCalendar = EventCalendarEntry.forSavedRow(event, isPast) != null
    // The same rule as event detail's Remind Me (AND-AUDIT-033): upcoming rows
    // only, kept while set so it can be cancelled.
    val offersReminder = EventReminderTiming.offersReminder(
        event, isPast = isPast, isSet = isReminderSet, nowMillis = System.currentTimeMillis(),
    )
    val reminderLabel = if (isReminderSet) "Remove reminder" else "Remind me"

    Card(
        modifier = modifier
            .fillMaxWidth()
            .clickable(onClick = onClick)
            .animateContentSize()
            .semantics {
                contentDescription = event.title +
                    event.status.label?.let { ", ${it.lowercase()}" }.orEmpty() +
                    if (isPast) ", past event" else ""
                // TalkBack reaches the row's actions from its actions menu
                // instead of hunting for the small buttons beside the card.
                customActions = buildList {
                    if (offersCalendar) {
                        add(CustomAccessibilityAction("Add to Calendar") { onAddToCalendar(); true })
                    }
                    if (offersReminder) {
                        add(CustomAccessibilityAction(reminderLabel) { onToggleReminder(); true })
                    }
                    // Every row, past ones too, as iOS's Saved context menu does (AND-AUDIT-033).
                    add(CustomAccessibilityAction("Share") { onShare(); true })
                    add(CustomAccessibilityAction("Remove from saved") { onRemove(); true })
                }
            },
        shape = RoundedCornerShape(14.dp),
        elevation = CardDefaults.cardElevation(defaultElevation = 2.dp),
    ) {
        Row(
            modifier = Modifier.padding(10.dp),
            horizontalArrangement = Arrangement.spacedBy(14.dp),
        ) {
            // Event image
            CachedAsyncImage(
                url = event.imageUrl,
                contentDescription = event.title,
                modifier = Modifier
                    .size(80.dp)
                    .clip(RoundedCornerShape(10.dp))
                    .alpha(opacity),
            )

            // Event info
            Column(
                modifier = Modifier
                    .weight(1f)
                    .alpha(opacity),
                verticalArrangement = Arrangement.spacedBy(4.dp),
            ) {
                Text(
                    text = event.title,
                    style = MaterialTheme.typography.bodyMedium,
                    fontWeight = FontWeight.SemiBold,
                    maxLines = 2,
                    overflow = TextOverflow.Ellipsis,
                    color = if (isPast) MaterialTheme.colorScheme.onSurfaceVariant else MaterialTheme.colorScheme.onSurface,
                )

                val dateLine = EventRunText.cardLabel(event)
                    ?: EventTimeText.dateTimeText(event, "MMM d", "h:mm a", ", ")
                dateLine?.let { dateTime ->
                    Row(
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(4.dp),
                    ) {
                        Icon(
                            imageVector = Icons.Filled.CalendarMonth,
                            contentDescription = null,
                            modifier = Modifier.size(12.dp),
                            tint = if (isPast) MaterialTheme.colorScheme.outline else MaterialTheme.colorScheme.onSurfaceVariant,
                        )
                        Text(
                            text = dateTime,
                            style = MaterialTheme.typography.labelSmall,
                            color = if (isPast) MaterialTheme.colorScheme.outline else MaterialTheme.colorScheme.onSurfaceVariant,
                        )
                    }
                }

                Row(
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(4.dp),
                ) {
                    Icon(
                        imageVector = Icons.Filled.LocationOn,
                        contentDescription = null,
                        modifier = Modifier.size(10.dp),
                        tint = MaterialTheme.colorScheme.outline,
                    )
                    Text(
                        text = event.displayLocation,
                        style = MaterialTheme.typography.labelSmall,
                        color = MaterialTheme.colorScheme.outline,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                    )
                }

                if (event.status.isCalledOff) {
                    EventStatusLabel(event.status)
                } else if (isPast) {
                    Text(
                        text = "Past event",
                        style = MaterialTheme.typography.labelSmall,
                        fontWeight = FontWeight.Medium,
                        color = Color(0xFFFF9800), // orange
                    )
                }
            }

            Column(horizontalAlignment = Alignment.CenterHorizontally) {
                // Remove button
                IconButton(
                    onClick = {
                        haptic.medium()
                        onRemove()
                    },
                    modifier = Modifier.semantics { contentDescription = "Remove from saved" },
                ) {
                    Icon(
                        imageVector = Icons.Filled.Favorite,
                        contentDescription = null,
                        tint = Color.Red,
                    )
                }
                SavedEventRowMenu(
                    title = event.title,
                    offersCalendar = offersCalendar,
                    onAddToCalendar = onAddToCalendar,
                    onShare = onShare,
                    offersReminder = offersReminder,
                    isReminderSet = isReminderSet,
                    onToggleReminder = onToggleReminder,
                )
            }
        }
    }
}

/**
 * Overflow menu on a Saved event row. iOS puts these in the row's context
 * menu; a visible overflow button is the Android equivalent, found without
 * knowing to long-press. Share is on every row (AND-AUDIT-033); Add to
 * Calendar only where [offersCalendar] (AND-AUDIT-028: upcoming rows with a
 * parseable date); Remind me / Remove reminder only where [offersReminder]
 * (AND-AUDIT-033, EventReminderTiming.offersReminder).
 */
@Composable
private fun SavedEventRowMenu(
    title: String,
    offersCalendar: Boolean,
    onAddToCalendar: () -> Unit,
    onShare: () -> Unit,
    offersReminder: Boolean = false,
    isReminderSet: Boolean = false,
    onToggleReminder: () -> Unit = {},
) {
    var expanded by remember { mutableStateOf(false) }
    Box {
        IconButton(onClick = { expanded = true }, modifier = Modifier.minHitTarget()) {
            Icon(
                imageVector = Icons.Filled.MoreVert,
                contentDescription = "More options for $title",
                tint = MaterialTheme.colorScheme.onSurfaceVariant,
            )
        }
        DropdownMenu(expanded = expanded, onDismissRequest = { expanded = false }) {
            if (offersCalendar) {
                DropdownMenuItem(
                    text = { Text("Add to Calendar") },
                    leadingIcon = { Icon(Icons.Filled.Event, contentDescription = null) },
                    onClick = {
                        expanded = false
                        onAddToCalendar()
                    },
                )
            }
            if (offersReminder) {
                DropdownMenuItem(
                    text = { Text(if (isReminderSet) "Remove reminder" else "Remind me") },
                    leadingIcon = {
                        Icon(
                            if (isReminderSet) Icons.Filled.Notifications else Icons.Filled.NotificationsNone,
                            contentDescription = null,
                        )
                    },
                    onClick = {
                        expanded = false
                        onToggleReminder()
                    },
                )
            }
            DropdownMenuItem(
                text = { Text("Share") },
                leadingIcon = { Icon(Icons.Filled.Share, contentDescription = null) },
                onClick = {
                    expanded = false
                    onShare()
                },
            )
        }
    }
}

// ================================================================
// Favorite Restaurant Row
// ================================================================

@Composable
private fun FavoriteRestaurantRow(
    restaurant: Restaurant,
    onClick: () -> Unit,
    onRemove: () -> Unit,
    modifier: Modifier = Modifier,
) {
    val haptic = rememberHapticPerformer()

    Card(
        modifier = modifier
            .fillMaxWidth()
            .clickable(onClick = onClick)
            .animateContentSize()
            .semantics {
                contentDescription = restaurant.name
            },
        shape = RoundedCornerShape(14.dp),
        elevation = CardDefaults.cardElevation(defaultElevation = 2.dp),
    ) {
        Row(
            modifier = Modifier.padding(10.dp),
            horizontalArrangement = Arrangement.spacedBy(14.dp),
        ) {
            // Restaurant image
            CachedAsyncImage(
                url = restaurant.imageUrl,
                contentDescription = restaurant.name,
                modifier = Modifier
                    .size(80.dp)
                    .clip(RoundedCornerShape(10.dp)),
            )

            // Restaurant info
            Column(
                modifier = Modifier.weight(1f),
                verticalArrangement = Arrangement.spacedBy(4.dp),
            ) {
                Text(
                    text = restaurant.name,
                    style = MaterialTheme.typography.bodyMedium,
                    fontWeight = FontWeight.SemiBold,
                    maxLines = 2,
                    overflow = TextOverflow.Ellipsis,
                )

                Row(
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(6.dp),
                ) {
                    restaurant.cuisine?.let { cuisine ->
                        Text(
                            text = cuisine,
                            style = MaterialTheme.typography.labelSmall,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                        )
                    }
                    restaurant.priceRange?.let { price ->
                        Text(
                            text = price,
                            style = MaterialTheme.typography.labelSmall,
                            fontWeight = FontWeight.Medium,
                            color = Color(0xFF4CAF50), // green
                        )
                    }
                }

                restaurant.rating?.let { rating ->
                    Row(
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(3.dp),
                    ) {
                        Icon(
                            imageVector = Icons.Filled.Star,
                            contentDescription = null,
                            modifier = Modifier.size(10.dp),
                            tint = Color(0xFFFFD600), // yellow
                        )
                        Text(
                            text = String.format(Locale.US, "%.1f", rating),
                            style = MaterialTheme.typography.labelSmall,
                            fontWeight = FontWeight.Medium,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                        )
                    }
                }

                if (restaurant.displayLocation.isNotEmpty()) {
                    Row(
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(4.dp),
                    ) {
                        Icon(
                            imageVector = Icons.Filled.LocationOn,
                            contentDescription = null,
                            modifier = Modifier.size(10.dp),
                            tint = MaterialTheme.colorScheme.outline,
                        )
                        Text(
                            text = restaurant.displayLocation,
                            style = MaterialTheme.typography.labelSmall,
                            color = MaterialTheme.colorScheme.outline,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                        )
                    }
                }
            }

            // Remove button
            IconButton(
                onClick = {
                    haptic.medium()
                    onRemove()
                },
                modifier = Modifier.semantics { contentDescription = "Remove from saved" },
            ) {
                Icon(
                    imageVector = Icons.Filled.Favorite,
                    contentDescription = null,
                    tint = Color.Red,
                )
            }
        }
    }
}

// ================================================================
// Sign In Prompt
// ================================================================

@Composable
private fun SignInPrompt(onNavigateToAuth: () -> Unit) {
    Column(
        modifier = Modifier
            .fillMaxSize()
            .padding(40.dp),
        horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.Center,
    ) {
        Icon(
            imageVector = Icons.Outlined.FavoriteBorder,
            contentDescription = null,
            modifier = Modifier.size(64.dp),
            tint = MaterialTheme.colorScheme.primary.copy(alpha = 0.6f),
        )

        Spacer(modifier = Modifier.height(16.dp))

        Text(
            text = "Sign In to Save Items",
            style = MaterialTheme.typography.titleMedium,
            fontWeight = FontWeight.Bold,
        )

        Spacer(modifier = Modifier.height(8.dp))

        Text(
            text = "Create an account to save your favorite events and restaurants, and access them from any device.",
            style = MaterialTheme.typography.bodySmall,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
            textAlign = androidx.compose.ui.text.style.TextAlign.Center,
        )

        Spacer(modifier = Modifier.height(24.dp))

        androidx.compose.material3.Button(
            onClick = onNavigateToAuth,
            modifier = Modifier.fillMaxWidth(),
            shape = RoundedCornerShape(12.dp),
        ) {
            Text(
                text = "Sign In",
                style = MaterialTheme.typography.titleSmall,
                fontWeight = FontWeight.SemiBold,
                modifier = Modifier.padding(vertical = 6.dp),
            )
        }
    }
}

// ================================================================
// No Favorites View
// ================================================================

@Composable
private fun NoFavoritesView(
    currentTier: SubscriptionTier,
    onNavigateToSubscription: () -> Unit,
) {
    Column(
        modifier = Modifier
            .fillMaxSize()
            .padding(24.dp),
        horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.Center,
    ) {
        EmptyStateView(
            icon = Icons.Outlined.FavoriteBorder,
            title = "No Saved Items",
            message = "Events and restaurants you save will appear here. Tap the heart icon on any item to save it.",
        )

        Spacer(modifier = Modifier.height(24.dp))

        SubscriptionBanner(
            currentTier = currentTier,
            onUpgradeClick = onNavigateToSubscription,
            style = BannerStyle.COMPACT,
            modifier = Modifier.padding(horizontal = 24.dp),
        )
    }
}

// ================================================================
// Loading View
// ================================================================

@Composable
private fun LoadingView() {
    Column(
        modifier = Modifier.fillMaxSize(),
        horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.Center,
    ) {
        CircularProgressIndicator()
        Spacer(modifier = Modifier.height(16.dp))
        Text(
            text = "Loading saved items...",
            style = MaterialTheme.typography.bodySmall,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
        )
    }
}

// ================================================================
// Previews
// ================================================================

@Preview(showBackground = true)
@Composable
private fun FavoritesScreenSignInPreview() {
    DesMoinesInsiderTheme {
        FavoritesScreen(
            state = FavoritesScreenState(isAuthenticated = false),
        )
    }
}

@Preview(showBackground = true)
@Composable
private fun FavoritesScreenEmptyPreview() {
    DesMoinesInsiderTheme {
        FavoritesScreen(
            state = FavoritesScreenState(isAuthenticated = true),
        )
    }
}

@Preview(showBackground = true)
@Composable
private fun FavoritesScreenLoadingPreview() {
    DesMoinesInsiderTheme {
        FavoritesScreen(
            state = FavoritesScreenState(isAuthenticated = true, isLoading = true),
        )
    }
}
