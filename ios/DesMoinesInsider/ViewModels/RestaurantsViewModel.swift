import Foundation

/// ViewModel for the restaurants listing.
@MainActor
@Observable
final class RestaurantsViewModel {
    private(set) var restaurants: [Restaurant] = [] {
        didSet { recomputeArrangedRestaurants() }
    }
    /// Sponsored-arranged view of `restaurants`, cached so the arrangement
    /// (SponsoredArranger.arrange) runs only when `restaurants` changes — not
    /// on every SwiftUI body pass (IOS-AUDIT-PERF-010).
    private(set) var arrangedRestaurants: [Restaurant] = []
    private(set) var isLoading = false
    private(set) var isLoadingMore = false
    private(set) var hasMore = false
    private(set) var totalCount = 0
    private(set) var errorMessage: String?
    private(set) var availableCuisines: [String] = []

    /// Whether the cuisine list can be offered. A failed fetch used to leave
    /// an empty list, which reads as "there are no cuisines".
    enum CuisineState: Equatable { case loading, loaded, failed }
    private(set) var cuisineState: CuisineState = .loading

    /// A filter change is waiting or fetching while the previous results are
    /// still on screen (as on EventsViewModel). Distinct from isLoading, which
    /// means there is nothing to show yet.
    private(set) var isRefiltering = false
    /// The rows are the on-disk copy shown because the phone is offline, and
    /// no live fetch has replaced them.
    private(set) var servedFromStaleCache = false
    /// When that copy was saved.
    private(set) var savedCopyDate: Date?

    /// The last reset failed while older rows were on screen, so what is shown
    /// may not match the chips (IOS-DD-RESTAURANTS-02).
    private(set) var lastFetchFailed = false
    /// The rows are the fuzzy "did you mean" fallback for a search with no
    /// exact hits (IOS-DD-RESTAURANTS-13).
    private(set) var isFuzzyFallback = false
    /// Open Now is loading further pages by itself to find open rows
    /// (IOS-DD-RESTAURANTS-04).
    private(set) var isAutoFilling = false

    // MARK: - Filters
    //
    // Every filter except search and sort clears `activePreset` when the user
    // changes it, so a preset chip never stays lit over filters it no longer
    // describes, and tapping it then re-applies instead of wiping everything
    // (IOS-DD-RESTAURANTS-07, same rule as EventsViewModel). Bulk updates set
    // the preset themselves.

    var searchText = "" {
        didSet {
            guard oldValue != searchText else { return }
            scheduleDishSearch(delay: Self.dishSearchPause)
            resetAndFetch()
        }
    }
    var selectedCuisines: Set<String> = [] {
        didSet { filterChanged(oldValue != selectedCuisines) }
    }
    var selectedPriceRanges: Set<String> = [] {
        didSet { filterChanged(oldValue != selectedPriceRanges) }
    }
    /// LocationArea raw values (IOS-DD-RESTAURANTS-05). An older value that is
    /// not an area still works as an exact `location` match.
    var selectedLocations: Set<String> = [] {
        didSet { filterChanged(oldValue != selectedLocations) }
    }
    /// Sent to the server as keyword or-groups (IOS-DD-RESTAURANTS-04).
    var selectedDietary: Set<String> = [] {
        didSet { filterChanged(oldValue != selectedDietary) }
    }
    var minRating: Double = 0 {
        didSet { filterChanged(oldValue != minRating) }
    }
    /// Only sponsored rows carry is_featured since 20260902000004; there is no
    /// UI for it any more, but Discover and old state still set it.
    var featuredOnly = false {
        didSet { filterChanged(oldValue != featuredOnly) }
    }
    /// Newly opened, opening soon and announced (IOS-DD-RESTAURANTS-07).
    var newOpeningsOnly = false {
        didSet { filterChanged(oldValue != newOpeningsOnly) }
    }
    var sortBy: RestaurantSortOption = .popularity {
        didSet {
            guard oldValue != sortBy else { return }
            if sortBy == .nearest {
                startNearest(insteadOf: oldValue)
            } else {
                stopNearest()
                resetAndFetch()
            }
        }
    }
    /// Time-dependent, so client-side; see `continueOpenNowFillIfNeeded`.
    var showOpenNowOnly = false {
        didSet {
            guard oldValue != showOpenNowOnly else { return }
            if !isBulkUpdating { activePreset = nil }
            autoFillPages = 0
            scheduleClientFilters()
        }
    }
    var activePreset: RestaurantPreset? = nil

