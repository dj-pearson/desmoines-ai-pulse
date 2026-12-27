package com.desmoines.aipulse.ui.screens.eventdetail

import androidx.compose.ui.graphics.vector.ImageVector
import com.desmoines.aipulse.ui.components.icon
import com.desmoines.aipulse.ui.components.EventStatusLabel
import android.content.Intent
import androidx.compose.animation.animateContentSize
import androidx.compose.animation.core.Spring
import androidx.compose.animation.core.spring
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
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material.icons.filled.AccessTime
import androidx.compose.material.icons.filled.CalendarMonth
import androidx.compose.material.icons.filled.CheckCircle
import androidx.compose.material.icons.filled.ChevronRight
import androidx.compose.material.icons.filled.ConfirmationNumber
import androidx.compose.material.icons.filled.Directions
import androidx.compose.material.icons.filled.Favorite
import androidx.compose.material.icons.filled.FavoriteBorder
import androidx.compose.material.icons.filled.History
import androidx.compose.material.icons.filled.Link
import androidx.compose.material.icons.filled.LocationOn
import androidx.compose.material.icons.filled.MyLocation
import androidx.compose.material.icons.filled.Notifications
import androidx.compose.material.icons.filled.NotificationsNone
import androidx.compose.material.icons.filled.Share
import androidx.compose.material.icons.filled.Star
import androidx.compose.material.icons.filled.WifiOff
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.Card
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Scaffold
import androidx.compose.material3.SnackbarHost
import androidx.compose.material3.SnackbarHostState
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.TopAppBar
import androidx.compose.material3.TopAppBarDefaults
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.tooling.preview.Preview
import androidx.compose.ui.unit.dp
import com.desmoines.aipulse.data.model.Event
import com.desmoines.aipulse.ui.components.CachedAsyncImage
import com.desmoines.aipulse.ui.components.CategoryBadge
import com.desmoines.aipulse.ui.components.EmptyStateView
import com.desmoines.aipulse.ui.components.FullScreenImageViewer
import com.desmoines.aipulse.ui.components.HeartBurst
import com.desmoines.aipulse.ui.components.LoadingView
import com.desmoines.aipulse.ui.components.reviews.ReviewsSection
import com.desmoines.aipulse.ui.theme.BrandOrange
import com.desmoines.aipulse.ui.theme.DesMoinesInsiderTheme
import com.desmoines.aipulse.ui.theme.GlassIntensity
import com.desmoines.aipulse.ui.theme.PremiumTokens
import com.desmoines.aipulse.ui.theme.StatusSuccess
import com.desmoines.aipulse.ui.theme.glassSurface
import com.desmoines.aipulse.util.EventPastState
import com.desmoines.aipulse.util.EventPrice
import com.desmoines.aipulse.util.EventSeries
import com.desmoines.aipulse.util.EventRunText
import com.desmoines.aipulse.util.EventTimeText
import com.desmoines.aipulse.util.rememberHapticPerformer

