package com.desmoines.aipulse.data.remote

import com.desmoines.aipulse.data.model.PERMANENTLY_CLOSED_STATUSES
import com.desmoines.aipulse.data.model.RestaurantSortOption
import com.desmoines.aipulse.util.EventSlug
import io.github.jan.supabase.annotations.SupabaseExperimental
import io.github.jan.supabase.postgrest.query.Order
import io.github.jan.supabase.postgrest.query.PostgrestRequestBuilder
import io.github.jan.supabase.postgrest.query.filter.FilterOperator
import io.github.jan.supabase.postgrest.query.filter.TextSearchType
import java.time.Instant

/** A search box as a tsquery: [websearch] when it holds quotes or OR. */
data class RestaurantTsQuery(val query: String, val websearch: Boolean)

/** How a Dining query becomes a PostgREST request. Pure apart from the builder it writes to. */
internal object RestaurantQueryBuilder {

    /** Statuses the "New & coming soon" filter lists. */
    val OPENING_STATUSES = listOf("newly_opened", "opening_soon", "announced")

    private val WHITESPACE = Regex("\\s+")
    private const val TSQUERY_META = "&|!():*<>'\"\\"

    /**
     * hubSearchQuery on the web (src/lib/eventSearchQuery.ts): every word must
     * match and the last one is a prefix, so "harb" finds Harbinger. Quotes or
     * a standalone OR go to websearch, which understands them.
     */
    fun prefixTsQuery(input: String?): RestaurantTsQuery? {
        val raw = input?.trim().orEmpty()
        if (raw.isEmpty()) return null
        if ('"' in raw || "OR" in raw.split(WHITESPACE)) return RestaurantTsQuery(raw, websearch = true)
        val tokens = raw.map { if (it in TSQUERY_META) ' ' else it }.joinToString("")
            .split(WHITESPACE).filter { it.isNotEmpty() }
        if (tokens.isEmpty()) return RestaurantTsQuery(raw, websearch = true)
        return RestaurantTsQuery((tokens.dropLast(1) + "${tokens.last()}:*").joinToString(" & "), websearch = false)
    }

    /**
     * Days since 1970 of the Des Moines date. The UTC day turns over at 6 or
     * 7 PM Central, so page two at dinner came from a different shuffle than
     * page one.
     */
    fun rotationSeed(now: Instant): Long = now.atZone(EventSlug.CENTRAL).toLocalDate().toEpochDay()

    /** The rotation RPC models none of these filters, so any of them takes the table path. */
    fun usesRotation(query: RestaurantsQuery): Boolean =
        query.sortBy == RestaurantSortOption.POPULARITY &&
            query.searchText.isNullOrBlank() &&
            query.areas.isEmpty() &&
            query.diets.isEmpty() &&
            query.statuses.isEmpty() &&
            query.minRating == null

    /** The `or` groups this query needs, each to be ANDed with the others. */
    fun orGroups(query: RestaurantsQuery): List<String> = buildList {
        if (query.areas.isNotEmpty()) add(query.areas.sorted().joinToString(",") { it.clause })
        if (query.diets.isNotEmpty()) add(query.diets.sorted().joinToString(",") { it.clause })
        // A search by name still finds a closed place, labelled as closed.
        if (query.searchText.isNullOrBlank()) addAll(NOT_CLOSED_GROUPS)
    }

    /** Keep null: `status <> 'closed'` alone drops every row with no status. */
    val NOT_CLOSED_GROUPS = listOf(
        "status.is.null,status.not.in.(${PERMANENTLY_CLOSED_STATUSES.joinToString(",")})",
        "business_status.is.null,business_status.neq.CLOSED_PERMANENTLY",
    )

    /**
     * Conditions that must all hold, in one `and`. PostgREST takes one `or`
     * group safely per request, and this library sends only the first filter
     * per column, so a second `or` or a gte beside an lte has to go in here.
     */
    @OptIn(SupabaseExperimental::class)
    fun PostgrestRequestBuilder.allOf(members: List<String>) {
        if (members.isNotEmpty()) params["and"] = listOf(members.joinToString(",", "(", ")"))
    }

    /**
     * Every filter except the text search, which the relevance RPC does itself.
     * [also] are further conditions in PostgREST's logic syntax.
     */
    fun PostgrestRequestBuilder.applyFilters(query: RestaurantsQuery, also: List<String> = emptyList()) {
        filter {
            filterNot("is_merged", FilterOperator.IS, true)
            query.cuisines?.takeIf { it.isNotEmpty() }?.let { filter("cuisine", FilterOperator.IN, inList(it)) }
            query.priceRanges?.takeIf { it.isNotEmpty() }?.let { filter("price_range", FilterOperator.IN, inList(it)) }
            query.locations?.takeIf { it.isNotEmpty() }?.let { filter("location", FilterOperator.IN, inList(it)) }
            query.minRating?.let { gte("rating", it) }
            if (query.isFeatured == true) eq("is_featured", true)
            if (query.statuses.isNotEmpty()) filter("status", FilterOperator.IN, inList(query.statuses))
        }
        allOf(orGroups(query).map { "or($it)" } + also)
    }

    fun PostgrestRequestBuilder.applyTextSearch(search: RestaurantTsQuery) {
        filter {
            textSearch(
                "search_vector",
                search.query,
                textSearchType = if (search.websearch) TextSearchType.WEBSEARCH else TextSearchType.NONE,
                config = "english",
            )
        }
    }

    /**
     * Nulls last throughout (the library's default), so an unrated place never
     * heads a rating sort, and id last, so equal rows keep one order across pages.
     */
    fun PostgrestRequestBuilder.applySort(query: RestaurantsQuery) {
        when (query.sortBy) {
            RestaurantSortOption.POPULARITY -> when {
                // Only reached for a search when the relevance RPC is missing.
                !query.searchText.isNullOrBlank() -> order("name", Order.ASCENDING)
                query.statuses.isNotEmpty() -> order("opening_date", Order.DESCENDING)
                else -> {
                    order("popularity_score", Order.DESCENDING)
                    order("is_featured", Order.DESCENDING)
                    order("created_at", Order.DESCENDING)
                }
            }
            RestaurantSortOption.RATING -> {
                order("rating", Order.DESCENDING)
                order("popularity_score", Order.DESCENDING)
            }
            RestaurantSortOption.NEWEST -> order("created_at", Order.DESCENDING)
            RestaurantSortOption.ALPHABETICAL -> order("name", Order.ASCENDING)
            RestaurantSortOption.PRICE_LOW -> {
                order("price_range", Order.ASCENDING)
                order("popularity_score", Order.DESCENDING)
            }
            RestaurantSortOption.PRICE_HIGH -> {
                order("price_range", Order.DESCENDING)
                order("popularity_score", Order.DESCENDING)
            }
            // Ordered by distance, by the RPC or on the device.
            RestaurantSortOption.NEAREST -> Unit
        }
        order("id", Order.ASCENDING)
    }

    /** A quoted PostgREST list, so a cuisine such as "Bar, Grill" stays one value. */
    fun inList(values: List<String>): String =
        values.joinToString(",", "(", ")") { "\"" + it.replace("\\", "\\\\").replace("\"", "\\\"") + "\"" }
}