    /// Set while a bulk update (`clearFilters` / `applyPreset`) mutates many
    /// filter properties at once, so each individual `didSet` skips its own
    /// debounced work. The bulk operation fires exactly one fetch at the end
    /// (IOS-AUDIT-PERF-004).
    private var isBulkUpdating = false

    private func filterChanged(_ changed: Bool) {
        guard changed else { return }
        if !isBulkUpdating { activePreset = nil }
        resetAndFetch()
    }

    static let newOpeningStatuses = ["newly_opened", "opening_soon", "announced"]

    // MARK: - Paging state

    /// Raw server rows fetched so far; the next page's offset. Open Now drops
    /// rows client-side, so it cannot be `restaurants.count`.
    private var rawFetchedCount = 0
    /// Ids of the first page, the only part the sponsored arrangement touches
    /// (IOS-DD-RESTAURANTS-02).
    private var firstPageIds: Set<String> = []
    /// One seed per list, picked on reset, so every page comes from the same
    /// rotation shuffle.
    private var rotationSeed: Int?
    /// Pages Open Now has loaded by itself since the last reset.
    private var autoFillPages = 0
    static let openNowFillTarget = 10
    static let maxAutoFillPages = 5

    private let pageSize = Config.defaultPageSize
    private var fetchTask: Task<Void, Never>?
    private var clientFilterTask: Task<Void, Never>?

    /// Bumped by every reset. A fetch that finds it changed when its await
    /// returns belongs to an older filter and throws its result away
    /// (IOS-DD-RESTAURANTS-02, the EventsViewModel pattern).
    private var generation = 0
    /// The in-flight load-more, owned here so a reset can cancel it. It ran in
    /// a per-row `.task` nothing could cancel, so a page fetched for the old
    /// filter appended under the new one.
    private var loadMoreTask: Task<Void, Never>?

    private let service: RestaurantFeedProviding
    private let cache = QueryCache.shared
    private let isOnline: @MainActor () -> Bool
    private let locate: @MainActor () async throws -> RestaurantsService.Origin

    /// `isOnline` and `locate` default to the phone's own; a test passes its
    /// own so it can go offline or refuse a location.
    init(
        service: RestaurantFeedProviding = RestaurantsService.shared,
        isOnline: @escaping @MainActor () -> Bool = { NetworkMonitor.shared.isConnected },
        locate: @escaping @MainActor () async throws -> RestaurantsService.Origin = {
            try await RestaurantsViewModel.deviceOrigin()
        }
    ) {
        self.service = service
        self.isOnline = isOnline
        self.locate = locate
    }

    // MARK: - Load

    func loadInitialData() async {
        guard restaurants.isEmpty || (servedFromStaleCache && isOnline()) else {
            // The list is fine; a cuisine list that failed gets another try
            // each time the screen appears.
            if cuisineState != .loaded { await loadCuisines() }
            return
        }

        // Serve cached data immediately for instant cold start
        if restaurants.isEmpty {
            await showSavedCopy(allowStale: !isOnline())
            // Cuisines too: the saved list still fills the filter offline.
            if !isOnline(), !restaurants.isEmpty {
                servedFromStaleCache = true
                await loadCuisines()
                return
            }
        }

        async let restaurantsTask: () = fetchRestaurants(reset: true)
        async let cuisinesTask: () = loadCuisines()
        _ = await (restaurantsTask, cuisinesTask)

        // The network monitor reports "connected" until its first reading, so
        // a launch with no signal gets here. Fall back to the saved copy.
        if errorMessage != nil, !isRefiltering, !servedFromStaleCache {
            if restaurants.isEmpty { await showSavedCopy(allowStale: true) }
            if !restaurants.isEmpty, savedCopyDate != nil {
                servedFromStaleCache = true
                lastFetchFailed = true
            }
        }
    }

    /// Puts the cached first page on screen, if there is one.
    private func showSavedCopy(allowStale: Bool) async {
        guard let cacheKey = restaurantsCacheKey(),
              let cached: QueryCache.Dated<[Restaurant]> = await cache.getDated(cacheKey, allowStale: allowStale),
              !cached.value.isEmpty else { return }
        allRestaurants = cached.value
        firstPageIds = Set(cached.value.map(\.id))
        restaurants = Self.applyClientSide(to: cached.value, openNow: showOpenNowOnly)
        savedCopyDate = cached.writtenAt
        isLoading = false
    }

