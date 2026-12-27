package com.desmoines.aipulse.data.remote

import com.desmoines.aipulse.data.model.Event
import com.desmoines.aipulse.data.model.Restaurant
import com.desmoines.aipulse.data.model.UserEventInteraction
import com.desmoines.aipulse.util.AppLogger
import com.desmoines.aipulse.util.suspendRunCatching
import com.desmoines.aipulse.util.UserFacingError
import io.github.jan.supabase.SupabaseClient
import io.github.jan.supabase.postgrest.exception.PostgrestRestException
import io.github.jan.supabase.postgrest.from
import io.github.jan.supabase.postgrest.query.Columns
import io.github.jan.supabase.postgrest.query.Order
import kotlinx.serialization.SerialName
import kotlinx.serialization.Serializable
import javax.inject.Inject
import javax.inject.Singleton

/**
 * Remote data source for favorites operations.
 * Mirrors iOS FavoritesService.swift: events in user_event_interactions,
 * restaurants in content_favorites, which is where web and iOS keep them.
 *
 * Restaurant saves used to go to user_restaurant_interactions, which nothing
 * else reads, so a place saved on Android never appeared on the website. That
 * table is still read, and cleared on remove, so earlier saves stay visible.
 */
@Singleton
class FavoritesRemoteDataSource @Inject constructor(
    private val supabaseClient: SupabaseClient?,
) {

    private fun db(): SupabaseClient =
        supabaseClient ?: throw FavoritesException.NotConfigured

    // ================================================================
    // Event Favorites
    // ================================================================

    /**
     * Load all favorited event IDs for a user.
     */
    suspend fun loadEventFavoriteIds(userId: String): Set<String> {
        @Serializable
        data class FavoriteRow(@SerialName("event_id") val eventId: String)

        val rows = db().from("user_event_interactions")
            .select {
                filter {
                    eq("user_id", userId)
                    eq("interaction_type", "favorite")
                }
            }
            .decodeList<FavoriteRow>()

        return rows.map { it.eventId }.toSet()
    }

    /**
     * Add an event favorite.
     */
    suspend fun addEventFavorite(userId: String, eventId: String) {
        db().from("user_event_interactions")
            .insert(
                UserEventInteraction(
                    userId = userId,
                    eventId = eventId,
                    interactionType = "favorite",
                )
            )
    }

    /**
     * Remove an event favorite.
     */
    suspend fun removeEventFavorite(userId: String, eventId: String) {
        db().from("user_event_interactions")
            .delete {
                filter {
                    eq("user_id", userId)
                    eq("event_id", eventId)
                    eq("interaction_type", "favorite")
                }
            }
    }

    /**
     * Fetch full Event objects for a set of event IDs, ordered by date ascending.
     */
    suspend fun fetchFavoriteEvents(eventIds: Set<String>): List<Event> {
        if (eventIds.isEmpty()) return emptyList()
        return db().from("events")
            .select {
                filter {
                    isIn("id", eventIds.toList())
                }
                order("date", Order.ASCENDING)
            }
            .decodeList()
    }

    // ================================================================
    // Restaurant Favorites
    // ================================================================

    @Serializable
    private data class ContentFavoriteRow(
        @SerialName("user_id") val userId: String,
        @SerialName("content_type") val contentType: String,
        @SerialName("content_id") val contentId: String,
    )

    @Serializable
    private data class ContentIdRow(@SerialName("content_id") val contentId: String)

    @Serializable
    private data class LegacyRestaurantRow(@SerialName("restaurant_id") val restaurantId: String)

    /** Every restaurant this user has saved, on any platform. */
    suspend fun loadRestaurantFavoriteIds(userId: String): Set<String> {
        val saved = db().from("content_favorites")
            .select(Columns.list("content_id")) {
                filter {
                    eq("user_id", userId)
                    eq("content_type", RESTAURANT)
                }
            }
            .decodeList<ContentIdRow>().map { it.contentId }

        // Saves made by older Android builds. Failing to read them does not fail the load.
        val legacy = suspendRunCatching {
            db().from(LEGACY_RESTAURANT_TABLE)
                .select(Columns.list("restaurant_id")) {
                    filter {
                        eq("user_id", userId)
                        eq("interaction_type", "favorite")
                    }
                }
                .decodeList<LegacyRestaurantRow>().map { it.restaurantId }
        }.onFailure { AppLogger.network.warning("Could not read older restaurant saves", it) }
            .getOrDefault(emptyList())

        return (saved + legacy).toSet()
    }

    /** Saves a restaurant. One already saved from another device counts as saved. */
    suspend fun addRestaurantFavorite(userId: String, restaurantId: String) {
        try {
            db().from("content_favorites").insert(ContentFavoriteRow(userId, RESTAURANT, restaurantId))
        } catch (error: PostgrestRestException) {
            if (error.code == UNIQUE_VIOLATION) return
            if (error.code == FAVORITES_CAP_CODE) throw FavoritesException.ServerLimitReached
            throw error
        }
    }

    suspend fun removeRestaurantFavorite(userId: String, restaurantId: String) {
        db().from("content_favorites").delete {
            filter {
                eq("user_id", userId)
                eq("content_type", RESTAURANT)
                eq("content_id", restaurantId)
            }
        }
        // If the older copy stayed, the next load would bring the save back, so
        // failing here fails the remove.
        try {
            db().from(LEGACY_RESTAURANT_TABLE).delete {
                filter {
                    eq("user_id", userId)
                    eq("restaurant_id", restaurantId)
                    eq("interaction_type", "favorite")
                }
            }
        } catch (error: PostgrestRestException) {
            if (error.code != "PGRST205" && error.code != "42P01") throw error
        }
    }

    /**
     * Fetch full Restaurant objects for a set of restaurant IDs, ordered by name ascending.
     */
    suspend fun fetchFavoriteRestaurants(restaurantIds: Set<String>): List<Restaurant> {
        if (restaurantIds.isEmpty()) return emptyList()
        return db().from("restaurants")
            .select {
                filter {
                    isIn("id", restaurantIds.toList())
                }
                order("name", Order.ASCENDING)
            }
            .decodeList()
    }

    private companion object {
        const val RESTAURANT = "restaurant"
        const val LEGACY_RESTAURANT_TABLE = "user_restaurant_interactions"
        const val UNIQUE_VIOLATION = "23505"

        /** What enforce_favorites_limit() raises when the account is over its plan. */
        const val FAVORITES_CAP_CODE = "PT402"
    }
}

/**
 * Errors specific to favorites operations.
 * Mirrors iOS FavoritesService.FavoritesError.
 */
sealed class FavoritesException(message: String) : Exception(message) {
    /** The server's own count is over the plan's limit; the repository turns it into [LimitReached]. */
    data object ServerLimitReached : FavoritesException("You've reached your plan's limit of saved favorites."),
        UserFacingError {
        override val userMessage: String get() = message.orEmpty()
    }

    /** The request failed and nothing changed. */
    data class NotSaved(val wasAdding: Boolean) : FavoritesException(
        if (wasAdding) "Couldn't save that restaurant. Try again." else "Couldn't remove that restaurant. Try again.",
    ), UserFacingError {
        override val userMessage: String get() = message.orEmpty()
    }

    data object NotConfigured : FavoritesException("Supabase is not configured.")
    data object NotAuthenticated : FavoritesException("Please sign in to save favorites."),
        UserFacingError {
        override val userMessage: String get() = message.orEmpty()
    }
    data class LimitReached(val max: Int) :
        FavoritesException("You've reached the limit of $max favorites. Upgrade to Insider for unlimited saves."),
        UserFacingError {
        override val userMessage: String get() = message.orEmpty()
    }
}
