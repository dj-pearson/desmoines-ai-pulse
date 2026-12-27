package com.desmoines.aipulse.data.local

import com.desmoines.aipulse.util.AppLogger
import com.desmoines.aipulse.data.local.dao.AttractionDao
import com.desmoines.aipulse.data.local.dao.CacheMetadataDao
import com.desmoines.aipulse.data.local.dao.EventDao
import com.desmoines.aipulse.data.local.dao.RestaurantDao
import com.desmoines.aipulse.data.local.entity.CacheMetadata
import com.desmoines.aipulse.data.local.entity.CachedAttraction
import com.desmoines.aipulse.data.local.entity.CachedEvent
import com.desmoines.aipulse.data.local.entity.CachedRestaurant
import com.desmoines.aipulse.data.model.Attraction
import com.desmoines.aipulse.data.model.Event
import com.desmoines.aipulse.data.model.Restaurant
import com.desmoines.aipulse.data.remote.SlugLookup
import com.desmoines.aipulse.util.Config
import kotlinx.coroutines.CancellationException
import kotlinx.serialization.encodeToString
import kotlinx.serialization.json.Json
import javax.inject.Inject
import javax.inject.Singleton
private const val PRUNE_AGE_HOURS = 24L

/** A cached events page; [totalCount] is null when the key was not cached as a page. */
data class CachedEventsPage(
    val events: List<Event>,
    val totalCount: Int?,
)

/** A cached restaurants page; [totalCount] is null when the key was not cached as a page. */
data class CachedRestaurantsPage(
    val restaurants: List<Restaurant>,
    val totalCount: Int?,
)

/**
 * Manages offline cache for events, restaurants, and attractions.
 * Mirrors iOS QueryCache.swift behavior:
 * - TTL-based expiration (default 5 minutes from Config)
 * - Stale cache serving when offline
 * - Pruning of entries older than 24 hours on app launch
 * - Cache key includes query parameters for distinct result sets
 */