    /// Returns whether the refresh succeeded, for the pull-to-refresh haptic.
    @discardableResult
    func refresh() async -> Bool {
        // A pending debounced fetch would land after this one and replace it.
        fetchTask?.cancel()
        // Pulling to refresh starts a new list, so it measures from where the
        // phone is now. Without a new fix the old point stands.
        if sortBy == .nearest, nearestOrigin != nil, let fresh = try? await locate(), sortBy == .nearest {
            nearestOrigin = fresh
        }
        async let restaurantsTask: () = fetchRestaurants(reset: true)
        async let cuisinesTask: () = loadCuisinesIfNeeded()
        _ = await (restaurantsTask, cuisinesTask)
        return errorMessage == nil
    }

    /// Whether coming back online should reload: nothing on screen, a saved
    /// copy, rows that do not match the filters, or no cuisine list.
    var needsReloadOnReconnect: Bool {
        listNeedsReload || cuisineState != .loaded
    }

    private var listNeedsReload: Bool {
        restaurants.isEmpty || servedFromStaleCache || lastFetchFailed
    }

    /// Reloads what failed. A good list keeps its place when only the
    /// cuisines are missing.
    func reloadAfterReconnect() async {
        if listNeedsReload {
            await refresh()
        } else {
            await loadCuisinesIfNeeded()
        }
    }

    /// "Saved copy from 6:40 PM", with the date when it is not from today.
    static func savedCopyText(savedAt: Date, now: Date) -> String {
        let sameDay = DesMoinesTime.calendar.isDate(savedAt, inSameDayAs: now)
        let text = (sameDay ? savedTime : savedDayAndTime).string(from: savedAt)
        return "Saved copy from \(text)\(DesMoinesTime.zoneSuffix(at: savedAt))"
    }

    private static let savedTime = centralFormatter("h:mm a")
    private static let savedDayAndTime = centralFormatter("MMM d, h:mm a")

    private static func centralFormatter(_ format: String) -> DateFormatter {
        let f = DateFormatter()
        f.locale = Locale(identifier: "en_US_POSIX")
        f.timeZone = DesMoinesTime.timeZone
        f.dateFormat = format
        return f
    }

    // MARK: - Fetch

