package com.desmoines.aipulse.data.remote

import com.desmoines.aipulse.data.model.DishMatch
import com.desmoines.aipulse.data.model.LatLng
import com.desmoines.aipulse.data.model.LedgerEntry
import com.desmoines.aipulse.data.model.Restaurant
import com.desmoines.aipulse.data.model.RestaurantArea
import com.desmoines.aipulse.data.model.RestaurantDiet
import com.desmoines.aipulse.data.model.RestaurantSortOption
import com.desmoines.aipulse.data.remote.RestaurantQueryBuilder.applyFilters
import com.desmoines.aipulse.data.remote.RestaurantQueryBuilder.applySort
import com.desmoines.aipulse.data.remote.RestaurantQueryBuilder.applyTextSearch
import com.desmoines.aipulse.util.AppLogger
import com.desmoines.aipulse.util.Config
import com.desmoines.aipulse.util.DinnerBeforeShow
import com.desmoines.aipulse.util.UserFacingError
import io.github.jan.supabase.SupabaseClient
import io.github.jan.supabase.postgrest.exception.PostgrestRestException
import io.github.jan.supabase.postgrest.from
import io.github.jan.supabase.postgrest.postgrest
import io.github.jan.supabase.postgrest.query.Columns
import io.github.jan.supabase.postgrest.query.Count
import io.github.jan.supabase.postgrest.query.Order
import io.github.jan.supabase.postgrest.query.filter.FilterOperator
import io.github.jan.supabase.postgrest.query.filter.TextSearchType
import io.github.jan.supabase.postgrest.query.PostgrestRequestBuilder
import io.github.jan.supabase.postgrest.result.PostgrestResult
import io.github.jan.supabase.postgrest.rpc
import kotlinx.serialization.Serializable
import java.time.Instant
import javax.inject.Inject
import javax.inject.Singleton
import kotlin.math.cos

/**
 * Query parameters for fetching restaurants.
 * Mirrors iOS RestaurantsService.RestaurantsQuery.
 */
data class RestaurantsQuery(
    val searchText: String? = null,
    val cuisines: List<String>? = null,
    val priceRanges: List<String>? = null,
    /** Exact stored `location` values. The Dining area filter is [areas]. */
    val locations: List<String>? = null,
    val minRating: Double? = null,
    val isFeatured: Boolean? = null,
    val sortBy: RestaurantSortOption = RestaurantSortOption.POPULARITY,
    val limit: Int = Config.DEFAULT_PAGE_SIZE,
    val offset: Int = 0,
    val areas: Set<RestaurantArea> = emptySet(),
    val diets: Set<RestaurantDiet> = emptySet(),
    /** Lifecycle `status` values, for "New & coming soon". */
    val statuses: List<String> = emptyList(),
    /** One shuffle for every page of a list. Null means today's. */
    val rotationSeed: Long? = null,
    /** The centre of a [RestaurantSortOption.NEAREST] list. */
    val near: LatLng? = null,
)

/**
 * Response wrapper for paginated restaurant queries.
 * Mirrors iOS RestaurantsService.RestaurantsResponse.
 */
data class RestaurantsResponse(
    val restaurants: List<Restaurant>,
    val totalCount: Int,
    val hasMore: Boolean,
    /** True when the network failed and this is an older saved page. */
    val isStale: Boolean = false,
    /** For a nearest list: how many of the nearest places the filters were applied to. */
    val nearestPool: Int? = null,
)

/** The server refused a closure report and says why (one a day per place, five an hour). */
class ReportLimitException(override val userMessage: String) : Exception(userMessage), UserFacingError

/** PostgREST's "no such function" (PGRST202) or Postgres's (42883): the only errors a fallback query may answer. */
internal fun Throwable.isMissingFunction(): Boolean =
    this is PostgrestRestException && (code == "PGRST202" || code == "42883")

/**
 * Remote data source for restaurants, querying Supabase.
 * Mirrors iOS RestaurantsService.swift: same table, same filters, same RPCs.
 */