/**
 * Event Detail screen matching iOS EventDetailView.swift.
 * Contains: hero header, date/time, info, actions, good to know, and related events.
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun EventDetailScreen(
    state: EventDetailState,
    relatedEvents: List<Event>,
    isFavorited: Boolean,
    calendarAdded: Boolean,
    distanceText: String? = null,
    onNavigateBack: () -> Unit,
    onShare: () -> Unit,
    onToggleFavorite: () -> Unit,
    onAddToCalendar: () -> Unit,
    onOpenDirections: () -> Unit,
    onOpenDirectionsFallback: () -> Unit,
    onShowSubscription: () -> Unit,
    onNavigateToEventDetail: (String) -> Unit,
    onOpenSourceUrl: (String) -> Unit,
    onNavigateToAuth: () -> Unit = {},
    isReminderSet: Boolean = false,
    showReminderButton: Boolean = false,
    reminderMessage: String? = null,
    onToggleReminder: () -> Unit = {},
    onReminderMessageShown: () -> Unit = {},
    /** Opens the native series screen by slug (AND-AUDIT-043). */
    onOpenSeries: (String) -> Unit = {},
    isConnected: Boolean = true,
    onRetry: () -> Unit = {},
    onBrowseEvents: () -> Unit = {},
    onOpenOnWeb: () -> Unit = {},
) {
    val event = (state as? EventDetailState.Loaded)?.event
    var showImageViewer by remember { mutableStateOf(false) }
    val haptic = rememberHapticPerformer()
    val snackbarHostState = remember { SnackbarHostState() }

    LaunchedEffect(reminderMessage) {
        reminderMessage?.let {
            snackbarHostState.showSnackbar(it)
            onReminderMessageShown()
        }
    }

    Scaffold(
        snackbarHost = { SnackbarHost(snackbarHostState) },
        topBar = {
            TopAppBar(
                title = { },
                navigationIcon = {
                    IconButton(onClick = onNavigateBack) {
                        Icon(
                            imageVector = Icons.AutoMirrored.Filled.ArrowBack,
                            contentDescription = "Go back"
                        )
                    }
                },
                actions = {
                    if (event != null) {
                        IconButton(onClick = {
                            haptic.medium()
                            onShare()
                        }) {
                            Icon(
                                imageVector = Icons.Filled.Share,
                                contentDescription = "Share event"
                            )
                        }
                        var favoriteBurst by remember { mutableIntStateOf(0) }
                        LaunchedEffect(isFavorited) {
                            if (isFavorited) favoriteBurst++
                        }
                        HeartBurst(
                            triggerKey = favoriteBurst,
                            modifier = Modifier.size(48.dp),
                        ) {
                            IconButton(onClick = {
                                haptic.medium()
                                onToggleFavorite()
                            }) {
                                Icon(
                                    imageVector = if (isFavorited) Icons.Filled.Favorite else Icons.Filled.FavoriteBorder,
                                    contentDescription = if (isFavorited) "Remove from saved" else "Save event",
                                    tint = if (isFavorited) Color.Red else MaterialTheme.colorScheme.onSurface
                                )
                            }
                        }
                    }
                },
                colors = TopAppBarDefaults.topAppBarColors(
                    containerColor = MaterialTheme.colorScheme.surface
                )
            )
        }
    ) { paddingValues ->
        if (event == null) {
            // One node for all three, so TalkBack hears each change of state.
            Box(
                modifier = Modifier
                    .fillMaxSize()
                    .padding(paddingValues)
                    .semantics { liveRegion = LiveRegionMode.Polite }
            ) {
                EventDetailUnavailable(
                    state = state,
                    isConnected = isConnected,
                    onRetry = onRetry,
                    onBrowseEvents = onBrowseEvents,
                    onOpenOnWeb = onOpenOnWeb,
                )
            }
            return@Scaffold
        }

        // Past rows reach detail from series past years, Saved's Past section
        // and old links; they are not upcoming (AND-AUDIT-044).
        val isPast = remember(event) { EventPastState.isPast(event) }
        var titleIsCut by remember(event.title) { mutableStateOf(false) }
        Column(
            modifier = Modifier
                .fillMaxSize()
                .padding(paddingValues)
                .verticalScroll(rememberScrollState())
        ) {
            // Hero Image Header
            EventDetailHeader(
                event = event,
                onImageTap = { showImageViewer = true },
                onTitleLayout = { cut -> titleIsCut = cut }
            )
            if (titleIsCut) {
                Text(
                    text = event.title,
                    style = MaterialTheme.typography.titleLarge,
                    fontWeight = FontWeight.Bold,
                    // TalkBack already reads the whole title from the hero.
                    modifier = Modifier
                        .padding(horizontal = 16.dp)
                        .padding(top = 16.dp)
                        .clearAndSetSemantics { }
                )
            }

            // Date & Time
            // The notice speaks of "the date below", so it goes above it.
            val notice = event.status.notice
            if (notice != null) {
                Spacer(modifier = Modifier.height(16.dp))
                EventDetailBanner(icon = event.status.icon, text = notice, isWarning = true)
            }
            EventDetailDateTime(event = event, isPast = isPast)
            // A show that was called off didn't happen.
            if (isPast && notice == null) {
                EventDetailBanner(icon = Icons.Filled.History, text = EventPastState.BANNER_TEXT)
            }

            // Info Section (location, price, distance, description)
            EventDetailInfo(
                event = event,
                distanceText = distanceText,
                onOpenDirections = onOpenDirections,
                onOpenDirectionsFallback = onOpenDirectionsFallback
            )

            // Action Buttons
            EventDetailActions(
                event = event,
                offersAddToCalendar = EventPastState.offersAddToCalendar(event, isPast),
                calendarAdded = calendarAdded,
                isReminderSet = isReminderSet,
                showReminderButton = showReminderButton,
                onAddToCalendar = onAddToCalendar,
                onToggleReminder = onToggleReminder,
                onOpenSourceUrl = onOpenSourceUrl,
            )

            // Annual series: the page with every year's dates
            EventDetailSeriesLink(event = event, onOpenSeries = onOpenSeries)

            // Write-up, key facts and questions the row carries
            EventDetailGoodToKnow(event = event)

            // Reviews (ANDP-035 / ANDP-036)
            Spacer(modifier = Modifier.height(8.dp))
            ReviewsSection(
                contentType = "event",
                contentId = event.id,
                onNavigateToSubscription = onShowSubscription,
                onNavigateToAuth = onNavigateToAuth,
            )

            // Related Events
            EventDetailRelated(
                relatedEvents = relatedEvents,
                onNavigateToEventDetail = onNavigateToEventDetail
            )

            Spacer(modifier = Modifier.height(24.dp))
        }
    }

    // Full-screen image viewer
    if (showImageViewer && event != null) {
        FullScreenImageViewer(
            imageUrl = event.imageUrl,
            onDismiss = { showImageViewer = false }
        )
    }
}

