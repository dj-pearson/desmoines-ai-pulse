package com.desmoines.aipulse.data.local

import com.desmoines.aipulse.data.local.dao.AttractionDao
import com.desmoines.aipulse.data.local.dao.CacheMetadataDao
import com.desmoines.aipulse.data.local.dao.EventDao
import com.desmoines.aipulse.data.local.dao.RestaurantDao
import com.desmoines.aipulse.data.local.entity.CacheMetadata
import com.desmoines.aipulse.data.local.entity.CachedRestaurant
import io.mockk.coEvery
import io.mockk.mockk
import kotlinx.serialization.json.Json

/** A real CacheManager over an in-memory table keyed as the Room one is: (cache_key, id). */
class FakeRestaurantCache {

    private val rows = LinkedHashMap<Pair<String, String>, CachedRestaurant>()
    private val metadata = HashMap<String, CacheMetadata>()

    private val restaurantDao = object : RestaurantDao {
        override suspend fun insertAll(restaurants: List<CachedRestaurant>) =
            restaurants.forEach { rows[it.cacheKey to it.id] = it }
        override suspend fun getAllByKey(cacheKey: String) =
            rows.values.filter { it.cacheKey == cacheKey }.sortedBy { it.position }
        override suspend fun getCopies(id: String) = rows.values.filter { it.id == id }
        override suspend fun getCopiesContaining(text: String) = rows.values.filter { text in it.jsonData }
        override suspend fun deleteAll() = rows.clear()
        override suspend fun deleteExpired(cutoffMillis: Long) {
            rows.values.removeAll { it.cachedAt < cutoffMillis }
        }
        override suspend fun deleteByKey(cacheKey: String) {
            rows.values.removeAll { it.cacheKey == cacheKey }
        }
        override suspend fun count() = rows.size
    }

    private val metadataDao = mockk<CacheMetadataDao>(relaxed = true).also { dao ->
        coEvery { dao.get(any()) } answers { metadata[firstArg()] }
        coEvery { dao.upsert(any()) } answers {
            val entry = firstArg<CacheMetadata>()
            metadata[entry.cacheKey] = entry
        }
    }

    val manager = CacheManager(
        eventDao = mockk<EventDao>(relaxed = true),
        restaurantDao = restaurantDao,
        attractionDao = mockk<AttractionDao>(relaxed = true),
        cacheMetadataDao = metadataDao,
        json = Json { ignoreUnknownKeys = true },
    )

    /** Ages every entry past its TTL. */
    fun expireAll() = metadata.replaceAll { _, entry -> entry.copy(cachedAt = entry.cachedAt - 60 * 60_000L) }
}
