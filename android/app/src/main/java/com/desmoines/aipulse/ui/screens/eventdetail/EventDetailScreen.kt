package com.desmoines.aipulse.ui.screens.eventdetail

import com.desmoines.aipulse.util.EventPastState
import com.desmoines.aipulse.util.EventSeries
import com.desmoines.aipulse.util.EventTimeText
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
import androidx.compose.material.icons.filled.Lock
import androidx.compose.material.icons.filled.MyLocation
import androidx.compose.material.icons.filled.Notifications
import androidx.compose.material.icons.filled.NotificationsNone
import androidx.compose.material.icons.filled.Share
import androidx.compose.material.icons.filled.Star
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
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.tooling.preview.Preview
import androidx.compose.ui.unit.dp
import com.desmoines.aipulse.data.model.Event
import com.desmoines.aipulse.data.model.EventCategory
import com.desmoines.aipulse.data.model.SubscriptionTier
import com.desmoines.aipulse.ui.components.CachedAsyncImage
import com.desmoines.aipulse.ui.components.CategoryBadge
import com.desmoines.aipulse.ui.components.reviews.ReviewsSection
import com.desmoines.aipulse.ui.components.FullScreenImageViewer
import com.desmoines.aipulse.ui.components.HeartBurst
import com.desmoines.aipulse.ui.components.LoadingView
import com.desmoines.aipulse.ui.components.PremiumBadge
import com.desmoines.aipulse.ui.theme.GlassIntensity
import com.desmoines.aipulse.ui.theme.PremiumTokens
import com.desmoines.aipulse.ui.theme.glassSurface
import com.desmoines.aipulse.ui.theme.BrandOrange
import com.desmoines.aipulse.ui.theme.DesMoinesInsiderTheme
import com.desmoines.aipulse.ui.theme.StatusSuccess
import com.desmoines.aipulse.util.rememberHapticPerformer

/**
 * Event Detail screen matching iOS EventDetailView.swift.
 * Contains: hero header, date/time, info, actions, insider tips, and related events.
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun EventDetailScreen(
    event: Event?,
    relatedEvents: List<Event>,
    isLoading: Boolean,
    isFavorited: Boolean,
    calendarAdded: Boolean,
    currentTier: SubscriptionTier,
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
) {
    var showImageViewer by remember { mutableStateOf(false) }
    val haptic = rememberHapticPerformer()
    val snackbarHostState = remember { SnackbarHostState() }

    LaunchedEffect(reminderMessage) {
        reminderMessage?.let {
            snackbarHostState.showSnackbar(it)
            onReminderMessageShown()
        }
    }

    if (isLoading && event == null) {
        LoadingView(message = "Loading event...")
        return
    }

    if (event == null) {
        LoadingView(message = "Event not found")
        return
    }

    val hasPremiumAccess = currentTier == SubscriptionTier.INSIDER || currentTier == SubscriptionTier.VIP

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
                },
                colors = TopAppBarDefaults.topAppBarColors(
                    containerColor = MaterialTheme.colorScheme.surface
                )
            )
        }
    ) { paddingValues ->
        // Past rows reach detail from series past years, Saved's Past section
        // and old links; they are not upcoming (AND-AUDIT-044).
        val isPast = remember(event) { EventPastState.isPast(event) }
        Column(
            modifier = Modifier
                .fillMaxSize()
                .padding(paddingValues)
                .verticalScroll(rememberScrollState())
        ) {
            // Hero Image Header
            EventDetailHeader(
                event = event,
                onImageTap = { showImageViewer = true }
            )

            // Date & Time
            EventDetailDateTime(event = event, isPast = isPast)
            if (isPast) EventDetailPastBanner()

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
                hasPremiumAccess = hasPremiumAccess,
                calendarAdded = calendarAdded,
                isReminderSet = isReminderSet,
                showReminderButton = showReminderButton,
                onAddToCalendar = onAddToCalendar,
                onToggleReminder = onToggleReminder,
                onShowSubscription = onShowSubscription,
                onOpenSourceUrl = onOpenSourceUrl,
            )

            // Annual series: the page with every year's dates
            EventDetailSeriesLink(event = event, onOpenSeries = onOpenSeries)

            // Insider Tips
            EventDetailInsiderTips(
                event = event,
                hasPremiumAccess = hasPremiumAccess,
                currentTier = currentTier,
                onShowSubscription = onShowSubscription,
            )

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
    if (showImageViewer) {
        FullScreenImageViewer(
            imageUrl = event.imageUrl,
            onDismiss = { showImageViewer = false }
        )
    }
}

// region Hero Image Header

@Composable
private fun EventDetailHeader(
    event: Event,
    onImageTap: () -> Unit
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
                overflow = TextOverflow.Ellipsis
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

    Row(
        modifier = Modifier
            .fillMaxWidth()
            .padding(horizontal = 16.dp, vertical = 12.dp)
            .semantics(mergeDescendants = true) {
                val label = EventTimeText.spokenDateTime(event, "EEEE, MMMM d, yyyy") ?: dayText
                val urgency = if (isPast) null else event.urgencyLabel
                contentDescription = if (urgency != null) "$label. $urgency" else label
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
        }

        // Urgency label — icon + text so urgency is not conveyed by color alone.
        // None once the row is past: a show that ended an hour ago read "Today".
        event.urgencyLabel?.takeUnless { isPast }?.let { urgency ->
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
            } else if (!event.price.isNullOrEmpty()) {
                Text(
                    text = event.price,
                    style = MaterialTheme.typography.bodyMedium,
                    fontWeight = FontWeight.SemiBold
                )
            } else {
                Text(
                    text = "Price not listed",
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
 * "This event has already happened" under the date for a past row, as iOS
 * shows for an archived row and the web marks with "Past event".
 */
