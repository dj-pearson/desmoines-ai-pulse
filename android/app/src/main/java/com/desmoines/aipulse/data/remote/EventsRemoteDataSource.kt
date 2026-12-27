package com.desmoines.aipulse.data.remote

import com.desmoines.aipulse.util.suspendRunCatching
import io.github.jan.supabase.postgrest.query.filter.PostgrestFilterBuilder
import io.github.jan.supabase.postgrest.exception.PostgrestRestException
import com.desmoines.aipulse.util.AppLogger
import com.desmoines.aipulse.data.model.Event
import com.desmoines.aipulse.util.Config
import com.desmoines.aipulse.util.EventRepeats
import com.desmoines.aipulse.util.EventSeries
import com.desmoines.aipulse.util.EventSeriesDef
import com.desmoines.aipulse.util.EventPrice
import com.desmoines.aipulse.util.EventSlug
import com.desmoines.aipulse.util.SafeErrorText
import com.desmoines.aipulse.util.SeriesEventRow
import com.desmoines.aipulse.util.SeriesEventRows
import com.desmoines.aipulse.util.KidsEventsFilter
import com.desmoines.aipulse.util.DateNightFilter
import io.github.jan.supabase.SupabaseClient
import io.github.jan.supabase.postgrest.from
import io.github.jan.supabase.postgrest.postgrest
import io.github.jan.supabase.postgrest.query.Columns
import io.github.jan.supabase.postgrest.query.Count
import io.github.jan.supabase.postgrest.query.Order
import io.github.jan.supabase.postgrest.query.filter.FilterOperator
import io.github.jan.supabase.postgrest.query.filter.TextSearchType
import io.github.jan.supabase.postgrest.rpc
import io.github.jan.supabase.postgrest.query.PostgrestRequestBuilder
import com.desmoines.aipulse.data.remote.EventFilters.ongoingStart
import com.desmoines.aipulse.data.remote.EventFilters.upcoming
import com.desmoines.aipulse.data.remote.EventFilters.visible
import kotlinx.serialization.Serializable
import java.time.Instant
import java.time.LocalDate
import java.time.format.DateTimeFormatter
import javax.inject.Inject
import javax.inject.Singleton
/**
 * Query parameters for fetching events.
 * Mirrors iOS EventsService.EventsQuery.
 */
data class EventsQuery(
    val searchText: String? = null,
    val category: String? = null,
    val dateStart: String? = null,
    val dateEnd: String? = null,
    val isFeatured: Boolean? = null,
    /** The web's /events/kids rule, [KidsEventsFilter] (AND-AUDIT-041). */
    val kidsOnly: Boolean = false,
    /**
     * The web's /events/date-night rule, [DateNightFilter] (AND-AUDIT-046).
     */
    val dateNightOnly: Boolean = false,
    /** The web's FREE_PRICE_FILTER ([EventPrice]); a row with no price is not free. */
    val freeOnly: Boolean = false,
    val limit: Int = Config.DEFAULT_PAGE_SIZE,
    val offset: Int = 0,
) {
    /**
     * The cache key for this query: every field by name, nulls written out. Two
     * queries that differ in any field must not share a key, or one filter's
     * rows come back under another's (kidsOnly and dateNightOnly were once
     * missing). EventsQueryCacheKeyTest fails if a field is left out.
     */
    fun cacheKey(): String = listOf(
        "search" to searchText,
        "category" to category,
        "start" to dateStart,
        "end" to dateEnd,
        "featured" to isFeatured,
        "kids" to kidsOnly,
        "dateNight" to dateNightOnly,
        "free" to freeOnly,
        "limit" to limit,
        "offset" to offset,
    ).joinToString("|", prefix = "events2:list|") { (name, value) -> "$name=$value" }
}

/**
 * Response wrapper for paginated event queries.
 * Mirrors iOS EventsService.EventsResponse.
 */
data class EventsResponse(
    val events: List<Event>,
    val totalCount: Int,
    val hasMore: Boolean,
)

/**
 * Remote data source for events, querying Supabase.
 * Mirrors iOS EventsService.swift — same table, same filters, same RPCs.
 */
