package com.desmoines.aipulse.data.repository

import android.content.Context
import androidx.datastore.core.DataStore
import androidx.datastore.preferences.core.Preferences
import androidx.datastore.preferences.core.edit
import androidx.datastore.preferences.core.stringSetPreferencesKey
import androidx.datastore.preferences.preferencesDataStore
import com.desmoines.aipulse.data.model.AreaFollows
import com.desmoines.aipulse.data.model.LedgerEntry
import com.desmoines.aipulse.data.model.RestaurantArea
import com.desmoines.aipulse.data.remote.RestaurantsRemoteDataSource
import com.desmoines.aipulse.util.AppLogger
import com.desmoines.aipulse.util.suspendRunCatching
import dagger.hilt.android.qualifiers.ApplicationContext
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import java.time.Duration
import java.time.Instant
import javax.inject.Inject
import javax.inject.Singleton

/** Openings and closings, kept in memory for a few minutes so the Dining row and the list share one request. */
@Singleton
class RestaurantLedgerRepository @Inject constructor(
    private val remote: RestaurantsRemoteDataSource,
) {
    private class Kept(val entries: List<LedgerEntry>?, val at: Instant)

    internal var clock: () -> Instant = Instant::now
    private val mutex = Mutex()
    private var kept: Kept? = null

    /** The ledger, or a null list while the server has no `restaurant_ledger` function. */
    suspend fun fetch(forceRefresh: Boolean = false): Result<List<LedgerEntry>?> = suspendRunCatching {
        mutex.withLock {
            kept?.takeIf { !forceRefresh && Duration.between(it.at, clock()) < KEEP }?.let { return@withLock it.entries }
            remote.fetchLedger()?.filter { it.kind != null }.also { kept = Kept(it, clock()) }
        }
    }.onFailure { AppLogger.network.warning("Failed to load the restaurant ledger", it) }

    private companion object {
        val KEEP: Duration = Duration.ofMinutes(10)
    }
}

/** Which areas this phone follows. It needs no account and is sent nowhere. */
interface AreaFollowsStore {
    val follows: Flow<AreaFollows>

    /** Follows exactly [areas], with [seen] as what is already there. */
    suspend fun follow(areas: Set<RestaurantArea>, seen: Set<String>)

    suspend fun markSeen(seen: Set<String>)
}

private val Context.areaFollowsStore: DataStore<Preferences> by preferencesDataStore(name = "restaurant_area_follows")

@Singleton
class AreaFollowsStoreImpl @Inject constructor(
    @param:ApplicationContext private val context: Context,
) : AreaFollowsStore {

    private val areasKey = stringSetPreferencesKey("areas")
    private val seenKey = stringSetPreferencesKey("seen")

    override val follows: Flow<AreaFollows> = context.areaFollowsStore.data.map { prefs ->
        val slugs = prefs[areasKey].orEmpty()
        AreaFollows(RestaurantArea.entries.filterTo(mutableSetOf()) { it.slug in slugs }, prefs[seenKey].orEmpty())
    }

    override suspend fun follow(areas: Set<RestaurantArea>, seen: Set<String>) {
        context.areaFollowsStore.edit { prefs ->
            prefs[areasKey] = areas.mapTo(mutableSetOf()) { it.slug }
            prefs[seenKey] = seen
        }
    }

    override suspend fun markSeen(seen: Set<String>) {
        context.areaFollowsStore.edit { it[seenKey] = seen }
    }
}
