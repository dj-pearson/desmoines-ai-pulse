import XCTest
@testable import DesMoinesInsider

/// The web's pickDinnerBeforeShow fixtures
/// (src/lib/__tests__/dinnerBeforeShow.test.ts), with its text hours written
/// as hours_json, the only kind the app reads.
@MainActor
final class DinnerBeforeShowTests: XCTestCase {

    /// Thursday 2026-09-24, 3:30 PM in Des Moines.
    private let now = Date(timeIntervalSince1970: 1_790_281_800)
    private let lat = 41.5875
    private let lng = -93.6235

    /// A 7:30 PM show at the Civic Center; dinner is at 6.
    private func show(date: String = "2026-09-25T00:30:00Z", latitude: Double? = 41.5875) -> Event {
        Event(id: "show", title: "Show", date: date, latitude: latitude, longitude: lng, eventStartUtc: date)
    }

    private func daily(_ open: Int, _ close: Int) -> StoredHours {
        StoredHours(periods: (0...6).map { day in
            StoredHours.Period(
                open: StoredHours.Point(day: day, hour: open), close: StoredHours.Point(day: day, hour: close)
            )
        })
    }

    private func place(_ id: String, _ dLat: Double, status: String? = "open", hours: StoredHours?? = nil) -> Restaurant {
        var row = Restaurant(id: id, name: id, latitude: lat + dLat, longitude: lng, status: status)
        row.hoursJson = hours ?? daily(11, 22)
        return row
    }

    private func ids(_ event: Event, _ rows: [Restaurant], now: Date? = nil) -> [String] {
        DinnerBeforeShow.picks(for: event, from: rows, now: now ?? self.now).map(\.id)
    }

    func testUpToThreeOpenRestaurantsInRangeNearestFirst() {
        let rows = [place("c", 0.012), place("a", 0.001), place("far", 0.05), place("b", 0.005), place("d", 0.015)]
        XCTAssertEqual(ids(show(), rows), ["a", "b", "c"])
        XCTAssertEqual(
            DinnerBeforeShow.slot(for: show(), now: now)?.dinnerAt, DateParser.parse("2026-09-24T23:00:00Z")
        )
    }

    func testSkipsPlacesClosedAtDinnerNotServingOrWithUnknownHours() {
        var unopened = place("unopened", 0.0005)
        unopened.openingDate = "2026-11-01"
        let rows = [
            place("lunch", 0.001, hours: daily(11, 14)),
            place("closing", 0.0015, hours: daily(11, 19)),
            place("shut", 0.002, status: "temporarily_closed"),
            place("unknown", 0.0025, hours: .some(nil)),
            unopened,
            place("ok", 0.003),
        ]
        XCTAssertEqual(ids(show(), rows), ["ok"])
    }

    func testNothingForAnUntimedUnlocatedOrStartedEvent() {
        let rows = [place("a", 0.001)]
        var untimed = show()
        untimed.timeTbd = true
        XCTAssertEqual(ids(untimed, rows), [])
        XCTAssertEqual(ids(show(latitude: nil), rows), [])
        XCTAssertEqual(ids(show(), rows, now: Date(timeInterval: 5 * 3600, since: now)), [])
    }

    func testNothingOnceDinnerTimeHasPassedOrForACalledOffOrDaytimeEvent() {
        let rows = [place("a", 0.001)]
        // 6:10 PM: the show is ahead, dinner is not.
        XCTAssertEqual(ids(show(), rows, now: Date(timeInterval: 160 * 60, since: now)), [])
        var off = show()
        off.eventStatus = .cancelled
        XCTAssertEqual(ids(off, rows), [])
        // 2 PM the next day.
        XCTAssertEqual(ids(show(date: "2026-09-25T19:00:00Z"), rows), [])
    }

    func testTheSentenceAndTheDistance() throws {
        let slot = try XCTUnwrap(DinnerBeforeShow.slot(for: show(), now: now))
        XCTAssertEqual(
            EventDinnerBefore.explanation(slot),
            "Open at 6:00 PM CT, 90 minutes before the 7:30 PM start. Straight-line distance from the venue."
        )
        XCTAssertEqual(DinnerBeforeShow.milesText(0.04), "under 0.1 mi")
        XCTAssertEqual(DinnerBeforeShow.milesText(0.32), "0.3 mi")
    }

    // MARK: - View model

    private final class FakeEvents: EventDetailProviding, @unchecked Sendable {
        var event: Event
        var others: Result<[Event], Error> = .success([])
        init(_ event: Event) { self.event = event }
        func fetchEvent(id: String) async throws -> Event { event }
        func fetchRelatedEvents(eventId: String, category: String, limit: Int) async throws -> [Event] { [] }
        func fetchArchivedEvent(id: String) async throws -> Event? { nil }
        func fetchOtherDates(of event: Event, now: Date) async throws -> [Event] { try others.get() }
    }

    private final class FakeRestaurants: NearbyRestaurantProviding, @unchecked Sendable {
        var rows: [Restaurant] = []
        private(set) var radii: [Double] = []
        func fetchNearbyRestaurants(latitude: Double, longitude: Double, radiusMiles: Double, limit: Int) async throws -> [Restaurant] {
            radii.append(radiusMiles)
            return rows
        }
    }

    func testPlanningLoadsBothAndAsksWithinRange() async {
        let events = FakeEvents(show())
        events.others = .success([show(date: "2026-10-02T00:30:00Z")])
        let restaurants = FakeRestaurants()
        restaurants.rows = [place("a", 0.001)]
        let vm = EventDetailViewModel(service: events, restaurants: restaurants)
        await vm.loadEvent(show())
        await vm.loadPlanning(now: now)

        XCTAssertEqual(vm.otherDates.count, 1)
        XCTAssertEqual(vm.nearbyRestaurants.map(\.id), ["a"])
        XCTAssertEqual(restaurants.radii, [1.5])
        XCTAssertFalse(vm.planningFailed)
    }

    func testAnEventCalledOffSinceTheListLoadedAsksForNoRestaurants() async {
        var off = show()
        off.eventStatus = .cancelled
        let restaurants = FakeRestaurants()
        let vm = EventDetailViewModel(service: FakeEvents(off), restaurants: restaurants)
        await vm.loadEvent(show())
        await vm.loadPlanning(now: now)
        XCTAssertTrue(restaurants.radii.isEmpty)
    }

    func testAFailedReadIsRememberedAndClearedByTheNext() async {
        let events = FakeEvents(show())
        events.others = .failure(URLError(.notConnectedToInternet))
        let vm = EventDetailViewModel(service: events, restaurants: FakeRestaurants())
        await vm.loadEvent(show())
        await vm.loadPlanning(now: now)
        XCTAssertTrue(vm.planningFailed)

        events.others = .success([])
        await vm.loadPlanning(now: now)
        XCTAssertFalse(vm.planningFailed)
    }
}
