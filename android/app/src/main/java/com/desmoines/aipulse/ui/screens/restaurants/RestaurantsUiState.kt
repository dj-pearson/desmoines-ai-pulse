package com.desmoines.aipulse.ui.screens.restaurants

import com.desmoines.aipulse.data.model.DishMatch
import com.desmoines.aipulse.data.model.LatLng
import com.desmoines.aipulse.data.model.Restaurant
import com.desmoines.aipulse.data.model.RestaurantArea
import com.desmoines.aipulse.data.model.RestaurantDiet
import com.desmoines.aipulse.data.model.RestaurantSortOption
import com.desmoines.aipulse.data.model.SubscriptionTier
import com.desmoines.aipulse.data.remote.RestaurantQueryBuilder
import com.desmoines.aipulse.data.remote.RestaurantsQuery
import java.time.Instant

/** What the filter sheet edits: everything about the list except the search, the sort and Open now. */
data class RestaurantFilters(
    val cuisines: Set<String> = emptySet(),
    val priceRanges: Set<String> = emptySet(),
    val areas: Set<RestaurantArea> = emptySet(),
    val diets: Set<RestaurantDiet> = emptySet(),
    val minRating: Double? = null,
    val newOpenings: Boolean = false,
) {
    val activeCount: Int
        get() = listOf(
            cuisines.isNotEmpty(), priceRanges.isNotEmpty(), areas.isNotEmpty(),
            diets.isNotEmpty(), minRating != null, newOpenings,
        ).count { it }

    /** One removable chip per chosen value: its label, and these filters without it. */
    val chips: List<Pair<String, RestaurantFilters>>
        get() = buildList {
            if (newOpenings) add("New & coming soon" to copy(newOpenings = false))
            areas.sorted().forEach { add(it.label to copy(areas = areas - it)) }
            diets.sorted().forEach { add(it.label to copy(diets = diets - it)) }
            minRating?.let { add(ratingLabel(it) to copy(minRating = null)) }
            cuisines.sorted().forEach { add(it to copy(cuisines = cuisines - it)) }
            priceRanges.sorted().forEach { add(it to copy(priceRanges = priceRanges - it)) }
        }

    companion object {
        val RATINGS = listOf(3.5, 4.0, 4.5)

        fun ratingLabel(rating: Double): String =
            (if (rating % 1.0 == 0.0) rating.toInt().toString() else rating.toString()) + "+ stars"
    }
}

/** The cuisine list behind the filter sheet. */
sealed interface CuisinesState {
    data object Loading : CuisinesState
    data class Ready(val cuisines: List<String>) : CuisinesState
    data object Failed : CuisinesState
}

/** Dishes on captured menus that match the search. */
sealed interface DishSearchState {
    data object Hidden : DishSearchState
    data class Shown(val matches: List<DishMatch>) : DishSearchState
    data object Failed : DishSearchState
}

/** Why a save did not happen, shown once. [canUpgrade] when the plan's limit is the reason. */
data class SaveNotice(val message: String, val canUpgrade: Boolean = false)

/** State holder for the Restaurants (Dining) screen. */
data class RestaurantsScreenState(
    /** The rows on screen: every loaded row, or the open ones with Open now on. */
    val restaurants: List<Restaurant> = emptyList(),
    val isLoading: Boolean = false,
    /** The rows on screen answer the previous filters while the new ones load. */
    val isRefiltering: Boolean = false,
    val isLoadingMore: Boolean = false,
    val isRefreshing: Boolean = false,
    /** Open now is reading further pages because too few open places were found. */
    val isCheckingMore: Boolean = false,
    val hasMore: Boolean = false,
    val totalCount: Int = 0,
    val errorMessage: String? = null,
    val cuisines: CuisinesState = CuisinesState.Loading,
    val filters: RestaurantFilters = RestaurantFilters(),
    val sortBy: RestaurantSortOption = RestaurantSortOption.POPULARITY,
    val showOpenNowOnly: Boolean = false,
    val searchText: String = "",
    val currentTier: SubscriptionTier = SubscriptionTier.FREE,
    /** Rows loaded so far, open or not, and how many of them list no hours. */
    val checkedCount: Int = 0,
    val noHoursCount: Int = 0,
    /** Set for a nearest list: how many of the nearest places were filtered. */
    val nearestPool: Int? = null,
    /** The rows are fuzzy matches, shown because nothing matched the search exactly. */
    val isCloseMatches: Boolean = false,
    val dishes: DishSearchState = DishSearchState.Hidden,
    /** Today's holiday in Des Moines, when regular hours are often wrong. */
    val holiday: String? = null,
    /** The instant every open or closed line on screen was worked out for. */
    val now: Instant = Instant.EPOCH,
    /** One-shot: ask for the location permission. */
    val requestLocation: Boolean = false,
    val locationMessage: String? = null,
    /** One-shot: a /restaurants/dietary link asks for the filter sheet. */
    val openFilterSheet: Boolean = false,
    /** Saved restaurants, whatever screen they were saved on. */
    val savedIds: Set<String> = emptySet(),
    val saveNotice: SaveNotice? = null,
    /** One-shot: a signed-out user tapped a heart. */
    val requestSignIn: Boolean = false,
) {
    val activeFilterCount: Int
        get() = filters.activeCount + listOf(searchText.isNotBlank(), showOpenNowOnly).count { it }

    /** Null while there is no answer to count. */
    val countText: String?
        get() = when {
            isLoading || isRefiltering || (checkedCount == 0 && restaurants.isEmpty()) -> null
            isCloseMatches && !showOpenNowOnly -> "Close matches"
            showOpenNowOnly -> "${restaurants.size} open now of $checkedCount checked"
            nearestPool != null -> "${restaurants.size} of the $nearestPool nearest"
            else -> "$totalCount ${if (totalCount == 1) "restaurant" else "restaurants"}"
        }

    /** Nothing to show, and nothing still on its way that could change that. */
    val isEmptyResult: Boolean
        get() = restaurants.isEmpty() && !isLoading && !isRefiltering && !isRefreshing &&
            !isCheckingMore && !isLoadingMore &&
            errorMessage == null

    val canCheckMore: Boolean
        get() = showOpenNowOnly && hasMore && !isCheckingMore && !isLoadingMore

    val emptyMessage: String
        get() {
            if (!showOpenNowOnly || checkedCount == 0) return "No restaurants match these filters. Try removing one."
            val places = "$checkedCount ${if (checkedCount == 1) "restaurant" else "restaurants"}"
            val gap = when (noHoursCount) {
                0 -> ""
                1 -> " 1 of them lists no hours."
                else -> " $noHoursCount of them list no hours."
            }
            return "We checked $places and found none open now.$gap"
        }

    fun query(pageSize: Int, seed: Long, near: LatLng?): RestaurantsQuery = RestaurantsQuery(
        searchText = searchText.trim().ifEmpty { null },
        cuisines = filters.cuisines.sorted().ifEmpty { null },
        priceRanges = filters.priceRanges.sorted().ifEmpty { null },
        minRating = filters.minRating,
        sortBy = sortBy,
        limit = pageSize,
        areas = filters.areas,
        diets = filters.diets,
        statuses = if (filters.newOpenings) RestaurantQueryBuilder.OPENING_STATUSES else emptyList(),
        rotationSeed = seed,
        near = near.takeIf { sortBy == RestaurantSortOption.NEAREST },
    )
}