    func fetchRestaurants(reset: Bool = false) async {
        if reset {
            generation += 1
            loadMoreTask?.cancel()
            loadMoreTask = nil
            // The cancelled load-more no longer owns this flag.
            isLoadingMore = false
            isAutoFilling = false
            autoFillPages = 0
            rotationSeed = RestaurantsService.rotationSeed(now: .now)
            if restaurants.isEmpty { isLoading = true }
        } else {
            isLoadingMore = true
        }
        errorMessage = nil

        let gen = generation
        let offset = reset ? 0 : rawFetchedCount
        // Only the current generation may clear the flags; a stale fetch
        // leaves them to the one that replaced it. Covers every exit,
        // cancellation included. Open Now's fill runs after the flags clear,
        // so the next page is not started while this one still owns them.
        defer {
            if gen == generation {
                if reset {
                    isLoading = false
                    isRefiltering = false
                } else {
                    isLoadingMore = false
                }
                continueOpenNowFillIfNeeded()
            }
        }

        let query = currentQuery(offset: offset)
        let searchForFallback = searchText

        do {
            let response = try await service.fetchRestaurants(query: query)
            guard gen == generation else { return }

            if reset {
                // Nothing matched a bare search: offer the fuzzy "did you
                // mean" rows rather than a dead end (IOS-DD-RESTAURANTS-13).
                // Nearest only looked at the closest places, so nothing there
                // does not mean nothing matches.
                if response.restaurants.isEmpty,
                   query.sortBy != .nearest,
                   searchForFallback.count >= 3,
                   activeFilterCount == 1,
                   let fuzzy = try? await service.fuzzySearchRestaurants(query: searchForFallback, limit: pageSize),
                   gen == generation,
                   !fuzzy.isEmpty {
                    isFuzzyFallback = true
                    lastFetchFailed = false
                    clearSavedCopy()
                    allRestaurants = fuzzy
                    firstPageIds = Set(fuzzy.map(\.id))
                    restaurants = fuzzy
                    totalCount = fuzzy.count
                    hasMore = false
                    rawFetchedCount = fuzzy.count
                    return
                }
                guard gen == generation else { return }
            }

            let newAll: [Restaurant]
            if reset {
                newAll = response.restaurants
            } else {
                // A row can shift pages between requests; never show it twice.
                let existing = Set(allRestaurants.map(\.id))
                newAll = allRestaurants + response.restaurants.filter { !existing.contains($0.id) }
            }
            // Open Now runs off the main thread so 100+ evaluations don't
            // block scrolling.
            let filtered = await Self.applyClientSideOffMain(list: newAll, openNow: showOpenNowOnly)
            guard gen == generation else { return }

            if reset {
                isFuzzyFallback = false
                lastFetchFailed = false
                clearSavedCopy()
                firstPageIds = Set(response.restaurants.map(\.id))
            }
            allRestaurants = newAll
            restaurants = filtered
            totalCount = response.totalCount
            hasMore = response.hasMore
            // From the offset this request used, not +=: two overlapping
            // requests used to both add.
            rawFetchedCount = offset + response.restaurants.count

            if reset {
                let toCache = response.restaurants
                // Keep Spotlight in sync so restaurants show up in system search
                // (IOS-AUDIT-FEAT-026).
                Task { await SpotlightService.shared.indexRestaurants(toCache) }
                if let key = restaurantsCacheKey() {
                    await cache.set(key, value: toCache)
                }
            }
        } catch {
            guard gen == generation else { return }
            // A cancelled request is not an error the user did anything about.
            if EventsViewModel.isCancellation(error) { return }
            // The distance function is not on this backend: put the old sort
            // back rather than show an error the user can do nothing about.
            if query.sortBy == .nearest, RestaurantsService.isMissingFunctionError(error) {
                abandonNearest()
                return
            }
            // Always recorded (IOS-DD-RESTAURANTS-02). It used to be set only
            // when the list was empty, so the stale banner could never show
            // and pull-to-refresh reported success on a failure.
            errorMessage = error.localizedDescription
            if reset && !restaurants.isEmpty { lastFetchFailed = true }
        }
    }

    private func clearSavedCopy() {
        servedFromStaleCache = false
        savedCopyDate = nil
    }

    /// The query for the current filters.
    private func currentQuery(offset: Int) -> RestaurantsService.RestaurantsQuery {
        var query = RestaurantsService.RestaurantsQuery()
        query.searchText = searchText.isEmpty ? nil : searchText
        query.cuisines = selectedCuisines.isEmpty ? nil : selectedCuisines.sorted()
        query.priceRanges = selectedPriceRanges.isEmpty ? nil : selectedPriceRanges.sorted()
        query.locations = selectedLocations.isEmpty ? nil : selectedLocations.sorted()
        query.dietary = selectedDietary.isEmpty ? nil : selectedDietary.sorted()
        query.minRating = minRating > 0 ? minRating : nil
        query.isFeatured = featuredOnly ? true : nil
        query.statuses = newOpeningsOnly ? Self.newOpeningStatuses : nil
        query.sortBy = effectiveSort
        query.origin = effectiveSort == .nearest ? nearestOrigin : nil
        query.limit = pageSize
        query.offset = offset
        query.rotationSeed = rotationSeed
        return query
    }

    // MARK: - Load More

    /// Starts the next page when `currentItem` is within five rows of the end
    /// of what is rendered. Synchronous: the task is owned here so a reset can
    /// cancel it. Indexes `arrangedRestaurants`, which is what the list renders.
    func loadMoreIfNeeded(currentItem: Restaurant?) {
        guard let currentItem,
              hasMore,
              !isLoadingMore,
              !isFuzzyFallback,
              // A saved copy has no next page; the reload replaces it.
              !servedFromStaleCache,
              let index = arrangedRestaurants.firstIndex(where: { $0.id == currentItem.id }),
              index >= arrangedRestaurants.count - 5 else { return }
        startLoadMore()
    }

    private func startLoadMore() {
        isLoadingMore = true
        loadMoreTask = Task { [weak self] in
            // Cancelled by a reset before it ran: fetching now would use the
            // new filters with the old list's offset.
            guard !Task.isCancelled else { return }
            await self?.fetchRestaurants(reset: false)
        }
    }

