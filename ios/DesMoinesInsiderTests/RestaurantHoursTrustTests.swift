import XCTest
@testable import DesMoinesInsider

/// Where hours and ratings came from, how old they are, and the days when the
/// usual hours cannot be trusted. Every date is fixed.
final class RestaurantHoursTrustTests: XCTestCase {

    private func central(_ year: Int, _ month: Int, _ day: Int, _ hour: Int = 12) -> Date {
        DesMoinesTime.calendar.date(from: DateComponents(year: year, month: month, day: day, hour: hour))!
    }

    private func iso(_ date: Date) -> String { ISO8601DateFormatter().string(from: date) }

    /// Every day 11:00-22:00.
    private func daily(source: String? = nil, fetchedAt: String? = nil, setAt: String? = nil) -> StoredHours {
        StoredHours(
            periods: (0...6).map { .init(open: .init(day: $0, hour: 11), close: .init(day: $0, hour: 22)) },
            source: source, fetchedAt: fetchedAt, setAt: setAt
        )
    }

    // MARK: - Trust line

    func testOwnerHours() {
        let now = central(2026, 12, 20)
        let dated = daily(source: "owner", setAt: "2026-12-01T18:00:00.000Z")
        XCTAssertEqual(HoursTrust.trustLine(hours: dated, at: now), "Hours from the owner, updated Dec 1, 2026")
        XCTAssertEqual(HoursTrust.trustLine(hours: daily(source: "owner"), at: now), "Hours from the owner")
    }

    func testGoogleHoursAt30And31Days() {
        let checked = central(2026, 11, 2)
        let hours = daily(source: "google-places", fetchedAt: iso(checked))
        XCTAssertEqual(
            HoursTrust.trustLine(hours: hours, at: checked.addingTimeInterval(30 * 86_400)),
            "Hours from Google, checked Nov 2, 2026"
        )
        XCTAssertEqual(
            HoursTrust.trustLine(hours: hours, at: checked.addingTimeInterval(30 * 86_400 + 3_600)),
            "Hours from Google, checked Nov 2, 2026",
            "the thirtieth day is still inside the limit"
        )
        XCTAssertEqual(
            HoursTrust.trustLine(hours: hours, at: checked.addingTimeInterval(31 * 86_400)),
            "Hours last checked Nov 2, 2026, call ahead"
        )
    }

    func testNothingIsClaimedWithoutADateASourceOrPeriods() {
        let now = central(2026, 12, 20)
        XCTAssertNil(HoursTrust.trustLine(hours: daily(source: "google-places", fetchedAt: "last week"), at: now))
        XCTAssertNil(HoursTrust.trustLine(hours: daily(source: "google-places"), at: now))
        XCTAssertNil(HoursTrust.trustLine(hours: daily(fetchedAt: "2026-12-19T18:00:00Z"), at: now), "source not recorded")
        XCTAssertNil(HoursTrust.trustLine(hours: StoredHours(source: "owner"), at: now))
        XCTAssertNil(HoursTrust.trustLine(hours: nil, at: now))
    }

    // MARK: - Holidays

    func testHolidays() {
        XCTAssertEqual(HoursTrust.holidayName(on: central(2027, 1, 1)), "New Year's Day")
        XCTAssertEqual(HoursTrust.holidayName(on: central(2027, 3, 28)), "Easter Sunday")
        XCTAssertEqual(HoursTrust.holidayName(on: central(2026, 4, 5)), "Easter Sunday")
        XCTAssertEqual(HoursTrust.holidayName(on: central(2027, 7, 4)), "Fourth of July")
        XCTAssertEqual(HoursTrust.holidayName(on: central(2026, 11, 26)), "Thanksgiving")
        XCTAssertEqual(HoursTrust.holidayName(on: central(2027, 11, 25)), "Thanksgiving")
        XCTAssertEqual(HoursTrust.holidayName(on: central(2026, 12, 24)), "Christmas Eve")
        XCTAssertEqual(HoursTrust.holidayName(on: central(2026, 12, 25)), "Christmas Day")
        XCTAssertNil(HoursTrust.holidayName(on: central(2026, 12, 26)))
        XCTAssertNil(HoursTrust.holidayName(on: central(2026, 11, 19)))
    }

    func testAHolidayIsADesMoinesDay() throws {
        // 11:30 PM on December 31 in Des Moines, already January 1 in UTC.
        let date = try XCTUnwrap(ISO8601DateFormatter().date(from: "2027-01-01T05:30:00Z"))
        XCTAssertNil(HoursTrust.holidayName(on: date))
        XCTAssertEqual(HoursTrust.holidayName(on: date.addingTimeInterval(3600)), "New Year's Day")
    }

