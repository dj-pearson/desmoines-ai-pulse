package com.desmoines.aipulse.data.local

import com.desmoines.aipulse.data.local.dao.CacheMetadataDao
import com.desmoines.aipulse.data.local.dao.EventDao
import com.desmoines.aipulse.data.local.entity.CacheMetadata
import com.desmoines.aipulse.data.local.entity.CachedEvent

/**
 * In-memory twins of the two DAOs, honouring what the schema declares: the
 * (cache_key, id) primary key with REPLACE, and one metadata row per key. The
 * SQL itself is compiled by Room and covered on a device by
 * CacheManagerPruneTest.
 */
class FakeCacheMetadataDao : CacheMetadataDao {
    val rows = LinkedHashMap<String, CacheMetadata>()

    override suspend fun upsert(metadata: CacheMetadata) { rows[metadata.cacheKey] = metadata }
    override suspend fun get(cacheKey: String): CacheMetadata? = rows[cacheKey]
    override suspend fun delete(cacheKey: String) { rows.remove(cacheKey) }
    override suspend fun deleteAll() = rows.clear()
    override suspend fun deleteOlderThan(cutoffMillis: Long) {
        rows.values.removeAll { it.cachedAt < cutoffMillis }
    }

    /** Push every key past its TTL. */
    fun expireAll() = rows.replaceAll { _, row -> row.copy(cachedAt = row.cachedAt - 60 * 60_000L) }
}

class FakeEventDao(private val metadata: FakeCacheMetadataDao) : EventDao {
    val rows = LinkedHashMap<Pair<String, String>, CachedEvent>()

    override suspend fun insertAll(events: List<CachedEvent>) {
        events.forEach { rows[it.cacheKey to it.id] = it }
    }
    override suspend fun getAllByKey(cacheKey: String): List<CachedEvent> =
        rows.values.filter { it.cacheKey == cacheKey }.sortedBy { it.position }
    override suspend fun getById(id: String): CachedEvent? =
        rows.values.filter { it.id == id }.maxByOrNull { it.cachedAt }
    override suspend fun deleteAll() = rows.clear()
    override suspend fun deleteExpired(cutoffMillis: Long) {
        rows.values.removeAll { it.cachedAt < cutoffMillis }
    }
    override suspend fun deleteByKey(cacheKey: String) {
        rows.values.removeAll { it.cacheKey == cacheKey }
    }
    override suspend fun upsertMetadata(metadata: CacheMetadata) = this.metadata.upsert(metadata)
    override suspend fun count(): Int = rows.size
}
