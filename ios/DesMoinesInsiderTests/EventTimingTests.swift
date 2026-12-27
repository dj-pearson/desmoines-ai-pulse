import XCTest
@testable import DesMoinesInsider

/// The run label shapes of src/lib/__tests__/eventTiming.test.ts, and the
/// "Moved from" line.
final class EventTimingTests: XCTestCase {

    private func at(_ iso: String) -> Date {
        // swiftlint:disable:next force_unwrapping
        ISO8601DateFormatter().date(from: iso)!
    }

    /// Thursday 2026-09-24 09:00 CDT.
    private var thursday: Date { at("2026-09-24T14:00:00Z") }

    private func event(_ date: String, end: String? = nil) -> Event {
        var e = Event(id: "e1", title: "Show", date: date)
        e.endDate = end
        return e
    }

    /// Tue Sep 22 10:00 CDT to Sun Sep 27 22:00 CDT.
    private var festival: Event { event("2026-09-22T15:00:00Z", end: "2026-09-28T03:00:00Z") }

    func testARunUnderWaySaysWhenItEnds() {
        XCTAssertEqual(festival.runLabel(at: thursday), "Runs through Sun, Sep 27")
        XCTAssertEqual(festival.cardRunLabel(at: thursday), "Through Sun, Sep 27")
        XCTAssertEqual(festival.runLabel(at: at("2026-09-27T17:00:00Z")), "Runs through Sun, Sep 27", "its last day")
    }

    func testARunNotStartedYetIsADateRange() {
        let monday = at("2026-09-21T14:00:00Z")
        XCTAssertEqual(festival.runLabel(at: monday), "Sep 22 - Sep 27")
        XCTAssertNil(festival.cardRunLabel(at: monday))
    }

    func testOneDayIsATimeRange() {
        XCTAssertEqual(
            event("2026-09-25T00:00:00Z", end: "2026-09-25T03:00:00Z").runLabel(at: thursday),
            "7:00 - 10:00 PM CT"
        )
        XCTAssertEqual(
            event("2026-09-24T16:00:00Z", end: "2026-09-24T19:00:00Z").runLabel(at: thursday),
            "11:00 AM - 2:00 PM CT"
        )
    }

    func testNothingWithoutAUsableEnd() {
        XCTAssertNil(event("2026-09-25T00:00:00Z").runLabel(at: thursday))
        XCTAssertNil(event("2026-09-25T00:00:00Z", end: "2026-09-20T00:00:00Z").runLabel(at: thursday))
        XCTAssertNil(event("2026-09-25T00:00:00Z", end: "2026-09-25T00:00:00Z").runLabel(at: thursday))
        XCTAssertNil(festival.runLabel(at: at("2026-09-29T00:00:00Z")), "over")
        XCTAssertNil(festival.cardRunLabel(at: at("2026-09-29T00:00:00Z")))
    }

    func testABareEndDateIsADesMoinesDate() {
        let fair = event("2026-09-22T15:00:00Z", end: "2026-09-27")
        XCTAssertEqual(fair.runLabel(at: thursday), "Runs through Sun, Sep 27")
        XCTAssertFalse(fair.isOver(at: at("2026-09-28T04:00:00Z")), "11 PM on the last day")
        XCTAssertTrue(fair.isOver(at: at("2026-09-28T05:00:00Z")), "midnight after it")
    }

    func testABareEndOnTheStartDayIsNotATimeRange() {
        let show = event("2026-09-25T00:00:00Z", end: "2026-09-24")
        XCTAssertNil(show.runLabel(at: thursday))
        XCTAssertFalse(show.isOver(at: thursday))
    }

    func testAnUntimedDayHasNoTimeRange() {
        // 19:31:58 CDT, the no-time marker.
        XCTAssertNil(event("2026-09-25T00:31:58Z", end: "2026-09-25T03:00:00Z").runLabel(at: thursday))
    }

    func testACancelledRunIsNotUnderWay() {
        var off = festival
        off.eventStatus = .cancelled
        XCTAssertNil(off.cardRunLabel(at: thursday))
    }

    func testTheCardDateLineNamesTheLastDayOfARunUnderWay() throws {
        let start = try XCTUnwrap(festival.parsedDate)
        XCTAssertEqual(festival.cardDateText(start, at: thursday), "Through Sun, Sep 27")
        XCTAssertNotEqual(festival.cardDateText(start, at: at("2026-09-21T14:00:00Z")), "Through Sun, Sep 27")
    }

    // MARK: - Moved from

    func testMovedFromNamesTheLastEarlierDay() {
        var e = event("2026-10-02T00:00:00Z") // Thu Oct 1, 19:00 CDT
        XCTAssertNil(e.movedFromDay(at: thursday), "never moved")
        e.previousDays = ["2026-09-24", "2026-09-26"]
        XCTAssertEqual(e.movedFromDay(at: thursday), "Sat, Sep 26")
        e.previousDays = ["2026-10-01"]
        XCTAssertNil(e.movedFromDay(at: thursday), "moved back to where it was")
        e.previousDays = ["2026-02-31"]
        XCTAssertNil(e.movedFromDay(at: thursday), "not a date")
        e.previousDays = ["2026-09-26"]
        XCTAssertNil(e.movedFromDay(at: at("2026-10-05T00:00:00Z")), "over")
        e.eventStatus = .cancelled
        XCTAssertNil(e.movedFromDay(at: thursday), "called off")
    }
}