/** Loading, not found or failed, each under the bar with its back button. */
@Composable
private fun EventDetailUnavailable(
    state: EventDetailState,
    isConnected: Boolean,
    onRetry: () -> Unit,
    onBrowseEvents: () -> Unit,
    onOpenOnWeb: () -> Unit,
) {
    when (state) {
        EventDetailState.NotFound -> EmptyStateView(
            icon = Icons.Filled.CalendarMonth,
            title = "This event is no longer available",
            message = "It may have been removed, or the link may be wrong.",
            actionTitle = "Browse events",
            onAction = onBrowseEvents,
            secondaryActionTitle = "Open on the website",
            onSecondaryAction = onOpenOnWeb,
        )
        EventDetailState.Failed -> EmptyStateView(
            icon = if (isConnected) Icons.Filled.CalendarMonth else Icons.Filled.WifiOff,
            title = "Couldn't load this event",
            message = if (isConnected) {
                "Something went wrong. Please try again."
            } else {
                "You're offline. The event will load when your connection is back."
            },
            actionTitle = "Try again",
            onAction = onRetry,
        )
        else -> LoadingView(message = "Loading event...")
    }
}

// region Hero Image Header

@Composable
private fun EventDetailHeader(
    event: Event,
    onImageTap: () -> Unit,
    onTitleLayout: (isCut: Boolean) -> Unit
) {
    Box(
        modifier = Modifier
            .fillMaxWidth()
            .height(300.dp)
            .clickable(enabled = event.imageUrl != null) { onImageTap() }
    ) {
        // Image or category color placeholder
        if (event.imageUrl != null) {
            CachedAsyncImage(
                url = event.imageUrl,
                contentDescription = null,
                modifier = Modifier.fillMaxSize()
            )
        } else {
            Box(
                modifier = Modifier
                    .fillMaxSize()
                    .background(
                        Brush.verticalGradient(
                            colors = listOf(
                                event.eventCategory.color,
                                event.eventCategory.color.copy(alpha = 0.7f)
                            )
                        )
                    ),
                contentAlignment = Alignment.Center
            ) {
                // Placeholder icon not shown — category badge below serves that purpose
            }
        }

        // Layered scrim matching PremiumTokens.ImageScrim for consistent
        // legibility across cards, hero headers, and map previews.
        Box(
            modifier = Modifier
                .fillMaxSize()
                .background(PremiumTokens.ImageScrim)
        )

        // Subtle top-left highlight to lift the hero corner
        Box(
            modifier = Modifier
                .fillMaxWidth()
                .height(180.dp)
                .background(
                    Brush.linearGradient(
                        colors = listOf(
                            Color.White.copy(alpha = 0.18f),
                            Color.Transparent,
                        )
                    )
                )
        )

        // Title overlay wrapped in a glass panel so the title and category
        // badge sit on a clearly defined lit surface, not raw imagery.
        Column(
            modifier = Modifier
                .align(Alignment.BottomStart)
                .padding(16.dp)
                .glassSurface(
                    shape = androidx.compose.foundation.shape.RoundedCornerShape(
                        PremiumTokens.CornerLg
                    ),
                    intensity = GlassIntensity.Overlay,
                    elevation = PremiumTokens.Elevation2,
                )
                .padding(horizontal = 14.dp, vertical = 12.dp)
        ) {
            CategoryBadge(category = event.eventCategory)
            Spacer(modifier = Modifier.height(6.dp))
            Text(
                text = event.title,
                style = MaterialTheme.typography.titleLarge,
                fontWeight = FontWeight.Bold,
                color = Color.White,
                maxLines = 3,
                overflow = TextOverflow.Ellipsis,
                onTextLayout = { onTitleLayout(it.hasVisualOverflow) },
                modifier = Modifier.semantics { heading() }
            )
        }
    }
}

