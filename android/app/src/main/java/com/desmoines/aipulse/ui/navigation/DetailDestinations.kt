package com.desmoines.aipulse.ui.navigation

import androidx.compose.runtime.getValue
import androidx.compose.runtime.setValue
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import android.content.Intent
import android.os.Build
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.hilt.navigation.compose.hiltViewModel
import androidx.navigation.NavGraphBuilder
import androidx.navigation.NavHostController
import androidx.navigation.compose.composable
import com.desmoines.aipulse.ui.screens.eventdetail.EventDetailScreen
import com.desmoines.aipulse.ui.screens.eventdetail.EventDetailViewModel
import com.desmoines.aipulse.ui.screens.attractiondetail.AttractionDetailScreen
import com.desmoines.aipulse.ui.screens.attractiondetail.AttractionDetailViewModel
import com.desmoines.aipulse.ui.screens.restaurantdetail.RestaurantDetailActions
import com.desmoines.aipulse.ui.screens.restaurantdetail.RestaurantDetailScreen
import com.desmoines.aipulse.ui.screens.restaurantdetail.RestaurantDetailViewModel
import com.desmoines.aipulse.ui.screens.subscription.SubscriptionViewModel

/**
 * Entity detail routes - the ones carrying a navArgument. Split out of MainNavHost.kt
 * the file held every route in the app and every navigation change touched it.
 *
 * Pure move: no route string, navArgument or composable body changed. MainNavHost
 * still calls this, and Route (NavGraph.kt) is still the only source of route
 * strings.
 */

