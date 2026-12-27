import Foundation
import CoreLocation

/// ViewModel for the home/events feed. Handles fetching, filtering, and pagination.
@MainActor
@Observable
final class EventsViewModel {
    // MARK: - State

    private(set) var events: [Event] = [] {
        didSet { recomputeArrangedEvents() }
    }
    /// Sponsored-arranged view of `events`, cached so the arrangement
    /// (SponsoredArranger.arrange) runs only when `events` changes — not on
    /// every SwiftUI body pass (IOS-AUDIT-PERF-010). A repeating event is one
    /// row here; `events` keeps them all, and paging counts those.
    private(set) var arrangedEvents: [Event] = []
    /// Row id -> the later days folded into its card.
    private(set) var laterDays: [String: [String]] = [:]
    private(set) var featuredEvents: [Event] = []
    private(set) var isLoading = false
    private(set) var isLoadingMore = false
    private(set) var hasMore = false
    private(set) var totalCount = 0
    private(set) var errorMessage: String?

    /// A filter change is fetching while the previous results are still on
    /// screen (IOS-DD-EVENTS-09). Distinct from isLoading, which means there is
    /// nothing to show yet.
    private(set) var isRefiltering = false
    /// The last reset failed while older rows were on screen, so what is shown
    /// may not match the chips. Cleared by the next successful reset.
    private(set) var lastFetchFailed = false
    /// At least one reset has finished, successfully or not. A rail uses it to
    /// tell "not loaded yet" from "loaded and empty" (IOS-DD-EVENTS-12).
    private(set) var hasLoadedOnce = false
    /// The rows are the fuzzy "did you mean" fallback for a search with no
    /// exact hits (IOS-DD-EVENTS-19).
    private(set) var isFuzzyFallback = false
    /// The rows came from the on-disk cache while offline and have not been
    /// replaced by a live fetch, so reconnecting should reload them.
    private(set) var servedFromStaleCache = false
    /// When those cached rows were saved, when the cache knows.
    private(set) var staleCacheSavedAt: Date?

    /// When the rows on screen were last fetched. Successful resets only: a
    /// failed one leaves the rows as old as they were.
    private(set) var lastLoadedAt: Date?
    /// The date window the rows on screen were asked for.
    private(set) var loadedWindow: LoadedWindow?

    /// A preset resolved at a moment. "Tonight" is a different window
    /// tomorrow, under the same name.
    struct LoadedWindow: Equatable {
        let preset: DateFilterPreset
        let start: Date
        let end: Date

        init(preset: DateFilterPreset, now: Date) {
            self.preset = preset
            let range = preset.range(now: now)
            start = range.start
            end = range.end
        }

        /// Tonight's start slides with the clock, so the days are compared and
        /// not the instants.
        func isSameWindow(as other: LoadedWindow) -> Bool {
            preset == other.preset && end == other.end
                && DesMoinesTime.dayKey(start) == DesMoinesTime.dayKey(other.start)
        }
    }

    // MARK: - Filters
    //
    // Every filter except the sort clears `activePreset` when the user changes
    // it, so a preset chip never stays lit over filters it no longer describes
    // - and tapping it then re-applies instead of wiping everything
    // (IOS-DD-EVENTS-10). Bulk updates set the preset themselves.

    var searchText = "" {
        didSet { filterChanged(oldValue != searchText) }
    }
    var selectedCategory: EventCategory? {
        didSet { filterChanged(oldValue != selectedCategory) }
    }
    var selectedDatePreset: DateFilterPreset? {
        didSet { filterChanged(oldValue != selectedDatePreset) }
    }
    var showFeaturedOnly = false {
        didSet { filterChanged(oldValue != showFeaturedOnly) }
    }
    var selectedCities: Set<String> = [] {
        didSet { filterChanged(oldValue != selectedCities) }
    }
    /// Sort order for the events list. IOS-DISCOVER-2026-003. Not a filter, so
    /// it leaves the active preset alone.
    var sortBy: EventSortOption = .soonest {
        didSet { if oldValue != sortBy { resetAndFetch() } }
    }

    /// Currently applied smart preset, if any. Cleared when the user changes
    /// any individual filter manually.
    var activePreset: EventPreset? = nil

    // Premium filters (Insider+ only)
    var showFreeOnly = false {
        didSet { filterChanged(oldValue != showFreeOnly) }
    }
    var maxDistance: Double? {
        didSet { filterChanged(oldValue != maxDistance) }
    }
    var minRating: Double? {
        didSet { filterChanged(oldValue != minRating) }
    }

