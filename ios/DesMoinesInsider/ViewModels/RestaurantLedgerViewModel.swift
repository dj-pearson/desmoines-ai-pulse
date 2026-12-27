import Foundation

/// Openings and closings: the list, its filters, and what is new in the areas
/// someone follows. Dining owns one, so its row and the list agree.
@MainActor
@Observable
final class RestaurantLedgerViewModel {
    private(set) var entries: [LedgerEntry] = []
    private(set) var isLoading = false
    private(set) var errorMessage: String?
    /// This backend has no ledger yet, so Dining leaves the row out.
    private(set) var isUnavailable = false
    /// When the rows were saved, while they are the on-disk copy.
    private(set) var savedCopyDate: Date?
    /// Entries that were new when this visit began. They keep their label
    /// after being marked as seen.
    private(set) var newThisVisit: Set<String> = []

    var kind: LedgerEntry.Kind?
    /// LocationArea raw values.
    var selectedAreas: Set<String> = []

    @ObservationIgnored private var loadedAt: Date?
    @ObservationIgnored private var inFlight: Task<Bool, Never>?
    private let service: RestaurantLedgerProviding
    private let cache = QueryCache.shared
    private let follows: LedgerFollowStore

    static let cacheKey = "restaurant-ledger"
    static let freshFor: TimeInterval = 30 * 60

    init(service: RestaurantLedgerProviding = RestaurantsService.shared, follows: LedgerFollowStore? = nil) {
        self.service = service
        self.follows = follows ?? .shared
    }

    // MARK: - Load

    /// Whether a live answer has arrived, so "nothing" means nothing.
    private(set) var hasLoaded = false

    var needsReload: Bool { !hasLoaded || errorMessage != nil }

    func loadIfNeeded(now: Date = .now) async {
        if let loadedAt, errorMessage == nil, now.timeIntervalSince(loadedAt) < Self.freshFor { return }
        await load(now: now)
    }

    /// Returns whether it worked, for the pull-to-refresh haptic. A second
    /// caller waits for the fetch already running, so opening the list while
    /// Dining is still checking does not end with nothing.
    @discardableResult
    func load(now: Date = .now) async -> Bool {
        if let inFlight { return await inFlight.value }
        let task = Task { await fetch(now: now) }
        inFlight = task
        defer { inFlight = nil }
        return await task.value
    }

    private func fetch(now: Date) async -> Bool {
        isLoading = true
        defer { isLoading = false }

        if entries.isEmpty, !hasLoaded,
           let saved: QueryCache.Dated<[LedgerEntry]> = await cache.getDated(Self.cacheKey, allowStale: true) {
            entries = saved.value
            savedCopyDate = saved.writtenAt
        }
        do {
            let fresh = try await service.fetchLedger()
            entries = fresh
            savedCopyDate = nil
            errorMessage = nil
            isUnavailable = false
            hasLoaded = true
            loadedAt = now
            await cache.set(Self.cacheKey, value: fresh)
            return true
        } catch {
            if EventsViewModel.isCancellation(error) { return false }
            if RestaurantsService.isMissingFunctionError(error) {
                isUnavailable = true
                errorMessage = "Openings and closings aren't available yet."
            } else {
                errorMessage = "Couldn't load openings and closings. Check your connection and try again."
            }
            return false
        }
    }

    // MARK: - What is shown

    private static func areas(_ values: Set<String>) -> [LocationArea] {
        LocationArea.allCases.filter { values.contains($0.rawValue) }
    }

    var sections: [LedgerEntry.Section] {
        LedgerEntry.sections(entries, kind: kind, areas: Self.areas(selectedAreas))
    }

    /// "No closings recorded in Ankeny in the past 12 months."
    var emptyText: String {
        let what: String
        switch kind {
        case .opened: what = "No openings recorded"
        case .closed: what = "No closings recorded"
        case .announced: return "No announced openings\(inSelection) right now."
        case nil: what = "No openings or closings recorded"
        }
        return "\(what)\(inSelection) in the past 12 months."
    }

    private var inSelection: String {
        selectedAreas.isEmpty ? "" : " in \(Self.areaText(selectedAreas))"
    }

    var isFiltered: Bool { kind != nil || !selectedAreas.isEmpty }

    func clearFilters() {
        kind = nil
        selectedAreas = []
    }

    // MARK: - Follow

    var isFollowing: Bool { follows.areas != nil }
    var isFollowingSelection: Bool { follows.areas == selectedAreas }

    /// Called once each time the list is opened: starts on the followed areas.
    func startVisit() {
        newThisVisit = []
        kind = nil
        selectedAreas = follows.areas ?? []
    }

    /// The list is on screen, so what is in it is no longer new. A saved copy
    /// does not count: the live list may hold more.
    func markSeen() {
        guard isFollowing, savedCopyDate == nil, hasLoaded else { return }
        newThisVisit.formUnion(unseen.map(\.id))
        follows.markSeen(entries.map(\.id))
    }

    func toggleFollow() {
        if isFollowingSelection {
            follows.unfollow()
            newThisVisit = []
        } else {
            follows.follow(selectedAreas, alreadySeen: entries.map(\.id))
        }
    }

    private var unseen: [LedgerEntry] {
        guard let followed = follows.areas else { return [] }
        let areas = Self.areas(followed)
        return entries.filter { !follows.seen.contains($0.id) && $0.isIn(areas) }
    }

    var newCount: Int { unseen.count }

    /// "Follow Ankeny" or "Following Ankeny".
    var followButtonText: String {
        "\(isFollowingSelection ? "Following" : "Follow") \(Self.areaText(selectedAreas))"
    }

    /// What following does, and what a tap would replace.
    var followNote: String {
        guard let followed = follows.areas else {
            return "Dining will say when something is new here. Kept on this phone."
        }
        if isFollowingSelection { return "Dining says when something is new here. Kept on this phone." }
        return "You follow \(Self.areaText(followed)). Following \(Self.areaText(selectedAreas)) replaces it."
    }

    /// The line under the row in Dining.
    var diningRowText: String {
        guard let followed = follows.areas else { return "What opened, what closed and what's on the way" }
        let place = Self.areaText(followed)
        let count = newCount
        if count > 0 { return "\(count) new in \(place) since you last looked" }
        return hasLoaded ? "Nothing new in \(place) since you last looked" : "Following \(place)"
    }

    static func areaText(_ values: Set<String>) -> String {
        let names = areas(values).map(\.displayName)
        switch names.count {
        case 0: return "all areas"
        case 1: return names[0]
        case 2: return "\(names[0]) and \(names[1])"
        default: return "\(names.count) areas"
        }
    }
}
