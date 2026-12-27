import XCTest
@testable import DesMoinesInsider

/// A test clock the view model reads.
@MainActor
private final class Clock {
    var now: Date
    init(_ iso: String) { now = Clock.at(iso) }
    static func at(_ iso: String) -> Date {
        // swiftlint:disable:next force_unwrapping
        ISO8601DateFormatter().date(from: iso)!
    }
}

/// Home left open across a day: when the rows are out of date, and what stays
/// on screen while they are replaced. Central is UTC-5 here (CDT).
@MainActor
final class EventsViewModelFreshnessTests: XCTestCase {

    /// Thursday 2026-10-01, 7 PM in Des Moines.
    private let thursdayEvening = "2026-10-02T00:00:00Z"

    private func loaded(
        _ clock: Clock,
        preset: DateFilterPreset? = nil,
        fake: FakeEventFeed? = nil
    ) async -> (vm: EventsViewModel, fake: FakeEventFeed) {
        let feed = fake ?? FakeEventFeed(immediate: .success(FakeEventFeed.page(0..<5, total: 5, hasMore: false)))
        let vm = EventsViewModel(service: feed, initialDatePreset: preset, loadsFeatured: false, clock: { clock.now })
        await vm.fetchEvents(reset: true)
        return (vm, feed)
    }

    // MARK: - needsRefresh

    func testNothingToDoBeforeTheFirstLoad() async {
        let clock = Clock(thursdayEvening)
        let fake = FakeEventFeed()
        let vm = EventsViewModel(service: fake, loadsFeatured: false, clock: { clock.now })
        XCTAssertFalse(vm.needsRefresh(at: clock.now))
        await vm.refreshIfNeeded()
        XCTAssertTrue(fake.queries.isEmpty)
    }

    func testFifteenMinutesIsTheLimit() async {
        let clock = Clock(thursdayEvening)
        let (vm, _) = await loaded(clock)
        XCTAssertEqual(vm.lastLoadedAt, clock.now)
        XCTAssertFalse(vm.needsRefresh(at: clock.now.addingTimeInterval(14 * 60)))
        XCTAssertTrue(vm.needsRefresh(at: clock.now.addingTimeInterval(16 * 60)))
    }

    func testMidnightInDesMoinesNotInUTC() async {
        // 11:55 PM Thursday to 12:01 AM Friday.
        let clock = Clock("2026-10-02T04:55:00Z")
        let (vm, _) = await loaded(clock)
        XCTAssertFalse(vm.needsRefresh(at: Clock.at("2026-10-02T04:59:00Z")))
        XCTAssertTrue(vm.needsRefresh(at: Clock.at("2026-10-02T05:01:00Z")))

        // 6:55 PM to 7:01 PM crosses midnight in UTC only.
        let evening = Clock("2026-10-01T23:55:00Z")
        let (other, _) = await loaded(evening)
        XCTAssertFalse(other.needsRefresh(at: Clock.at("2026-10-02T00:01:00Z")))
    }

    func testTonightMovesAtMidnightAndNotBefore() async {
        // Tonight's start slides with the clock; ten minutes later it is
        // still the same night.
        let clock = Clock("2026-10-02T04:50:00Z")
        let (vm, _) = await loaded(clock, preset: .tonight)
        XCTAssertFalse(vm.windowMoved(at: Clock.at("2026-10-02T04:59:00Z")))
        XCTAssertTrue(vm.windowMoved(at: Clock.at("2026-10-02T05:01:00Z")))
        XCTAssertTrue(vm.needsRefresh(at: Clock.at("2026-10-02T05:01:00Z")))
    }

    func testTheWeekendStaysTheWeekendFromFridayToSunday() async {
        // Friday noon to Saturday noon: fetch again, but the rows still belong.
        let clock = Clock("2026-10-02T17:00:00Z")
        let (vm, _) = await loaded(clock, preset: .thisWeekend)
        let saturday = Clock.at("2026-10-03T17:00:00Z")
        XCTAssertTrue(vm.needsRefresh(at: saturday))
        XCTAssertFalse(vm.windowMoved(at: saturday))
        XCTAssertTrue(vm.windowMoved(at: Clock.at("2026-10-05T17:00:00Z")))
    }

    // MARK: - refreshIfNeeded

    func testAMovedWindowDropsItsRowsAtOnce() async {
        let clock = Clock(thursdayEvening)
        let (vm, fake) = await loaded(clock, preset: .tonight)
        XCTAssertEqual(vm.events.count, 5)

        fake.immediate = nil
        clock.now = Clock.at("2026-10-03T00:00:00Z")
        let refresh = Task { await vm.refreshIfNeeded() }
        let asked = await waitUntil { fake.queries.count == 2 }
        XCTAssertTrue(asked)
        XCTAssertTrue(vm.events.isEmpty, "Thursday's shows must not sit under Friday's heading")
        XCTAssertTrue(vm.isLoading)
        XCTAssertEqual(fake.queries[1].dateEnd, DateFilterPreset.tonight.range(now: clock.now).end)

        fake.resume(1, with: .success(FakeEventFeed.page(["fri"], total: 1, hasMore: false)))
        await refresh.value
        XCTAssertEqual(vm.events.map(\.id), ["fri"])
        XCTAssertEqual(vm.lastLoadedAt, clock.now)
    }