@Singleton
class CacheManager @Inject constructor(
    private val eventDao: EventDao,
    private val restaurantDao: RestaurantDao,
    private val attractionDao: AttractionDao,
    private val cacheMetadataDao: CacheMetadataDao,
    private val json: Json,
) {

    // region Events

    suspend fun getCachedEvents(cacheKey: String, allowStale: Boolean = false): List<Event>? {
        val metadata = cacheMetadataDao.get(cacheKey) ?: return null
        if (!allowStale && metadata.isExpired) return null
        return try {
            eventDao.getAllByKey(cacheKey).map { json.decodeFromString<Event>(it.jsonData) }
        } catch (e: Exception) {
            AppLogger.cache.warning("Failed to deserialize cached events for $cacheKey", e)
            null
        }
    }

    /**
     * A cached page of events with the server's row count, so the caller can
     * work out hasMore instead of assuming the page was the last one.
     */
    suspend fun getCachedEventsPage(cacheKey: String, allowStale: Boolean = false): CachedEventsPage? {
        val metadata = cacheMetadataDao.get(cacheKey) ?: return null
        if (!allowStale && metadata.isExpired) return null
        return try {
            CachedEventsPage(
                events = eventDao.getAllByKey(cacheKey).map { json.decodeFromString<Event>(it.jsonData) },
                totalCount = metadata.totalCount,
            )
        } catch (e: Exception) {
            AppLogger.cache.warning("Failed to deserialize cached events for $cacheKey", e)
            null
        }
    }

    /**
     * One event by id, honouring the TTL of whichever query cached it. This used
     * to return the row at any age, so an event opened again within the 24-hour
     * retention window was never refetched.
     */
    suspend fun getCachedEvent(id: String, allowStale: Boolean = false): Event? {
        return try {
            val row = eventDao.getById(id) ?: return null
            if (!allowStale) {
                val metadata = cacheMetadataDao.get(row.cacheKey) ?: return null
                if (metadata.isExpired) return null
            }
            json.decodeFromString<Event>(row.jsonData)
        } catch (e: Exception) {
            AppLogger.cache.warning("Failed to deserialize cached event $id", e)
            null
        }
    }

    suspend fun cacheEvents(
        cacheKey: String,
        events: List<Event>,
        ttlMinutes: Int = Config.CACHE_EXPIRATION_MINUTES,
        totalCount: Int? = null,
    ) {
        try {
            val now = System.currentTimeMillis()
            val entities = events.map { event ->
                CachedEvent(
                    id = event.id,
                    jsonData = json.encodeToString(event),
                    cacheKey = cacheKey,
                    cachedAt = now,
                )
            }
            eventDao.deleteByKey(cacheKey)
            eventDao.insertAll(entities)
            cacheMetadataDao.upsert(
                CacheMetadata(
                    cacheKey = cacheKey,
                    cachedAt = now,
                    ttlMinutes = ttlMinutes,
                    itemCount = events.size,
                    totalCount = totalCount,
                )
            )
        } catch (e: Exception) {
            AppLogger.cache.error("Failed to cache events for $cacheKey", e)
        }
    }

    // endregion

    // region Restaurants

    suspend fun getCachedRestaurants(cacheKey: String, allowStale: Boolean = false): List<Restaurant>? {
        val metadata = cacheMetadataDao.get(cacheKey) ?: return null
        if (!allowStale && metadata.isExpired) return null
        return try {
            restaurantDao.getAllByKey(cacheKey).map { json.decodeFromString<Restaurant>(it.jsonData) }
        } catch (e: Exception) {
            AppLogger.cache.warning("Failed to deserialize cached restaurants for $cacheKey", e)
            null
        }
    }

    /**
     * A cached page of restaurants, in the order the server sent it, with the
     * server's row count so the caller can work out hasMore.
     */
    suspend fun getCachedRestaurantsPage(cacheKey: String, allowStale: Boolean = false): CachedRestaurantsPage? {
        val metadata = cacheMetadataDao.get(cacheKey) ?: return null
        val restaurants = getCachedRestaurants(cacheKey, allowStale) ?: return null
        return CachedRestaurantsPage(restaurants, metadata.totalCount)
    }

    /**
     * Any saved copy of one restaurant, whatever its age and whichever query
     * saved it: a full detail row first, then the newest. [idOrSlug] may be the
     * slug of a shared link, which is matched on the decoded row.
     *
     * A copy from a list can lack hours, phone or photo, so this is a preview
     * or an offline fallback and never an answer on its own.
     */
    suspend fun findCachedRestaurant(idOrSlug: String): Restaurant? =
        try {
            val copies = if (SlugLookup.isUuid(idOrSlug)) {
                restaurantDao.getCopies(idOrSlug)
            } else {
                restaurantDao.getCopies(idOrSlug) + restaurantDao.getCopiesContaining("\"slug\":\"$idOrSlug\"")
            }
            copies
                .sortedWith(
                    compareByDescending<CachedRestaurant> { it.cacheKey.startsWith(SINGLE_RESTAURANT_PREFIX) }
                        .thenByDescending { it.cachedAt },
                )
                .firstNotNullOfOrNull { row ->
                    json.decodeFromString<Restaurant>(row.jsonData)
                        .takeIf { it.id == idOrSlug || it.slug == idOrSlug }
                }
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            AppLogger.cache.warning("Failed to read cached restaurant $idOrSlug", e)
            null
        }

    suspend fun cacheRestaurants(
        cacheKey: String,
        restaurants: List<Restaurant>,
        ttlMinutes: Int = Config.CACHE_EXPIRATION_MINUTES,
        totalCount: Int? = null,
    ) {
        try {
            val now = System.currentTimeMillis()
            val entities = restaurants.mapIndexed { index, restaurant ->
                CachedRestaurant(
                    cacheKey = cacheKey,
                    id = restaurant.id,
                    position = index,
                    jsonData = json.encodeToString(restaurant),
                    cachedAt = now,
                )
            }
            restaurantDao.deleteByKey(cacheKey)
            restaurantDao.insertAll(entities)
            cacheMetadataDao.upsert(
                CacheMetadata(
                    cacheKey = cacheKey,
                    cachedAt = now,
                    ttlMinutes = ttlMinutes,
                    itemCount = restaurants.size,
                    totalCount = totalCount,
                )
            )
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            AppLogger.cache.error("Failed to cache restaurants for $cacheKey", e)
        }
    }

    // endregion

    // region Attractions

    suspend fun getCachedAttractions(cacheKey: String, allowStale: Boolean = false): List<Attraction>? {
        val metadata = cacheMetadataDao.get(cacheKey) ?: return null
        if (!allowStale && metadata.isExpired) return null
        return try {
            attractionDao.getAllByKey(cacheKey).map { json.decodeFromString<Attraction>(it.jsonData) }
        } catch (e: Exception) {
            AppLogger.cache.warning("Failed to deserialize cached attractions for $cacheKey", e)
            null
        }
    }

    suspend fun getCachedAttraction(id: String): Attraction? {
        return try {
            attractionDao.getById(id)?.let { json.decodeFromString<Attraction>(it.jsonData) }
        } catch (e: Exception) {
            AppLogger.cache.warning("Failed to deserialize cached attraction $id", e)
            null
        }
    }

    suspend fun cacheAttractions(cacheKey: String, attractions: List<Attraction>, ttlMinutes: Int = Config.CACHE_EXPIRATION_MINUTES) {
        try {
            val now = System.currentTimeMillis()
            val entities = attractions.map { attraction ->
                CachedAttraction(
                    id = attraction.id,
                    jsonData = json.encodeToString(attraction),
                    cacheKey = cacheKey,
                    cachedAt = now,
                )
            }
            attractionDao.deleteByKey(cacheKey)
            attractionDao.insertAll(entities)
            cacheMetadataDao.upsert(
                CacheMetadata(cacheKey = cacheKey, cachedAt = now, ttlMinutes = ttlMinutes, itemCount = attractions.size)
            )
        } catch (e: Exception) {
            AppLogger.cache.error("Failed to cache attractions for $cacheKey", e)
        }
    }

    // endregion

    // region Cache Management

    suspend fun isCacheFresh(cacheKey: String): Boolean {
        val metadata = cacheMetadataDao.get(cacheKey) ?: return false
        return !metadata.isExpired
    }

    suspend fun pruneExpired() {
        try {
            // ONE CUTOFF FOR ALL FOUR TABLES. The metadata used to be pruned on
            // its TTL instead, which is five minutes against a 24-hour retention
            // window - so a key's rows survived and the metadata that addresses
            // them did not, and allowStale could never reach them again.
            val cutoff = System.currentTimeMillis() - PRUNE_AGE_HOURS * 3600_000L
            eventDao.deleteExpired(cutoff)
            restaurantDao.deleteExpired(cutoff)
            attractionDao.deleteExpired(cutoff)
            cacheMetadataDao.deleteOlderThan(cutoff)
            AppLogger.cache.debug("Pruned expired cache entries older than ${PRUNE_AGE_HOURS}h")
        } catch (e: Exception) {
            AppLogger.cache.error("Failed to prune expired cache", e)
        }
    }

    suspend fun clearAll() {
        try {
            eventDao.deleteAll()
            restaurantDao.deleteAll()
            attractionDao.deleteAll()
            cacheMetadataDao.deleteAll()
            AppLogger.cache.debug("Cleared all cache")
        } catch (e: Exception) {
            AppLogger.cache.error("Failed to clear cache", e)
        }
    }

    // endregion

    companion object {
        fun eventsKey(vararg parts: Any?): String =
            "events:" + parts.filterNotNull().joinToString("|")

        fun restaurantsKey(vararg parts: Any?): String =
            "restaurants:" + parts.filterNotNull().joinToString("|")

        /** One restaurant's full row, as the detail page fetched it. */
        fun singleRestaurantKey(idOrSlug: String): String = SINGLE_RESTAURANT_PREFIX + idOrSlug

        private const val SINGLE_RESTAURANT_PREFIX = "restaurants:single|"

        fun attractionsKey(vararg parts: Any?): String =
            "attractions:" + parts.filterNotNull().joinToString("|")
    }
}
