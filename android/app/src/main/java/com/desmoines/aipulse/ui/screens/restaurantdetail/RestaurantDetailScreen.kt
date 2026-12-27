package com.desmoines.aipulse.ui.screens.restaurantdetail

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Favorite
import androidx.compose.material.icons.filled.FavoriteBorder
import androidx.compose.material.icons.filled.Share
import androidx.compose.material.icons.outlined.Restaurant
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.tooling.preview.Preview
import androidx.compose.ui.unit.dp
import com.desmoines.aipulse.data.model.Restaurant
import com.desmoines.aipulse.data.model.SubscriptionTier
import com.desmoines.aipulse.data.model.lifecycle
import com.desmoines.aipulse.ui.components.AdBannerView
import com.desmoines.aipulse.ui.components.CachedAsyncImage
import com.desmoines.aipulse.ui.components.DetailLoadCopy
import com.desmoines.aipulse.ui.components.DetailLoadScaffold
import com.desmoines.aipulse.ui.components.DetailLoadState
import com.desmoines.aipulse.ui.components.FullScreenImageViewer
import com.desmoines.aipulse.ui.components.HeartBurst
import com.desmoines.aipulse.ui.components.rememberCurrentInstant
import com.desmoines.aipulse.ui.components.reviews.ReviewsSection
import com.desmoines.aipulse.ui.theme.DesMoinesInsiderTheme
import com.desmoines.aipulse.ui.theme.GlassIntensity
import com.desmoines.aipulse.ui.theme.PremiumTokens
import com.desmoines.aipulse.ui.theme.glassSurface
import com.desmoines.aipulse.util.rememberHapticPerformer

private val LOAD_COPY = DetailLoadCopy(
    loading = "Loading restaurant...",
    notFoundTitle = "Restaurant not found",
    notFoundMessage = "This listing may have been removed.",
    browseLabel = "Browse restaurants",
    failedTitle = "Couldn't load this restaurant",
)

/** Everything a restaurant page can ask its host to do. */
data class RestaurantDetailActions(
    val onNavigateBack: () -> Unit = {},
    val onBrowse: () -> Unit = {},
    val onRetry: () -> Unit = {},
    val onShare: () -> Unit = {},
    val onToggleFavorite: () -> Unit = {},
    val onCall: () -> Unit = {},
    val onOpenLink: (String?) -> Unit = {},
    val onOpenWebsite: () -> Unit = {},
    val onOpenDirections: () -> Unit = {},
    val onShowSubscription: () -> Unit = {},
    val onNavigateToAuth: () -> Unit = {},
    val onOpenReport: () -> Unit = {},
    val onReportNote: (String) -> Unit = {},
    val onSendReport: () -> Unit = {},
    val onDismissReport: () -> Unit = {},
)

/**
 * Restaurant Detail screen matching iOS RestaurantDetailView.swift. The parts
 * under the header live in RestaurantDetailSections.kt.
 */
@Composable
fun RestaurantDetailScreen(
    state: DetailLoadState<Restaurant>,
    report: ClosureReportState,
    isFavorited: Boolean,
    currentTier: SubscriptionTier,
    actions: RestaurantDetailActions,
    distanceText: String? = null,
) {
    var showImageViewer by remember { mutableStateOf(false) }
    val haptic = rememberHapticPerformer()
    val now = rememberCurrentInstant()

    DetailLoadScaffold(
        state = state,
        copy = LOAD_COPY,
        onNavigateBack = actions.onNavigateBack,
        onBrowse = actions.onBrowse,
        onRetry = actions.onRetry,
        actions = {
            IconButton(onClick = {
                haptic.medium()
                actions.onShare()
            }) {
                Icon(Icons.Filled.Share, contentDescription = "Share restaurant")
            }
            var favoriteBurst by remember { mutableIntStateOf(0) }
            LaunchedEffect(isFavorited) {
                if (isFavorited) favoriteBurst++
            }
            HeartBurst(triggerKey = favoriteBurst, modifier = Modifier.size(48.dp)) {
                IconButton(onClick = {
                    haptic.medium()
                    actions.onToggleFavorite()
                }) {
                    Icon(
                        imageVector = if (isFavorited) Icons.Filled.Favorite else Icons.Filled.FavoriteBorder,
                        contentDescription = if (isFavorited) "Remove from saved" else "Save restaurant",
                        tint = if (isFavorited) Color.Red else MaterialTheme.colorScheme.onSurface,
                    )
                }
            }
        },
    ) { restaurant ->
        val closed = restaurant.lifecycle.isClosed
        // A saved copy can lack hours or a phone the real row has, so nothing
        // may say they are missing until the full row is here.
        val isComplete = state is DetailLoadState.Loaded && !state.isSavedCopy

        Column(modifier = Modifier.fillMaxSize().verticalScroll(rememberScrollState())) {
            if (state is DetailLoadState.Loading) {
                LinearProgressIndicator(
                    modifier = Modifier.fillMaxWidth().semantics { contentDescription = "Loading full details" },
                )
            }
            RestaurantDetailHeader(restaurant = restaurant, onImageTap = { showImageViewer = true })
            RestaurantLifecycleBanner(restaurant, now)
            if (state is DetailLoadState.Loaded && state.isSavedCopy) {
                DetailNotice("We couldn't load the latest. This is a saved copy and may be missing details.")
                TextButton(onClick = actions.onRetry, modifier = Modifier.padding(horizontal = 8.dp)) {
                    Text("Retry", color = MaterialTheme.colorScheme.onSurface)
                }
            }
            RestaurantActionButtons(restaurant, closed, actions)
            RestaurantFacts(restaurant, closed, distanceText, now, actions)
            if (!closed) RestaurantHoursSection(restaurant, now, isComplete)
            RestaurantAbout(restaurant, now)
            LocalDiningGuideSection(restaurant, now)
            ReportClosedRow(restaurant, actions.onOpenReport)

            // Reviews (ANDP-035 / ANDP-036)
            Spacer(modifier = Modifier.height(8.dp))
            ReviewsSection(
                contentType = "restaurant",
                contentId = restaurant.id,
                onNavigateToSubscription = actions.onShowSubscription,
                onNavigateToAuth = actions.onNavigateToAuth,
                canWrite = !closed,
            )

            AdBannerView(
                currentTier = currentTier,
                onUpgradeClick = actions.onShowSubscription,
                modifier = Modifier.padding(horizontal = 16.dp).padding(vertical = 8.dp),
            )
            Spacer(modifier = Modifier.height(24.dp))
        }

        if (showImageViewer) {
            FullScreenImageViewer(imageUrl = restaurant.imageUrl, onDismiss = { showImageViewer = false })
        }
        if (report.isOpen) ReportClosedDialog(restaurant.name, report, actions)
    }
}

