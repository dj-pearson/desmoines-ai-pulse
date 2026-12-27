package com.desmoines.aipulse.data.local.dao

import androidx.room.Dao
import androidx.room.Insert
import androidx.room.OnConflictStrategy
import androidx.room.Query
import androidx.room.Transaction
import com.desmoines.aipulse.data.local.entity.CacheMetadata
import com.desmoines.aipulse.data.local.entity.CachedEvent

@Dao
interface EventDao {

    @Insert(onConflict = OnConflictStrategy.REPLACE)
    suspend fun insertAll(events: List<CachedEvent>)

    @Query("SELECT * FROM cached_events WHERE cache_key = :cacheKey ORDER BY position ASC")
    suspend fun getAllByKey(cacheKey: String): List<CachedEvent>

    @Query("SELECT * FROM cached_events WHERE id = :id ORDER BY cached_at DESC LIMIT 1")
    /** The newest copy, since one event can be cached under several keys. */
    suspend fun getById(id: String): CachedEvent?

    @Query("DELETE FROM cached_events")
    suspend fun deleteAll()

    @Query("DELETE FROM cached_events WHERE cached_at < :cutoffMillis")
    suspend fun deleteExpired(cutoffMillis: Long)

    @Query("DELETE FROM cached_events WHERE cache_key = :cacheKey")
    suspend fun deleteByKey(cacheKey: String)

    @Insert(onConflict = OnConflictStrategy.REPLACE)
    suspend fun upsertMetadata(metadata: CacheMetadata)

    /**
     * Replace everything cached under one key, rows and metadata together. In
     * one transaction, so a reader (or a process killed half way) never sees
     * metadata that says "fresh, 30 rows" over a list that is empty.
     */
    @Transaction
    suspend fun replaceKey(events: List<CachedEvent>, metadata: CacheMetadata) {
        deleteByKey(metadata.cacheKey)
        insertAll(events)
        upsertMetadata(metadata)
    }

    @Query("SELECT COUNT(*) FROM cached_events")
    suspend fun count(): Int
}
