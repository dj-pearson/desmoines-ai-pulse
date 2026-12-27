import XCTest
@testable import DesMoinesInsider

/// "What Shapes Your Picks".
@MainActor
final class TasteSignalsTests: XCTestCase {

    private struct Missing: Error { let code = "PGRST202" }

    private final class FakeStore: TasteSignalsStoring {
        var rows: [TasteSignal] = []
        var fetchError: Error?
        var forgetError: Error?
        var fetches = 0
        var forgotten: [String?] = []
        func fetch() async throws -> [TasteSignal] {
            fetches += 1
            if let fetchError { throw fetchError }
            return rows
        }
        func forget(category: String?) async throws {
            if let forgetError { throw forgetError }
            forgotten.append(category)
        }
    }

    private var refreshes = 0

    private func makeService(_ rows: [TasteSignal] = []) -> (TasteSignalsService, FakeStore) {
        refreshes = 0
        let store = FakeStore()
        store.rows = rows
        return (TasteSignalsService(store: store, refreshPicks: { self.refreshes += 1 }), store)
    }

    private let music = TasteSignal(category: "Music", likes: 6, saves: 2)
    private let sports = TasteSignal(category: "Sports", skips: 4, direction: .less)
    private let uncategorized = TasteSignal(category: "", views: 1)

    func testDecoding() throws {
        let json = """
        [{"category":"Music","likes":6,"boosts":0,"opens":1,"skips":0,"saves":2,"views":3,
          "last_signal_at":"2026-01-02T03:04:05Z","direction":"more"},
         {"category":null,"likes":0,"skips":4,"direction":"less"}]
        """
        let rows = try JSONDecoder().decode([TasteSignal].self, from: Data(json.utf8))
        XCTAssertEqual(rows[0], TasteSignal(category: "Music", likes: 6, opens: 1, saves: 2, views: 3))
        XCTAssertEqual(rows[1], TasteSignal(category: "", skips: 4, direction: .less))
    }

    func testSentences() {
        XCTAssertEqual(music.sentence, "Music: 6 likes, 2 saves")
        XCTAssertEqual(sports.sentence, "Showing you less Sports: 4 skips")
        XCTAssertEqual(uncategorized.sentence, "Other events: 1 view")
        XCTAssertEqual(
            TasteSignal(category: "Food", likes: 1, boosts: 1, opens: 1, skips: 1, saves: 1, views: 1).sentence,
            "Food: 1 boost, 1 like, 1 save, 1 open, 1 view, 1 skip"
        )
        XCTAssertEqual(
            TasteSignal(category: "Food", likes: 1, skips: 5, direction: .less).sentence,
            "Showing you less Food: 5 skips, 1 like"
        )
    }

    func testAMissingFunctionHidesTheLinkAndIsAskedOnce() async {
        let (service, store) = makeService()
        store.fetchError = Missing()
        await service.checkAvailability()
        await service.checkAvailability()
        XCTAssertFalse(service.isAvailable)
        XCTAssertEqual(store.fetches, 1)
    }

    func testBeingOfflineIsNotAnAnswer() async {
        let (service, store) = makeService()
        store.fetchError = URLError(.notConnectedToInternet)
        await service.checkAvailability()
        XCTAssertFalse(service.isAvailable)
        store.fetchError = nil
        await service.checkAvailability()
        XCTAssertTrue(service.isAvailable)
    }

    func testRemovingRefreshesThePicks() async {
        let (service, store) = makeService([music, sports, uncategorized])
        await service.load()
        await service.remove(sports)
        XCTAssertEqual(service.signals, [music, uncategorized])
        XCTAssertEqual(refreshes, 1)

        // "" and not nil, which would forget everything.
        await service.remove(uncategorized)
        XCTAssertEqual(store.forgotten, ["Sports", ""])

        await service.clearAll()
        XCTAssertEqual(store.forgotten, ["Sports", "", nil])
        XCTAssertTrue(service.signals.isEmpty)
    }

    func testAFailedRemovalPutsTheRowBackWhereItWas() async {
        let (service, store) = makeService([music, sports, uncategorized])
        await service.load()
        store.forgetError = URLError(.timedOut)
        await service.remove(sports)
        XCTAssertEqual(service.signals, [music, sports, uncategorized])
        XCTAssertEqual(service.errorMessage, "Couldn't remove Sports. It still counts. Try again.")
        XCTAssertEqual(refreshes, 0)

        await service.clearAll()
        XCTAssertEqual(service.signals, [music, sports, uncategorized])
    }

    func testResetForgetsThePreviousAccount() async {
        let (service, _) = makeService([music])
        await service.load()
        service.reset()
        XCTAssertTrue(service.signals.isEmpty)
        XCTAssertFalse(service.isAvailable)
    }
}