// region Hero Image Header

@Composable
private fun RestaurantDetailHeader(
    restaurant: Restaurant,
    onImageTap: () -> Unit
) {
    Box(
        modifier = Modifier
            .fillMaxWidth()
            .height(300.dp)
            .then(
                if (restaurant.imageUrl != null) {
                    Modifier.clickable(onClickLabel = "View photo full screen", onClick = onImageTap)
                } else {
                    Modifier
                }
            )
    ) {
        // Image or placeholder
        if (restaurant.imageUrl != null) {
            CachedAsyncImage(
                url = restaurant.imageUrl,
                contentDescription = null,
                modifier = Modifier.fillMaxSize()
            )
        } else {
            Box(
                modifier = Modifier
                    .fillMaxSize()
                    .background(MaterialTheme.colorScheme.surfaceVariant),
                contentAlignment = Alignment.Center
            ) {
                Icon(
                    imageVector = Icons.Outlined.Restaurant,
                    contentDescription = null,
                    tint = MaterialTheme.colorScheme.onSurfaceVariant.copy(alpha = 0.4f),
                    modifier = Modifier.size(64.dp)
                )
            }
        }

        // Layered scrim matching PremiumTokens.ImageScrim
        Box(
            modifier = Modifier
                .fillMaxSize()
                .background(PremiumTokens.ImageScrim)
        )

        // Title overlay, wrapped in glass panel for legibility and cohesion
        Column(
            modifier = Modifier
                .align(Alignment.BottomStart)
                .padding(16.dp)
                .glassSurface(
                    shape = RoundedCornerShape(PremiumTokens.CornerLg),
                    intensity = GlassIntensity.Overlay,
                    elevation = PremiumTokens.Elevation2,
                )
                .padding(horizontal = 14.dp, vertical = 12.dp)
        ) {
            // Cuisine badge
            restaurant.cuisine?.let { cuisine ->
                Surface(
                    shape = RoundedCornerShape(50),
                    color = Color.White.copy(alpha = 0.2f)
                ) {
                    Text(
                        text = cuisine,
                        style = MaterialTheme.typography.labelSmall,
                        fontWeight = FontWeight.Bold,
                        color = Color.White,
                        modifier = Modifier.padding(horizontal = 10.dp, vertical = 4.dp)
                    )
                }
                Spacer(modifier = Modifier.height(6.dp))
            }

            Text(
                text = restaurant.name,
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

// region Previews

@Preview(showBackground = true)
@Composable
private fun RestaurantDetailScreenPreview() {
    DesMoinesInsiderTheme {
        RestaurantDetailScreen(
            state = DetailLoadState.Loaded(Restaurant.preview),
            report = ClosureReportState(),
            isFavorited = false,
            currentTier = SubscriptionTier.INSIDER,
            actions = RestaurantDetailActions(),
        )
    }
}

@Preview(showBackground = true)
@Composable
private fun RestaurantDetailScreenFailedPreview() {
    DesMoinesInsiderTheme {
        RestaurantDetailScreen(
            state = DetailLoadState.Failed,
            report = ClosureReportState(),
            isFavorited = false,
            currentTier = SubscriptionTier.FREE,
            actions = RestaurantDetailActions(),
        )
    }
}

// endregion