    /// Set while a bulk update (`clearFilters` / `applyPreset`) mutates many
    /// filter properties at once, so each individual `didSet` skips its own
    /// debounced fetch. The bulk operation fires exactly one `resetAndFetch()`
    /// at the end (IOS-AUDIT-PERF-004).
    private var isBulkUpdating = false

    private func filterChanged(_ changed: Bool) {
        guard changed else { return }
        if !isBulkUpdating { activePreset = nil }
        resetAndFetch()
    }

    // MARK: - Pagination

    /// Count of RAW server rows fetched so far. Pagination offset is driven by
    /// this — not `events.count` — so the client-side premium maxDistance filter
    /// dropping rows can't desync the server offset (repeat/skip events).
    private var rawFetchedCount = 0
    /// Rows in the first page, the only part the sponsored arrangement touches
    /// (IOS-DD-EVENTS-13).
    private var firstPageCount = 0
    private let pageSize = Config.defaultPageSize
    private var fetchTask: Task<Void, Never>?

    /// Bumped by every reset. A fetch that finds it changed when its await
    /// returns belongs to an older filter and throws its result away
    /// (IOS-DD-EVENTS-03).
    private var generation = 0
    /// The in-flight load-more, owned here so a reset can cancel it. It used to
    /// run in a per-row `.task` nothing could cancel, so a page fetched for the
    /// old filter appended under the new one.
    private var loadMoreTask: Task<Void, Never>?

    private let service: EventFeedProviding
    private let loadsFeatured: Bool
    private let readsStartsFirst: Bool
    private let cache = QueryCache.shared
    private let clock: () -> Date

    /// Rows older than this are fetched again when the app comes back.
    static let maxAge: TimeInterval = 15 * 60
    /// The most rows one foreground refresh asks for.
    private static let maxRefreshRows = 300
    /// A next page whose rows all fold away reads on, this many times at most:
    /// with no new card there is nothing to scroll to that would ask again.
    /// MAX_AUTO_PAGES in src/pages/EventsPage.tsx.
    static let maxAutoPages = 3

    /// - Parameters:
    ///   - initialDatePreset: applied before the first load, without a fetch,
    ///     so a rail's VM starts on its own window instead of loading the
    ///     unfiltered feed first (IOS-DD-EVENTS-12).
    ///   - loadsFeatured: false for a rail's VM, which never shows the
    ///     featured rail and should not fetch it.
    ///   - readsStartsFirst: for the Tonight rail. Sorted by date, a page of
    ///     runs that began days ago can leave no room for tonight's concert,
    ///     so what starts in the window is read first and runs fill the rest.
    ///     The result is one page; such a view model does not load more.
    ///   - clock: the current time, so tests can move it.
    init(
        service: EventFeedProviding = EventsService.shared,
        initialDatePreset: DateFilterPreset? = nil,
        loadsFeatured: Bool = true,
        readsStartsFirst: Bool = false,
        clock: @escaping () -> Date = { Date() }
    ) {
        self.service = service
        self.loadsFeatured = loadsFeatured
        self.readsStartsFirst = readsStartsFirst
        self.clock = clock
        // Bulk-guarded so, whether or not an observer runs during init, it
        // neither schedules a fetch nor touches the preset.
        isBulkUpdating = true
        selectedDatePreset = initialDatePreset
        isBulkUpdating = false
    }

    // MARK: - Initial Load

    func loadInitialData() async {
        guard events.isEmpty else { return }

        // Serve cached data immediately for instant cold start
        let now = clock()
        let cacheKey = eventsCacheKey(at: now)
        let isOffline = !NetworkMonitor.shared.isConnected

        let cached: QueryCache.Cached<[Event]>? = await cache.getWithAge(cacheKey, allowStale: isOffline)
        if let cached {
            showCached(cached.value, savedAt: cached.savedAt, now: now)
        }

        if loadsFeatured, let cachedFeatured: [Event] = await cache.get("featured-events", allowStale: isOffline) {
            featuredEvents = cachedFeatured.filter { !$0.isOver(at: now) }
        }

        // Then fetch fresh data in the background (skip if offline and we have cache)
        if isOffline && !events.isEmpty {
            servedFromStaleCache = true
            hasLoadedOnce = true
            return
        }

        await fetchEvents(reset: true)
        if loadsFeatured { await fetchFeaturedEvents() }
    }

