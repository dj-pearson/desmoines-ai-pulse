import XCTest
@testable import DesMoinesInsider

/// The web's foldRepeats and moreDatesLabel cases
/// (src/components/events/__tests__/eventsHubQuery.test.ts). The Tonight strip
/// case has no counterpart: the app's list keeps the rows its rail shows.
final class EventRepeatsTests: XCTestCase {

    /// A 7 PM CDT start on that October day.
    private func at(_ day: Int) -> String { String(format: "2026-10-%02dT00:00:00Z", day + 1) }

    private func trivia(
        _ id: String,
        _ day: Int,
        title: String = "Trivia Night",
        venue: String? = "The Hall",
        location: String? = nil
    ) -> Event {
        Event(id: id, title: title, date: at(day), location: location, venue: venue)
    }

    private func ids(_ rows: [Event]) -> [String] { EventRepeats.fold(rows).events.map(\.id) }

    func testKeepsTheFirstOfAWeeklyNightAndListsTheLaterDays() {
        let folded = EventRepeats.fold([
            trivia("a", 7), trivia("x", 8, title: "Opera", venue: "Hall"), trivia("b", 14), trivia("c", 21),
        ])
        XCTAssertEqual(folded.events.map(\.id), ["a", "x"])
        XCTAssertEqual(folded.laterDays, ["a": ["2026-10-14", "2026-10-21"]])
        XCTAssertEqual(folded.foldedCount, 2)
    }

    func testMatchesOnTheSluggedTitleAndPlaceUsingLocationWithoutAVenue() {
        XCTAssertEqual(ids([
            trivia("a", 7, venue: nil, location: "12 Main St."),
            trivia("b", 14, title: "TRIVIA night!", venue: " ", location: "12 main st"),
            trivia("c", 21),
        ]), ["a", "c"])
    }

    func testNeverFoldsARowWithNoVenueAndNoLocation() {
        XCTAssertEqual(ids([trivia("a", 7, venue: nil), trivia("b", 14, venue: nil)]), ["a", "b"])
    }

    func testKeepsTwoShowtimesOnOneDesMoinesDayAndCountsAFoldedDayOnce() {
        // 10 PM Central on the 7th, the 8th in UTC.
        let late = Event(id: "late", title: "Trivia Night", date: "2026-10-08T03:00:00Z", venue: "The Hall")
        let folded = EventRepeats.fold([trivia("a", 7), late, trivia("b", 14), trivia("b2", 14)])
        XCTAssertEqual(folded.events.map(\.id), ["a", "late"])
        XCTAssertEqual(folded.laterDays["a"], ["2026-10-14"])
    }

    func testACalledOffNightStaysOnItsOwnAndHidesNoneThatAreOn() {
        var off = trivia("off", 7)
        off.eventStatus = .cancelled
        let folded = EventRepeats.fold([
            off, trivia("a", 14), trivia("noted", 21, title: "Trivia Night (POSTPONED)"), trivia("b", 28),
        ])
        XCTAssertEqual(folded.events.map(\.id), ["off", "a", "noted"])
        XCTAssertEqual(folded.laterDays, ["a": ["2026-10-28"]])
    }

    func testLeavesAPaidListingAlone() {
        var paid = trivia("paid", 14)
        paid.isSponsored = true
        paid.sponsoredUntil = "2099-01-01T00:00:00Z"
        let folded = EventRepeats.fold([trivia("a", 7), paid, trivia("b", 21)])
        XCTAssertEqual(folded.events.map(\.id), ["a", "paid"])
        XCTAssertEqual(folded.laterDays["a"], ["2026-10-21"])
    }

    func testNamesThreeDatesAtMost() {
        XCTAssertEqual(EventRepeats.moreDatesLabel(["2026-01-14"]), "+1 more date: Jan 14")
        XCTAssertEqual(
            EventRepeats.moreDatesLabel(["2026-01-14", "2026-01-21", "2026-01-28"]),
            "+3 more dates: Jan 14, Jan 21, Jan 28"
        )
        XCTAssertEqual(
            EventRepeats.moreDatesLabel(["2026-01-14", "2026-01-21", "2026-01-28", "2026-02-04"]),
            "+4 more dates: Jan 14, Jan 21, Jan 28 and more"
        )
    }