    func testRowsStayAndAreNotDimmedWhileAnOldListReloads() async {
        let clock = Clock(thursdayEvening)
        let fake = FakeEventFeed(immediate: .success(FakeEventFeed.page(0..<30, total: 90)))
        let (vm, _) = await loaded(clock, fake: fake)
        // Scrolled into page two.
        fake.immediate = .success(FakeEventFeed.page(30..<60, total: 90))
        vm.loadMoreIfNeeded(currentItem: vm.arrangedEvents.last)
        let paged = await waitUntil { vm.events.count == 60 }
        XCTAssertTrue(paged)

        fake.immediate = nil
        clock.now = clock.now.addingTimeInterval(20 * 60)
        let refresh = Task { await vm.refreshIfNeeded() }
        let asked = await waitUntil { fake.queries.count == 3 }
        XCTAssertTrue(asked)
        XCTAssertEqual(vm.events.count, 60)
        XCTAssertFalse(vm.isRefiltering)
        XCTAssertFalse(vm.isLoading)
        XCTAssertEqual(fake.queries[2].offset, 0)
        XCTAssertEqual(fake.queries[2].limit, 60, "as many rows as were loaded, so the scroll position holds")

        fake.resume(2, with: .success(FakeEventFeed.page(0..<60, total: 90)))
        await refresh.value
        XCTAssertEqual(vm.events.count, 60)
    }

    func testATypedSearchSurvives() async {
        let clock = Clock(thursdayEvening)
        let (vm, fake) = await loaded(clock)
        vm.searchText = "jazz"
        await vm.fetchEvents(reset: true)
        clock.now = clock.now.addingTimeInterval(20 * 60)
        await vm.refreshIfNeeded()
        XCTAssertEqual(vm.searchText, "jazz")
        XCTAssertEqual(fake.queries.last?.searchText, "jazz")
    }

    func testAFailedRefreshKeepsTheRowsAndTheirAge() async {
        let clock = Clock(thursdayEvening)
        let (vm, fake) = await loaded(clock)
        let loadedAt = vm.lastLoadedAt
        fake.immediate = .failure(URLError(.timedOut))
        clock.now = clock.now.addingTimeInterval(20 * 60)
        await vm.refreshIfNeeded()
        XCTAssertEqual(vm.events.count, 5)
        XCTAssertEqual(vm.lastLoadedAt, loadedAt)
        XCTAssertTrue(vm.needsRefresh(at: clock.now), "and it is tried again next time")
    }

    // MARK: - Cache

    func testADatedKeyBelongsToOneDay() {
        let vm = EventsViewModel(service: FakeEventFeed(), initialDatePreset: .tonight, loadsFeatured: false)
        let thursday = vm.eventsCacheKey(at: Clock.at("2026-10-02T00:00:00Z"))
        XCTAssertEqual(thursday, vm.eventsCacheKey(at: Clock.at("2026-10-02T04:00:00Z")))
        XCTAssertNotEqual(thursday, vm.eventsCacheKey(at: Clock.at("2026-10-02T06:00:00Z")))
    }

    func testCachedRowsThatHaveEndedAreNotShown() {
        let now = Clock.at("2026-10-02T17:00:00Z")
        let vm = EventsViewModel(service: FakeEventFeed(), loadsFeatured: false)
        vm.showCached(
            [
                FakeEventFeed.event("lastNight", date: "2026-10-02T00:00:00Z"),
                FakeEventFeed.event("tonight", date: "2026-10-03T00:00:00Z"),
            ],
            savedAt: nil,
            now: now
        )
        XCTAssertEqual(vm.events.map(\.id), ["tonight"])
    }

    func testTheOfflineNoteNamesTheAgeOnlyWhenKnown() {
        let now = Clock.at("2026-10-02T17:00:00Z")
        func note(_ minutesAgo: Double) -> String {
            EventsViewModel.staleCacheNote(savedAt: now.addingTimeInterval(-minutesAgo * 60), now: now)
        }
        XCTAssertEqual(note(185), "Offline. Showing events saved 3 hours ago.")
        XCTAssertEqual(note(61), "Offline. Showing events saved 1 hour ago.")
        XCTAssertEqual(note(1), "Offline. Showing events saved 1 minute ago.")
        XCTAssertEqual(note(60 * 50), "Offline. Showing events saved 2 days ago.")
        XCTAssertEqual(EventsViewModel.staleCacheNote(savedAt: nil, now: now), "Offline. Showing saved events.")
    }

    func testTheCacheRemembersWhenARowWasSaved() async {
        let cache = QueryCache.shared
        let before = Date()
        await cache.set("freshness-test", value: ["a"])
        let entry: QueryCache.Cached<[String]>? = await cache.getWithAge("freshness-test")
        XCTAssertEqual(entry?.value, ["a"])
        XCTAssertNotNil(entry?.savedAt)
        if let savedAt = entry?.savedAt {
            XCTAssertLessThan(abs(savedAt.timeIntervalSince(before)), 5)
        }
        await cache.remove("freshness-test")
    }

    // MARK: - Tonight rail order

    func testTonightsOwnShowsLeadAndRunsFollow() {
        let start = Clock.at("2026-10-01T21:00:00Z")
        let rows = [
            FakeEventFeed.event("fair", date: "2026-09-28T15:00:00Z"),
            FakeEventFeed.event("exhibit", date: "2026-10-01T15:00:00Z"),
            FakeEventFeed.event("seven", date: "2026-10-02T00:00:00Z"),
            FakeEventFeed.event("nine", date: "2026-10-02T02:00:00Z"),
        ]
        XCTAssertEqual(
            EventsViewModel.startingFirst(rows, from: start).map(\.id),
            ["seven", "nine", "fair", "exhibit"]
        )
    }
}