    /// Puts cached rows on screen, minus any that ended after they were saved.
    func showCached(_ cached: [Event], savedAt: Date?, now: Date) {
        let filtered = applyPremiumFilters(cached.filter { !$0.isOver(at: now) })
        firstPageCount = filtered.count
        events = filtered
        loadedWindow = selectedDatePreset.map { LoadedWindow(preset: $0, now: now) }
        staleCacheSavedAt = savedAt
        isLoading = false
    }

    // MARK: - Coming back to the app

    /// The rows on screen no longer answer the question their heading asks:
    /// "Tonight" was fetched on Thursday and it is Friday.
    func windowMoved(at now: Date) -> Bool {
        guard let loadedWindow, loadedWindow.preset == selectedDatePreset else { return false }
        return !loadedWindow.isSameWindow(as: LoadedWindow(preset: loadedWindow.preset, now: now))
    }

    /// Whether to fetch again: the window moved, the Des Moines day changed,
    /// or the rows are over 15 minutes old. False before the first load, which
    /// is already on its way.
    func needsRefresh(at now: Date) -> Bool {
        guard hasLoadedOnce else { return false }
        guard let lastLoadedAt else { return true }
        return windowMoved(at: now)
            || DesMoinesTime.dayKey(lastLoadedAt) != DesMoinesTime.dayKey(now)
            || now.timeIntervalSince(lastLoadedAt) > Self.maxAge
    }

    /// Called when the app becomes active. Current rows stay put, undimmed and
    /// as many as were loaded, so the scroll position holds; rows from a
    /// window that has passed go at once rather than sit under a heading that
    /// now means another day.
    func refreshIfNeeded() async {
        let now = clock()
        guard needsRefresh(at: now), !isLoading, !isRefiltering else { return }
        if windowMoved(at: now) {
            generation += 1
            events = []
            totalCount = 0
            hasMore = false
            rawFetchedCount = 0
        } else if !NetworkMonitor.shared.isConnected {
            // Nothing to gain, and it would put an error over good rows.
            return
        }
        await fetchEvents(reset: true, quietly: true)
        if loadsFeatured { await fetchFeaturedEvents() }
    }

    func refresh() async {
        // A pending debounced fetch would land after this one and replace it.
        fetchTask?.cancel()
        // Pull-to-refresh always bypasses cache
        await fetchEvents(reset: true)
        if loadsFeatured { await fetchFeaturedEvents() }
    }

    // MARK: - Fetch Events