@Composable
private fun EventDetailPastBanner() {
    Surface(
        modifier = Modifier
            .fillMaxWidth()
            .padding(horizontal = 16.dp)
            .semantics(mergeDescendants = true) {},
        shape = RoundedCornerShape(12.dp),
        color = MaterialTheme.colorScheme.surfaceVariant,
    ) {
        Row(
            modifier = Modifier.padding(12.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(10.dp),
        ) {
            Icon(
                imageVector = Icons.Filled.History,
                contentDescription = null,
                tint = MaterialTheme.colorScheme.onSurfaceVariant,
                modifier = Modifier.size(20.dp),
            )
            Text(
                text = EventPastState.BANNER_TEXT,
                style = MaterialTheme.typography.bodyMedium,
                fontWeight = FontWeight.SemiBold,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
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
    hasPremiumAccess: Boolean,
    calendarAdded: Boolean,
    isReminderSet: Boolean,
    showReminderButton: Boolean,
    onAddToCalendar: () -> Unit,
    onToggleReminder: () -> Unit,
    onShowSubscription: () -> Unit,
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
            // Add to Calendar — Insider+ feature. Not for a past row.
            if (offersAddToCalendar) {
                if (hasPremiumAccess) {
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
                } else {
                    // Locked calendar button for free users
                    Button(
                        onClick = {
                            haptic.medium()
                            onShowSubscription()
                        },
                        modifier = Modifier.weight(1f),
                        shape = RoundedCornerShape(12.dp),
                        colors = ButtonDefaults.buttonColors(
                            containerColor = MaterialTheme.colorScheme.surfaceVariant
                        )
                    ) {
                        Icon(
                            imageVector = Icons.Filled.Lock,
                            contentDescription = null,
                            tint = MaterialTheme.colorScheme.onSurfaceVariant,
                            modifier = Modifier.size(14.dp)
                        )
                        Spacer(modifier = Modifier.width(4.dp))
                        Text(
                            text = "Calendar",
                            style = MaterialTheme.typography.labelLarge,
                            color = MaterialTheme.colorScheme.onSurfaceVariant
                        )
                        Spacer(modifier = Modifier.width(4.dp))
                        PremiumBadge()
                    }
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

// region Insider Tips

@Composable
private fun EventDetailInsiderTips(
    event: Event,
    hasPremiumAccess: Boolean,
    currentTier: SubscriptionTier,
    onShowSubscription: () -> Unit,
) {
    if (hasPremiumAccess) {
        InsiderTipsPremiumContent(event = event, currentTier = currentTier)
    } else {
        InsiderTipsFreeTeaser(onShowSubscription = onShowSubscription)
    }
}

@Composable
private fun InsiderTipsPremiumContent(
    event: Event,
    currentTier: SubscriptionTier
) {
    val tipText = remember(event.id) { generateInsiderTip(event) }

    Surface(
        modifier = Modifier
            .fillMaxWidth()
            .padding(horizontal = 16.dp, vertical = 8.dp),
        shape = RoundedCornerShape(16.dp),
        color = BrandOrange.copy(alpha = 0.06f)
    ) {
        Column(modifier = Modifier.padding(16.dp)) {
            Row(
                verticalAlignment = Alignment.CenterVertically
            ) {
                Icon(
                    imageVector = Icons.Filled.Star,
                    contentDescription = null,
                    tint = BrandOrange,
                    modifier = Modifier.size(24.dp)
                )
                Spacer(modifier = Modifier.width(8.dp))
                Text(
                    text = "Insider Tip",
                    style = MaterialTheme.typography.titleSmall,
                    fontWeight = FontWeight.Bold,
                    color = BrandOrange
                )
                Spacer(modifier = Modifier.weight(1f))
                PremiumBadge(tier = if (currentTier == SubscriptionTier.VIP) SubscriptionTier.VIP else SubscriptionTier.INSIDER)
            }

            Spacer(modifier = Modifier.height(10.dp))

            Text(
                text = tipText,
                style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
                lineHeight = MaterialTheme.typography.bodySmall.lineHeight
            )
        }
    }
}

@Composable
private fun InsiderTipsFreeTeaser(
    onShowSubscription: () -> Unit
) {
    Surface(
        onClick = onShowSubscription,
        modifier = Modifier
            .fillMaxWidth()
            .padding(horizontal = 16.dp, vertical = 8.dp)
            .semantics { contentDescription = "Unlock Insider Tips by upgrading to a premium plan" },
        shape = RoundedCornerShape(14.dp),
        color = BrandOrange.copy(alpha = 0.06f),
        border = androidx.compose.foundation.BorderStroke(1.dp, BrandOrange.copy(alpha = 0.15f))
    ) {
        Row(
            modifier = Modifier.padding(14.dp),
            verticalAlignment = Alignment.CenterVertically
        ) {
            Icon(
                imageVector = Icons.Filled.Lock,
                contentDescription = null,
                tint = BrandOrange,
                modifier = Modifier.size(20.dp)
            )
            Spacer(modifier = Modifier.width(10.dp))
            Column(modifier = Modifier.weight(1f)) {
                Text(
                    text = "Insider Tips Available",
                    style = MaterialTheme.typography.bodyMedium,
                    fontWeight = FontWeight.SemiBold
                )
                Text(
                    text = "Upgrade to get exclusive tips, calendar sync, and ad-free browsing",
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                    maxLines = 2,
                    overflow = TextOverflow.Ellipsis
                )
            }
            Icon(
                imageVector = Icons.Filled.ChevronRight,
                contentDescription = null,
                tint = MaterialTheme.colorScheme.onSurfaceVariant.copy(alpha = 0.5f),
                modifier = Modifier.size(18.dp)
            )
        }
    }
}

private fun generateInsiderTip(event: Event): String {
    val tips = mutableListOf<String>()

    if (event.isFree) {
        tips.add("This is a free event — arrive early for the best spots!")
    }

    val venue = event.venue
    if (venue != null && venue.lowercase().contains("downtown")) {
        tips.add("Parking can fill up fast downtown. Consider using the Des Moines Skywalk system or DART bus.")
    } else if (event.coordinate != null) {
        tips.add("Check the map for nearby parking options. Rideshare drops off nearby too.")
    }

    when (event.eventCategory) {
        EventCategory.MUSIC -> tips.add("Bring ear protection for indoor venues. Outdoor shows are great with a blanket or lawn chair.")
        EventCategory.FOOD -> tips.add("Come hungry! Many food events offer sample-size portions so you can try everything.")
        EventCategory.OUTDOOR -> tips.add("Check the weather forecast and dress in layers. Iowa weather can change quickly!")
        EventCategory.FAMILY -> tips.add("Most family events have activities for all ages. Strollers are usually welcome.")
        EventCategory.ARTS -> tips.add("Many art events feature local Des Moines artists. Ask about pieces — they love to talk about their work!")
        else -> tips.add("Get there a bit early to find your spot and enjoy the full experience.")
    }

    return tips.joinToString(" ")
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
            event = Event.preview,
            relatedEvents = Event.previewList,
            isLoading = false,
            isFavorited = false,
            calendarAdded = false,
            currentTier = SubscriptionTier.INSIDER,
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
            event = Event.preview,
            relatedEvents = emptyList(),
            isLoading = false,
            isFavorited = true,
            calendarAdded = false,
            currentTier = SubscriptionTier.FREE,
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