    // MARK: - Other dates on detail

    func testOtherDatesAreTheRowsTheCardFolded() throws {
        let now = try XCTUnwrap(DateParser.parse("2026-10-10T17:00:00Z"))
        let rows = [
            trivia("over", 7), trivia("self", 14), trivia("next", 21),
            trivia("elsewhere", 21, venue: "Another Bar"),
            trivia("longer", 22, title: "Trivia Night Finals"),
        ]
        XCTAssertEqual(EventRepeats.otherDates(of: rows[1], in: rows, now: now).map(\.id), ["next"])
    }

    func testNoPlaceMeansNoOtherDates() throws {
        let now = try XCTUnwrap(DateParser.parse("2026-10-01T17:00:00Z"))
        let rows = [trivia("a", 7, venue: nil), trivia("b", 14, venue: nil)]
        XCTAssertTrue(EventRepeats.otherDates(of: rows[0], in: rows, now: now).isEmpty)
    }
}

/// The Home feed with repeats folded.
@MainActor
final class EventsViewModelRepeatsTests: XCTestCase {

    /// `count` weekly nights from `week`, ids "t<n>".
    private func nights(_ weeks: Range<Int>) -> [Event] {
        weeks.map { week in
            let start = Date(timeIntervalSince1970: 1_790_812_800 + Double(week) * 7 * 86_400)
            return Event(id: "t\(week)", title: "Trivia Night", date: DateParser.toISO(start), venue: "The Hall")
        }
    }

    private func page(_ events: [Event], total: Int, hasMore: Bool) -> EventsService.EventsResponse {
        .init(events: events, totalCount: total, hasMore: hasMore)
    }

    func testTheDefaultFeedShowsOneCardAndPagesOnRawRows() async {
        let fake = FakeEventFeed()
        fake.respond = { [self] query in
            query.offset == 0
                ? page(nights(0..<3) + [FakeEventFeed.event("x")], total: 5, hasMore: true)
                : page([FakeEventFeed.event("y")], total: 5, hasMore: false)
        }
        let vm = EventsViewModel(service: fake, loadsFeatured: false)
        await vm.fetchEvents(reset: true)

        XCTAssertEqual(vm.events.count, 4)
        XCTAssertEqual(vm.arrangedEvents.map(\.id), ["t0", "x"])
        XCTAssertEqual(vm.laterDays["t0"]?.count, 2)

        vm.loadMoreIfNeeded(currentItem: vm.arrangedEvents.last)
        let paged = await waitUntil { vm.arrangedEvents.count == 3 }
        XCTAssertTrue(paged)
        XCTAssertEqual(fake.queries.last?.offset, 4)
    }

    func testAPageThatFoldsAwayReadsOnToANewCard() async {
        let fake = FakeEventFeed()
        fake.respond = { [self] query in
            switch query.offset {
            case 0: return page(nights(0..<2), total: 5, hasMore: true)
            case 2: return page(nights(2..<4), total: 5, hasMore: true)
            default: return page([FakeEventFeed.event("x")], total: 5, hasMore: false)
            }
        }
        let vm = EventsViewModel(service: fake, loadsFeatured: false)
        await vm.fetchEvents(reset: true)
        vm.loadMoreIfNeeded(currentItem: vm.arrangedEvents.last)

        let found = await waitUntil { vm.arrangedEvents.count == 2 }
        XCTAssertTrue(found)
        XCTAssertEqual(fake.queries.map(\.offset), [0, 2, 4])
        XCTAssertEqual(vm.laterDays["t0"]?.count, 3)
    }

    func testReadingOnStops() async {
        let fake = FakeEventFeed()
        fake.respond = { [self] query in page(nights(query.offset..<(query.offset + 1)), total: 99, hasMore: true) }
        let vm = EventsViewModel(service: fake, loadsFeatured: false)
        await vm.fetchEvents(reset: true)
        vm.loadMoreIfNeeded(currentItem: vm.arrangedEvents.last)

        let asked = await waitUntil { fake.queries.count == 2 + EventsViewModel.maxAutoPages }
        XCTAssertTrue(asked)
        await settle()
        XCTAssertEqual(fake.queries.count, 2 + EventsViewModel.maxAutoPages)
        XCTAssertFalse(vm.isLoadingMore)
    }