@Singleton
class RestaurantsRemoteDataSource @Inject constructor(
    private val supabaseClient: SupabaseClient?,
) {

    private fun db(): SupabaseClient =
        supabaseClient ?: throw IllegalStateException("Supabase client is not configured.")

    /**
     * Runs [primary], and [fallback] only while the function it calls does not
     * exist on the server. A timeout, a 500 or a cancellation is rethrown: a
     * second, differently ordered query is not an answer to those.
     */
    private suspend fun <T> orWhenMissing(primary: suspend () -> T, fallback: suspend () -> T): T =
        try {
            primary()
        } catch (error: PostgrestRestException) {
            if (!error.isMissingFunction()) throw error
            AppLogger.network.warning("RPC missing (${error.code}), using the table query")
            fallback()
        }

    // region Fetch Restaurants

    /**
     * One page of restaurants. The default browse goes through
     * `get_rotated_restaurants` so the same few places don't always lead; a
     * search on the default sort through `search_restaurants_by_relevance`;
     * everything else is a table read.
     */
    suspend fun fetchRestaurants(query: RestaurantsQuery = RestaurantsQuery()): RestaurantsResponse {
        if (query.sortBy == RestaurantSortOption.NEAREST) return fetchNearest(query)
        if (RestaurantQueryBuilder.usesRotation(query)) {
            return orWhenMissing({ fetchRestaurantsRotated(query) }, { fetchFromTable(query, null) })
        }
        val search = RestaurantQueryBuilder.prefixTsQuery(query.searchText) ?: return fetchFromTable(query, null)
        if (query.sortBy != RestaurantSortOption.POPULARITY) return fetchFromTable(query, search)
        return orWhenMissing({ fetchByRelevance(query, search) }, { fetchFromTable(query, search) })
    }

    private suspend fun fetchFromTable(query: RestaurantsQuery, search: RestaurantTsQuery?): RestaurantsResponse =
        page(query) {
            db().from("restaurants").select {
                count(Count.EXACT)
                search?.let { applyTextSearch(it) }
                applyFilters(query)
                applySort(query)
                pageOf(query)
            }
        }

    @Serializable
    private data class RelevanceParams(val search_query: String, val use_websearch: Boolean)

    /** Rows come back best match first, so no order is added on top. */
    private suspend fun fetchByRelevance(query: RestaurantsQuery, search: RestaurantTsQuery): RestaurantsResponse =
        page(query) {
            db().postgrest.rpc("search_restaurants_by_relevance", RelevanceParams(search.query, search.websearch)) {
                count(Count.EXACT)
                applyFilters(query)
                pageOf(query)
            }
        }

    private fun PostgrestRequestBuilder.pageOf(query: RestaurantsQuery) =
        range(query.offset.toLong(), (query.offset + query.limit - 1).toLong())

    private suspend fun page(query: RestaurantsQuery, request: suspend () -> PostgrestResult): RestaurantsResponse {
        val result = try {
            request()
        } catch (error: PostgrestRestException) {
            // The list got shorter since the last page: there is nothing past the end.
            if (error.code != "PGRST103" || query.offset == 0) throw error
            return RestaurantsResponse(emptyList(), totalCount = query.offset, hasMore = false)
        }
        val restaurants = result.decodeList<Restaurant>()
        val total = result.countOrNull()?.toInt() ?: (query.offset + restaurants.size)
        return RestaurantsResponse(restaurants, total, hasMore = query.offset + query.limit < total)
    }

    // endregion

    // region Rotated Popularity Listing

    @Serializable
    private data class RotatedRestaurantsParams(
        val rotation_seed: Long,
        val search_query: String? = null,
        val cuisine_filter: List<String>? = null,
        val price_filter: List<String>? = null,
        val location_filter: List<String>? = null,
        val min_rating: Double? = null,
        val max_rating: Double? = null,
        val featured_only: Boolean = false,
        val limit_count: Int,
        val offset_count: Int,
    )

    @Serializable
    private data class RotatedRestaurantRow(
        val restaurant_data: Restaurant,
        val total_count: Long,
    )

    private suspend fun fetchRestaurantsRotated(query: RestaurantsQuery): RestaurantsResponse {
        val params = RotatedRestaurantsParams(
            rotation_seed = query.rotationSeed ?: RestaurantQueryBuilder.rotationSeed(Instant.now()),
            cuisine_filter = query.cuisines.takeUnless { it.isNullOrEmpty() },
            price_filter = query.priceRanges.takeUnless { it.isNullOrEmpty() },
            location_filter = query.locations.takeUnless { it.isNullOrEmpty() },
            featured_only = query.isFeatured == true,
            limit_count = query.limit,
            offset_count = query.offset,
        )
        val rows = db().postgrest.rpc(function = "get_rotated_restaurants", parameters = params)
            .decodeList<RotatedRestaurantRow>()
        val total = rows.firstOrNull()?.total_count?.toInt() ?: query.offset
        return RestaurantsResponse(
            restaurants = rows.map { it.restaurant_data },
            totalCount = total,
            hasMore = query.offset + query.limit < total,
        )
    }

    // endregion

    // region Fetch Single Restaurant

    /**
     * Fetch a single restaurant by ID, or by its `slug` column when the value
     * from a web link isn't a UUID (AND-OVH-022). A row merged into another is
     * followed once. Throws [EntityNotFoundException] when no row matches, so
     * the screen can tell a missing place from a failed request.
     */
    suspend fun fetchRestaurant(id: String): Restaurant {
        val row = findRestaurant(id) ?: throw EntityNotFoundException("No restaurant for $id")
        val target = row.mergedInto ?: return row
        return findRestaurant(target) ?: row
    }

    private suspend fun findRestaurant(id: String): Restaurant? =
        db().from("restaurants").select {
            filter { eq(SlugLookup.column(id), id) }
            limit(1)
        }.decodeList<Restaurant>().firstOrNull()

    // endregion

    // region Nearby Restaurants

    @Serializable
    private data class NearbyParams(
        val center_lat: Double,
        val center_lng: Double,
        val radius_miles: Double,
        val limit_count: Int,
    )

    /**
     * Nearest restaurants first. v2 returns full rows; v1, the narrow
     * projection, answers only where v2 is not deployed, and the table only
     * where neither is. An empty answer from either function is an answer.
     */
    suspend fun fetchNearbyRestaurants(
        latitude: Double,
        longitude: Double,
        radiusMiles: Double = 25.0,
        limit: Int = 100,
    ): List<Restaurant> {
        val params = NearbyParams(latitude, longitude, radiusMiles, limit)
        val center = LatLng(latitude, longitude)
        return orWhenMissing(
            { db().postgrest.rpc("restaurants_within_radius_v2", params).decodeList<Restaurant>() },
            {
                orWhenMissing(
                    { db().postgrest.rpc("restaurants_within_radius", params).decodeList<Restaurant>() },
                    { nearbyFromTable(center, radiusMiles, RestaurantsQuery()).take(limit) },
                )
            },
        )
    }

    /** The nearest [NEAREST_LIMIT] places with the Dining filters applied to them. */
    private suspend fun fetchNearest(query: RestaurantsQuery): RestaurantsResponse {
        val center = requireNotNull(query.near) { "A nearest list needs a location" }
        val params = NearbyParams(center.latitude, center.longitude, NEAREST_RADIUS_MILES, NEAREST_LIMIT)
        val search = RestaurantQueryBuilder.prefixTsQuery(query.searchText)
        return orWhenMissing(
            {
                val rows = db().postgrest.rpc("restaurants_within_radius_v2", params) {
                    search?.let { applyTextSearch(it) }
                    applyFilters(query)
                }.decodeList<Restaurant>()
                RestaurantsResponse(rows, rows.size, hasMore = false, nearestPool = NEAREST_LIMIT)
            },
            {
                val rows = nearbyFromTable(center, NEAREST_RADIUS_MILES, query).take(NEAREST_LIMIT)
                RestaurantsResponse(rows, rows.size, hasMore = false)
            },
        )
    }

    /**
     * The box goes before the limit, so the rows kept are near the point and
     * not the first of the whole table; its corners are then cut by distance.
     */
    private suspend fun nearbyFromTable(
        center: LatLng,
        radiusMiles: Double,
        query: RestaurantsQuery,
    ): List<Restaurant> {
        val latDelta = radiusMiles / MILES_PER_DEGREE
        val lngDelta = radiusMiles / (MILES_PER_DEGREE * cos(Math.toRadians(center.latitude)))
        val search = RestaurantQueryBuilder.prefixTsQuery(query.searchText)
        val rows = db().from("restaurants").select {
            search?.let { applyTextSearch(it) }
            applyFilters(
                query,
                also = listOf(
                    "latitude.not.is.null",
                    "longitude.not.is.null",
                    "latitude.gte.${center.latitude - latDelta}",
                    "latitude.lte.${center.latitude + latDelta}",
                    "longitude.gte.${center.longitude - lngDelta}",
                    "longitude.lte.${center.longitude + lngDelta}",
                ),
            )
            limit(TABLE_SCAN_LIMIT)
        }.decodeList<Restaurant>()

        val radiusMeters = radiusMiles * METERS_PER_MILE
        return rows
            .mapNotNull { row ->
                val at = row.coordinate ?: return@mapNotNull null
                row to EventsRemoteDataSource.haversineDistance(
                    center.latitude, center.longitude, at.latitude, at.longitude,
                )
            }
            .filter { (_, meters) -> meters <= radiusMeters }
            .sortedBy { (_, meters) -> meters }
            .map { (row, _) -> row }
    }

    /**
     * Restaurants with stored hours in the box around a venue that
     * [DinnerBeforeShow] picks from. A table read, because
     * restaurants_within_radius returns no hours; the write-ups are left out.
     */
    suspend fun fetchDinnerCandidates(latitude: Double, longitude: Double): List<Restaurant> {
        // Degrees that cover PAIR_MAX_MILES at Des Moines' latitude, as on the web.
        val latPad = DinnerBeforeShow.PAIR_MAX_MILES / 69
        val lngPad = DinnerBeforeShow.PAIR_MAX_MILES / 51.6
        return db().from("restaurants").select(DINNER_COLUMNS) {
            filter {
                neq("is_merged", true)
                filterNot("hours_json", FilterOperator.IS, null)
                // Nested, because of two filters on one column only the first is sent.
                and {
                    gte("latitude", latitude - latPad)
                    lte("latitude", latitude + latPad)
                    gte("longitude", longitude - lngPad)
                    lte("longitude", longitude + lngPad)
                }
            }
            order("id", Order.ASCENDING)
            limit(DINNER_SCAN)
        }.decodeList<Restaurant>()
    }

    // endregion

    // region Fuzzy Search

    @Serializable
    private data class FuzzyParams(
        val search_query: String,
        val search_limit: Int,
    )

    /**
     * Fuzzy search restaurants via RPC.
     * Matches iOS fuzzySearchRestaurants(query:limit:).
     */
    suspend fun fuzzySearchRestaurants(query: String, limit: Int = 20): List<Restaurant> =
        db().postgrest.rpc(
            function = "fuzzy_search_restaurants",
            parameters = FuzzyParams(search_query = query, search_limit = limit),
        ).decodeList<Restaurant>()

    @Serializable
    private data class DishParams(val p_query: String, val p_limit: Int)

    /** Dishes on captured menus. Null while the `search_dishes` function is not deployed. */
    suspend fun searchDishes(query: String, limit: Int): List<DishMatch>? =
        orWhenMissing(
            { db().postgrest.rpc("search_dishes", DishParams(query, limit)).decodeList<DishMatch>() },
            { null },
        )

    // endregion

    // region Openings and closings

    @Serializable
    private data class LedgerParams(val p_days: Int, val p_limit: Int)

    /** What opened, closed and was announced in the past year. Null while `restaurant_ledger` is not deployed. */
    suspend fun fetchLedger(): List<LedgerEntry>? =
        orWhenMissing(
            { db().postgrest.rpc("restaurant_ledger", LedgerParams(p_days = 365, p_limit = 500)).decodeList<LedgerEntry>() },
            { null },
        )

    // endregion

    // region Cuisine List

    @Serializable
    private data class FilterValuesParams(val p_source: String)

    @Serializable
    private data class FilterValueRow(val value: String? = null)

    @Serializable
    private data class CuisineRow(val cuisine: String? = null)

    /** Distinct cuisines, from the server where it can do that and from the column where it can't. */
    suspend fun fetchAvailableCuisines(): List<String> =
        orWhenMissing(
            {
                db().postgrest.rpc("filter_values", FilterValuesParams("restaurant_cuisine"))
                    .decodeList<FilterValueRow>().mapNotNull { it.value }
            },
            {
                db().from("restaurants").select(Columns.list("cuisine")) {
                    order("cuisine", Order.ASCENDING)
                }.decodeList<CuisineRow>().mapNotNull { it.cuisine?.trim() }
            },
        ).filter { it.isNotBlank() }.distinct().sorted()

    // endregion

    // region Closure reports

    @Serializable
    private data class ReportClosedParams(val p_restaurant_id: String, val p_note: String?)

    /** Files a visitor's "this place has closed" report. Never changes the listing. */
    suspend fun reportClosed(restaurantId: String, note: String?) {
        try {
            db().postgrest.rpc("report_restaurant_closed", ReportClosedParams(restaurantId, note))
        } catch (error: PostgrestRestException) {
            if (error.code == REPORT_LIMIT_CODE) throw ReportLimitException(error.error)
            throw error
        }
    }

    // endregion

    companion object {
        private val DINNER_COLUMNS = Columns.list(
            "id", "name", "cuisine", "price_range", "latitude", "longitude",
            "status", "business_status", "hours_json", "opening_date",
        )

        /** More than the restaurants within a mile and a half of downtown. */
        private const val DINNER_SCAN = 500L

        const val NEAREST_LIMIT = 200
        const val NEAREST_RADIUS_MILES = 50.0
        private const val TABLE_SCAN_LIMIT = 1000L
        private const val MILES_PER_DEGREE = 69.0
        private const val METERS_PER_MILE = 1609.34

        /** What report_restaurant_closed raises over its rate limits, with a message meant for the reader. */
        private const val REPORT_LIMIT_CODE = "54000"
    }
}