@Singleton
class EventsRemoteDataSource @Inject constructor(
    private val supabaseClient: SupabaseClient?,
) {

    /** The clock, so a test can pin the instant the filters are built from. */
    internal var now: () -> Instant = Instant::now

    private fun db(): SupabaseClient =
        supabaseClient ?: throw IllegalStateException("Supabase client is not configured.")

    /**
     * The floor for an undated slug: midnight starting today in Des Moines. It was the
     * device's day at UTC midnight, which is 7pm the evening before in Central,
     * so last night's late shows stayed in every list until 7pm (AND-AUDIT-031).
     */
    private fun todayIso(): String = centralDayStartIso(now().atZone(EventSlug.CENTRAL).toLocalDate())

    /** Date, then id, so equal dates page stably and no row repeats or vanishes. */
    private fun PostgrestRequestBuilder.soonestFirst() {
        order("date", Order.ASCENDING)
        order("id", Order.ASCENDING)
    }

    // region Fetch Events

    /**
     * Fetch events with filtering, full-text search, and pagination.
     * Matches iOS fetchEvents(query:) exactly.
     */
    suspend fun fetchEvents(query: EventsQuery = EventsQuery()): EventsResponse {
        val client = db()

        val result = client.from("events").select {
            count(Count.EXACT)
            filter {
                // Full-text search
                if (!query.searchText.isNullOrBlank()) {
                    textSearch("search_vector", query.searchText, textSearchType = TextSearchType.WEBSEARCH, config = "english")
                }

                // Category filter
                if (!query.category.isNullOrBlank()) {
                    eq("category", query.category)
                }

                query.dateEnd?.let { lt("date", it) }

                // Featured only
                if (query.isFeatured == true) {
                    eq("is_featured", true)
                }

                // Every or-group goes in here, so they are AND-ed in one tree.
                upcoming(now()) {
                    // A festival that started before the window and is still
                    // running is in it.
                    query.dateStart?.let { ongoingStart(it) }

                    // Kids and family: the web's KIDS_EVENTS_FILTER or-group.
                    if (query.kidsOnly) {
                        or {
                            KidsEventsFilter.ARMS.forEach { imatch(it.column, it.pattern) }
                        }
                    }

                    // Date night: the web's DATE_NIGHT_FILTER or-group.
                    if (query.dateNightOnly) {
                        or {
                            isIn("category", DateNightFilter.CATEGORIES)
                            imatch("title", DateNightFilter.TITLE_PATTERN)
                        }
                    }

                    // Free: the web's FREE_PRICE_FILTER or-group.
                    if (query.freeOnly) {
                        or {
                            and {
                                ilike("price", "%free%")
                                filterNot("price", FilterOperator.MATCH, EventPrice.NONZERO_AMOUNT)
                            }
                            eq("price", "\$0")
                            eq("price", "0")
                        }
                    }
                }
            }

            soonestFirst()
            range(query.offset.toLong(), (query.offset + query.limit - 1).toLong())
        }

        val events = result.decodeList<Event>()
        val total = result.countOrNull()?.toInt() ?: events.size

        AppLogger.network.debug("fetchEvents: ${events.size} events, total=$total, offset=${query.offset}")

        return EventsResponse(
            events = events,
            totalCount = total,
            hasMore = query.offset + query.limit < total,
        )
    }

    // endregion

    // region Event Series

    /**
     * Every row of one annual series, for its native screen (AND-AUDIT-042).
     * A port of the web's useEventSeriesPage query and iOS fetchSeriesRows.
     *
     * This read deliberately keeps hidden and archived rows: a past edition is
     * exactly a row the stale sweep hid, and [EventSeriesSchedule.build]
     * decides per row whether to list it, link it or drop it. Merged
     * duplicates are excluded, since their survivor is the row that counts.
     * The title filter is the web's loose ilike per alias; build applies the
     * exact match. The rows are decoded leniently ([SeriesEventRows]).
     */
    suspend fun fetchSeriesRows(def: EventSeriesDef): List<SeriesEventRow> {
        val patterns = EventSeries.titleLikePatterns(def)
        if (patterns.isEmpty()) return emptyList()
        val result = db().from("events").select {
            filter {
                neq("is_merged", true)
                or {
                    patterns.forEach { ilike("title", it) }
                }
            }
            order("date", Order.ASCENDING)
            limit(SERIES_ROW_LIMIT)
        }
        return SeriesEventRows.decode(result.data)
    }

    // endregion

    // region Fetch Single Event

    /**
     * Fetch a single event by ID, or by the web's slug when the value isn't a
     * UUID (AND-OVH-022).
     *
     * An id reaches here from Saved, a series, a notification or an old link,
     * so the row may be off the lists. [EventListing.classify] decides: a
     * hidden row is not found, a merged one opens its survivor, and an archived
     * one opens as itself, with archivedAt set so detail shows it as past.
     */
    suspend fun fetchEvent(id: String): Event {
        if (!SlugLookup.isUuid(id)) return fetchEventBySlug(id)
        var wanted = id
        repeat(EventListing.MAX_MERGE_HOPS + 1) {
            val result = db().from("events").select {
                filter { eq("id", wanted) }
                limit(1)
            }
            when (val listing = EventListing.classify(result.decodeList<EventListingRow>().firstOrNull())) {
                EventListing.Listed, EventListing.Archived -> return result.decodeList<Event>().first()
                is EventListing.Merged -> wanted = listing.survivorId
                EventListing.Gone -> throw EntityNotFoundException("No event to show for id '$id'")
            }
        }
        throw EntityNotFoundException("Merge chain too long for id '$id'")
    }

    @Serializable
    private data class SlugCandidateRow(
        val id: String,
        val title: String? = null,
        val date: String? = null,
        val event_start_utc: String? = null,
    ) {
        fun toCandidate() = EventSlug.Candidate(id, title, date, event_start_utc)
    }

    /**
     * Resolve a web event slug, `<title-slug>-<YYYY-MM-DD>` in Central Time.
     * events has no slug column, so this mirrors src/hooks/useEventBySlug.ts.
     * In order:
     *   1. the listed row whose slug this is;
     *   2. a merged or archived row whose slug this is;
     *   3. a row that was on that day under that title and has moved;
     *   4. the looser match ([EventSlug.pick]): one same-title row a day either
     *      side, or the soonest for an undated slug.
     * The looser match comes last because it is a guess, and would hand a moved
     * event's link to another event. [fetchEvent] then opens the row, following
     * a merge and marking an archived one.
     */
    suspend fun fetchEventBySlug(slug: String): Event {
        fun List<EventSlug.Candidate>.exact() =
            firstOrNull { EventSlug.create(it.title, it.eventStartUtc, it.date) == slug }

        val listed = slugCandidates(slug, unlisted = false)
        var match = listed.exact()
        if (match == null) {
            val unlisted = slugCandidates(slug, unlisted = true)
            match = unlisted.exact()
                ?: movedCandidate(slug)
                ?: EventSlug.pick(slug, listed)
                ?: EventSlug.pick(slug, unlisted)
        }
        match ?: throw EntityNotFoundException("No event for slug '$slug'")
        AppLogger.network.debug("fetchEventBySlug: '$slug' -> ${match.id}")
        return fetchEvent(match.id)
    }

    /** What the lists show, or only what the merge and archive sweeps took off them; never a hidden row. */
    private fun PostgrestFilterBuilder.slugVisibility(unlisted: Boolean) {
        if (!unlisted) {
            visible()
        } else {
            neq("is_hidden", true)
            or {
                eq("is_merged", true)
                filterNot("archived_at", FilterOperator.IS, null)
            }
        }
    }

    /**
     * The rows a slug could name. The window is its Central day widened by a day
     * each side, because the slug's day comes from event_start_utc while the
     * filter is on `date`, and the two can sit either side of midnight. An
     * undated slug (reminder and digest emails build them) is narrowed by title
     * among events that start today or later or are still running.
     */
    private suspend fun slugCandidates(slug: String, unlisted: Boolean): List<EventSlug.Candidate> {
        val day = EventSlug.parse(slug)?.date
        return db().from("events").select(SLUG_COLUMNS) {
            filter {
                slugVisibility(unlisted)
                if (day != null) {
                    // In one and(): of two filters on one column supabase-kt sends
                    // only the first, which left this window with no end.
                    and {
                        gte("date", "\"${centralDayStartIso(day.minusDays(1))}\"")
                        lt("date", "\"${centralDayStartIso(day.plusDays(2))}\"")
                    }
                } else {
                    val words = slug.split('-').filter { it.isNotEmpty() }
                    if (words.isEmpty()) throw EntityNotFoundException("No event for slug '$slug'")
                    ilike("title", words.joinToString("%", prefix = "%", postfix = "%"))
                    and {
                        or {
                            gte("date", "\"${todayIso()}\"")
                            gte("end_date", "\"${todayIso()}\"")
                        }
                    }
                }
            }
            if (day == null) {
                soonestFirst()
                limit(20)
            }
        }.decodeList<SlugCandidateRow>().map { it.toCandidate() }
    }

    /** The event that was on this slug's day and has moved. Listed rows first: a merged copy must not answer for it. */
    private suspend fun movedCandidate(slug: String): EventSlug.Candidate? {
        // Null for a day not on the calendar, which Postgres would refuse.
        val day = EventSlug.parse(slug)?.date ?: return null
        return listOf(false, true).firstNotNullOfOrNull { unlisted ->
            EventSlug.pickMoved(slug, movedFrom(day, unlisted))
        }
    }

    private suspend fun movedFrom(day: LocalDate, unlisted: Boolean): List<EventSlug.Candidate> = try {
        db().from("events").select(SLUG_COLUMNS) {
            filter {
                slugVisibility(unlisted)
                filter("previous_days", FilterOperator.CS, "{$day}")
            }
            limit(100)
        }.decodeList<SlugCandidateRow>().map { it.toCandidate() }
    } catch (error: PostgrestRestException) {
        // The column's migration isn't applied: nothing is known to have moved.
        if (error.code == UNDEFINED_COLUMN) emptyList() else throw error
    }

    /**
     * The rows behind a set of ids as [fetchEvent] would open them; null for one
     * the server has and will not show, or doesn't have. An id left out of the
     * map got no answer, which says nothing about the event.
     */
    suspend fun fetchEventsById(ids: Collection<String>): Map<String, Event?> {
        val answers = mutableMapOf<String, Event?>()
        ids.distinct().chunked(ID_CHUNK).forEach { chunk ->
            suspendRunCatching {
                val result = db().from("events").select {
                    filter { isIn("id", chunk) }
                }
                val rows = result.decodeList<EventListingRow>().associateBy { it.id }
                val events = result.decodeList<Event>().associateBy { it.id }
                chunk.forEach { id ->
                    when (EventListing.classify(rows[id])) {
                        EventListing.Listed, EventListing.Archived -> answers[id] = events[id]
                        EventListing.Gone -> answers[id] = null
                        is EventListing.Merged -> suspendRunCatching { fetchEvent(id) }
                            .onSuccess { answers[id] = it }
                            .onFailure { if (it is EntityNotFoundException) answers[id] = null }
                    }
                }
            }.onFailure { AppLogger.network.warning("fetchEventsById: ${chunk.size} ids got no answer: ${SafeErrorText.describe(it)}") }
        }
        return answers
    }

    private fun centralDayStartIso(day: LocalDate): String =
        day.atStartOfDay(EventSlug.CENTRAL).toOffsetDateTime()
            .format(DateTimeFormatter.ISO_OFFSET_DATE_TIME)

    // endregion

    // region Featured Events

    /**
     * Fetch featured events.
     * Matches iOS fetchFeaturedEvents(limit:).
     */
    suspend fun fetchFeaturedEvents(limit: Int = 10): List<Event> {
        val client = db()

        return client.from("events").select {
            filter {
                eq("is_featured", true)
                upcoming(now())
            }
            soonestFirst()
            limit(limit.toLong())
        }.decodeList<Event>()
    }

    // endregion

    // region Related Events

    /**
     * Fetch events related to a given event (same category, excluding self).
     * Matches iOS fetchRelatedEvents(eventId:category:limit:).
     */
    suspend fun fetchRelatedEvents(eventId: String, category: String, limit: Int = 6): List<Event> {
        val client = db()

        return client.from("events").select {
            filter {
                eq("category", category)
                neq("id", eventId)
                upcoming(now())
            }
            soonestFirst()
            limit(limit.toLong())
        }.decodeList<Event>()
    }

    // endregion

    // region Other Dates

    /**
     * The other upcoming dates of [event], soonest first: the rows the feed
     * folds into its card ([EventRepeats.key]). The title narrows the read, as
     * the web's useEventSeries does, and the key settles it. A called-off date
     * is left out; it is no date to go on.
     */
    suspend fun fetchOtherDates(event: Event, limit: Int = OTHER_DATES_LIMIT): List<Event> {
        val key = EventRepeats.key(event) ?: return emptyList()
        // A slug holds only a-z, 0-9 and hyphens, so nothing in it needs escaping.
        val pattern = EventRepeats.titleSlug(event).split("-").joinToString("%", prefix = "%", postfix = "%")
        return db().from("events").select {
            filter {
                ilike("title", pattern)
                neq("id", event.id)
                upcoming(now())
            }
            soonestFirst()
            limit(OTHER_DATES_SCAN)
        }.decodeList<Event>()
            .filter { EventRepeats.key(it) == key && !it.status.isCalledOff }
            .take(limit)
    }

    // endregion

    // region Fuzzy Search

    @Serializable
    private data class FuzzyParams(
        val search_query: String,
        val search_limit: Int,
    )

    /**
     * Fuzzy search events via RPC.
     * Matches iOS fuzzySearchEvents(query:limit:). The function filters
     * visibility itself; events that are over are dropped here.
     */
    suspend fun fuzzySearchEvents(query: String, limit: Int = 20): List<Event> {
        val client = db()
        return client.postgrest.rpc(
            function = "fuzzy_search_events",
            parameters = FuzzyParams(search_query = query, search_limit = limit),
        ).decodeList<Event>().filter { EventFilters.isNotOver(it, now()) }
    }

    // endregion

    // region Nearby Events

    @Serializable
    private data class NearbyParams(
        val user_lat: Double,
        val user_lon: Double,
        val radius_meters: Int,
        val search_limit: Int,
    )

    /**
     * Fetch nearby events. Tries PostGIS RPC first, falls back to client-side filtering.
     * Matches iOS fetchNearbyEvents(latitude:longitude:radiusMiles:limit:).
     */
    suspend fun fetchNearbyEvents(
        latitude: Double,
        longitude: Double,
        radiusMiles: Double = Config.DEFAULT_SEARCH_RADIUS_MILES,
        limit: Int = 50,
    ): List<Event> {
        // Try PostGIS RPC first
        try {
            val rpcResults = fetchNearbyEventsViaRPC(latitude, longitude, radiusMiles, limit)
            if (rpcResults.isNotEmpty()) return rpcResults
        } catch (e: Exception) {
            AppLogger.network.warning("Nearby events RPC failed, falling back to table query: ${SafeErrorText.describe(e)}")
        }

        // Fallback: direct table query with client-side distance filtering
        return fetchNearbyEventsViaTable(latitude, longitude, radiusMiles, limit)
    }

    private suspend fun fetchNearbyEventsViaRPC(
        latitude: Double,
        longitude: Double,
        radiusMiles: Double,
        limit: Int,
    ): List<Event> {
        val client = db()
        return client.postgrest.rpc(
            function = "search_events_near_location",
            parameters = NearbyParams(
                user_lat = latitude,
                user_lon = longitude,
                radius_meters = (radiusMiles * 1609.34).toInt(),
                search_limit = limit,
            ),
        ).decodeList<Event>().filter { EventFilters.isNotOver(it, now()) }
    }

    private suspend fun fetchNearbyEventsViaTable(
        latitude: Double,
        longitude: Double,
        radiusMiles: Double,
        limit: Int,
    ): List<Event> {
        val client = db()
        val radiusMeters = radiusMiles * 1609.34

        // Fetch events with coordinates, filter nulls client-side for compatibility
        val events = client.from("events").select {
            filter {
                upcoming(now())
            }
            soonestFirst()
            limit((limit * 3).toLong()) // Over-fetch since we filter client-side
        }.decodeList<Event>().filter { it.latitude != null && it.longitude != null }

        // Client-side distance filtering using Haversine formula
        return events.filter { event ->
            val coord = event.coordinate ?: return@filter false
            val distanceMeters = haversineDistance(
                latitude, longitude,
                coord.latitude, coord.longitude,
            )
            distanceMeters <= radiusMeters
        }
    }

    // endregion

    companion object {
        private val SLUG_COLUMNS = Columns.list("id", "title", "date", "event_start_utc")
        private const val UNDEFINED_COLUMN = "42703"

        /** Ids in one request; more would make too long a URL. */
        private const val ID_CHUNK = 100

        /** The web's SERIES_LIMIT and SERIES_SCAN: dates listed, and rows read to find them. */
        private const val OTHER_DATES_LIMIT = 12
        private const val OTHER_DATES_SCAN = 60L

        /**
         * Rows a series read asks for: the web's SERIES_ROW_LIMIT and iOS
         * seriesRowLimit (androidEventSeriesParity.test.ts holds all three equal).
         */
        const val SERIES_ROW_LIMIT = 200L

        /**
         * Haversine distance in meters between two coordinates.
         * Replaces iOS CLLocation.distance(from:).
         */
        fun haversineDistance(
            lat1: Double, lon1: Double,
            lat2: Double, lon2: Double,
        ): Double {
            val earthRadiusMeters = 6_371_000.0
            val dLat = Math.toRadians(lat2 - lat1)
            val dLon = Math.toRadians(lon2 - lon1)
            val a = Math.sin(dLat / 2) * Math.sin(dLat / 2) +
                Math.cos(Math.toRadians(lat1)) * Math.cos(Math.toRadians(lat2)) *
                Math.sin(dLon / 2) * Math.sin(dLon / 2)
            val c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a))
            return earthRadiusMeters * c
        }
    }
}