// endregion

// region Date & Time

@Composable
private fun EventDetailDateTime(event: Event, isPast: Boolean) {
    // Des Moines day and time, "Time TBA" for a row with no real start time
    // (AND-AUDIT-029); it used to print the 7:31 PM / 3:30 AM placeholder.
    val dayText = EventTimeText.dayText(event, "EEEE, MMMM d, yyyy") ?: return
    val timeText = EventTimeText.timeText(event) ?: return
    val movedFrom = if (isPast) null else EventTimeText.movedFromText(event)
    val runs = if (isPast) null else EventRunText.detailLabel(event)

    Row(
        modifier = Modifier
            .fillMaxWidth()
            .padding(horizontal = 16.dp, vertical = 12.dp)
            .semantics(mergeDescendants = true) {
                val label = EventTimeText.spokenDateTime(event, "EEEE, MMMM d, yyyy") ?: dayText
                val urgency = event.status.label ?: if (isPast) null else event.urgencyLabel
                contentDescription = listOfNotNull(label, runs, movedFrom, urgency).joinToString(". ")
            },
        verticalAlignment = Alignment.CenterVertically
    ) {
        Icon(
            imageVector = Icons.Filled.CalendarMonth,
            contentDescription = null,
            tint = MaterialTheme.colorScheme.primary,
            modifier = Modifier.size(28.dp)
        )
        Spacer(modifier = Modifier.width(10.dp))
        Column(modifier = Modifier.weight(1f)) {
            Text(
                text = dayText,
                style = MaterialTheme.typography.bodyMedium,
                fontWeight = FontWeight.SemiBold
            )
            Text(
                text = timeText,
                style = MaterialTheme.typography.bodyMedium,
                color = MaterialTheme.colorScheme.onSurfaceVariant
            )
            if (runs != null) {
                Text(
                    text = runs,
                    style = MaterialTheme.typography.bodyMedium,
                    color = MaterialTheme.colorScheme.onSurfaceVariant
                )
            }
            if (movedFrom != null) {
                Text(
                    text = movedFrom,
                    style = MaterialTheme.typography.bodySmall,
                    fontWeight = FontWeight.SemiBold,
                    color = MaterialTheme.colorScheme.onSurface
                )
            }
        }

        // Urgency label — icon + text so urgency is not conveyed by color alone.
        // None once the row is past: a show that ended an hour ago read "Today".
        EventStatusLabel(event.status)
        event.urgencyLabel?.takeUnless { isPast || event.status.isCalledOff }?.let { urgency ->
            Surface(
                shape = RoundedCornerShape(50),
                color = BrandOrange
            ) {
                Row(
                    modifier = Modifier.padding(horizontal = 10.dp, vertical = 4.dp),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(4.dp)
                ) {
                    Icon(
                        imageVector = Icons.Filled.AccessTime,
                        contentDescription = null,
                        tint = Color.White,
                        modifier = Modifier.size(14.dp)
                    )
                    Text(
                        text = urgency,
                        style = MaterialTheme.typography.labelSmall,
                        fontWeight = FontWeight.Bold,
                        color = Color.White
                    )
                }
            }
        }
    }
}

