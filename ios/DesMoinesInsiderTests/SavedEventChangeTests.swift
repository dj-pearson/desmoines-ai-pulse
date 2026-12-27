import XCTest
@testable import DesMoinesInsider

/// The Saved tab's "Changed" group. January is CST, UTC-6.
@MainActor
final class SavedEventChangeTests: XCTestCase {

    private var defaults: UserDefaults!
    private let suite = "SavedEventChangeTests"

    override func setUp() async throws {
        defaults = UserDefaults(suiteName: suite)
        defaults.removePersistentDomain(forName: suite)
    }

    override func tearDown() async throws {
        defaults.removePersistentDomain(forName: suite)
    }

    /// Wednesday 2026-01-07, noon Central.
    private let now = DateParser.parse("2026-01-07T18:00:00Z") ?? .distantPast
    private let friday7pm = "2026-01-10T01:00:00Z"
    private let saturday5pm = "2026-01-10T23:00:00Z"

    private func event(
        _ date: String, venue: String? = "Noce", status: EventStatus? = nil, tba: Bool = false, id: String = "e1"
    ) -> Event {
        var event = Event(id: id, title: "Jazz Night", date: date, venue: venue)
        event.eventStatus = status
        if tba { event.timeTbd = true }
        return event
    }

    private func diff(_ old: Event, _ new: Event) -> [String] {
        SavedEventChange.diff(old: .init(event: old), new: .init(event: new)).map(\.text)
    }

    // MARK: - Diff

    func testNothingChanged() {
        XCTAssertEqual(diff(event(friday7pm), event(friday7pm)), [])
        XCTAssertEqual(diff(event(friday7pm), event(friday7pm, venue: "  noce ")), [])
        // Fifteen minutes is a tidied listing.
        XCTAssertEqual(diff(event(friday7pm), event("2026-01-10T01:15:00Z")), [])
        // A venue appearing or going missing is not a move.
        XCTAssertEqual(diff(event(friday7pm, venue: nil), event(friday7pm)), [])
        XCTAssertEqual(diff(event(friday7pm), event(friday7pm, venue: "")), [])
    }

    func testCalledOffAndBackOn() {
        XCTAssertEqual(diff(event(friday7pm), event(saturday5pm, status: .cancelled)), ["Cancelled"])
        XCTAssertEqual(diff(event(friday7pm), event(friday7pm, status: .postponed)), ["Postponed"])
        XCTAssertEqual(diff(event(friday7pm, status: .cancelled), event(friday7pm, status: .cancelled)), [])
        XCTAssertEqual(
            diff(event(friday7pm, status: .postponed), event(saturday5pm)),
            ["Back on", "Moved from Fri, Jan 9 to Sat, Jan 10"]
        )
    }

    func testMovesTimesAndVenues() {
        XCTAssertEqual(diff(event(friday7pm), event(saturday5pm)), ["Moved from Fri, Jan 9 to Sat, Jan 10"])
        XCTAssertEqual(diff(event(friday7pm), event("2026-01-10T01:30:00Z")), ["Now at 7:30 PM, was 7:00 PM"])
        XCTAssertEqual(diff(event("2026-01-10T01:31:58Z", tba: true), event(friday7pm)), ["Time announced: 7:00 PM"])
        XCTAssertEqual(diff(event(friday7pm), event("2026-01-10T01:31:58Z", tba: true)), [])
        XCTAssertEqual(diff(event(friday7pm), event(friday7pm, venue: "Hoyt Sherman Place")), ["Now at Hoyt Sherman Place"])
    }

    // MARK: - Store

    private func texts(_ store: SavedEventSnapshotStore, _ events: [Event], account: String = "a") -> [String] {
        store.updates(after: events, savedIds: Set(events.map(\.id)), account: account, previous: [], now: now).map(\.text)
    }

    func testAFirstSightingReportsNothing() {
        let store = SavedEventSnapshotStore(defaults: defaults)
        XCTAssertEqual(texts(store, [event(friday7pm)]), [])
        XCTAssertEqual(texts(store, [event(friday7pm)]), [])
    }