internal fun NavGraphBuilder.addDetailDestinations(navController: NavHostController) {
    composable(
        route = Route.EventDetail.route,
        arguments = Route.EventDetail.arguments
    ) { backStackEntry ->
        val eventId = backStackEntry.arguments?.getString("eventId") ?: return@composable
        val viewModel: EventDetailViewModel = hiltViewModel()
        val state by viewModel.state.collectAsStateWithLifecycle()
        val isConnected by viewModel.isConnected.collectAsStateWithLifecycle()
        val relatedEvents by viewModel.relatedEvents.collectAsStateWithLifecycle()
        val otherDates by viewModel.otherDates.collectAsStateWithLifecycle()
        val dinner by viewModel.dinner.collectAsStateWithLifecycle()
        val isFavorited by viewModel.isFavorited.collectAsStateWithLifecycle()
        val calendarAdded by viewModel.calendarAdded.collectAsStateWithLifecycle()
        val context = androidx.compose.ui.platform.LocalContext.current

        androidx.compose.runtime.LaunchedEffect(eventId) {
            viewModel.loadEvent(eventId)
        }

        // A save can be rejected (signed out, or the free-tier limit reached).
        // Without this the heart just refuses to fill with no explanation.
        val favoriteError by viewModel.favoriteError.collectAsStateWithLifecycle()
        androidx.compose.runtime.LaunchedEffect(favoriteError) {
            favoriteError?.let {
                android.widget.Toast.makeText(context, it, android.widget.Toast.LENGTH_SHORT).show()
                viewModel.clearFavoriteError()
            }
        }

        // Reminders are local notifications, so on API 33+ they need
        // POST_NOTIFICATIONS before the first one is scheduled. Asked here rather
        // than in the ViewModel because only the UI can show the system dialog.
        val isReminderSet by viewModel.isReminderSet.collectAsStateWithLifecycle()
        val showReminderButton by viewModel.showReminderButton.collectAsStateWithLifecycle()
        val reminderMessage by viewModel.reminderMessage.collectAsStateWithLifecycle()
        val reminderPermission = rememberLauncherForActivityResult(
            ActivityResultContracts.RequestPermission()
        ) { granted ->
            if (granted) viewModel.toggleReminder() else viewModel.onNotificationPermissionDenied()
        }

        EventDetailScreen(
            state = state,
            relatedEvents = relatedEvents,
            otherDates = otherDates,
            dinner = dinner,
            onNavigateToRestaurantDetail = { id ->
                navController.navigate(Route.RestaurantDetail.createRoute(id))
            },
            isFavorited = isFavorited,
            calendarAdded = calendarAdded,
            distanceText = viewModel.formattedDistance(),
            onNavigateBack = { navController.popBackStack() },
            onShare = {
                val shareIntent = Intent(Intent.ACTION_SEND).apply {
                    type = "text/plain"
                    putExtra(Intent.EXTRA_TEXT, viewModel.shareText)
                }
                context.startActivity(Intent.createChooser(shareIntent, com.desmoines.aipulse.util.EventShareText.CHOOSER_TITLE))
            },
            onToggleFavorite = { viewModel.toggleFavorite() },
            onAddToCalendar = {
                viewModel.createCalendarIntent()?.let { intent ->
                    // Shows "No calendar app available." instead of crashing
                    // where nothing resolves the insert (AND-AUDIT-028 shares it).
                    if (com.desmoines.aipulse.util.EventCalendarIntent.launch(context, intent)) {
                        viewModel.setCalendarAdded()
                    }
                }
            },
            onOpenDirections = {
                val loaded = (state as? com.desmoines.aipulse.ui.screens.eventdetail.EventDetailState.Loaded)?.event
                val pin = loaded?.coordinate
                if (pin != null) {
                    if (!com.desmoines.aipulse.util.SafeLinkLauncher.start(context, viewModel.createDirectionsIntent())) {
                        com.desmoines.aipulse.util.SafeLinkLauncher.openMap(context, pin.latitude, pin.longitude, loaded.venue)
                    }
                } else {
                    loaded?.let { com.desmoines.aipulse.util.EventDirections.searchText(it) }
                        ?.let { com.desmoines.aipulse.util.SafeLinkLauncher.openMapSearch(context, it) }
                }
            },
            onShowSubscription = {
                navController.navigate(Route.Subscription.route)
            },
            onNavigateToEventDetail = { id ->
                navController.navigate(Route.EventDetail.createRoute(id))
            },
            onOpenSourceUrl = { url ->
                com.desmoines.aipulse.util.SafeLinkLauncher.openUrl(context, url)
            },
            onNavigateToAuth = { navController.navigate(Route.Auth.route) },
            // AND-AUDIT-043: an annual event points at its series screen.
            onOpenSeries = { slug -> navController.navigate(Route.EventSeries.createRoute(slug)) },
            isConnected = isConnected,
            onRetry = { viewModel.retry() },
            onBrowseEvents = {
                if (!navController.popBackStack(Route.Home.route, inclusive = false)) {
                    navController.navigate(Route.Home.route) { launchSingleTop = true }
                }
            },
            // The in-app WebView: a view intent on our own domain is an App
            // Link and would come straight back to this screen.
            onOpenOnWeb = {
                viewModel.webUrl()?.let { url ->
                    navController.navigate(Route.WebView.createRoute(url)) { launchSingleTop = true }
                }
            },
            isReminderSet = isReminderSet,
            showReminderButton = showReminderButton,
            reminderMessage = reminderMessage,
            onToggleReminder = {
                val needsPermission = !isReminderSet &&
                    Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU &&
                    !com.desmoines.aipulse.util.PushNotificationService.hasNotificationPermission(context)
                if (needsPermission) {
                    reminderPermission.launch(android.Manifest.permission.POST_NOTIFICATIONS)
                } else {
                    viewModel.toggleReminder()
                }
            },
            onReminderMessageShown = { viewModel.clearReminderMessage() },
        )
    }

    composable(
        route = Route.RestaurantDetail.route,
        arguments = Route.RestaurantDetail.arguments
    ) { backStackEntry ->
        val restaurantId = backStackEntry.arguments?.getString("restaurantId") ?: return@composable
        val viewModel: RestaurantDetailViewModel = hiltViewModel()
        val restSubViewModel: SubscriptionViewModel = hiltViewModel()
        val restaurantState by viewModel.state.collectAsStateWithLifecycle()
        val closureReport by viewModel.report.collectAsStateWithLifecycle()
        val isFavorited by viewModel.isFavorited.collectAsStateWithLifecycle()
        val restSubState by restSubViewModel.uiState.collectAsStateWithLifecycle()
        val context = androidx.compose.ui.platform.LocalContext.current

        androidx.compose.runtime.LaunchedEffect(restaurantId) {
            viewModel.loadRestaurant(restaurantId)
        }

        // See the event-detail block: a rejected save needs to say why.
        val restaurantFavoriteError by viewModel.favoriteError.collectAsStateWithLifecycle()
        androidx.compose.runtime.LaunchedEffect(restaurantFavoriteError) {
            restaurantFavoriteError?.let {
                android.widget.Toast.makeText(context, it, android.widget.Toast.LENGTH_SHORT).show()
                viewModel.clearFavoriteError()
            }
        }

        RestaurantDetailScreen(
            state = restaurantState,
            report = closureReport,
            isFavorited = isFavorited,
            currentTier = restSubState.currentTier,
            distanceText = viewModel.formattedDistance(),
            actions = RestaurantDetailActions(
                onNavigateBack = { navController.popBackStack() },
                onShare = {
                    val shareIntent = Intent(Intent.ACTION_SEND).apply {
                        type = "text/plain"
                        putExtra(Intent.EXTRA_TEXT, viewModel.shareText)
                    }
                    context.startActivity(Intent.createChooser(shareIntent, "Share Restaurant"))
                },
                onToggleFavorite = { viewModel.toggleFavorite() },
                onCall = {
                    viewModel.createCallIntent()?.let { intent ->
                        // A device with no dialer (most tablets) throws
                        // ActivityNotFoundException here rather than doing nothing.
                        runCatching { context.startActivity(intent) }.onFailure {
                            android.widget.Toast.makeText(
                                context,
                                "No phone app available.",
                                android.widget.Toast.LENGTH_SHORT,
                            ).show()
                        }
                    }
                },
                onOpenWebsite = {
                    viewModel.createWebsiteIntent()?.let { intent ->
                        runCatching { context.startActivity(intent) }.onFailure {
                            android.widget.Toast.makeText(
                                context,
                                "No browser available.",
                                android.widget.Toast.LENGTH_SHORT,
                            ).show()
                        }
                    }
                },
                onOpenDirections = {
                    // Both hops go through the safe launcher: the old catch block
                    // called startActivity again unguarded, so a device with neither
                    // Google Maps nor a geo: handler crashed from inside the handler.
                    if (!com.desmoines.aipulse.util.SafeLinkLauncher.start(context, viewModel.createDirectionsIntent())) {
                        com.desmoines.aipulse.util.SafeLinkLauncher.start(context, viewModel.createDirectionsFallbackIntent())
                    }
                },
                onShowSubscription = {
                    navController.navigate(Route.Subscription.route)
                },
                onNavigateToAuth = { navController.navigate(Route.Auth.route) },
                onBrowse = {
                    // Off the page that has nothing on it, so Back from Dining skips it.
                    navController.popBackStack()
                    navController.navigate(Route.Dining.route) { launchSingleTop = true }
                },
                onRetry = viewModel::retry,
                onOpenLink = { url ->
                    if (!com.desmoines.aipulse.util.SafeLinkLauncher.openUrl(context, url)) {
                        android.widget.Toast.makeText(
                            context,
                            "No browser available.",
                            android.widget.Toast.LENGTH_SHORT,
                        ).show()
                    }
                },
                onOpenReport = viewModel::openReport,
                onReportNote = viewModel::setReportNote,
                onSendReport = viewModel::sendReport,
                onDismissReport = viewModel::dismissReport,
            ),
        )
    }

    composable(
        route = Route.AttractionDetail.route,
        arguments = Route.AttractionDetail.arguments
    ) { backStackEntry ->
        val attractionId = backStackEntry.arguments?.getString("attractionId") ?: return@composable
        val viewModel: AttractionDetailViewModel = hiltViewModel()
        val attraction by viewModel.attraction.collectAsStateWithLifecycle()
        val isLoading by viewModel.isLoading.collectAsStateWithLifecycle()
        val attractionError by viewModel.errorMessage.collectAsStateWithLifecycle()
        val attractionNotFound by viewModel.isNotFound.collectAsStateWithLifecycle()
        val context = androidx.compose.ui.platform.LocalContext.current

        androidx.compose.runtime.LaunchedEffect(attractionId) {
            viewModel.loadAttraction(attractionId)
        }

        AttractionDetailScreen(
            attraction = attraction,
            isLoading = isLoading,
            distanceText = viewModel.formattedDistance(),
            onNavigateBack = { navController.popBackStack() },
            onShare = {
                val shareIntent = Intent(Intent.ACTION_SEND).apply {
                    type = "text/plain"
                    putExtra(Intent.EXTRA_TEXT, viewModel.shareText)
                }
                context.startActivity(Intent.createChooser(shareIntent, "Share Attraction"))
            },
            onOpenWebsite = {
                com.desmoines.aipulse.util.SafeLinkLauncher.start(context, viewModel.createWebsiteIntent())
            },
            onOpenDirections = {
                // The Google Maps intent is package-pinned, so fall back to any
                // geo: handler. Both hops go through the safe launcher: the old
                // catch block called startActivity again unguarded, so a device
                // with neither handler crashed from inside the handler.
                if (!com.desmoines.aipulse.util.SafeLinkLauncher.start(context, viewModel.createDirectionsIntent())) {
                    com.desmoines.aipulse.util.SafeLinkLauncher.start(context, viewModel.createDirectionsFallbackIntent())
                }
            },
            onNavigateToSubscription = { navController.navigate(Route.Subscription.route) },
            onNavigateToAuth = { navController.navigate(Route.Auth.route) },
            errorMessage = attractionError,
            isNotFound = attractionNotFound,
            onRetry = { viewModel.retry() },
            // In the app's web view: an ACTION_VIEW on desmoinesinsider.com is
            // an App Link and would bounce straight back to this screen.
            onOpenOnWeb = {
                navController.navigate(Route.WebView.createRoute(viewModel.webUrl())) { launchSingleTop = true }
            },
        )
    }
}