    /// Open Now filters loaded pages, and the next page loads only when a row
    /// near the end appears, so a list with few open rows stalled on "No
    /// Restaurants Found" while more pages existed. Pull up to
    /// `maxAutoFillPages` more pages until `openNowFillTarget` rows show.
    private func continueOpenNowFillIfNeeded() {
        guard showOpenNowOnly,
              !isFuzzyFallback,
              errorMessage == nil,
              hasMore,
              !isLoadingMore,
              restaurants.count < Self.openNowFillTarget,
              autoFillPages < Self.maxAutoFillPages else {
            isAutoFilling = false
            return
        }
        autoFillPages += 1
        isAutoFilling = true
        startLoadMore()
    }

    // MARK: - Cuisines

    static let cuisinesCacheKey = "restaurant-cuisines"
    private var isFetchingCuisines = false

    private func loadCuisinesIfNeeded() async {
        if cuisineState != .loaded { await loadCuisines() }
    }

    /// Loads the cuisine list. A saved list stands in until, or unless, the
    /// fetch answers; only with neither does the filter report a failure.
    func loadCuisines() async {
        guard !isFetchingCuisines else { return }
        isFetchingCuisines = true
        defer { isFetchingCuisines = false }

        if availableCuisines.isEmpty {
            cuisineState = .loading
            if let saved: [String] = await cache.get(Self.cuisinesCacheKey, allowStale: true), !saved.isEmpty {
                availableCuisines = saved
                cuisineState = .loaded
            }
        }
        do {
            let fresh = try await service.fetchAvailableCuisines()
            availableCuisines = fresh
            cuisineState = .loaded
            if !fresh.isEmpty { await cache.set(Self.cuisinesCacheKey, value: fresh) }
        } catch {
            if availableCuisines.isEmpty { cuisineState = .failed }
        }
    }

    // MARK: - Nearest

    /// Waiting for permission or a fix.
    private(set) var isFindingLocation = false
    /// Why Nearest could not be used, until the next change.
    private(set) var locationNotice: String?
    /// Opens the Area filter from the notice's button.
    var isAreaFilterPresented = false

    static let locationFailedText = "We couldn't get your location. Pick an area instead."

    /// The point this list is measured from: taken once when Nearest is
    /// picked, so every page and every filter change agrees.
    private var nearestOrigin: RestaurantsService.Origin?
    private var sortBeforeNearest: RestaurantSortOption = .popularity
    private var locationTask: Task<Void, Never>?

    /// The sort the rows are in. Until a location arrives that is still the
    /// previous one, so a filter changed while waiting works as usual.
    private var effectiveSort: RestaurantSortOption {
        sortBy == .nearest && nearestOrigin == nil ? sortBeforeNearest : sortBy
    }

    private static func deviceOrigin() async throws -> RestaurantsService.Origin {
        let service = LocationService.shared
        // The prompt stays up until it is answered; give people time to read.
        let status = await service.awaitAuthorizationDecision(timeout: .seconds(60))
        guard LocationService.isAuthorized(status) else { throw LocationService.LocationError.permissionDenied }
        let coordinate = try await service.getCurrentLocation().coordinate
        return .init(latitude: coordinate.latitude, longitude: coordinate.longitude)
    }

    private func startNearest(insteadOf previous: RestaurantSortOption) {
        sortBeforeNearest = previous
        nearestOrigin = nil
        locationNotice = nil
        isFindingLocation = true
        locationTask?.cancel()
        locationTask = Task { [weak self] in
            guard let locate = self?.locate else { return }
            let origin = try? await locate()
            guard !Task.isCancelled, let self, self.sortBy == .nearest else { return }
            self.isFindingLocation = false
            guard let origin else {
                self.abandonNearest()
                return
            }
            self.nearestOrigin = origin
            self.resetAndFetch()
        }
    }

    private func stopNearest() {
        locationTask?.cancel()
        locationTask = nil
        isFindingLocation = false
        nearestOrigin = nil
    }

    /// Back to the sort the user had, with the reason. Without a coordinate
    /// the rows never left that sort, so there is nothing to fetch again.
    private func abandonNearest() {
        let rowsAreInOldSort = nearestOrigin == nil
        let wasBulkUpdating = isBulkUpdating
        if rowsAreInOldSort { isBulkUpdating = true }
        sortBy = sortBeforeNearest
        isBulkUpdating = wasBulkUpdating
        locationNotice = Self.locationFailedText
    }

    // MARK: - Dishes on captured menus

