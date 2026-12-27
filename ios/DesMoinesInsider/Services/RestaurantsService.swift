import Foundation
import CoreLocation
import Supabase

/// Fetches restaurants from Supabase, matching the web app's useRestaurants hook.
actor RestaurantsService {
    static let shared = RestaurantsService()

    private let supabase: SupabaseClient? = SupabaseService.shared.client

    enum ServiceError: LocalizedError {
        case notConfigured
        var errorDescription: String? { "Supabase is not configured." }
    }

    private func db() throws -> SupabaseClient {
        guard let supabase else { throw ServiceError.notConfigured }
        return supabase
    }

    // MARK: - Query Parameters

    struct RestaurantsQuery {
        var searchText: String?
        var cuisines: [String]?
        var priceRanges: [String]?
        var locations: [String]?
        var minRating: Double?
        var isFeatured: Bool?
        var sortBy: RestaurantSortOption = .popularity
        var limit: Int = Config.defaultPageSize
        var offset: Int = 0
        /// One seed for every page of a list, so page 2 comes from the same
        /// shuffle as page 1 (IOS-DD-RESTAURANTS-02). Nil means today's.
        var rotationSeed: Int?
        /// Keys of `dietaryKeywords`, matched server-side (IOS-DD-RESTAURANTS-04).
        var dietary: [String]?
        /// Lifecycle `status` values, e.g. the "New & coming soon" preset
        /// (IOS-DD-RESTAURANTS-07). Forces the table path.
        var statuses: [String]?
        /// Where the Nearest sort measures from. One coordinate per list, so
        /// every page is ordered from the same point.
        var origin: Origin?
    }

    /// A point to measure from. Never logged or cached.
    struct Origin: Equatable, Sendable {
        let latitude: Double
        let longitude: Double
    }

    struct RestaurantsResponse {
        let restaurants: [Restaurant]
        let totalCount: Int
        let hasMore: Bool
    }

    // MARK: - Fetch Restaurants

    func fetchRestaurants(query: RestaurantsQuery = RestaurantsQuery()) async throws -> RestaurantsResponse {
        try await withRetry { [self] in try await _fetchRestaurants(query: query) }
    }

    private func _fetchRestaurants(query: RestaurantsQuery) async throws -> RestaurantsResponse {
        // A missing function here is the caller's to handle: there is no
        // table query that orders by distance.
        if query.sortBy == .nearest, let origin = query.origin {
            return try await _fetchRestaurantsNearest(query: query, origin: origin)
        }

        // Default popularity sort goes through the rotation RPC so the same
        // ~20 restaurants don't appear at the top every visit. Other sorts
        // were picked explicitly by the user, keep them deterministic.
        //
        // Only a missing function falls through to the table query
        // (IOS-DD-RESTAURANTS-03). `try?` used to swallow every error, so a
        // timeout was answered by a second, differently ordered query.
        if Self.usesRotationRPC(query) {
            return try await Self.orWhenFunctionIsMissing {
                try await _fetchRestaurantsRotated(query: query)
            } fallback: {
                try await _fetchRestaurantsFromTable(query: query)
            }
        }
        // A search on the default sort is ranked by how well it matches, not
        // by popularity.
        if let ts = Self.relevanceSearch(for: query) {
            return try await Self.orWhenFunctionIsMissing {
                try await _fetchRestaurantsByRelevance(query: query, tsQuery: ts.query, websearch: ts.websearch)
            } fallback: {
                try await _fetchRestaurantsFromTable(query: query)
            }
        }
        return try await _fetchRestaurantsFromTable(query: query)
    }

    /// Runs `fallback` only when the migration behind `rpc` has not deployed.
    /// Every other error is thrown.
    static func orWhenFunctionIsMissing<T>(
        _ rpc: () async throws -> T,
        fallback: () async throws -> T
    ) async throws -> T {
        do {
            return try await rpc()
        } catch let error where isMissingFunctionError(error) {
            return try await fallback()
        }
    }

    private func _fetchRestaurantsFromTable(query: RestaurantsQuery) async throws -> RestaurantsResponse {
        // Hide rows merged into a duplicate (WEB-AUTO-005), as the web does.
        let base = try db()
            .from("restaurants")
            .select("*", head: false, count: .exact)
            .neq("is_merged", value: true)
        var ordered: PostgrestTransformBuilder = Self.applyFilters(to: base, query: query, includeSearch: true)
        for key in Self.sortKeys(for: query) {
            ordered = ordered.order(key.column, ascending: key.ascending)
        }
        return try await Self.page(ordered, query: query)
    }

    private struct RelevanceParams: Encodable {
        let search_query: String
        let use_websearch: Bool
    }

    /// Best match first (20261121000170). The function orders the rows, so
    /// nothing here adds an ORDER BY.
    private func _fetchRestaurantsByRelevance(query: RestaurantsQuery, tsQuery: String, websearch: Bool) async throws -> RestaurantsResponse {
        let base = try db()
            .rpc("search_restaurants_by_relevance", params: RelevanceParams(search_query: tsQuery, use_websearch: websearch), count: .exact)
            .neq("is_merged", value: true)
        return try await Self.page(Self.applyFilters(to: base, query: query, includeSearch: false), query: query)
    }

    /// `restaurants_within_radius_v2` clamps to these.
    static let nearestRadiusMiles: Double = 50
    static let nearestLimit = 200

    /// Nearest first, among the `nearestLimit` closest places. The function
    /// excludes merged and permanently closed rows and orders by distance.
    private func _fetchRestaurantsNearest(query: RestaurantsQuery, origin: Origin) async throws -> RestaurantsResponse {
        let params = NearbyParams(
            center_lat: origin.latitude,
            center_lng: origin.longitude,
            radius_miles: Self.nearestRadiusMiles,
            limit_count: Self.nearestLimit
        )
        let base = try db().rpc("restaurants_within_radius_v2", params: params, count: .exact)
        return try await Self.page(Self.applyFilters(to: base, query: query, includeSearch: true), query: query)
    }

    /// The user's filters, on the table or on a function returning its rows.
    private static func applyFilters(
        to base: PostgrestFilterBuilder,
        query: RestaurantsQuery,
        includeSearch: Bool
    ) -> PostgrestFilterBuilder {
        var request = base

        // Prefix full-text search, so "harb" finds Harbinger; quotes or OR go
        // to websearch (IOS-DD-RESTAURANTS-03).
        if includeSearch, let search = query.searchText, let ts = prefixTsQuery(search) {
            request = request.textSearch("search_vector", query: ts.query, config: "english", type: ts.websearch ? .websearch : nil)
        }

        // Cuisine filter
        if let cuisines = query.cuisines, !cuisines.isEmpty {
            request = request.in("cuisine", values: cuisines)
        }

        // Price range filter
        if let priceRanges = query.priceRanges, !priceRanges.isEmpty {
            request = request.in("price_range", values: priceRanges)
        }

        // Location filter: values that are not a LocationArea (a stored
        // address from an older build) keep the exact match. Areas are an
        // or-group below (IOS-DD-RESTAURANTS-05).
        let legacyLocations = splitLocations(query.locations).legacy
        if !legacyLocations.isEmpty {
            request = request.in("location", values: legacyLocations)
        }

        // Rating filter
        if let minRating = query.minRating {
            request = request.gte("rating", value: minRating)
        }

        // Featured only
        if query.isFeatured == true {
            request = request.eq("is_featured", value: true)
        }

        // Lifecycle statuses
        if let statuses = query.statuses, !statuses.isEmpty {
            request = request.in("status", values: statuses)
        }

        // Dietary, area and not-closed or-groups, nested into ONE `or=` param.
        if let combined = EventsService.combineOrGroups(orGroups(for: query)) {
            request = request.or(combined)
        }
        return request
    }

    private static func page(_ request: PostgrestTransformBuilder, query: RestaurantsQuery) async throws -> RestaurantsResponse {
        let response = try await request
            .range(from: query.offset, to: query.offset + query.limit - 1)
            .execute()
        let restaurants = arrangeForVisiting(try JSONDecoder().decode([Restaurant].self, from: response.data), query: query)
        let total = response.count ?? restaurants.count
        return RestaurantsResponse(
            restaurants: restaurants,
            totalCount: total,
            hasMore: query.offset + query.limit < total
        )
    }

    // MARK: - Query building (IOS-DD-RESTAURANTS-03 / 04 / 05)

    /// The rotation RPC models none of search-as-prefix, dietary, areas or
    /// lifecycle statuses, so any of them takes the table path (the web's
    /// useRotationRpc rule).
    static func usesRotationRPC(_ q: RestaurantsQuery) -> Bool {
        q.sortBy == .popularity
            && (q.searchText?.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty ?? true)
            && (q.dietary ?? []).isEmpty
            && splitLocations(q.locations).areas.isEmpty
            && (q.statuses ?? []).isEmpty
    }

    /// Known areas and everything else. A LocationArea value means the
    /// web's area match; anything else is a legacy exact `location`.
    static func splitLocations(_ locations: [String]?) -> (areas: [LocationArea], legacy: [String]) {
        var areas: [LocationArea] = []
        var legacy: [String] = []
        for value in locations ?? [] {
            if let area = LocationArea(rawValue: value) { areas.append(area) } else { legacy.append(value) }
        }
        return (areas, legacy)
    }

    private static func hasSearch(_ q: RestaurantsQuery) -> Bool {
        !(q.searchText?.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty ?? true)
    }

    /// The tsquery when this list should come back best match first: a search
    /// on the default sort with no lifecycle filter. A sort the user picked
    /// still wins.
    static func relevanceSearch(for q: RestaurantsQuery) -> (query: String, websearch: Bool)? {
        guard q.sortBy == .popularity, (q.statuses ?? []).isEmpty, hasSearch(q), let search = q.searchText else { return nil }
        return prefixTsQuery(search)
    }

    struct SortKey: Equatable {
        let column: String
        let ascending: Bool
    }

    /// The table path's ORDER BY. Every list ends on `id`, so offset paging
    /// over equal ratings, prices or dates is stable; without it a tie could
    /// land on two pages, or on none.
    static func sortKeys(for q: RestaurantsQuery) -> [SortKey] {
        func desc(_ c: String) -> SortKey { SortKey(column: c, ascending: false) }
        func asc(_ c: String) -> SortKey { SortKey(column: c, ascending: true) }
        let keys: [SortKey]
        switch q.sortBy {
        case .popularity where !(q.statuses ?? []).isEmpty:
            // Openings under the default sort: latest opening_date first,
            // nulls last (NewRestaurants.tsx).
            keys = [desc("opening_date"), desc("created_at")]
        case .popularity where hasSearch(q):
            // Stands in for the relevance function where it is missing.
            keys = [asc("name")]
        case .popularity, .nearest:
            // Nearest reaches the table only without a coordinate.
            keys = [desc("popularity_score"), desc("is_featured"), desc("created_at")]
        case .rating:
            keys = [desc("rating"), desc("popularity_score")]
        case .newest:
            keys = [desc("created_at")]
        case .alphabetical:
            keys = [asc("name")]
        case .priceLow:
            keys = [asc("price_range"), desc("popularity_score")]
        case .priceHigh:
            keys = [desc("price_range"), desc("popularity_score")]
        }
        return keys + [asc("id")]
    }

    /// Closed for good, by the curated status and by Google. Sent on every
    /// browse; a search by name still finds a closed place, as on the web.
    static let notClosedGroups = [
        "status.is.null,status.not.in.(closed,permanently_closed,closed_permanently)",
        "business_status.is.null,business_status.neq.CLOSED_PERMANENTLY",
    ]

    /// The or-groups the filters send: dietary, areas, then not-closed.
    static func orGroups(for q: RestaurantsQuery) -> [String] {
        var groups: [String] = []
        if let dietary = dietaryOrGroup(q.dietary ?? []) { groups.append(dietary) }
        let areas = splitLocations(q.locations).areas
        if !areas.isEmpty { groups.append(areas.map(\.restaurantFilterClause).joined(separator: ",")) }
        if !hasSearch(q) { groups += notClosedGroups }
        return groups
    }

    /// DIETS in src/hooks/useDietaryRestaurants.ts, the table behind the
    /// web's /restaurants/dietary/<diet> pages, which Dining links open
    /// (IOS-AUDIT-FEAT-044). It used to copy DIETARY_KEYWORDS in
    /// useRestaurants.ts, which has no kosher and no "ketogenic", so a shared
    /// kosher page opened unfiltered and keto found fewer rows than the page
    /// it came from. src/hooks/__tests__/iosDietaryParity.test.ts fails if
    /// this table and DIETS drift. There is no dietary column, so a diet is
    /// a text match on name, description and cuisine.
    static let dietaryKeywords: [String: [String]] = [
        "vegan": ["vegan"],
        "vegetarian": ["vegetarian", "veggie"],
        "gluten-free": ["gluten free", "gluten-free", "celiac"],
        "keto": ["keto", "low carb", "ketogenic"],
        "halal": ["halal"],
        "kosher": ["kosher"],
    ]

    /// One or-group for the selected diets, or nil. Unknown keys are dropped,
    /// as resolveDietarySelections does, so a stray value can never become a
    /// three-column ILIKE.
    static func dietaryOrGroup(_ diets: [String]) -> String? {
        let clauses = diets.sorted().flatMap { diet -> [String] in
            (dietaryKeywords[diet] ?? []).map { kw in
                let p = EventsService.ilikeContains(kw)
                return "description.ilike.\(p),cuisine.ilike.\(p),name.ilike.\(p)"
            }
        }
        return clauses.isEmpty ? nil : clauses.joined(separator: ",")
    }

    /// hubSearchQuery (src/components/events/eventsHubQuery.ts): every word
    /// must match and the last is a prefix. Quotes or a standalone OR go to
    /// websearch, which understands them.
    static func prefixTsQuery(_ input: String) -> (query: String, websearch: Bool)? {
        let raw = input.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !raw.isEmpty else { return nil }
        let words = raw.split(whereSeparator: { $0.isWhitespace })
        if raw.contains("\"") || words.contains("OR") { return (raw, true) }
        let meta: Set<Character> = ["&", "|", "!", "(", ")", ":", "*", "<", ">", "'", "\"", "\\"]
        let cleaned = String(raw.map { meta.contains($0) ? " " : $0 })
        let tokens = cleaned.split(whereSeparator: { $0.isWhitespace }).map(String.init)
        guard !tokens.isEmpty else { return (raw, true) }
        let last = tokens.count - 1
        let query = tokens.enumerated().map { $0.offset == last ? "\($0.element):*" : $0.element }.joined(separator: " & ")
        return (query, false)
    }

    /// PostgREST's "no such function" (PGRST202) and Postgres's (42883): the
    /// only RPC errors the table query may answer. Read structurally, like
    /// EventDetailViewModel.isNotFound, so a test can throw its own error
    /// with a `code`.
    static func isMissingFunctionError(_ error: Error) -> Bool {
        let code = serverError(error).code
        return code == "PGRST202" || code == "42883"
    }

    /// The code and message PostgREST sent, or nils for any other error.
    static func serverError(_ error: Error) -> (code: String?, message: String?) {
        if let postgrest = error as? PostgrestError {
            return (postgrest.code, postgrest.message)
        }
        let fields = Mirror(reflecting: error).children
        func field(_ name: String) -> String? { fields.first { $0.label == name }?.value as? String }
        return (field("code"), field("message"))
    }

    /// Not-yet-open and closed venues sink below the ones you can visit,
    /// order kept within each band (deprioritizeUnvisitable on the web, which
    /// 20260930000001 would do server-side but has not been applied).
    /// With `closedOnly`, an upcoming place keeps its spot, so it is not moved
    /// out of an A-Z or a rating list.
    static func deprioritizeUnvisitable(_ rows: [Restaurant], closedOnly: Bool = false) -> [Restaurant] {
        var visitable: [Restaurant] = []
        var upcoming: [Restaurant] = []
        var closed: [Restaurant] = []
        for row in rows {
            switch row.lifecycle {
            case .open, .newlyOpened: visitable.append(row)
            case .openingSoon:
                if closedOnly { visitable.append(row) } else { upcoming.append(row) }
            case .closedPermanently, .closedTemporarily: closed.append(row)
            }
        }
        return visitable + upcoming + closed
    }

    /// Sinks what you cannot visit within a page. Not for a lifecycle list,
    /// which asked for those rows, nor for a relevance search, where the best
    /// match stays first even when it has closed.
    static func arrangeForVisiting(_ rows: [Restaurant], query: RestaurantsQuery) -> [Restaurant] {
        guard (query.statuses ?? []).isEmpty, relevanceSearch(for: query) == nil else { return rows }
        return deprioritizeUnvisitable(rows, closedOnly: query.sortBy != .popularity)
    }

    // MARK: - Rotated Popularity Listing

    /// Per-day rotation seed: days since 1970 of the Des Moines calendar
    /// date, getRestaurantRotationSeed on the web. It used to be the UTC day,
    /// which turns over at 7pm Central, so page 2 at dinner time came from a
    /// different shuffle than page 1 (IOS-DD-RESTAURANTS-03).
    static func rotationSeed(now: Date) -> Int {
        let parts = DesMoinesTime.calendar.dateComponents([.year, .month, .day], from: now)
        var utc = Calendar(identifier: .gregorian)
        // swiftlint:disable:next force_unwrapping
        utc.timeZone = TimeZone(identifier: "UTC")!
        guard let midnight = utc.date(from: DateComponents(year: parts.year, month: parts.month, day: parts.day)) else {
            return Int(now.timeIntervalSince1970 / 86_400)
        }
        return Int((midnight.timeIntervalSince1970 / 86_400).rounded(.down))
    }

    private struct RotatedRestaurantsParams: Encodable {
        let rotation_seed: Int
        let search_query: String?
        let cuisine_filter: [String]?
        let price_filter: [String]?
        let location_filter: [String]?
        let min_rating: Double?
        let max_rating: Double?
        let featured_only: Bool
        let limit_count: Int
        let offset_count: Int
    }

    private struct RotatedRestaurantRow: Decodable {
        let restaurant_data: Restaurant
        let total_count: Int64
    }

    private func _fetchRestaurantsRotated(query: RestaurantsQuery) async throws -> RestaurantsResponse {
        let client = try db()
        let legacyLocations = Self.splitLocations(query.locations).legacy
        let params = RotatedRestaurantsParams(
            rotation_seed: query.rotationSeed ?? Self.rotationSeed(now: .now),
            search_query: (query.searchText?.isEmpty ?? true) ? nil : query.searchText,
            cuisine_filter: (query.cuisines?.isEmpty ?? true) ? nil : query.cuisines,
            price_filter: (query.priceRanges?.isEmpty ?? true) ? nil : query.priceRanges,
            // Areas never reach here (usesRotationRPC); only legacy values.
            location_filter: legacyLocations.isEmpty ? nil : legacyLocations,
            min_rating: query.minRating,
            max_rating: nil,
            featured_only: query.isFeatured == true,
            limit_count: query.limit,
            offset_count: query.offset
        )

        let rows: [RotatedRestaurantRow] = try await client
            .rpc("get_rotated_restaurants", params: params)
            .execute()
            .value

        let restaurants = Self.deprioritizeUnvisitable(rows.map(\.restaurant_data))
        let total = Int(rows.first?.total_count ?? Int64(restaurants.count))

        return RestaurantsResponse(
            restaurants: restaurants,
            totalCount: total,
            hasMore: query.offset + query.limit < total
        )
    }

    // MARK: - Single Restaurant

    /// By id, or by slug for a web link such as /restaurants/zombie-burger
    /// (IOS-DD-RESTAURANTS-09). A slug sent to the uuid column is a 22P02.
    func fetchRestaurant(id: String) async throws -> Restaurant {
        let client = try db()
        let column = UUID(uuidString: id) == nil ? "slug" : "id"
        let restaurant: Restaurant = try await client
            .from("restaurants")
            .select()
            .eq(column, value: id)
            .single()
            .execute()
            .value
        return restaurant
    }

    // MARK: - Nearby Restaurants

    /// Nearest restaurants, full rows where the backend has
    /// `restaurants_within_radius_v2` (IOS-DD-MAP-02).
    ///
    /// Only a thrown RPC falls back to the table. An empty answer is an
    /// answer: falling back on [] used to run the unbounded table query below
    /// for every quiet area of the map.
    func fetchNearbyRestaurants(latitude: Double, longitude: Double, radiusMiles: Double = 25, limit: Int = 100) async throws -> [Restaurant] {
        do {
            return try await fetchNearbyRestaurantsViaRPC(latitude: latitude, longitude: longitude, radiusMiles: radiusMiles, limit: limit)
        } catch is CancellationError {
            throw CancellationError()
        } catch {
            // Fallback: direct table query with client-side distance filtering
            return try await fetchNearbyRestaurantsViaTable(latitude: latitude, longitude: longitude, radiusMiles: radiusMiles, limit: limit)
        }
    }

    private struct NearbyParams: Encodable {
        let center_lat: Double
        let center_lng: Double
        let radius_miles: Double
        let limit_count: Int
    }

    /// v2 returns full rows (photo, hours, phone, sponsorship) and excludes
    /// merged and permanently closed restaurants; v1 is the narrow projection
    /// a backend without migration 20261013000001 still has.
    private func fetchNearbyRestaurantsViaRPC(latitude: Double, longitude: Double, radiusMiles: Double, limit: Int) async throws -> [Restaurant] {
        let client = try db()
        let params = NearbyParams(center_lat: latitude, center_lng: longitude, radius_miles: radiusMiles, limit_count: limit)
        do {
            let restaurants: [Restaurant] = try await client
                .rpc("restaurants_within_radius_v2", params: params)
                .execute()
                .value
            return restaurants
        } catch is CancellationError {
            throw CancellationError()
        } catch {
            let restaurants: [Restaurant] = try await client
                .rpc("restaurants_within_radius", params: params)
                .execute()
                .value
            return restaurants
        }
    }

    /// IOS-AUDIT-PERF-027, as for events and attractions: the bounding box and
    /// the merge filter go BEFORE the limit. This took the first `limit` rows
    /// of the whole table in no order and then filtered by distance, so which
    /// restaurants survived was arbitrary (IOS-DD-MAP-02).
    private func fetchNearbyRestaurantsViaTable(latitude: Double, longitude: Double, radiusMiles: Double, limit: Int) async throws -> [Restaurant] {
        let client = try db()
        let box = GeoBoundingBox(centerLat: latitude, centerLng: longitude, radiusMiles: radiusMiles)
        let restaurants: [Restaurant] = try await client
            .from("restaurants")
            .select()
            .neq("is_merged", value: true)
            .gte("latitude", value: box.minLat)
            .lte("latitude", value: box.maxLat)
            .gte("longitude", value: box.minLng)
            .lte("longitude", value: box.maxLng)
            .limit(limit)
            .execute()
            .value

        // The box is a square around a circle, so the corners still need the
        // exact distance check; nearest first, like the RPC.
        let center = CLLocation(latitude: latitude, longitude: longitude)
        let radiusMeters = radiusMiles * 1609.34
        return restaurants
            .compactMap { restaurant -> (Restaurant, Double)? in
                guard let coord = restaurant.coordinate else { return nil }
                let loc = CLLocation(latitude: coord.latitude, longitude: coord.longitude)
                let distance = center.distance(from: loc)
                return distance <= radiusMeters ? (restaurant, distance) : nil
            }
            .sorted { $0.1 < $1.1 }
            .map(\.0)
    }

    // MARK: - Fuzzy Search Fallback

    func fuzzySearchRestaurants(query: String, limit: Int = 20) async throws -> [Restaurant] {
        struct FuzzyParams: Encodable {
            let search_query: String
            let search_limit: Int
        }

        let client = try db()
        let restaurants: [Restaurant] = try await client
            .rpc("fuzzy_search_restaurants", params: FuzzyParams(search_query: query, search_limit: limit))
            .execute()
            .value
        return restaurants
    }

    // MARK: - Dish Search

    private struct DishParams: Encodable {
        let p_query: String
        let p_limit: Int
    }

    /// Places with a captured menu that lists the dish. Throws a
    /// missing-function error (see isMissingFunctionError) on a backend
    /// without `search_dishes`; the caller hides the section.
    func searchDishes(query: String, limit: Int) async throws -> [DishMatch] {
        try await withRetry { [self] in
            let rows: [DishMatch.Lossy] = try await db()
                .rpc("search_dishes", params: DishParams(p_query: query, p_limit: limit))
                .execute()
                .value
            return rows.compactMap(\.match)
        }
    }

    // MARK: - Openings and Closings

    private struct LedgerParams: Encodable {
        let p_days: Int
    }

    /// What was announced, opened and closed in the last year, in the
    /// server's order. Throws a missing-function error (see
    /// isMissingFunctionError) on a backend without `restaurant_ledger`.
    func fetchLedger() async throws -> [LedgerEntry] {
        try await withRetry { [self] in
            let rows: [LedgerEntry.Lossy] = try await db()
                .rpc("restaurant_ledger", params: LedgerParams(p_days: 365))
                .execute()
                .value
            return rows.compactMap(\.entry)
        }
    }

    // MARK: - Report Closed

    private struct ClosureReportParams: Encodable {
        let p_restaurant_id: String
        let p_note: String?
    }

    /// Tells the team a place has closed (20261121000030). Nothing on the
    /// listing changes until a person checks. Not retried: a report that
    /// landed and then timed out would be refused as a duplicate.
    func reportClosed(restaurantId: String, note: String?) async throws {
        _ = try await db()
            .rpc("report_restaurant_closed", params: ClosureReportParams(p_restaurant_id: restaurantId, p_note: note))
            .execute()
    }

    // MARK: - Cuisine List

    /// Distinct cuisines for the filter chips.
    ///
    /// Server-side since IOS-AUDIT-PERF-025. This used to select the cuisine
    /// column with no limit and de-duplicate into a Swift Set, so opening the
    /// filter sheet downloaded one row per restaurant to end up with about
    /// seventy strings. The cost was proportional to the table; the result
    /// never was.
    func fetchAvailableCuisines() async throws -> [String] {
        try await FilterValues.fetch(source: .restaurantCuisine, client: db())
    }

    // MARK: - Location / Area List

    /// Distinct locations for the filter chips.
    ///
    /// Server-side since IOS-AUDIT-PERF-025, and this one saves the least,
    /// because `location` holds a full street address rather than an area:
    /// 456 distinct values across 478 restaurants, measured on production.
    /// RestaurantInlineFilters renders `availableLocations.prefix(40)`, so the
    /// Location filter is the first forty street addresses in alphabetical
    /// order - a chip reading "100 Plymouth St W, Le Mars, IA 51031, USA".
    ///
    /// Making that list cheaper to fetch does not make it useful. The fix is a
    /// city filter, and it is a bigger change than this story: the chip value
    /// is matched with `.in("location", ...)` here and passed as
    /// `location_filter` to search_restaurants, so switching to cities means
    /// changing a predicate and the meaning of an RPC parameter that shipped
    /// binaries already send. Filed rather than smuggled in.
    ///
    /// The Dining tab no longer calls this: its Area pill lists LocationArea
    /// and the service turns those values into the web's area clauses, while
    /// any other value keeps the exact match (IOS-DD-RESTAURANTS-05). Kept for
    /// compatibility.
    func fetchAvailableLocations() async throws -> [String] {
        try await FilterValues.fetch(source: .restaurantLocation, client: db())
    }
}

