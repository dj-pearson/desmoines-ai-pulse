import XCTest
@testable import DesMoinesInsider

/// Rows of `restaurant_ledger`: what decodes, what each date is said to mean,
/// and what the filters keep. Every date is fixed.
final class LedgerEntryTests: XCTestCase {

    /// Sunday 2026-12-27, noon in Des Moines.
    private let now = DesMoinesTime.calendar.date(from: DateComponents(year: 2026, month: 12, day: 27, hour: 12))!

    private func entry(
        _ id: String, _ kind: LedgerEntry.Kind, _ day: String?, basis: String? = nil,
        city: String? = nil, source: String? = nil, timeframe: String? = nil
    ) -> LedgerEntry {
        LedgerEntry(
            entryId: id, kind: kind, restaurantId: id, name: id, city: city,
            eventDate: day, expectedTimeframe: timeframe, dateBasis: basis, sourceUrl: source
        )
    }

    func testDecodingKeepsTheRowsItCanRead() throws {
        let rows = try JSONDecoder().decode([LedgerEntry.Lossy].self, from: Data("""
        [{"entry_id":"a","kind":"opened","restaurant_id":"a","slug":"a","name":"A","cuisine":"Thai","city":"Ankeny",
          "location":null,"latitude":41.7,"longitude":-93.6,"event_date":"2026-12-03","expected_timeframe":null,
          "date_basis":"opening_date","listed_at":"2026-11-01T00:00:00Z","source_url":"https://www.dsmmagazine.com/x"},
         {"entry_id":"opening-9","kind":"announced","restaurant_id":null,"name":"B","event_date":null,
          "expected_timeframe":"Summer 2027","date_basis":"timeframe"},
         {"entry_id":"c","kind":"moved","name":"C"},
         {"entry_id":"d","kind":"closed"}]
        """.utf8)).compactMap(\.entry)

        XCTAssertEqual(rows.map(\.id), ["a:opened", "opening-9:announced"])
        XCTAssertEqual(rows[0].dateText(at: now), "Opened Dec 3")
        XCTAssertEqual(rows[0].sourceText, "Source: dsmmagazine.com")
        XCTAssertEqual(rows[0].detailText, "Thai, Ankeny")
        XCTAssertNil(rows[1].restaurantId)
        XCTAssertEqual(rows[1].dateText(at: now), "Opening Summer 2027")
    }

    func testASavedCopyReadsBackTheSame() throws {
        let row = entry("a", .closed, "2026-12-05", basis: "google_closed", city: "Clive", source: "https://www.google.com/maps/place/?q=place_id:x")
        let back = try JSONDecoder().decode(LedgerEntry.self, from: JSONEncoder().encode(row))
        XCTAssertEqual(back, row)
    }

    func testADateIsNeverSaidToMeanMoreThanItDoes() {
        // Google first saw it open that day; the opening may be earlier.
        XCTAssertEqual(entry("a", .opened, "2026-12-03", basis: "google_open").dateText(at: now), "Open by Dec 3")
        // The day it was recorded, not the last day of service.
        XCTAssertEqual(entry("a", .closed, "2026-12-05", basis: "marked_closed").dateText(at: now), "Marked closed Dec 5")
        XCTAssertEqual(entry("a", .closed, "2025-12-30", basis: "google_closed").dateText(at: now), "Marked closed Dec 30, 2025")
        XCTAssertEqual(entry("a", .announced, "2027-01-12", basis: "expected").dateText(at: now), "Opening Jan 12, 2027")
        // A saved copy read after the day has passed.
        XCTAssertEqual(entry("a", .announced, "2026-12-20", basis: "expected").dateText(at: now), "Announced for Dec 20, not confirmed")
    }

    func testSources() {
        XCTAssertEqual(entry("a", .closed, "2026-12-05", basis: "google_closed").sourceText, "Source: Google Maps")
        XCTAssertEqual(entry("a", .closed, "2026-12-05", basis: "marked_closed").sourceText, "No source recorded")
        XCTAssertEqual(entry("a", .opened, "2026-12-05", basis: "opening_date").sourceText, "No source recorded")
        XCTAssertNil(entry("a", .opened, "2026-12-05", source: "javascript:alert(1)").sourceLink)
    }