    /// - Parameter quietly: a refresh nobody asked for. Rows on screen are not
    ///   dimmed, and as many are fetched as were loaded.
    func fetchEvents(reset: Bool = false, quietly: Bool = false) async {
        if reset {
            generation += 1
            loadMoreTask?.cancel()
            loadMoreTask = nil
            // The cancelled load-more no longer owns this flag (its generation
            // is stale), so clear it here.
            isLoadingMore = false
            // Only show the skeleton if there is nothing on screen.
            if events.isEmpty { isLoading = true } else { isRefiltering = !quietly }
        } else {
            isLoadingMore = true
        }
        errorMessage = nil

        let gen = generation
        let offset = reset ? 0 : rawFetchedCount
        // Only the current generation may clear the flags; a stale fetch
        // leaves them to the one that replaced it. Covers every exit,
        // cancellation included - the old `guard !Task.isCancelled` returned
        // with isLoading still true.
        defer {
            if gen == generation {
                if reset {
                    isLoading = false
                    isRefiltering = false
                    hasLoadedOnce = true
                } else {
                    isLoadingMore = false
                }
            }
        }

        let now = clock()
        let limit = quietly && reset ? min(max(pageSize, rawFetchedCount), Self.maxRefreshRows) : pageSize
        let query = currentQuery(offset: offset, limit: limit, now: now)
        let requestedWindow = selectedDatePreset.map { LoadedWindow(preset: $0, now: now) }
        let searchForFallback = searchText

        do {
            let response = try await fetchPage(query)
            guard gen == generation else { return }

            // Apply premium filters client-side
            let filtered = applyPremiumFilters(response.events)

            if reset {
                // Nothing matched a search: offer the fuzzy "did you mean" rows
                // rather than a dead end (IOS-DD-EVENTS-19). Only for a bare
                // search, so a filter the user set is never silently dropped.
                if response.events.isEmpty,
                   searchForFallback.count >= 3,
                   activeFilterCount == 1,
                   let fuzzy = try? await service.fuzzySearchEvents(query: searchForFallback, limit: pageSize),
                   gen == generation,
                   !fuzzy.isEmpty {
                    isFuzzyFallback = true
                    firstPageCount = fuzzy.count
                    events = fuzzy
                    totalCount = fuzzy.count
                    hasMore = false
                    rawFetchedCount = fuzzy.count
                    markLoaded(at: now, window: requestedWindow)
                    return
                }
                guard gen == generation else { return }

                isFuzzyFallback = false
                firstPageCount = min(filtered.count, pageSize)
                events = filtered
                markLoaded(at: now, window: requestedWindow)
            } else {
                // A row can shift pages between requests (a new event, an
                // edit); never show it twice. HomeView's ForEach is keyed on id.
                let existing = Set(events.map(\.id))
                events.append(contentsOf: filtered.filter { !existing.contains($0.id) })
            }

            totalCount = response.totalCount
            hasMore = response.hasMore
            // Advance by RAW rows fetched from the offset this request used, not
            // by +=: two overlapping requests used to both add, skipping a page.
            rawFetchedCount = offset + response.events.count

            if reset {
                // Cache the first page for offline/cold-start use. Last, so the
                // await cannot interleave with the state updates above.
                let toCache = Array(response.events.prefix(pageSize))
                // Keep Spotlight in sync with what the user is browsing so events
                // are discoverable in system search (IOS-AUDIT-FEAT-026).
                Task { await SpotlightService.shared.indexEvents(toCache) }
                await cache.set(eventsCacheKey(at: now), value: toCache)
            }
        } catch {
            guard gen == generation else { return }
            // A cancelled request is not an error the user did anything about.
            if Self.isCancellation(error) { return }
            // Always recorded now (IOS-DD-EVENTS-09). It used to be set only
            // when the list was empty, so the stale-data banner could never
            // show and a failed refilter left old rows under new chips silently.
            errorMessage = error.localizedDescription
            if reset && !events.isEmpty { lastFetchFailed = true }
        }
    }

    private func fetchPage(_ query: EventsService.EventsQuery) async throws -> EventsService.EventsResponse {
        guard readsStartsFirst, query.dateStart != nil else { return try await service.fetchEvents(query: query) }

        var starts = query
        starts.windowPart = .starting
        let starting = try await service.fetchEvents(query: starts)
        let room = query.limit - starting.events.count
        guard room > 0 else {
            return .init(events: starting.events, totalCount: starting.totalCount, hasMore: false)
        }

        var runs = query
        runs.windowPart = .running
        runs.limit = room
        do {
            let running = try await service.fetchEvents(query: runs)
            return .init(
                events: starting.events + running.events,
                totalCount: starting.totalCount + running.totalCount,
                hasMore: false
            )
        } catch {
            // Tonight's own shows are worth having without the runs. With
            // none, "nothing on" would be a guess, so the failure stands.
            if starting.events.isEmpty || Self.isCancellation(error) { throw error }
            return starting
        }
    }

    /// Records a successful reset.
    private func markLoaded(at now: Date, window: LoadedWindow?) {
        lastFetchFailed = false
        servedFromStaleCache = false
        staleCacheSavedAt = nil
        lastLoadedAt = now
        loadedWindow = window
    }

    /// The query for the current filters.
    private func currentQuery(offset: Int, limit: Int, now: Date) -> EventsService.EventsQuery {
        var query = EventsService.EventsQuery()
        query.searchText = searchText.isEmpty ? nil : searchText
        query.category = selectedCategory?.rawValue
        query.isFeatured = showFeaturedOnly ? true : nil
        query.cities = selectedCities.isEmpty ? nil : Array(selectedCities)
        query.freeOnly = showFreeOnly
        query.sortBy = sortBy
        query.limit = limit
        query.offset = offset

        if let preset = selectedDatePreset {
            let range = preset.range(now: now)
            query.dateStart = range.start
            query.dateEnd = range.end
        }
        return query
    }

    /// CancellationError, or URLSession's own cancellation.
    static func isCancellation(_ error: Error) -> Bool {
        if error is CancellationError { return true }
        if let urlError = error as? URLError, urlError.code == .cancelled { return true }
        return false
    }

    // MARK: - Load More

