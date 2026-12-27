package com.desmoines.aipulse.data.local.entity

import androidx.room.ColumnInfo
import androidx.room.Entity
import androidx.room.Index

/**
 * Room entity for cached events.
 * Stores serialized JSON per item with a cache key for query-based retrieval.
 *
 * The primary key is the pair (cache_key, id). It was the id alone, so caching
 * an event under "single", "related" or "featured" moved its one row out of the
 * list that had cached it, and the event vanished from Home until the next
 * fetch. [position] keeps the order the server returned.
 */
@Entity(
    tableName = "cached_events",
    primaryKeys = ["cache_key", "id"],
    indices = [Index("id"), Index("cached_at")]
)
data class CachedEvent(
    val id: String,
    @ColumnInfo(name = "json_data") val jsonData: String,
    @ColumnInfo(name = "cache_key") val cacheKey: String,
    @ColumnInfo(name = "cached_at") val cachedAt: Long = System.currentTimeMillis(),
    val position: Int = 0,
)