    func testAChangeStaysUntilSeenEvenAcrossALaunch() {
        _ = texts(SavedEventSnapshotStore(defaults: defaults), [event(friday7pm)])
        let moved = ["Moved from Fri, Jan 9 to Sat, Jan 10"]
        XCTAssertEqual(texts(SavedEventSnapshotStore(defaults: defaults), [event(saturday5pm)]), moved)
        let store = SavedEventSnapshotStore(defaults: defaults)
        XCTAssertEqual(texts(store, [event(saturday5pm)]), moved)
        store.acknowledge([event(saturday5pm)], account: "a")
        XCTAssertEqual(texts(store, [event(saturday5pm)]), [])
    }

    func testChangedTwiceBeforeLookingReadsOldestToNewest() {
        let store = SavedEventSnapshotStore(defaults: defaults)
        _ = texts(store, [event(friday7pm)])
        _ = texts(store, [event(saturday5pm)])
        XCTAssertEqual(texts(store, [event("2026-01-12T01:00:00Z")]), ["Moved from Fri, Jan 9 to Sun, Jan 11"])
        // And moving back is no change at all.
        XCTAssertEqual(texts(store, [event(friday7pm)]), [])
    }

    func testAVenueLearntLaterIsTheOneComparedWith() {
        let store = SavedEventSnapshotStore(defaults: defaults)
        _ = texts(store, [event(friday7pm, venue: nil)])
        _ = texts(store, [event(friday7pm)])
        XCTAssertEqual(texts(store, [event(friday7pm, venue: "Lefty's")]), ["Now at Lefty's"])
    }

    func testPastEventsAreLeftOut() {
        let store = SavedEventSnapshotStore(defaults: defaults)
        _ = texts(store, [event(friday7pm)])
        XCTAssertEqual(texts(store, [event("2026-01-05T01:00:00Z")]), [])
    }

    func testAnotherAccountStartsEmpty() {
        let store = SavedEventSnapshotStore(defaults: defaults)
        _ = texts(store, [event(friday7pm)])
        XCTAssertEqual(texts(store, [event(saturday5pm)], account: "b"), [])
        store.clear()
        XCTAssertEqual(texts(store, [event(friday7pm)], account: "b"), [], "signing out forgets")
    }

    func testAnEventThatIsNotSavedIsNotRemembered() {
        let store = SavedEventSnapshotStore(defaults: defaults)
        store.acknowledge([event(friday7pm)], account: "a")
        XCTAssertEqual(texts(store, [event(saturday5pm)]), [])
        // Unsaved, then saved again: a first sighting, not a change.
        _ = texts(store, [])
        XCTAssertEqual(texts(store, [event(friday7pm)]), [])
    }

    func testAPartialLoadChangesNothing() {
        let store = SavedEventSnapshotStore(defaults: defaults)
        _ = texts(store, [event(friday7pm), event(friday7pm, id: "e2")])
        let shown = store.updates(
            after: [event(saturday5pm), event(friday7pm, id: "e2")], savedIds: ["e1", "e2"],
            account: "a", previous: [], now: now
        )
        XCTAssertEqual(shown.map(\.id), ["e1"])
        // The saved ids failed to load and only e2 came back.
        let kept = store.updates(
            after: [event(saturday5pm, id: "e2")], savedIds: nil, account: "a", previous: shown, now: now
        )
        XCTAssertEqual(kept.map(\.id), ["e1"])
        XCTAssertEqual(texts(store, [event(saturday5pm), event(friday7pm, id: "e2")]).count, 1, "e1 was not forgotten")
    }

    func testAnOlderRowInMemoryDoesNotOverwriteWhatWasSeen() {
        let store = SavedEventSnapshotStore(defaults: defaults)
        _ = texts(store, [event(friday7pm)])
        store.acknowledge([event(saturday5pm)], account: "a")
        store.remember([event(friday7pm)], account: "a")
        XCTAssertEqual(texts(store, [event(saturday5pm)]), [])
    }
}