    func testSectionsAreMonthsThenWhatIsComing() {
        let rows = [
            entry("o1", .opened, "2026-12-20", city: "Ankeny"),
            entry("c1", .closed, "2026-12-05", city: "Clive"),
            entry("o2", .opened, "2026-11-30", city: "Ankeny"),
            entry("n1", .announced, "2027-01-12", city: "Ankeny"),
        ]
        let all = LedgerEntry.sections(rows, kind: nil, areas: [])
        XCTAssertEqual(all.map(\.title), ["December 2026", "November 2026", "On the way"])
        XCTAssertEqual(all[0].entries.map(\.entryId), ["o1", "c1"])

        XCTAssertEqual(LedgerEntry.sections(rows, kind: .closed, areas: []).flatMap(\.entries).map(\.entryId), ["c1"])
        XCTAssertEqual(LedgerEntry.sections(rows, kind: nil, areas: [.ankeny]).flatMap(\.entries).map(\.entryId), ["o1", "o2", "n1"])
        XCTAssertTrue(LedgerEntry.sections(rows, kind: .closed, areas: [.ankeny]).isEmpty)
    }
}

/// Loading, the saved copy, and following an area.
@MainActor
final class RestaurantLedgerViewModelTests: XCTestCase {

    @MainActor
    private final class FakeLedger: RestaurantLedgerProviding {
        var result: Result<[LedgerEntry], Error>
        private(set) var calls = 0
        init(_ result: Result<[LedgerEntry], Error>) { self.result = result }
        func fetchLedger() async throws -> [LedgerEntry] {
            calls += 1
            return try result.get()
        }
    }

    private struct ServerError: Error { let code: String }

    private func row(_ id: String, _ kind: LedgerEntry.Kind = .opened, city: String = "Ankeny") -> LedgerEntry {
        LedgerEntry(entryId: id, kind: kind, restaurantId: id, name: id, city: city, eventDate: "2026-12-03", dateBasis: "opening_date")
    }

    private func store() throws -> LedgerFollowStore {
        let name = "ledger-tests-\(UUID().uuidString)"
        return LedgerFollowStore(defaults: try XCTUnwrap(UserDefaults(suiteName: name)))
    }

    private func clearSavedCopy() async {
        await QueryCache.shared.remove(RestaurantLedgerViewModel.cacheKey)
    }

    func testFollowingAnAreaCountsOnlyWhatIsNewThere() async throws {
        await clearSavedCopy()
        let feed = FakeLedger(.success([row("a")]))
        let vm = RestaurantLedgerViewModel(service: feed, follows: try store())
        XCTAssertEqual(vm.diningRowText, "What opened, what closed and what's on the way")

        await vm.load()
        vm.selectedAreas = ["Ankeny"]
        XCTAssertEqual(vm.followButtonText, "Follow Ankeny")
        vm.toggleFollow()
        XCTAssertEqual(vm.followButtonText, "Following Ankeny")
        XCTAssertEqual(vm.newCount, 0, "what was on screen is not news")
        XCTAssertEqual(vm.diningRowText, "Nothing new in Ankeny since you last looked")

        feed.result = .success([row("b", .closed), row("c", city: "Clive"), row("a")])
        await vm.load()
        XCTAssertEqual(vm.newCount, 1)
        XCTAssertEqual(vm.diningRowText, "1 new in Ankeny since you last looked")

        // Opening the list starts on the followed area and uses the news up,
        // while the row keeps its label for this visit.
        vm.selectedAreas = []
        vm.startVisit()
        vm.markSeen()
        XCTAssertEqual(vm.selectedAreas, ["Ankeny"])
        XCTAssertEqual(vm.newThisVisit, ["b:closed"])
        XCTAssertEqual(vm.newCount, 0)
        vm.startVisit()
        XCTAssertTrue(vm.newThisVisit.isEmpty)
    }

