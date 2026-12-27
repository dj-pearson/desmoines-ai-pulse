package com.desmoines.aipulse.data.repository

import com.desmoines.aipulse.util.AppLogger
import com.desmoines.aipulse.data.local.CacheManager
import com.desmoines.aipulse.data.local.CachedRestaurantsPage
import com.desmoines.aipulse.data.model.DishMatch
import com.desmoines.aipulse.data.model.Restaurant
import com.desmoines.aipulse.data.model.RestaurantSortOption
import com.desmoines.aipulse.data.remote.RestaurantQueryBuilder
import com.desmoines.aipulse.data.remote.RestaurantsQuery
import com.desmoines.aipulse.data.remote.RestaurantsRemoteDataSource
import com.desmoines.aipulse.data.remote.RestaurantsResponse
import com.desmoines.aipulse.util.SafeErrorText
import com.desmoines.aipulse.util.suspendRunCatching
import java.time.Instant
import javax.inject.Inject
import javax.inject.Singleton
/**
 * Repository implementation wrapping [RestaurantsRemoteDataSource] with cache-first strategy.
 * Returns cached data immediately if fresh, fetches from remote otherwise.
 * When offline, serves stale cache instead of error.
 */
@Singleton
class RestaurantsRepositoryImpl @Inject constructor(
    private val remoteDataSource: RestaurantsRemoteDataSource,
    private val cacheManager: CacheManager,
) : RestaurantsRepository {

    override suspend fun fetchRestaurants(
        query: RestaurantsQuery,
        forceRefresh: Boolean,
    ): Result<RestaurantsResponse> {
        // A nearest list is about where the user stood; it is never saved.
        if (query.sortBy == RestaurantSortOption.NEAREST) {
            return suspendRunCatching { remoteDataSource.fetchRestaurants(query) }
        }
        val cacheKey = listKey(query)

        if (!forceRefresh) {
            cacheManager.getCachedRestaurantsPage(cacheKey)?.let { page ->
                return Result.success(cachedRestaurantsResponse(page, query))
            }
        }

        return suspendRunCatching {
            remoteDataSource.fetchRestaurants(query).also { response ->
                cacheManager.cacheRestaurants(cacheKey, response.restaurants, totalCount = response.totalCount)
            }
        }.recoverCatching { error ->
            AppLogger.network.error("fetchRestaurants failed, trying stale cache: ${SafeErrorText.describe(error)}", error)
            cachedRestaurants(query)?.copy(isStale = true) ?: throw error
        }
    }

    override suspend fun cachedRestaurants(query: RestaurantsQuery): RestaurantsResponse? {
        if (query.sortBy == RestaurantSortOption.NEAREST) return null
        return cacheManager.getCachedRestaurantsPage(listKey(query), allowStale = true)
            ?.let { cachedRestaurantsResponse(it, query) }
    }

    override suspend fun fetchRestaurant(id: String): Result<Restaurant> {
        val cacheKey = CacheManager.singleRestaurantKey(id)
        // Only a full row fetched for this page counts as an answer. A copy
        // left by the map or a search has no phone, hours or photo.
        cacheManager.getCachedRestaurants(cacheKey)?.firstOrNull()?.let { return Result.success(it) }

        return suspendRunCatching {
            remoteDataSource.fetchRestaurant(id).also { restaurant ->
                cacheManager.cacheRestaurants(cacheKey, listOf(restaurant))
            }
        }.onFailure { error -> AppLogger.network.error("fetchRestaurant($id) failed: ${SafeErrorText.describe(error)}", error) }
    }

    override suspend fun cachedRestaurant(id: String): Restaurant? =
        cacheManager.getCachedRestaurants(CacheManager.singleRestaurantKey(id), allowStale = true)?.firstOrNull()
            ?: cacheManager.findCachedRestaurant(id)

    override suspend fun fuzzySearchRestaurants(query: String, limit: Int): Result<List<Restaurant>> {
        val cacheKey = CacheManager.restaurantsKey("fuzzy", query, limit)

        if (cacheManager.isCacheFresh(cacheKey)) {
            cacheManager.getCachedRestaurants(cacheKey)?.let { return Result.success(it) }
        }

        return suspendRunCatching {
            remoteDataSource.fuzzySearchRestaurants(query, limit).also { restaurants ->
                cacheManager.cacheRestaurants(cacheKey, restaurants)
            }
        }.recoverCatching { error ->
            AppLogger.network.error("fuzzySearchRestaurants failed, trying stale cache: ${SafeErrorText.describe(error)}", error)
            cacheManager.getCachedRestaurants(cacheKey, allowStale = true) ?: throw error
        }
    }

    override suspend fun fetchNearbyRestaurants(
        latitude: Double,
        longitude: Double,
        radiusMiles: Double,
        limit: Int,
    ): Result<List<Restaurant>> {
        val cacheKey = CacheManager.restaurantsKey("nearby", latitude, longitude, radiusMiles, limit)

        if (cacheManager.isCacheFresh(cacheKey)) {
            cacheManager.getCachedRestaurants(cacheKey)?.let { return Result.success(it) }
        }

        return suspendRunCatching {
            remoteDataSource.fetchNearbyRestaurants(latitude, longitude, radiusMiles, limit).also { restaurants ->
                cacheManager.cacheRestaurants(cacheKey, restaurants)
            }
        }.recoverCatching { error ->
            AppLogger.network.error("fetchNearbyRestaurants failed, trying stale cache: ${SafeErrorText.describe(error)}", error)
            cacheManager.getCachedRestaurants(cacheKey, allowStale = true) ?: throw error
        }
    }

    override suspend fun fetchDinnerCandidates(latitude: Double, longitude: Double): Result<List<Restaurant>> =
        suspendRunCatching { remoteDataSource.fetchDinnerCandidates(latitude, longitude) }
            .onFailure { AppLogger.network.error("fetchDinnerCandidates failed: ${SafeErrorText.describe(it)}", it) }

    override suspend fun fetchAvailableCuisines(): Result<List<String>> {
        // Cuisines are a simple list, cache with a fixed key
        return suspendRunCatching {
            remoteDataSource.fetchAvailableCuisines()
        }.onFailure { AppLogger.network.error("fetchAvailableCuisines failed: ${SafeErrorText.describe(it)}", it) }
    }

    override suspend fun searchDishes(query: String, limit: Int): Result<List<DishMatch>?> =
        suspendRunCatching { remoteDataSource.searchDishes(query, limit) }
            .onFailure { AppLogger.network.error("searchDishes failed: ${SafeErrorText.describe(it)}", it) }

    override suspend fun reportClosed(restaurantId: String, note: String?): Result<Unit> =
        suspendRunCatching { remoteDataSource.reportClosed(restaurantId, note) }
            .onFailure { AppLogger.network.error("reportClosed failed: ${SafeErrorText.describe(it)}", it) }

    companion object {
        /**
         * Every field is labelled: the parts used to be joined with nulls
         * dropped, so a cuisine and a location of the same name shared a key.
         */
        internal fun listKey(query: RestaurantsQuery): String = CacheManager.restaurantsKey(
            "list",
            "q=${query.searchText?.trim().orEmpty()}",
            "cuisine=${query.cuisines.orEmpty().sorted().joinToString(",")}",
            "price=${query.priceRanges.orEmpty().sorted().joinToString(",")}",
            "location=${query.locations.orEmpty().sorted().joinToString(",")}",
            "area=${query.areas.sorted().joinToString(",") { it.slug }}",
            "diet=${query.diets.sorted().joinToString(",") { it.key }}",
            "status=${query.statuses.sorted().joinToString(",")}",
            "rating=${query.minRating}",
            "featured=${query.isFeatured == true}",
            "sort=${query.sortBy}",
            "seed=${seedFor(query)}",
            query.limit,
            query.offset,
        )

        private fun seedFor(query: RestaurantsQuery): Long? =
            if (RestaurantQueryBuilder.usesRotation(query)) {
                query.rotationSeed ?: RestaurantQueryBuilder.rotationSeed(Instant.now())
            } else {
                null
            }
    }
}

/**
 * Turns a cached page back into a response, as cachedEventsResponse does. A
 * cached page that said hasMore = false ended the Dining list at 30 places.
 */
internal fun cachedRestaurantsResponse(page: CachedRestaurantsPage, query: RestaurantsQuery): RestaurantsResponse {
    val total = page.totalCount ?: (query.offset + page.restaurants.size)
    return RestaurantsResponse(
        restaurants = page.restaurants,
        totalCount = total,
        hasMore = if (page.totalCount != null) query.offset + query.limit < total else page.restaurants.size >= query.limit,
    )
}