    /// Starts the next page when `currentItem` is within five rows of the end
    /// of what is rendered. Synchronous: the task is owned here so a reset can
    /// cancel it (IOS-DD-EVENTS-03). Indexes `arrangedEvents`, which is what
    /// HomeView renders, not `events`.
    func loadMoreIfNeeded(currentItem: Event?) {
        guard let currentItem,
              hasMore,
              !isLoadingMore,
              !isFuzzyFallback,
              let index = arrangedEvents.firstIndex(where: { $0.id == currentItem.id }),
              index >= arrangedEvents.count - 5 else { return }

        isLoadingMore = true
        loadMoreTask = Task { [weak self] in
            // Cancelled by a reset before it ran: fetching now would use the
            // new filters with the old list's offset.
            guard !Task.isCancelled else { return }
            await self?.loadMoreCards()
        }
    }

    /// Reads the next page, and on past one that added no card.
    private func loadMoreCards() async {
        let gen = generation
        let before = arrangedEvents.count
        for _ in 0...Self.maxAutoPages {
            await fetchEvents(reset: false)
            guard gen == generation, !Task.isCancelled, errorMessage == nil,
                  hasMore, arrangedEvents.count <= before else { return }
        }
    }

    // MARK: - Featured Events

    private func fetchFeaturedEvents() async {
        do {
            let featured = try await service.fetchFeaturedEvents(limit: 10)
            featuredEvents = featured
            await cache.set("featured-events", value: featured)
        } catch {
            // Keep existing cached featured events on failure
            if featuredEvents.isEmpty {
                featuredEvents = []
            }
        }
    }

    // MARK: - Rail order

    /// `events` with those that start inside the window first, and runs that
    /// began before it after them. Sorted by date a festival in its fifth day
    /// comes first, which is right for a list and wrong for a rail headed
    /// "Tonight". Order is otherwise kept.
    var startingInWindowFirst: [Event] {
        guard let start = loadedWindow?.start else { return events }
        return Self.startingFirst(events, from: start)
    }

    static func startingFirst(_ events: [Event], from start: Date) -> [Event] {
        let isEarlierRun: (Event) -> Bool = { ($0.parsedDate ?? start) < start }
        return events.filter { !isEarlierRun($0) } + events.filter(isEarlierRun)
    }

    // MARK: - Stale cache note

    /// "Offline. Showing events saved 3 hours ago.", or nil when the rows are
    /// live. Without a known time the sentence leaves it out.
    func staleCacheNote(at now: Date) -> String? {
        guard servedFromStaleCache, !events.isEmpty else { return nil }
        return Self.staleCacheNote(savedAt: staleCacheSavedAt, now: now)
    }

    static func staleCacheNote(savedAt: Date?, now: Date) -> String {
        guard let savedAt, savedAt <= now else { return "Offline. Showing saved events." }
        let minutes = Int(now.timeIntervalSince(savedAt) / 60)
        let age: String
        switch minutes {
        case ..<1: age = "less than a minute"
        case 1: age = "1 minute"
        case ..<60: age = "\(minutes) minutes"
        case ..<120: age = "1 hour"
        case ..<(48 * 60): age = "\(minutes / 60) hours"
        default: age = "\(minutes / (24 * 60)) days"
        }
        return "Offline. Showing events saved \(age) ago."
    }

    // MARK: - Cache Key

    /// Every filter that changes the rows is in the key (IOS-DD-EVENTS-08).
    /// Free, area and distance used to be missing, so "Free only" wrote under
    /// the unfiltered key and a cold start or offline launch served free
    /// events as the whole feed. The prefix moved to "events2" so entries
    /// written under the old key are never read.
    ///
    /// A date preset carries the Des Moines day it was resolved on, so
    /// Thursday's "Tonight" is never served on Friday.
    func eventsCacheKey(at now: Date = Date()) -> String {
        var parts = ["events2"]
        if let cat = selectedCategory { parts.append("cat-\(cat.rawValue)") }
        if let preset = selectedDatePreset { parts.append("date-\(preset.rawValue)-\(DesMoinesTime.dayKey(now))") }
        if showFeaturedOnly { parts.append("featured") }
        if !searchText.isEmpty { parts.append("q-\(searchText)") }
        if showFreeOnly { parts.append("free") }
        if !selectedCities.isEmpty { parts.append("city-" + selectedCities.sorted().joined(separator: "|")) }
        if let maxDistance { parts.append("dist-\(maxDistance)") }
        parts.append("s-\(sortBy.rawValue)")
        return parts.joined(separator: "-")
    }