    func testADateASearchADistanceOrAnotherSortKeepsEveryRow() async {
        let changes: [@MainActor (EventsViewModel) -> Void] = [
            { $0.selectedDatePreset = .thisMonth },
            { $0.searchText = "trivia" },
            { $0.maxDistance = 5 },
            { $0.sortBy = .popularity },
        ]
        for change in changes {
            let fake = FakeEventFeed(immediate: .success(page(nights(0..<3), total: 3, hasMore: false)))
            let vm = EventsViewModel(service: fake, loadsFeatured: false)
            change(vm)
            await vm.fetchEvents(reset: true)
            XCTAssertEqual(vm.arrangedEvents.count, 3)
            XCTAssertTrue(vm.laterDays.isEmpty)
        }
    }

    // MARK: - Tonight rail

    /// 7 PM Thursday in Des Moines.
    private let evening = Date(timeIntervalSince1970: 1_790_899_200)

    private func tonightRail(_ fake: FakeEventFeed) -> EventsViewModel {
        let now = evening
        return EventsViewModel(
            service: fake, initialDatePreset: .tonight, loadsFeatured: false, readsStartsFirst: true, clock: { now }
        )
    }

    func testAShowTonightIsReadBeforeAPageOfRuns() async {
        // More runs than a page: sorted by date alone, the concert never came.
        let fake = FakeEventFeed()
        fake.respond = { query in
            switch query.windowPart {
            case .starting:
                return .init(events: [FakeEventFeed.event("concert", date: "2026-10-02T01:00:00Z")], totalCount: 1, hasMore: false)
            case .running, .all:
                let runs = (0..<query.limit).map { FakeEventFeed.event("run\($0)", date: "2026-09-20T15:00:00Z") }
                return .init(events: runs, totalCount: 80, hasMore: true)
            }
        }
        let vm = tonightRail(fake)
        await vm.fetchEvents(reset: true)

        XCTAssertEqual(vm.startingInWindowFirst.first?.id, "concert")
        XCTAssertEqual(vm.events.count, Config.defaultPageSize)
        XCTAssertEqual(fake.queries.map(\.windowPart), [.starting, .running])
        XCTAssertEqual(fake.queries.last?.limit, Config.defaultPageSize - 1)
    }

    func testAFullPageOfShowsAsksForNoRuns() async {
        let fake = FakeEventFeed()
        fake.respond = { query in FakeEventFeed.page(0..<query.limit, total: 90) }
        let vm = tonightRail(fake)
        await vm.fetchEvents(reset: true)
        XCTAssertEqual(fake.queries.map(\.windowPart), [.starting])
        XCTAssertEqual(vm.events.count, Config.defaultPageSize)
    }

    func testFailedRunsKeepTonightsShowsButAreNotAnEmptyNight() async {
        let fake = FakeEventFeed()
        fake.respond = { query in
            if query.windowPart == .running { throw URLError(.timedOut) }
            return FakeEventFeed.page(["concert"], total: 1, hasMore: false)
        }
        let vm = tonightRail(fake)
        await vm.fetchEvents(reset: true)
        XCTAssertEqual(vm.events.map(\.id), ["concert"])
        XCTAssertNil(vm.errorMessage)

        let quiet = FakeEventFeed()
        quiet.respond = { query in
            if query.windowPart == .running { throw URLError(.timedOut) }
            return FakeEventFeed.page([String](), total: 0, hasMore: false)
        }
        let empty = tonightRail(quiet)
        await empty.fetchEvents(reset: true)
        XCTAssertNotNil(empty.errorMessage)
    }

    func testEachPartIsOneArmOfTheWindowFilter() {
        var query = EventsService.EventsQuery()
        query.dateStart = evening
        let iso = DateParser.toISO(evening)
        XCTAssertTrue(EventsService.orGroups(for: query, now: evening).contains(EventsService.ongoingStartFilter(from: evening)))
        query.windowPart = .starting
        XCTAssertEqual(EventsService.orGroups(for: query, now: evening).last, "date.gte.\(iso)")
        query.windowPart = .running
        XCTAssertEqual(EventsService.orGroups(for: query, now: evening).last, "and(date.lt.\(iso),end_date.gte.\(iso))")
    }
}