// endregion

// region Info Section

@Composable
private fun EventDetailInfo(
    event: Event,
    distanceText: String? = null,
    onOpenDirections: () -> Unit,
    onOpenDirectionsFallback: () -> Unit
) {
    Column(
        modifier = Modifier.padding(16.dp),
        verticalArrangement = Arrangement.spacedBy(14.dp)
    ) {
        // Location row
        Row(
            modifier = Modifier.fillMaxWidth(),
            verticalAlignment = Alignment.CenterVertically
        ) {
            Icon(
                imageVector = Icons.Filled.LocationOn,
                contentDescription = null,
                tint = Color.Red,
                modifier = Modifier.size(28.dp)
            )
            Spacer(modifier = Modifier.width(10.dp))
            Column(modifier = Modifier.weight(1f)) {
                event.venue?.let { venue ->
                    Text(
                        text = venue,
                        style = MaterialTheme.typography.bodyMedium,
                        fontWeight = FontWeight.SemiBold
                    )
                }
                if (!event.location.isNullOrEmpty()) {
                    Text(
                        text = event.location,
                        style = MaterialTheme.typography.bodyMedium,
                        color = MaterialTheme.colorScheme.onSurfaceVariant
                    )
                }
                event.city?.let { city ->
                    Text(
                        text = city,
                        style = MaterialTheme.typography.bodySmall,
                        color = MaterialTheme.colorScheme.onSurfaceVariant.copy(alpha = 0.7f)
                    )
                }
            }

            if (event.coordinate != null) {
                val context = LocalContext.current
                IconButton(
                    onClick = {
                        try {
                            context.startActivity(onOpenDirections.let {
                                // Try Google Maps first, fallback to generic geo intent
                                val intent = Intent(
                                    Intent.ACTION_VIEW,
                                    android.net.Uri.parse(
                                        "google.navigation:q=${event.coordinate!!.latitude},${event.coordinate!!.longitude}"
                                    )
                                ).apply { setPackage("com.google.android.apps.maps") }
                                if (intent.resolveActivity(context.packageManager) != null) {
                                    intent
                                } else {
                                    Intent(
                                        Intent.ACTION_VIEW,
                                        android.net.Uri.parse(
                                            "geo:${event.coordinate!!.latitude},${event.coordinate!!.longitude}?q=${event.coordinate!!.latitude},${event.coordinate!!.longitude}"
                                        )
                                    )
                                }
                            })
                        } catch (_: Exception) {
                            // Fallback handled
                        }
                    },
                    modifier = Modifier.semantics {
                        contentDescription = "Get directions to ${event.venue ?: event.displayLocation}"
                    }
                ) {
                    Icon(
                        imageVector = Icons.Filled.Directions,
                        contentDescription = null,
                        tint = MaterialTheme.colorScheme.primary,
                        modifier = Modifier.size(28.dp)
                    )
                }
            }
        }

        HorizontalDivider()

        // Price row
        Row(
            verticalAlignment = Alignment.CenterVertically
        ) {
            Icon(
                imageVector = Icons.Filled.ConfirmationNumber,
                contentDescription = null,
                tint = StatusSuccess,
                modifier = Modifier.size(28.dp)
            )
            Spacer(modifier = Modifier.width(10.dp))
            if (event.isFree) {
                Row(
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(4.dp)
                ) {
                    Icon(
                        imageVector = Icons.Filled.CheckCircle,
                        contentDescription = null,
                        tint = StatusSuccess,
                        modifier = Modifier.size(18.dp)
                    )
                    Text(
                        text = "Free Event",
                        style = MaterialTheme.typography.bodyMedium,
                        fontWeight = FontWeight.SemiBold,
                        color = StatusSuccess
                    )
                }
            } else if (EventPrice.isFree(event.price) == false) {
                Text(
                    text = event.priceLabel,
                    style = MaterialTheme.typography.bodyMedium,
                    fontWeight = FontWeight.SemiBold
                )
            } else {
                Text(
                    text = event.priceLabel,
                    style = MaterialTheme.typography.bodyMedium,
                    color = MaterialTheme.colorScheme.onSurfaceVariant
                )
            }
        }

        // Distance row (from user's location)
        if (event.coordinate != null && distanceText != null) {
            Row(
                verticalAlignment = Alignment.CenterVertically
            ) {
                Icon(
                    imageVector = Icons.Filled.MyLocation,
                    contentDescription = null,
                    tint = MaterialTheme.colorScheme.primary,
                    modifier = Modifier.size(28.dp)
                )
                Spacer(modifier = Modifier.width(10.dp))
                Text(
                    text = distanceText,
                    style = MaterialTheme.typography.bodyMedium,
                    color = MaterialTheme.colorScheme.onSurfaceVariant
                )
            }
        }
    }

    // Description
    if (event.displayDescription.isNotEmpty()) {
        Column(
            modifier = Modifier
                .fillMaxWidth()
                .padding(horizontal = 16.dp)
                .animateContentSize(
                    animationSpec = spring(stiffness = Spring.StiffnessLow)
                )
        ) {
            Text(
                text = "About",
                style = MaterialTheme.typography.titleMedium,
                fontWeight = FontWeight.Bold,
                modifier = Modifier.semantics { heading() }
            )
            Spacer(modifier = Modifier.height(10.dp))
            Text(
                text = event.displayDescription,
                style = MaterialTheme.typography.bodyMedium,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
                lineHeight = MaterialTheme.typography.bodyMedium.lineHeight
            )
        }
    }
}