    func testAnnouncedThenOpenedIsNewAgain() async throws {
        await clearSavedCopy()
        let feed = FakeLedger(.success([row("a", .announced)]))
        let vm = RestaurantLedgerViewModel(service: feed, follows: try store())
        await vm.load()
        vm.toggleFollow()
        XCTAssertEqual(vm.followButtonText, "Following all areas")
        feed.result = .success([row("a", .opened)])
        await vm.load()
        XCTAssertEqual(vm.newCount, 1)
    }

    func testAFollowSurvivesARelaunchAndEndsWhenAsked() throws {
        let name = "ledger-tests-\(UUID().uuidString)"
        let defaults = try XCTUnwrap(UserDefaults(suiteName: name))
        LedgerFollowStore(defaults: defaults).follow(["Clive"], alreadySeen: ["a:opened"])

        let relaunched = LedgerFollowStore(defaults: defaults)
        XCTAssertEqual(relaunched.areas, ["Clive"])
        XCTAssertEqual(relaunched.seen, ["a:opened"])
        relaunched.unfollow()
        XCTAssertNil(LedgerFollowStore(defaults: defaults).areas)

        // Every area is a follow too, not the absence of one.
        relaunched.follow([], alreadySeen: [])
        XCTAssertEqual(LedgerFollowStore(defaults: defaults).areas, [])
    }

    func testAFailureShowsTheSavedCopyAndUsesUpNothing() async throws {
        await clearSavedCopy()
        let follows = try store()
        let feed = FakeLedger(.success([row("a")]))
        await RestaurantLedgerViewModel(service: feed, follows: follows).load()
        follows.follow([], alreadySeen: [])

        feed.result = .failure(ServerError(code: "57014"))
        let vm = RestaurantLedgerViewModel(service: feed, follows: follows)
        let succeeded = await vm.load()
        XCTAssertFalse(succeeded)
        XCTAssertEqual(vm.entries.map(\.entryId), ["a"])
        XCTAssertNotNil(vm.savedCopyDate)
        XCTAssertNotNil(vm.errorMessage)
        XCTAssertFalse(vm.isUnavailable)
        vm.markSeen()
        XCTAssertEqual(vm.newCount, 1, "a saved copy does not mark anything as seen")

        feed.result = .success([row("a")])
        await vm.load()
        XCTAssertNil(vm.savedCopyDate)
        XCTAssertNil(vm.errorMessage)
        await clearSavedCopy()
    }

    func testABackendWithoutTheLedgerHidesTheRow() async throws {
        await clearSavedCopy()
        let vm = RestaurantLedgerViewModel(service: FakeLedger(.failure(ServerError(code: "PGRST202"))), follows: try store())
        await vm.load()
        XCTAssertTrue(vm.isUnavailable)
        XCTAssertFalse(vm.hasLoaded)
    }

    func testAFreshListIsNotFetchedAgainAndTwoCallersShareOneFetch() async throws {
        await clearSavedCopy()
        let feed = FakeLedger(.success([row("a")]))
        let vm = RestaurantLedgerViewModel(service: feed, follows: try store())
        let start = Date(timeIntervalSince1970: 1_800_000_000)
        async let first: () = vm.loadIfNeeded(now: start)
        async let second: () = vm.loadIfNeeded(now: start)
        _ = await (first, second)
        XCTAssertEqual(feed.calls, 1)
        XCTAssertTrue(vm.hasLoaded)
        await vm.loadIfNeeded(now: start.addingTimeInterval(29 * 60))
        XCTAssertEqual(feed.calls, 1)
        await vm.loadIfNeeded(now: start.addingTimeInterval(31 * 60))
        XCTAssertEqual(feed.calls, 2)
    }

    func testEmptyTextNamesTheFilter() async throws {
        await clearSavedCopy()
        let vm = RestaurantLedgerViewModel(service: FakeLedger(.success([])), follows: try store())
        await vm.load()
        XCTAssertEqual(vm.emptyText, "No openings or closings recorded in the past 12 months.")
        vm.kind = .closed
        vm.selectedAreas = ["Ankeny", "Clive"]
        XCTAssertEqual(vm.emptyText, "No closings recorded in Ankeny and Clive in the past 12 months.")
        vm.clearFilters()
        XCTAssertFalse(vm.isFiltered)
    }
}