    /// What the menu search found for the current text. Kept whole; the areas
    /// and the clock are applied in `dishes(at:)`.
    private var dishMatches: [DishMatch] = []
    private(set) var dishSearchFailed = false
    private var dishTask: Task<Void, Never>?
    /// Bumped whenever the search text changes, so an answer for the old text
    /// is thrown away. Not `generation`, which every filter bumps: a dish
    /// answer is still good when only the price filter moved.
    private var dishGeneration = 0
    static let dishSearchPause: Duration = .milliseconds(400)
    static let dishSearchMinimum = 3

    /// Up to five places whose captured menu lists what was searched.
    func dishes(at date: Date) -> [DishMatch] {
        guard !dishMatches.isEmpty else { return [] }
        return DishMatch.arranged(
            dishMatches,
            areas: RestaurantsService.splitLocations(selectedLocations.sorted()).areas,
            at: date
        )
    }

    func retryDishSearch() {
        scheduleDishSearch(delay: .zero)
    }

    /// Runs beside the list, never before it, and shows even when the list
    /// itself is empty.
    private func scheduleDishSearch(delay: Duration) {
        dishTask?.cancel()
        dishGeneration += 1
        dishMatches = []
        dishSearchFailed = false
        let text = searchText.trimmingCharacters(in: .whitespacesAndNewlines)
        guard text.count >= Self.dishSearchMinimum else { return }
        let gen = dishGeneration
        dishTask = Task { [weak self] in
            if delay > .zero { try? await Task.sleep(for: delay) }
            guard !Task.isCancelled, let service = self?.service else { return }
            do {
                let found = try await service.searchDishes(query: text, limit: DishMatch.fetchLimit)
                guard let self, gen == self.dishGeneration else { return }
                self.dishMatches = found
            } catch {
                guard let self, gen == self.dishGeneration, !EventsViewModel.isCancellation(error) else { return }
                // No such function on this backend: no section, no error.
                if RestaurantsService.isMissingFunctionError(error) { return }
                self.dishSearchFailed = true
            }
        }
    }

    // MARK: - Client-Side Filter (Open Now)

    /// All fetched restaurants before Open Now is applied.
    private var allRestaurants: [Restaurant] = []

    /// Re-run Open Now against the clock, e.g. when the app returns to the
    /// foreground: a list filtered at 9pm is wrong at 11pm.
    func reevaluateClientFilters() {
        scheduleClientFilters()
    }

    /// Debounce toggle bursts (user tapping Open Now on/off quickly) and run
    /// the actual filter off the main thread. Matches the 150ms target in
    /// IOS-AUDIT-2026-007 acceptance criteria.
    private func scheduleClientFilters() {
        guard !isBulkUpdating else { return }
        clientFilterTask?.cancel()
        let gen = generation
        clientFilterTask = Task { [weak self] in
            try? await Task.sleep(for: .milliseconds(150))
            guard !Task.isCancelled, let self, gen == self.generation else { return }
            let snapshot = self.allRestaurants
            var filtered = await Self.applyClientSideOffMain(list: snapshot, openNow: self.showOpenNowOnly)
            guard !Task.isCancelled, gen == self.generation else { return }
            // A page appended while the filter ran: filter what is there now,
            // not the snapshot, or the appended rows vanish.
            if self.allRestaurants.count != snapshot.count {
                filtered = Self.applyClientSide(to: self.allRestaurants, openNow: self.showOpenNowOnly)
            }
            self.restaurants = filtered
            self.continueOpenNowFillIfNeeded()
        }
    }

    /// Runs `applyClientSide` inside a detached task so the evaluation loop
    /// never blocks the UI.
    private static func applyClientSideOffMain(list: [Restaurant], openNow: Bool) async -> [Restaurant] {
        // Cheap no-op path: nothing to filter, stay on the caller's actor.
        if !openNow { return list }
        let now = Date()
        return await Task.detached(priority: .userInitiated) {
            applyClientSide(to: list, openNow: openNow, at: now)
        }.value
    }

    /// Shared pure-function filter. Dietary is server-side now
    /// (IOS-DD-RESTAURANTS-04); only Open Now, which depends on the clock,
    /// stays here.
    nonisolated static func applyClientSide(to list: [Restaurant], openNow: Bool, at date: Date = Date()) -> [Restaurant] {
        guard openNow else { return list }
        return list.filter { $0.isOpenNow(at: date) == true }
    }