    func testAnOpenPlaceOnAHolidayIsNotPromised() {
        var r = Restaurant(id: "r1", name: "Name")
        r.hoursJson = daily()
        let newYear = central(2027, 1, 1)
        XCTAssertTrue(r.openStatus(at: newYear).isOpen, "the evaluation itself is unchanged")
        XCTAssertEqual(r.hoursLine(at: newYear), "Holiday hours, call ahead")
        XCTAssertEqual(
            r.detailHoursLine(at: newYear),
            "Usual hours: open until 10 PM. New Year's Day hours not confirmed, call ahead."
        )
        XCTAssertTrue(r.cardAccessibilityLabel(at: newYear).contains("Holiday hours, call ahead"))
        XCTAssertEqual(r.statusPill(at: newYear)?.text, "Holiday hours, call ahead")
        XCTAssertNotNil(HoursTrust.openNowNotice(at: newYear))

        // Closed on the holiday by its usual hours, and open on a plain day.
        XCTAssertEqual(r.hoursLine(at: central(2027, 1, 1, 23)), r.openStatus(at: central(2027, 1, 1, 23)).line)
        XCTAssertEqual(r.detailHoursLine(at: central(2027, 1, 2)), "Open until 10 PM")
        XCTAssertNil(HoursTrust.openNowNotice(at: central(2027, 1, 2)))
    }

    /// A place that opens at 4 PM is not promised at breakfast on Christmas
    /// either, on a card, a pill, VoiceOver or the detail line.
    func testAPlaceThatOpensLaterOnAHolidayIsNotPromised() {
        var r = Restaurant(id: "r1", name: "Name")
        r.hoursJson = StoredHours(periods: (0...6).map {
            .init(open: .init(day: $0, hour: 16), close: .init(day: $0, hour: 22))
        })
        let christmasMorning = central(2026, 12, 25, 9)
        XCTAssertEqual(r.openStatus(at: christmasMorning), .closed(nextOpensAt: "4 PM"), "the evaluation itself is unchanged")
        XCTAssertEqual(r.hoursLine(at: christmasMorning), "Holiday hours, call ahead")
        XCTAssertEqual(r.statusPill(at: christmasMorning)?.text, "Holiday hours, call ahead")
        XCTAssertTrue(r.cardAccessibilityLabel(at: christmasMorning).contains("Holiday hours, call ahead"))
        XCTAssertEqual(
            r.detailHoursLine(at: christmasMorning),
            "Usual hours: closed, opens 4 PM. Christmas Day hours not confirmed, call ahead."
        )

        // Over for the day, and an ordinary morning: the usual line.
        XCTAssertEqual(r.hoursLine(at: central(2026, 12, 25, 23)), "Closed, opens tomorrow 4 PM")
        XCTAssertEqual(r.hoursLine(at: central(2026, 12, 23, 9)), "Closed, opens 4 PM")

        // Not open on this weekday, so the holiday changes nothing.
        r.hoursJson = StoredHours(periods: [.init(open: .init(day: 6, hour: 16), close: .init(day: 6, hour: 22))])
        XCTAssertEqual(r.hoursLine(at: christmasMorning), "Closed, opens tomorrow 4 PM")

        // Shut, whatever the hours say.
        r.hoursJson = daily()
        r.businessStatus = "CLOSED_TEMPORARILY"
        XCTAssertNil(r.unconfirmedHoliday(at: christmasMorning))
        XCTAssertEqual(r.hoursLine(at: christmasMorning), "Closed")
    }

    // MARK: - Decoding and rating

    func testProvenanceDecodesAndIsOptional() throws {
        let full = try JSONDecoder().decode(Restaurant.self, from: Data("""
        {"id":"r1","name":"Place","rating":4.6,"google_review_count":1312,"google_rating_checked_at":"2026-12-20T18:00:00+00:00",
         "description_source":"google","writeup_generated_at":"2026-11-21T18:00:00Z","geo_generated_at":"2026-11-21T18:00:00Z",
         "hours_json":{"source":"google-places","fetchedAt":"2026-12-20T18:00:00.000Z","periods":[]}}
        """.utf8))
        XCTAssertEqual(full.hoursJson?.source, "google-places")
        XCTAssertEqual(full.hoursJson?.fetchedAt, "2026-12-20T18:00:00.000Z")
        XCTAssertEqual(full.ratingSourceText, "4.6 on Google, 1,312 reviews")
        XCTAssertEqual(full.ratingCheckedText, "checked Dec 20, 2026")
        XCTAssertEqual(full.descriptionSource, "google")

        let bare = try JSONDecoder().decode(Restaurant.self, from: Data(
            #"{"id":"r1","name":"Place","rating":4.6,"hours_json":{"source":7,"periods":[]}}"#.utf8
        ))
        XCTAssertNil(bare.hoursJson?.source)
        XCTAssertEqual(bare.ratingSourceText, "4.6 on Google")
        XCTAssertNil(bare.ratingCheckedText)
        XCTAssertNil(Restaurant(id: "r2", name: "Unrated").ratingSourceText)
    }
}
