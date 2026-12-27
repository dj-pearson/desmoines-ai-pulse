package com.desmoines.aipulse.data.repository

import com.desmoines.aipulse.util.AppLogger
import android.content.Context
import com.desmoines.aipulse.data.model.Event
import com.desmoines.aipulse.data.model.Restaurant
import com.desmoines.aipulse.data.model.SubscriptionTier
import com.desmoines.aipulse.data.remote.FavoritesException
import com.desmoines.aipulse.data.remote.FavoritesRemoteDataSource
import com.desmoines.aipulse.util.suspendRunCatching
import dagger.hilt.android.qualifiers.ApplicationContext
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import java.util.concurrent.ConcurrentHashMap
import javax.inject.Inject
import javax.inject.Singleton

private const val LOCAL_RESTAURANT_PREFS = "restaurant_favorites_prefs"
private const val LOCAL_RESTAURANT_KEY = "localRestaurantFavorites"

/**
 * Repository implementation for favorites.
 * Mirrors iOS FavoritesService.swift with:
 * - Remote Supabase queries for event & restaurant favorites
 * - Upload of restaurant saves older builds kept on the device when a write failed
 * - Free tier limit enforcement (3 favorites max)
 */
@Singleton
class FavoritesRepositoryImpl @Inject constructor(
    private val remoteDataSource: FavoritesRemoteDataSource,
    @param:ApplicationContext private val context: Context,
) : FavoritesRepository {

    // In-memory cache of favorite IDs. Mutated only under the matching per-item
    // Mutex so a toggle's local-cache write + remote call stay atomic (ANDP-060).
    @Volatile private var _favoriteEventIds: Set<String> = emptySet()
    private val _restaurantFavoriteIds = MutableStateFlow<Set<String>>(emptySet())
    override val restaurantFavoriteIds: StateFlow<Set<String>> = _restaurantFavoriteIds.asStateFlow()

    // One Mutex per favorited id serializes rapid taps on that id so they can't
    // interleave into a duplicate remote write or a desynced cache.
    private val eventMutexes = ConcurrentHashMap<String, Mutex>()
    private val restaurantMutexes = ConcurrentHashMap<String, Mutex>()

    private fun eventMutex(id: String): Mutex = eventMutexes.getOrPut(id) { Mutex() }
    private fun restaurantMutex(id: String): Mutex = restaurantMutexes.getOrPut(id) { Mutex() }

    override suspend fun loadFavorites(userId: String): Result<FavoritesState> = suspendRunCatching {
        // A failed read keeps what was there: an empty set would unfill every
        // heart and let the save limit count from zero.
        val eventsBefore = _favoriteEventIds
        suspendRunCatching { remoteDataSource.loadEventFavoriteIds(userId) }
            .onSuccess { _favoriteEventIds = it.withChanges(eventsBefore, _favoriteEventIds) }
            .onFailure { AppLogger.network.warning("Failed to load event favorites", it) }

        val restaurantsBefore = _restaurantFavoriteIds.value
        suspendRunCatching { remoteDataSource.loadRestaurantFavoriteIds(userId) }
            .onSuccess { saved ->
                val onDevice = uploadDeviceSaves(userId, saved)
                _restaurantFavoriteIds.update { (saved + onDevice).withChanges(restaurantsBefore, it) }
            }
            .onFailure {
                AppLogger.network.warning("Failed to load restaurant favorites", it)
                _restaurantFavoriteIds.update { ids -> ids + deviceSaves() }
            }

        FavoritesState(
            favoriteEventIds = _favoriteEventIds,
            favoriteRestaurantIds = _restaurantFavoriteIds.value,
        )
    }.onFailure { AppLogger.network.error("Failed to load favorites", it) }

    override suspend fun toggleEventFavorite(
        userId: String,
        eventId: String,
        currentIds: Set<String>,
        tier: SubscriptionTier,
    ): Result<Boolean> = suspendRunCatching {
        eventMutex(eventId).withLock {
            // The caller's snapshot decides the intended direction; the authoritative
            // in-memory set decides whether that work is still needed. Rapid duplicate
            // taps therefore collapse to a single effective remote write.
            val wantFavorite = !currentIds.contains(eventId)
            val isFavorite = eventId in _favoriteEventIds
            if (wantFavorite == isFavorite) return@withLock wantFavorite

            if (wantFavorite) {
                val totalFavorites = _favoriteEventIds.size + _restaurantFavoriteIds.value.size
                val maxFavorites = tier.maxFavorites
                if (maxFavorites > 0 && totalFavorites >= maxFavorites) {
                    throw FavoritesException.LimitReached(maxFavorites)
                }
                // Optimistic local update, rolled back if the remote write fails.
                _favoriteEventIds = _favoriteEventIds + eventId
                suspendRunCatching { remoteDataSource.addEventFavorite(userId, eventId) }
                    .onFailure { _favoriteEventIds = _favoriteEventIds - eventId; throw it }
                true
            } else {
                _favoriteEventIds = _favoriteEventIds - eventId
                suspendRunCatching { remoteDataSource.removeEventFavorite(userId, eventId) }
                    .onFailure { _favoriteEventIds = _favoriteEventIds + eventId; throw it }
                false
            }
        }
    }.onFailure { AppLogger.network.error("Failed to toggle event favorite", it) }

    override suspend fun toggleRestaurantFavorite(
        userId: String,
        restaurantId: String,
        currentIds: Set<String>,
        tier: SubscriptionTier,
    ): Result<Boolean> = suspendRunCatching {
        restaurantMutex(restaurantId).withLock {
            val wantFavorite = !currentIds.contains(restaurantId)
            val isFavorite = restaurantId in _restaurantFavoriteIds.value
            if (wantFavorite == isFavorite) return@withLock wantFavorite

            if (wantFavorite) {
                val totalFavorites = _favoriteEventIds.size + _restaurantFavoriteIds.value.size
                val maxFavorites = tier.maxFavorites
                if (maxFavorites > 0 && totalFavorites >= maxFavorites) {
                    throw FavoritesException.LimitReached(maxFavorites)
                }
                _restaurantFavoriteIds.update { it + restaurantId }
                sendToEnd { remoteDataSource.addRestaurantFavorite(userId, restaurantId) }
                    .onFailure {
                        _restaurantFavoriteIds.update { ids -> ids - restaurantId }
                        AppLogger.network.warning("Restaurant save failed", it)
                        throw if (it is FavoritesException.ServerLimitReached && maxFavorites > 0) {
                            FavoritesException.LimitReached(maxFavorites)
                        } else {
                            it as? FavoritesException ?: FavoritesException.NotSaved(wasAdding = true)
                        }
                    }
                true
            } else {
                _restaurantFavoriteIds.update { it - restaurantId }
                sendToEnd { remoteDataSource.removeRestaurantFavorite(userId, restaurantId) }
                    .onFailure {
                        _restaurantFavoriteIds.update { ids -> ids + restaurantId }
                        AppLogger.network.warning("Restaurant remove failed", it)
                        throw it as? FavoritesException ?: FavoritesException.NotSaved(wasAdding = false)
                    }
                keepDeviceSaves(deviceSaves() - restaurantId)
                false
            }
        }
    }.onFailure {
        // A FavoritesException is an answer for the user, already logged with its cause.
        if (it !is FavoritesException) AppLogger.network.error("Failed to toggle restaurant favorite", it)
    }

    /**
     * Leaving the screen right after a tap must not cancel the write: the heart
     * on every other screen already says it happened.
     */
    private suspend fun sendToEnd(write: suspend () -> Unit): Result<Unit> =
        withContext(NonCancellable) { suspendRunCatching { write() } }

    override suspend fun fetchFavoriteEvents(eventIds: Set<String>): Result<List<Event>> =
        suspendRunCatching { remoteDataSource.fetchFavoriteEvents(eventIds) }
            .onFailure { AppLogger.network.error("Failed to fetch favorite events", it) }

    override suspend fun fetchFavoriteRestaurants(restaurantIds: Set<String>): Result<List<Restaurant>> =
        suspendRunCatching { remoteDataSource.fetchFavoriteRestaurants(restaurantIds) }
            .onFailure { AppLogger.network.error("Failed to fetch favorite restaurants", it) }

    override fun isEventFavorited(eventId: String): Boolean = eventId in _favoriteEventIds

    override fun isRestaurantFavorited(restaurantId: String): Boolean = restaurantId in _restaurantFavoriteIds.value

    override fun clearLocalState() {
        _favoriteEventIds = emptySet()
        _restaurantFavoriteIds.value = emptySet()
        eventMutexes.clear()
        restaurantMutexes.clear()
        getPrefs().edit().remove(LOCAL_RESTAURANT_KEY).apply()
    }

    // region Saves kept on the device
    //
    // Older builds answered a failed restaurant save by keeping it here and
    // saying it worked. Nothing adds to this list now; it is uploaded and emptied.

    private fun getPrefs() =
        context.getSharedPreferences(LOCAL_RESTAURANT_PREFS, Context.MODE_PRIVATE)

    private fun deviceSaves(): Set<String> =
        getPrefs().getStringSet(LOCAL_RESTAURANT_KEY, emptySet())?.toSet() ?: emptySet()

    private fun keepDeviceSaves(ids: Set<String>) {
        if (ids == deviceSaves()) return
        getPrefs().edit().putStringSet(LOCAL_RESTAURANT_KEY, ids).apply()
    }

    /** Sends device-only saves to the server. Returns them all; one it refused stays for the next load. */
    private suspend fun uploadDeviceSaves(userId: String, onServer: Set<String>): Set<String> {
        val onDevice = deviceSaves()
        if (onDevice.isEmpty()) return onDevice
        val refused = (onDevice - onServer).filterTo(mutableSetOf()) { id ->
            suspendRunCatching { remoteDataSource.addRestaurantFavorite(userId, id) }.isFailure
        }
        keepDeviceSaves(refused)
        return onDevice
    }

    // endregion

    /** This answer from the server, plus whatever a tap added or removed while it was on its way. */
    private fun Set<String>.withChanges(before: Set<String>, now: Set<String>): Set<String> =
        this + (now - before) - (before - now)
}
