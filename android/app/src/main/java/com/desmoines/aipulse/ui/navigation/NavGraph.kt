package com.desmoines.aipulse.ui.navigation

import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Favorite
import androidx.compose.material.icons.filled.Home
import androidx.compose.material.icons.filled.Map
import androidx.compose.material.icons.filled.Person
import androidx.compose.material.icons.filled.Restaurant
import androidx.compose.material.icons.filled.Search
import androidx.compose.material.icons.outlined.FavoriteBorder
import androidx.compose.material.icons.outlined.Home
import androidx.compose.material.icons.outlined.Map
import androidx.compose.material.icons.outlined.Person
import androidx.compose.material.icons.outlined.Restaurant
import androidx.compose.material.icons.outlined.Search
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.navigation.NavType
import androidx.navigation.navArgument

/**
 * Route definitions for all screens in the app.
 * Mirrors iOS MainTabView.swift tab structure and navigation destinations.
 */
sealed class Route(val route: String) {
    // Top-level tab routes
    data object Home : Route("home")
    data object Dining : Route("dining")
    data object Search : Route("search")
    data object Map : Route("map")
    data object Saved : Route("saved")
    data object Profile : Route("profile")

    // Detail routes
    data object EventDetail : Route("event_detail/{eventId}") {
        fun createRoute(eventId: String) = "event_detail/$eventId"
        val arguments = listOf(navArgument("eventId") { type = NavType.StringType })
    }

    data object RestaurantDetail : Route("restaurant_detail/{restaurantId}") {
        fun createRoute(restaurantId: String) = "restaurant_detail/$restaurantId"
        val arguments = listOf(navArgument("restaurantId") { type = NavType.StringType })
    }

    /** What opened, closed and is coming, opened from the Dining list. */
    data object RestaurantLedger : Route("restaurant_ledger")

    data object AttractionDetail : Route("attraction_detail/{attractionId}") {
        fun createRoute(attractionId: String) = "attraction_detail/$attractionId"
        val arguments = listOf(navArgument("attractionId") { type = NavType.StringType })
    }

    // Auth & flow routes
    data object Auth : Route("auth")
    data object SetNewPassword : Route("set_new_password")
    data object Onboarding : Route("onboarding")
    data object Subscription : Route("subscription")
    data object Settings : Route("settings")
    data object AskPulse : Route("ask_pulse")
    data object Discover : Route("discover")
    data object GroupSession : Route("group_session")
    data object SurpriseMe : Route("surprise_me")
    data object Weekend : Route("weekend")
    data object Neighborhoods : Route("neighborhoods")

    data object NeighborhoodDetail : Route("neighborhood/{slug}") {
        fun createRoute(slug: String) = "neighborhood/$slug"
        val arguments = listOf(navArgument("slug") { type = NavType.StringType })
    }

    /** One annual series, the native /events/series/<slug> (AND-AUDIT-042). */
    data object EventSeries : Route("event_series/{slug}") {
        fun createRoute(slug: String) = "event_series/$slug"
        val arguments = listOf(navArgument("slug") { type = NavType.StringType })
    }

    data object Dashboard : Route("dashboard")
    /** The hub the Home CTA cards moved into (AND-OVH-025). */
    data object Explore : Route("explore")
    data object ContentHubs : Route("content_hubs")
    data object Articles : Route("articles")
    data object Deals : Route("deals")
    data object Hotels : Route("hotels")
    data object BestOf : Route("best_of")

    data object BestOfCategory : Route("best_of/{categoryId}") {
        fun createRoute(categoryId: String) = "best_of/$categoryId"
        val arguments = listOf(navArgument("categoryId") { type = NavType.StringType })
    }

    data object HotelDetail : Route("hotel/{hotelId}") {
        fun createRoute(hotelId: String) = "hotel/$hotelId"
        val arguments = listOf(navArgument("hotelId") { type = NavType.StringType })
    }

    data object ArticleDetail : Route("article/{articleId}") {
        fun createRoute(articleId: String) = "article/$articleId"
        val arguments = listOf(navArgument("articleId") { type = NavType.StringType })
    }

    data object ContentHubDetail : Route("content_hub/{hubId}") {
        fun createRoute(hubId: String) = "content_hub/$hubId"
        val arguments = listOf(navArgument("hubId") { type = NavType.StringType })
    }
    data object TripPlanner : Route("trip_planner")
    data object SavedTrips : Route("saved_trips")

    data object ItineraryDetail : Route("itinerary_detail/{tripId}") {
        fun createRoute(tripId: String) = "itinerary_detail/$tripId"
        val arguments = listOf(navArgument("tripId") { type = NavType.StringType })
    }

    /** Under Settings, signed in only. */
    data object AccountSecurity : Route("account_security")
    /** Under Settings; opened only when the backend has get_my_taste_signals. */
    data object TasteSignals : Route("taste_signals")

    /** Under Settings, signed in only. */
    data object SupportRequests : Route("support_requests")

    // WebView route
    data object WebView : Route("webview/{url}") {
        fun createRoute(url: String) = "webview/${java.net.URLEncoder.encode(url, "UTF-8")}"
        val arguments = listOf(navArgument("url") { type = NavType.StringType })
    }
}

/**
 * Bottom navigation tab configuration matching iOS MainTabView.swift:
 * Home, Dining, Search, Map, Saved, Profile
 */
enum class BottomNavTab(
    val route: String,
    val label: String,
    val selectedIcon: ImageVector,
    val unselectedIcon: ImageVector
) {
    HOME(
        route = Route.Home.route,
        label = "Home",
        selectedIcon = Icons.Filled.Home,
        unselectedIcon = Icons.Outlined.Home
    ),
    DINING(
        route = Route.Dining.route,
        label = "Dining",
        selectedIcon = Icons.Filled.Restaurant,
        unselectedIcon = Icons.Outlined.Restaurant
    ),
    SEARCH(
        route = Route.Search.route,
        label = "Search",
        selectedIcon = Icons.Filled.Search,
        unselectedIcon = Icons.Outlined.Search
    ),
    MAP(
        route = Route.Map.route,
        label = "Map",
        selectedIcon = Icons.Filled.Map,
        unselectedIcon = Icons.Outlined.Map
    ),
    SAVED(
        route = Route.Saved.route,
        label = "Saved",
        selectedIcon = Icons.Filled.Favorite,
        unselectedIcon = Icons.Outlined.FavoriteBorder
    ),
    PROFILE(
        route = Route.Profile.route,
        label = "Profile",
        selectedIcon = Icons.Filled.Person,
        unselectedIcon = Icons.Outlined.Person
    )
}