    // MARK: - Sponsored Arrangement (IOS-AUDIT-PERF-010)

    /// Recomputes `arrangedRestaurants` whenever `restaurants` changes.
    /// Sponsored listings are pulled to the front of the FIRST page only;
    /// later pages keep server order, so a sponsored row arriving in page 3
    /// no longer jumps above the user's scroll position (IOS-DD-RESTAURANTS-02).
    /// Open Now keeps order, so the first page's rows are a prefix.
    private func recomputeArrangedRestaurants() {
        let headCount = restaurants.prefix { firstPageIds.contains($0.id) }.count
        let head = Array(restaurants.prefix(headCount))
        arrangedRestaurants = SponsoredArranger.arrange(head, isSponsored: { $0.isActivelySponsored })
            + restaurants.dropFirst(headCount)
    }

    // MARK: - Filter Summary

    /// Every filter this screen can narrow by. `activeFilterCount` counts
    /// these and DiscoverDeckTests walks them, so a filter added here without
    /// reaching the swipe deck fails to compile or fails the test.
    enum ActiveFilter: CaseIterable {
        case cuisine, price, area, dietary, rating, featured, newOpenings, search, openNow
    }

    func isActive(_ filter: ActiveFilter) -> Bool {
        switch filter {
        case .cuisine: return !selectedCuisines.isEmpty
        case .price: return !selectedPriceRanges.isEmpty
        case .area: return !selectedLocations.isEmpty
        case .dietary: return !selectedDietary.isEmpty
        case .rating: return minRating > 0
        case .featured: return featuredOnly
        case .newOpenings: return newOpeningsOnly
        case .search: return !searchText.isEmpty
        case .openNow: return showOpenNowOnly
        }
    }

    var activeFilterCount: Int {
        ActiveFilter.allCases.filter { isActive($0) }.count
    }

    /// The same filters for the swipe deck. The deck keeps its own order.
    var discoverFilter: DiscoverFilterContext {
        var f = DiscoverFilterContext()
        f.cuisines = selectedCuisines.sorted()
        f.locations = selectedLocations.sorted()
        f.priceRanges = selectedPriceRanges.sorted()
        f.dietary = selectedDietary.sorted()
        f.minRating = minRating
        f.openNow = showOpenNowOnly
        f.searchText = searchText.trimmingCharacters(in: .whitespacesAndNewlines)
        f.statuses = newOpeningsOnly ? Self.newOpeningStatuses : []
        f.isFeatured = featuredOnly
        return f
    }

    /// The chip-bar count. `restaurants.count` was the loaded rows, not the
    /// matches; Open Now can only count what it has checked, hence the "+".
    var resultCountText: String {
        if showOpenNowOnly {
            let n = restaurants.count
            return hasMore ? "\(n)+ open now" : "\(n) open now"
        }
        // A saved copy is one page of a list whose size it does not carry.
        if servedFromStaleCache { return "\(restaurants.count) saved" }
        if effectiveSort == .nearest {
            let limit = RestaurantsService.nearestLimit
            if totalCount >= limit { return "The \(limit) nearest" }
            // With no filter, fewer than the limit means that is all there
            // is within the function's radius.
            return activeFilterCount == 0
                ? "\(totalCount) within \(Int(RestaurantsService.nearestRadiusMiles)) miles"
                : "\(totalCount) of the \(limit) nearest"
        }
        return "\(totalCount) result\(totalCount == 1 ? "" : "s")"
    }

    func clearFilters() {
        // Coalesce the many property mutations into a single fetch
        // (IOS-AUDIT-PERF-004).
        isBulkUpdating = true
        selectedCuisines = []
        selectedPriceRanges = []
        selectedLocations = []
        selectedDietary = []
        minRating = 0
        featuredOnly = false
        newOpeningsOnly = false
        searchText = ""
        sortBy = .popularity
        showOpenNowOnly = false
        activePreset = nil
        isBulkUpdating = false
        resetAndFetch()
    }

    // MARK: - Smart Presets