/// What SearchViewModel needs from RestaurantsService (IOS-AUDIT-TEST-006).
/// One page of restaurants for a query. All DiscoverViewModel needs.
protocol RestaurantPageProviding: Sendable {
    func fetchRestaurants(query: RestaurantsService.RestaurantsQuery) async throws -> RestaurantsService.RestaurantsResponse
}

/// Search additionally needs the fuzzy fallback.
protocol RestaurantSearchProviding: RestaurantPageProviding {
    func fuzzySearchRestaurants(query: String, limit: Int) async throws -> [Restaurant]
}

extension RestaurantSearchProviding {
    func fuzzySearchRestaurants(query: String) async throws -> [Restaurant] {
        try await fuzzySearchRestaurants(query: query, limit: 20)
    }
}

extension RestaurantsService: RestaurantSearchProviding {}

/// What the Dining tab's RestaurantsViewModel needs (IOS-DD-RESTAURANTS-02).
/// Inherits the search role rather than widening it, so the Search fake
/// stays as it is.
protocol RestaurantFeedProviding: RestaurantSearchProviding {
    func fetchAvailableCuisines() async throws -> [String]
    func searchDishes(query: String, limit: Int) async throws -> [DishMatch]
}

extension RestaurantsService: RestaurantFeedProviding {}

/// What the "Has this place closed?" sheet needs.
protocol RestaurantClosureReporting: Sendable {
    func reportClosed(restaurantId: String, note: String?) async throws
}

extension RestaurantsService: RestaurantClosureReporting {}

/// What RestaurantDetailViewModel needs (IOS-DD-RESTAURANTS-09).
protocol RestaurantDetailProviding: Sendable {
    func fetchRestaurant(id: String) async throws -> Restaurant
}

extension RestaurantsService: RestaurantDetailProviding {}

/// Restaurants around a point, nearest first. What event detail's dinner
/// suggestions need.
protocol NearbyRestaurantProviding: Sendable {
    func fetchNearbyRestaurants(latitude: Double, longitude: Double, radiusMiles: Double, limit: Int) async throws -> [Restaurant]
}

extension RestaurantsService: NearbyRestaurantProviding {}

/// What the openings and closings list needs.
protocol RestaurantLedgerProviding: Sendable {
    func fetchLedger() async throws -> [LedgerEntry]
}

extension RestaurantsService: RestaurantLedgerProviding {}
