import XCTest
@testable import DesMoinesInsider

/// Cancelled, postponed and finished events are shown as what they are.
final class EventStatusTests: XCTestCase {

    private func at(_ iso: String) -> Date {
        // swiftlint:disable:next force_unwrapping
        ISO8601DateFormatter().date(from: iso)!
    }

    /// Sunday 2026-09-27 10:00 CDT.
    private var now: Date { at("2026-09-27T15:00:00Z") }

    private func event(
        _ title: String = "Jazz Night",
        date: String = "2026-09-28T00:00:00Z",
        status: EventStatus? = nil,
        end: String? = nil
    ) -> Event {
        var e = Event(id: "e1", title: title, date: date)
        e.eventStatus = status
        e.endDate = end
        return e
    }

    // MARK: - Titles

    /// Every `titles` case of supabase/functions/_shared/eventStatusCases.json.
    /// src/lib/__tests__/iosEventStatusParity.test.ts fails when one is missing.
    private let titleCases: [(title: String, status: EventStatus?, plain: String)] = [
        ("Opera in the Park/CANCELLED", .cancelled, "Opera in the Park"),
        ("POSTPONED // Y SI SE PUEDE TOUR 2026", .postponed, "Y SI SE PUEDE TOUR 2026"),
        ("CANCELLED: Jazz Night", .cancelled, "Jazz Night"),
        ("CANCELED - Jazz Night", .cancelled, "Jazz Night"),
        ("[Canceled] Jazz Night", .cancelled, "Jazz Night"),
        ("(POSTPONED) Jazz Night", .postponed, "Jazz Night"),
        ("*POSTPONED* Jazz Night", .postponed, "Jazz Night"),
        ("Jazz Night (Postponed)", .postponed, "Jazz Night"),
        ("Jazz Night - CANCELLED", .cancelled, "Jazz Night"),
        ("Jazz Night", nil, "Jazz Night"),
        ("CANCELLED", nil, "CANCELLED"),
        ("Cancelled: A Comedy", nil, "Cancelled: A Comedy"),
        ("CANCELLED COMEDY TOUR", nil, "CANCELLED COMEDY TOUR"),
        ("Jazz Night - NOT CANCELLED", nil, "Jazz Night - NOT CANCELLED"),
        ("Journey (Rescheduled from 4/8/26)", nil, "Journey (Rescheduled from 4/8/26)"),
    ]

    func testTitleNoticesMatchTheScrapersRule() {
        for item in titleCases {
            let split = EventStatus.splitTitle(item.title)
            XCTAssertEqual(split.status, item.status, item.title)
            XCTAssertEqual(split.title, item.plain, item.title)
        }
    }

    func testTheColumnWinsOverTheTitle() {
        XCTAssertEqual(event("CANCELLED: Jazz Night", status: .scheduled).status, .scheduled)
        XCTAssertEqual(event("CANCELLED: Jazz Night", status: .postponed).status, .postponed)
        XCTAssertEqual(event("CANCELLED: Jazz Night").status, .cancelled)
        XCTAssertEqual(event().status, .scheduled)
    }

    // MARK: - Decoding

    private func decode(_ extra: String) throws -> Event {
        let json = #"{"id":"e1","title":"Jazz Night","date":"2026-09-28T00:00:00Z"\#(extra)}"#
        return try JSONDecoder().decode(Event.self, from: Data(json.utf8))
    }

    func testARowWithoutTheNewColumnsDecodes() throws {
        let e = try decode("")
        XCTAssertNil(e.eventStatus)
        XCTAssertNil(e.previousDays)
        XCTAssertNil(e.sourceUrlBroken)
        XCTAssertNil(e.affiliateUrl)
        XCTAssertEqual(e.status, .scheduled)
    }

