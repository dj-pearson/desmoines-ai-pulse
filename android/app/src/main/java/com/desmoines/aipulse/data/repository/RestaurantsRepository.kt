package com.desmoines.aipulse.data.repository

import com.desmoines.aipulse.data.model.DishMatch
import com.desmoines.aipulse.data.model.Restaurant
import com.desmoines.aipulse.data.remote.RestaurantsQuery
import com.desmoines.aipulse.data.remote.RestaurantsResponse

/**
 * Repository interface for restaurants.
 * Mirrors iOS RestaurantsService actor pattern, wrapping remote calls with error handling.
 */
interface RestaurantsRepository {

    /**
     * Fetch restaurants with filtering, search, sorting, and pagination.
     * [forceRefresh] skips a fresh saved page, for pull to refresh.
     */
    suspend fun fetchRestaurants(
        query: RestaurantsQuery = RestaurantsQuery(),
        forceRefresh: Boolean = false,
    ): Result<RestaurantsResponse>

    /** The saved copy of this page at any age, without touching the network. */
    suspend fun cachedRestaurants(query: RestaurantsQuery): RestaurantsResponse?

    /**
     * Fetch a single restaurant's full row by ID or slug. A failure is returned
     * as one, so the page can say that [cachedRestaurant] is a saved copy.
     */
    suspend fun fetchRestaurant(id: String): Result<Restaurant>

    /**
     * The best saved copy of one restaurant, at once and at any age. It may
     * come from a list that lacks hours or a photo, so show it only while
     * [fetchRestaurant] runs.
     */
    suspend fun cachedRestaurant(id: String): Restaurant?

    /** Fuzzy search restaurants via RPC. */
    suspend fun fuzzySearchRestaurants(query: String, limit: Int = 20): Result<List<Restaurant>>

    /** Fetch nearby restaurants using coordinates. */
    suspend fun fetchNearbyRestaurants(
        latitude: Double,
        longitude: Double,
        radiusMiles: Double = 25.0,
        limit: Int = 100,
    ): Result<List<Restaurant>>

    /** Restaurants with stored hours around a venue, for DinnerBeforeShow to pick from. */
    suspend fun fetchDinnerCandidates(latitude: Double, longitude: Double): Result<List<Restaurant>>

    /** Fetch available cuisine types for filter UI. */
    suspend fun fetchAvailableCuisines(): Result<List<String>>

    /** Restaurants with a dish on a captured menu, or null while the server has no such search. Never cached.
     * The default is all the server returns: areas are applied on the device, so a short metro-wide list
     * would say nobody in Ankeny serves it when somebody does. */
    suspend fun searchDishes(query: String, limit: Int = 200): Result<List<DishMatch>?>

    /**
     * Sends a "this place has closed" report. Fails with
     * [com.desmoines.aipulse.data.remote.ReportLimitException] over the rate limit.
     */
    suspend fun reportClosed(restaurantId: String, note: String?): Result<Unit>
}