    /// Applies a bundled set of filters in one tap. Tapping the same preset
    /// again clears it. Changing any individual filter clears `activePreset`.
    func applyPreset(_ preset: RestaurantPreset) {
        if activePreset == preset {
            clearFilters()
            return
        }
        // A cuisine preset uses only the cuisines that have rows.
        let cuisines = RestaurantPreset.available(cuisines: availableCuisines)
            .first { $0.preset == preset }?.cuisines ?? preset.cuisines
        // Reset first so presets don't compound. Coalesce into one fetch
        // (IOS-AUDIT-PERF-004).
        isBulkUpdating = true
        selectedCuisines = Set(cuisines)
        selectedPriceRanges = Set(preset.priceRanges)
        selectedLocations = []
        selectedDietary = Set(preset.dietary)
        minRating = preset.minRating
        featuredOnly = false
        newOpeningsOnly = preset.newOpeningsOnly
        showOpenNowOnly = preset.openNow
        sortBy = preset.sortBy
        activePreset = preset
        isBulkUpdating = false
        resetAndFetch()
    }

    /// A /restaurants/<landing> link (IOS-AUDIT-FEAT-043): exactly the filters
    /// the page names, replacing whatever the list had, so "open now" from a
    /// friend is not ANDed with a cuisine picked last week. Unlike tapping a
    /// preset it never toggles off: the same link twice shows the same list.
    func applyLink(_ link: RestaurantLinkFilter) {
        isBulkUpdating = true
        selectedCuisines = []
        selectedPriceRanges = []
        selectedLocations = []
        selectedDietary = link.diet.map { [$0] } ?? []
        minRating = 0
        featuredOnly = false
        newOpeningsOnly = link.newOpenings
        searchText = ""
        sortBy = .popularity
        showOpenNowOnly = link.openNow
        activePreset = link.preset
        isBulkUpdating = false
        resetAndFetch()
    }

    private func resetAndFetch() {
        // Bulk updates (clearFilters / applyPreset) mutate many properties in
        // one go; suppress their per-property fetches and fire one at the end.
        guard !isBulkUpdating else { return }
        fetchTask?.cancel()
        locationNotice = nil
        // From the tap, not from the request 300 ms later: until then the old
        // rows sit under the new chips. Cleared by whichever fetch is current
        // when it ends, however it ends.
        isRefiltering = true
        // Anything in flight was asked for the old filters: retire it now, not
        // 300ms from now, so it cannot land during the debounce.
        generation += 1
        loadMoreTask?.cancel()
        loadMoreTask = nil
        isLoadingMore = false
        isAutoFilling = false
        fetchTask = Task { [weak self] in
            try? await Task.sleep(for: .milliseconds(300))
            guard !Task.isCancelled else { return }
            await self?.fetchRestaurants(reset: true)
        }
    }

    // MARK: - Cache Key

    private func restaurantsCacheKey() -> String? {
        Self.cacheKey(
            searchText: searchText,
            cuisines: selectedCuisines,
            priceRanges: selectedPriceRanges,
            locations: selectedLocations,
            dietary: selectedDietary,
            minRating: minRating,
            featuredOnly: featuredOnly,
            newOpeningsOnly: newOpeningsOnly,
            sortBy: effectiveSort
        )
    }

    /// Every filter that changes the server result is in the key. A search
    /// is never cached (IOS-DD-RESTAURANTS-14): the key becomes a filename,
    /// which is outside file protection, and searches are rarely repeated.
    /// Nor is Nearest: its rows say where the phone was.
    /// The prefix moved to "restaurants2" because the row shape changed
    /// (hours_json), so rows cached before cannot fill Open Now.
    static func cacheKey(
        searchText: String,
        cuisines: Set<String>,
        priceRanges: Set<String>,
        locations: Set<String>,
        dietary: Set<String>,
        minRating: Double,
        featuredOnly: Bool,
        newOpeningsOnly: Bool,
        sortBy: RestaurantSortOption
    ) -> String? {
        guard searchText.isEmpty, sortBy != .nearest else { return nil }
        var parts = ["restaurants2"]
        if !cuisines.isEmpty { parts.append("c-\(cuisines.sorted().joined(separator: ","))") }
        if !priceRanges.isEmpty { parts.append("p-\(priceRanges.sorted().joined(separator: ","))") }
        if !locations.isEmpty { parts.append("l-\(locations.sorted().joined(separator: ","))") }
        if !dietary.isEmpty { parts.append("d-\(dietary.sorted().joined(separator: ","))") }
        if minRating > 0 { parts.append("r-\(minRating)") }
        if featuredOnly { parts.append("f-1") }
        if newOpeningsOnly { parts.append("n-1") }
        parts.append("s-\(sortBy.rawValue)")
        return parts.joined(separator: "-")
    }
}