    func testNullAndUnknownValuesDecodeAsNothingSaid() throws {
        let null = try decode(#","event_status":null,"previous_days":null"#)
        XCTAssertNil(null.eventStatus)
        XCTAssertNil(null.previousDays)

        let odd = try decode(#","event_status":"sold_out","previous_days":"2026-01-09","source_url_broken":"yes""#)
        XCTAssertNil(odd.eventStatus)
        XCTAssertNil(odd.previousDays)
        XCTAssertNil(odd.sourceUrlBroken)
        XCTAssertEqual(odd.title, "Jazz Night")
    }

    func testKnownValuesDecode() throws {
        let e = try decode(#","event_status":"cancelled","previous_days":["2026-09-20"],"source_url_broken":true"#)
        XCTAssertEqual(e.eventStatus, .cancelled)
        XCTAssertEqual(e.previousDays, ["2026-09-20"])
        XCTAssertEqual(e.sourceUrlBroken, true)
    }

    // MARK: - Urgency

    func testAnEventThatEndedThisMorningIsNotToday() {
        // 6:00 to 9:00 AM CDT, read at 10:00 AM.
        let matinee = event(date: "2026-09-27T11:00:00Z")
        XCTAssertTrue(matinee.isPast(at: now))
        XCTAssertNil(matinee.urgency(at: now))
        XCTAssertNil(matinee.badgeLabel(at: now))
    }

    func testACalledOffEventHasAStatusInsteadOfUrgency() {
        XCTAssertEqual(event().badgeLabel(at: now), "Today")
        for (status, word) in [(EventStatus.cancelled, "Cancelled"), (.postponed, "Postponed")] {
            let e = event(status: status)
            XCTAssertNil(e.urgency(at: now))
            XCTAssertEqual(e.badgeLabel(at: now), word)
        }
    }

    func testACancelledEventIsNotHappeningNow() {
        let started = "2026-09-27T14:00:00Z"
        XCTAssertTrue(event(date: started).happeningNow(at: now))
        XCTAssertFalse(event(date: started, status: .cancelled).happeningNow(at: now))
    }

    func testAnEndBeforeTheStartDoesNotMakeAnUpcomingEventPast() {
        let e = event(end: "2026-09-20T00:00:00Z")
        XCTAssertFalse(e.isPast(at: now))
        XCTAssertEqual(e.urgency(at: now), "Today")
    }

    // MARK: - Actions

    func testAnUpcomingEventOffersBothActions() {
        XCTAssertEqual(
            event().actionAvailability(at: now, reminderSet: false),
            EventActionAvailability(calendar: true, reminder: true)
        )
    }

    func testPastAndCalledOffEventsOfferNeither() {
        let none = EventActionAvailability(calendar: false, reminder: false)
        XCTAssertEqual(event(date: "2026-09-27T11:00:00Z").actionAvailability(at: now, reminderSet: false), none)
        XCTAssertEqual(event(status: .cancelled).actionAvailability(at: now, reminderSet: false), none)
        XCTAssertEqual(event(status: .postponed).actionAvailability(at: now, reminderSet: false), none)
        XCTAssertEqual(event().actionAvailability(at: now, reminderSet: false, isArchived: true), none)
        XCTAssertEqual(event(date: "").actionAvailability(at: now, reminderSet: false), none)
    }

    func testAReminderAlreadySetStaysSoItCanBeCancelled() {
        XCTAssertEqual(
            event(status: .cancelled).actionAvailability(at: now, reminderSet: true),
            EventActionAvailability(calendar: false, reminder: true)
        )
        XCTAssertTrue(event(date: "2026-09-27T11:00:00Z").actionAvailability(at: now, reminderSet: true).reminder)
    }

    // MARK: - Reviews

    func testReviewsOpenOnceTheEventHasStarted() {
        XCTAssertNotNil(event().reviewsClosedCopy(at: now), "tonight's show has not started")
        XCTAssertNil(event(date: "2026-09-27T14:00:00Z").reviewsClosedCopy(at: now), "on right now")
        XCTAssertNil(event(date: "2026-09-20T14:00:00Z").reviewsClosedCopy(at: now), "over")
        XCTAssertNil(event().reviewsClosedCopy(at: now, isArchived: true))
        XCTAssertNotNil(event(date: "").reviewsClosedCopy(at: now), "no date")
        XCTAssertNotNil(event(date: "2026-09-20T14:00:00Z", status: .cancelled).reviewsClosedCopy(at: now))
    }

    func testAnUntimedEventOpensForReviewOnItsOwnDay() {
        // 19:31:58 CDT today, the no-time marker.
        XCTAssertNil(event(date: "2026-09-28T00:31:58Z").reviewsClosedCopy(at: now))
        XCTAssertNotNil(event(date: "2026-09-29T00:31:58Z").reviewsClosedCopy(at: now))
    }
}
