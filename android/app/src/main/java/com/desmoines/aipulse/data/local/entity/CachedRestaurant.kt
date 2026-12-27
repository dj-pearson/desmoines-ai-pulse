package com.desmoines.aipulse.data.local.entity

import androidx.room.ColumnInfo
import androidx.room.Entity
import androidx.room.Index

/**
 * Room entity for cached restaurants.
 * Stores serialized JSON per item with a cache key for query-based retrieval.
 *
 * The key is (cache_key, id): with id alone, a map load replaced the Dining
 * page's copies of the same places and emptied that page out of the cache.
 */
@Entity(
    tableName = "cached_restaurants",
    primaryKeys = ["cache_key", "id"],
    indices = [Index("id"), Index("cached_at")]
)
data class CachedRestaurant(
    @ColumnInfo(name = "cache_key") val cacheKey: String,
    val id: String,
    /** Place in the page as the server ordered it; cached_at is equal for a whole page. */
    val position: Int,
    @ColumnInfo(name = "json_data") val jsonData: String,
    @ColumnInfo(name = "cached_at") val cachedAt: Long = System.currentTimeMillis(),
)
