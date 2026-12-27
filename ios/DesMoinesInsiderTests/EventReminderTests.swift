import XCTest
@testable import DesMoinesInsider

/// What happens to a pending reminder when its event changes. Pure: no
/// notification centre and no network. January is CST, UTC-6.
final class EventReminderTests: XCTestCase {

    private func at(_ iso: String) -> Date {
        // swiftlint:disable:next force_unwrapping
        ISO8601DateFormatter().date(from: iso)!
    }

    /// Wednesday 2026-01-07, noon Central.
    private var now: Date { at("2026-01-07T18:00:00Z") }

    /// Friday 2026-01-09, 7 PM Central.
    private func event(_ date: String = "2026-01-10T01:00:00Z", id: String = "e1", venue: String = "Noce") -> Event {
        Event(id: id, title: "Jazz Night", date: date, venue: venue)
    }

    private var stored: StoredReminder { StoredReminder(event: event()) }

    private func action(_ stored: StoredReminder, _ state: ReminderEventState) -> ReminderAction {
        EventReminder.action(stored: stored, current: state, now: now)
    }

    // MARK: - Keep

    func testAnUnchangedEventIsLeftAlone() {
        XCTAssertEqual(action(stored, .found(event())), .keep)
        let retitled = Event(id: "e1", title: "Jazz Night at Noce", date: event().date, venue: "Noce")
        XCTAssertEqual(action(stored, .found(retitled)), .keep)
        XCTAssertEqual(action(stored, .found(event(venue: " NOCE "))), .keep)
    }

    func testAFailedRequestIsNeverACancel() {
        XCTAssertEqual(action(stored, .unknown), .keep)
        XCTAssertEqual(action(StoredReminder(eventId: "e1", title: nil, start: nil, hasSpecificTime: true, venue: nil), .unknown), .keep)
    }

    func testARowThatLostItsDateIsLeftAlone() {
        XCTAssertEqual(action(stored, .found(event(""))), .keep)
    }

    // MARK: - Reschedule

    func testAMoveATimeOrAVenueReschedules() {
        XCTAssertEqual(action(stored, .found(event("2026-01-10T23:00:00Z"))), .reschedule)
        var tba = event()
        tba.timeTbd = true
        XCTAssertEqual(action(stored, .found(tba)), .reschedule)
        let elsewhere = event(venue: "Hoyt Sherman Place")
        XCTAssertEqual(action(stored, .found(elsewhere)), .reschedule)
    }

    func testAReminderFromAnOlderVersionIsRescheduledOnceAndQuietly() throws {
        let old = try XCTUnwrap(StoredReminder(userInfo: ["eventId": "e1"]))
        XCTAssertNil(old.start)
        XCTAssertEqual(action(old, .found(event())), .reschedule)
        XCTAssertNil(EventReminder.rescheduled(stored: old, to: event()))
        // Its replacement carries the start, so the next check keeps it.
        let replaced = try XCTUnwrap(StoredReminder(userInfo: StoredReminder(event: event()).userInfo))
        XCTAssertEqual(action(replaced, .found(event())), .keep)
    }

    func testAMergedEventMovesTheReminderToItsSurvivor() {
        XCTAssertEqual(action(stored, .found(event(id: "e2"))), .reschedule)
    }

    // MARK: - Cancel

    func testCalledOffOverAndGoneCancel() {
        var off = event()
        off.eventStatus = .cancelled
        XCTAssertEqual(action(stored, .found(off)), .cancel(.calledOff(.cancelled)))
        off.eventStatus = .postponed
        XCTAssertEqual(action(stored, .found(off)), .cancel(.calledOff(.postponed)))
        XCTAssertEqual(action(stored, .found(event("2026-01-05T01:00:00Z"))), .cancel(.over))
        XCTAssertEqual(action(stored, .archived), .cancel(.over))
        XCTAssertEqual(action(stored, .gone), .cancel(.gone))
    }

    // MARK: - What the server's rows mean

    private func rows(_ listings: [EventListing], undecodable: Set<String> = []) -> [String: EventListingRow] {
        var out: [String: EventListingRow] = [:]
        for listing in listings {
            let decoded = undecodable.contains(listing.id) ? nil : event(id: listing.id)
            out[listing.id] = EventListingRow(listing: listing, event: decoded)
        }
        return out
    }

    private func kind(_ state: ReminderEventState) -> String {
        switch state {
        case .found(let event): return event.id
        case .archived: return "archived"
        case .gone: return "gone"
        case .unknown: return "unknown"
        }
    }

    func testResolvingARow() {
        func resolve(_ listings: EventListing..., undecodable: Set<String> = []) -> String {
            kind(.resolve("e1", in: rows(listings, undecodable: undecodable)))
        }
        XCTAssertEqual(resolve(EventListing(id: "e1")), "e1")
        XCTAssertEqual(resolve(), "gone")
        XCTAssertEqual(resolve(EventListing(id: "e1", isHidden: true)), "gone")
        XCTAssertEqual(resolve(EventListing(id: "e1", isMerged: true)), "gone")
        XCTAssertEqual(resolve(EventListing(id: "e1", archivedAt: "2026-01-06T00:00:00Z")), "archived")
        XCTAssertEqual(
            resolve(EventListing(id: "e1", isMerged: true, mergedInto: "e2"), EventListing(id: "e2")), "e2"
        )
        // A row that came back and did not decode is there, so not gone.
        XCTAssertEqual(resolve(EventListing(id: "e1"), undecodable: ["e1"]), "unknown")
        // A cycle in bad data ends, and is not taken for gone.
        XCTAssertEqual(
            resolve(
                EventListing(id: "e1", isMerged: true, mergedInto: "e2"),
                EventListing(id: "e2", isMerged: true, mergedInto: "e1")
            ),
            "unknown"
        )
    }

    // MARK: - Words

    func testTheWordsNameWhatChanged() {
        XCTAssertEqual(
            EventReminder.rescheduled(stored: stored, to: event("2026-01-10T23:00:00Z")),
            "Moved to Sat, Jan 10 at 5:00 PM. Reminder updated."
        )
        let elsewhere = event(venue: "Hoyt Sherman Place")
        XCTAssertEqual(
            EventReminder.rescheduled(stored: stored, to: elsewhere),
            "Now at Hoyt Sherman Place. Reminder updated."
        )
        let untimed = StoredReminder(
            eventId: "e1", title: "Jazz Night", start: at("2026-01-10T01:31:58Z"), hasSpecificTime: false, venue: "Noce"
        )
        XCTAssertEqual(
            EventReminder.rescheduled(stored: untimed, to: event()),
            "Time set for Fri, Jan 9 at 7:00 PM. Reminder updated."
        )
        XCTAssertEqual(EventReminder.cancelled(.calledOff(.cancelled)), "Cancelled. Reminder removed.")
        XCTAssertEqual(
            EventReminder.tooLate(event("2026-01-07T18:05:00Z")),
            "Now Wed, Jan 7 at 12:05 PM, too soon for a reminder. It was removed."
        )
    }

    func testOneLineHoweverManyChanged() {
        let one = ReminderChange(eventId: "e1", title: "Jazz Night", text: "Cancelled. Reminder removed.")
        XCTAssertNil(ReminderChange.summary([]))
        XCTAssertEqual(ReminderChange.summary([one]), "Jazz Night: Cancelled. Reminder removed.")
        XCTAssertEqual(ReminderChange.summary([one], namingEvent: false), "Cancelled. Reminder removed.")
        XCTAssertEqual(ReminderChange.summary([one, one, one]), "3 of your reminders changed")
    }
}