    // MARK: - Filter Management

    var activeFilterCount: Int {
        var count = 0
        if selectedCategory != nil { count += 1 }
        if selectedDatePreset != nil { count += 1 }
        if showFeaturedOnly { count += 1 }
        if !searchText.isEmpty { count += 1 }
        if showFreeOnly { count += 1 }
        if !selectedCities.isEmpty { count += 1 }
        if maxDistance != nil { count += 1 }
        if minRating != nil { count += 1 }
        return count
    }

    func clearFilters() {
        // Coalesce the many property mutations into a single debounced fetch
        // (IOS-AUDIT-PERF-004).
        isBulkUpdating = true
        selectedCategory = nil
        selectedDatePreset = nil
        showFeaturedOnly = false
        searchText = ""
        showFreeOnly = false
        selectedCities = []
        maxDistance = nil
        minRating = nil
        activePreset = nil
        isBulkUpdating = false
        resetAndFetch()
    }

    // MARK: - Smart Presets

    /// Applies a bundled set of event filters in one tap. Tapping the same
    /// preset again clears all filters.
    func applyPreset(_ preset: EventPreset) {
        if activePreset == preset {
            clearFilters()
            return
        }
        // Coalesce the bundled mutations into a single debounced fetch
        // (IOS-AUDIT-PERF-004).
        isBulkUpdating = true
        selectedCategory = preset.category
        selectedDatePreset = preset.datePreset
        showFeaturedOnly = preset.featured
        showFreeOnly = preset.free
        selectedCities = []
        maxDistance = nil
        minRating = nil
        searchText = ""
        activePreset = preset
        isBulkUpdating = false
        resetAndFetch()
    }

    // MARK: - Sponsored Arrangement (IOS-AUDIT-PERF-010)

    /// Recomputes `arrangedEvents` off the render path whenever `events`
    /// changes. Sponsored listings are pulled to the front of the FIRST page
    /// only; later pages keep server order, so a sponsored row arriving in
    /// page 3 can no longer jump to the top above the user's scroll position
    /// (IOS-DD-EVENTS-13).
    private func recomputeArrangedEvents() {
        let folded = foldsRepeats ? EventRepeats.fold(events) : nil
        let rows = folded?.events ?? events
        laterDays = folded?.laterDays ?? [:]

        // Folding keeps the order, so the first page's cards still lead.
        let firstPage = Set(events.prefix(firstPageCount).map(\.id))
        let head = Array(rows.prefix { firstPage.contains($0.id) })
        arrangedEvents = SponsoredArranger.arrange(head, isSponsored: { $0.isActivelySponsored })
            + rows.dropFirst(head.count)
    }

    /// One card per repeating event, on the plain soonest-first feed only, as
    /// the web's `foldsRepeats`. A date, a search or a distance asks which
    /// nights match, so there every row stays.
    private var foldsRepeats: Bool {
        sortBy == .soonest && selectedDatePreset == nil && searchText.isEmpty && maxDistance == nil
    }

    // MARK: - Premium Filters (applied client-side)

    private func applyPremiumFilters(_ events: [Event]) -> [Event] {
        var result = events

        // `showFreeOnly` is now server-side; keep maxDistance + minRating client-side

        if let maxDistance, let userLocation = LocationService.shared.userLocation {
            result = result.filter { event in
                guard let coord = event.coordinate else { return true }
                let eventLocation = CLLocation(latitude: coord.latitude, longitude: coord.longitude)
                let distanceMiles = userLocation.distance(from: eventLocation) / 1609.34
                return distanceMiles <= maxDistance
            }
        }

        // minRating is available for future use when events have ratings
        return result
    }

    // MARK: - Debounced Search

    private func resetAndFetch() {
        // Bulk updates (clearFilters / applyPreset) mutate many properties in
        // one go; suppress their per-property fetches and fire one at the end.
        guard !isBulkUpdating else { return }
        fetchTask?.cancel()
        // Anything in flight was asked for the old filters: retire it now, not
        // 300ms from now, so it cannot land during the debounce. The fetch
        // below bumps the generation again and owns the flags from here.
        generation += 1
        loadMoreTask?.cancel()
        loadMoreTask = nil
        isLoadingMore = false
        fetchTask = Task { [weak self] in
            try? await Task.sleep(for: .milliseconds(300))
            guard !Task.isCancelled else { return }
            await self?.fetchEvents(reset: true)
        }
    }
}