/**
 * A line about the event as a whole: "This event has already happened", as iOS
 * shows for an archived row, or that it was cancelled or postponed ([isWarning]).
 */
@Composable
private fun EventDetailBanner(icon: ImageVector, text: String, isWarning: Boolean = false) {
    val colors = MaterialTheme.colorScheme
    val content = if (isWarning) colors.onErrorContainer else colors.onSurfaceVariant
    Surface(
        modifier = Modifier
            .fillMaxWidth()
            .padding(horizontal = 16.dp)
            .semantics(mergeDescendants = true) {},
        shape = RoundedCornerShape(12.dp),
        color = if (isWarning) colors.errorContainer else colors.surfaceVariant,
    ) {
        Row(
            modifier = Modifier.padding(12.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(10.dp),
        ) {
            Icon(
                imageVector = icon,
                contentDescription = null,
                tint = content,
                modifier = Modifier.size(20.dp),
            )
            Text(
                text = text,
                style = MaterialTheme.typography.bodyMedium,
                fontWeight = FontWeight.SemiBold,
                color = content,
            )
        }
    }
}

// endregion

// region Actions

@Composable
private fun EventDetailActions(
    event: Event,
    offersAddToCalendar: Boolean,
    calendarAdded: Boolean,
    isReminderSet: Boolean,
    showReminderButton: Boolean,
    onAddToCalendar: () -> Unit,
    onToggleReminder: () -> Unit,
    onOpenSourceUrl: (String) -> Unit,
) {
    val haptic = rememberHapticPerformer()

    Column(
        modifier = Modifier.padding(horizontal = 16.dp, vertical = 12.dp),
        verticalArrangement = Arrangement.spacedBy(10.dp)
    ) {
        Row(
            modifier = Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.spacedBy(12.dp)
        ) {
            // Add to Calendar, free as it is on a Saved row. Not for a past row.
            if (offersAddToCalendar) {
                Button(
                    onClick = {
                        haptic.medium()
                        onAddToCalendar()
                    },
                    modifier = Modifier.weight(1f),
                    enabled = !calendarAdded,
                    shape = RoundedCornerShape(12.dp),
                    colors = ButtonDefaults.buttonColors(
                        containerColor = if (calendarAdded) StatusSuccess else MaterialTheme.colorScheme.primary,
                        disabledContainerColor = StatusSuccess
                    )
                ) {
                    Icon(
                        imageVector = if (calendarAdded) Icons.Filled.CheckCircle else Icons.Filled.CalendarMonth,
                        contentDescription = null,
                        modifier = Modifier.size(18.dp)
                    )
                    Spacer(modifier = Modifier.width(6.dp))
                    Text(
                        text = if (calendarAdded) "Added" else "Add to Calendar",
                        style = MaterialTheme.typography.labelLarge,
                        fontWeight = FontWeight.Medium
                    )
                }
            }

            // More Info external link
            if (!event.sourceUrl.isNullOrEmpty()) {
                Button(
                    onClick = { onOpenSourceUrl(event.sourceUrl) },
                    modifier = if (offersAddToCalendar) Modifier.weight(1f) else Modifier.fillMaxWidth(),
                    shape = RoundedCornerShape(12.dp),
                    colors = ButtonDefaults.buttonColors(
                        containerColor = MaterialTheme.colorScheme.surfaceVariant
                    )
                ) {
                    Icon(
                        imageVector = Icons.Filled.Link,
                        contentDescription = null,
                        tint = MaterialTheme.colorScheme.onSurface,
                        modifier = Modifier.size(18.dp)
                    )
                    Spacer(modifier = Modifier.width(6.dp))
                    Text(
                        text = "More Info",
                        style = MaterialTheme.typography.labelLarge,
                        fontWeight = FontWeight.Medium,
                        color = MaterialTheme.colorScheme.onSurface
                    )
                }
            }
        }

        // Remind Me button. Hidden once the event has started, unless a reminder
        // is still set and needs a way to be cancelled (matches iOS).
        if (showReminderButton) {
            val reminderLabel = if (isReminderSet) {
                "Cancel reminder for ${event.title}"
            } else {
                "Remind me about ${event.title}"
            }
            Button(
                onClick = {
                    haptic.medium()
                    onToggleReminder()
                },
                modifier = Modifier
                    .fillMaxWidth()
                    .semantics { contentDescription = reminderLabel },
                shape = RoundedCornerShape(12.dp),
                colors = ButtonDefaults.buttonColors(
                    containerColor = if (isReminderSet) BrandOrange else MaterialTheme.colorScheme.surfaceVariant
                )
            ) {
                Icon(
                    imageVector = if (isReminderSet) Icons.Filled.Notifications else Icons.Filled.NotificationsNone,
                    contentDescription = null,
                    tint = if (isReminderSet) Color.White else MaterialTheme.colorScheme.onSurface,
                    modifier = Modifier.size(18.dp)
                )
                Spacer(modifier = Modifier.width(6.dp))
                Text(
                    text = if (isReminderSet) "Reminder set" else "Remind Me",
                    style = MaterialTheme.typography.labelLarge,
                    fontWeight = FontWeight.Medium,
                    color = if (isReminderSet) Color.White else MaterialTheme.colorScheme.onSurface
                )
            }
        }
    }
}

// endregion

// region Series Link

/**
 * "<name> happens every year." and a link to its series screen, for a row
 * EventSeries.forEvent places in one of the web's annual series, as the web's
 * event page does under the ticket button (SEO-043). Nothing for any other row.
 */
@Composable
private fun EventDetailSeriesLink(
    event: Event,
    onOpenSeries: (String) -> Unit,
) {
    val series = EventSeries.forEvent(event.title, event.venue, event.location) ?: return
    Column(modifier = Modifier.padding(horizontal = 16.dp, vertical = 4.dp)) {
        Text(
            text = EventSeries.everyYearSentence(series),
            style = MaterialTheme.typography.bodyMedium,
            color = MaterialTheme.colorScheme.onSurfaceVariant
        )
        TextButton(
            onClick = { onOpenSeries(series.slug) },
            modifier = Modifier.heightIn(min = 48.dp),
            contentPadding = PaddingValues(horizontal = 0.dp, vertical = 8.dp)
        ) {
            Text(
                text = EventSeries.everyYearLinkLabel(series),
                style = MaterialTheme.typography.labelLarge,
                fontWeight = FontWeight.Medium,
                color = MaterialTheme.colorScheme.primary
            )
            Icon(
                imageVector = Icons.Filled.ChevronRight,
                contentDescription = null,
                tint = MaterialTheme.colorScheme.primary,
                modifier = Modifier.size(18.dp)
            )
        }
    }
}

// endregion

// region Related Events

@Composable
private fun EventDetailRelated(
    relatedEvents: List<Event>,
    onNavigateToEventDetail: (String) -> Unit
) {
    if (relatedEvents.isEmpty()) return

    Column(
        modifier = Modifier.padding(vertical = 16.dp)
    ) {
        Text(
            text = "Related Events",
            style = MaterialTheme.typography.titleMedium,
            fontWeight = FontWeight.Bold,
            modifier = Modifier.padding(horizontal = 16.dp)
        )
        Spacer(modifier = Modifier.height(12.dp))

        LazyRow(
            contentPadding = PaddingValues(horizontal = 16.dp),
            horizontalArrangement = Arrangement.spacedBy(14.dp)
        ) {
            items(relatedEvents, key = { it.id }) { related ->
                RelatedEventCard(
                    event = related,
                    onClick = { onNavigateToEventDetail(related.id) }
                )
            }
        }
    }
}

@Composable
private fun RelatedEventCard(
    event: Event,
    onClick: () -> Unit
) {
    Column(
        modifier = Modifier
            .width(180.dp)
            .clickable(onClick = onClick)
            .semantics { contentDescription = event.featuredCardAccessibilityLabel }
    ) {
        CachedAsyncImage(
            url = event.imageUrl,
            contentDescription = null,
            modifier = Modifier
                .width(180.dp)
                .height(100.dp)
                .clip(RoundedCornerShape(10.dp))
        )
        Spacer(modifier = Modifier.height(6.dp))
        Text(
            text = event.title,
            style = MaterialTheme.typography.labelMedium,
            fontWeight = FontWeight.SemiBold,
            maxLines = 2,
            overflow = TextOverflow.Ellipsis
        )
        EventTimeText.dayText(event, "MMM d")?.let { dayText ->
            Text(
                text = dayText,
                style = MaterialTheme.typography.labelSmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant
            )
        }
    }
}

// endregion

// region Previews

@Preview(showBackground = true)
@Composable
private fun EventDetailScreenPreview() {
    DesMoinesInsiderTheme {
        EventDetailScreen(
            state = EventDetailState.Loaded(Event.preview),
            relatedEvents = Event.previewList,
            isFavorited = false,
            calendarAdded = false,
            showReminderButton = true,
            onNavigateBack = {},
            onShare = {},
            onToggleFavorite = {},
            onAddToCalendar = {},
            onOpenDirections = {},
            onOpenDirectionsFallback = {},
            onShowSubscription = {},
            onNavigateToEventDetail = {},
            onOpenSourceUrl = {},
        )
    }
}

@Preview(showBackground = true)
@Composable
private fun EventDetailScreenFreeUserPreview() {
    DesMoinesInsiderTheme {
        EventDetailScreen(
            state = EventDetailState.Loaded(Event.preview),
            relatedEvents = emptyList(),
            isFavorited = true,
            calendarAdded = false,
            onNavigateBack = {},
            onShare = {},
            onToggleFavorite = {},
            onAddToCalendar = {},
            onOpenDirections = {},
            onOpenDirectionsFallback = {},
            onShowSubscription = {},
            onNavigateToEventDetail = {},
            onOpenSourceUrl = {},
        )
    }
}

// endregion
