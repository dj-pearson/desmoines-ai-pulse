import XCTest
@testable import DesMoinesInsider

/// IOS-DD-RESTAURANTS-06 / 11 / 12: lifecycle status, the local guide's
/// content rules, and the card's VoiceOver label.
final class RestaurantLifecycleTests: XCTestCase {

    private func row(status: String? = nil, business: String? = nil) -> Restaurant {
        var r = Restaurant(id: "r1", name: "Name")
        r.status = status
        r.businessStatus = business
        return r
    }

    // MARK: - Lifecycle

    func testStatusStringsMap() {
        XCTAssertEqual(row(status: "open").lifecycle, .open)
        XCTAssertEqual(row(status: "newly_opened").lifecycle, .newlyOpened)
        XCTAssertEqual(row(status: "opening_soon").lifecycle, .openingSoon)
        XCTAssertEqual(row(status: "announced").lifecycle, .openingSoon)
        XCTAssertEqual(row(status: "coming_soon").lifecycle, .openingSoon)
        XCTAssertEqual(row(status: "closed").lifecycle, .closedPermanently)
        XCTAssertEqual(row(status: "permanently_closed").lifecycle, .closedPermanently)
        XCTAssertEqual(row(status: "closed_permanently").lifecycle, .closedPermanently)
        XCTAssertEqual(row(status: "temporarily_closed").lifecycle, .closedTemporarily)
        XCTAssertEqual(row(status: "closed_temporarily").lifecycle, .closedTemporarily)
    }

    func testNilStatusIsOpen() {
        XCTAssertEqual(row().lifecycle, .open)
    }

    func testBusinessStatusBeatsStatus() {
        XCTAssertEqual(row(status: "newly_opened", business: "CLOSED_PERMANENTLY").lifecycle, .closedPermanently)
        XCTAssertEqual(row(status: "open", business: "CLOSED_TEMPORARILY").lifecycle, .closedTemporarily)
    }

    private func central(_ year: Int, _ month: Int, _ day: Int, _ hour: Int = 12) -> Date {
        DesMoinesTime.calendar.date(from: DateComponents(year: year, month: month, day: day, hour: hour))!
    }

    private func opening(_ date: String?, _ timeframe: String? = nil) -> Restaurant {
        var r = row(status: "opening_soon")
        r.openingDate = date
        r.openingTimeframe = timeframe
        return r
    }

    func testOpeningLabel() {
        let september = central(2026, 9, 1)
        XCTAssertEqual(opening("2026-10-12").openingLabel(at: september), "Opens Oct 12")
        XCTAssertEqual(opening(nil, "Late fall").openingLabel(at: september), "Late fall")
        XCTAssertEqual(opening(nil).openingLabel(at: september), "Opening soon")
        XCTAssertEqual(opening("not a date").openingLabel(at: september), "Opening soon")
    }

    func testAnOpeningNextYearNamesTheYear() {
        XCTAssertEqual(opening("2027-02-03").openingLabel(at: central(2026, 12, 20)), "Opens Feb 3, 2027")
    }

    func testAPassedOpeningIsAnnouncedNotPromised() {
        let r = opening("2026-10-12")
        // The day itself still reads as an opening, to its last hour in
        // Des Moines.
        XCTAssertEqual(r.openingLabel(at: central(2026, 10, 12, 23)), "Opens Oct 12")
        XCTAssertEqual(r.openingLabel(at: central(2026, 10, 13, 0)), "Announced for Oct 12, not confirmed")
        XCTAssertEqual(r.openingLabel(at: central(2027, 1, 5)), "Announced for Oct 12, 2026, not confirmed")
        XCTAssertEqual(r.lifecycleLabel(at: central(2026, 12, 1)), "Announced for Oct 12, not confirmed")
        XCTAssertTrue(r.cardAccessibilityLabel(at: central(2026, 12, 1)).contains("Announced for Oct 12, not confirmed"))
    }

    func testATimeframeNamingAPastYearIsNotConfirmed() {
        XCTAssertEqual(opening(nil, "Summer 2025").openingLabel(at: central(2026, 3, 1)), "Announced Summer 2025, not confirmed")
        XCTAssertEqual(opening(nil, "Summer 2026").openingLabel(at: central(2026, 12, 1)), "Summer 2026")
    }

    // MARK: - Shut

    func testIsShutCoversBothClosedStatesOnly() {
        XCTAssertTrue(row(status: "closed").isShut)
        XCTAssertTrue(row(business: "CLOSED_PERMANENTLY").isShut)
        XCTAssertTrue(row(status: "temporarily_closed").isShut)
        XCTAssertTrue(row(business: "CLOSED_TEMPORARILY").isShut)
        XCTAssertFalse(row(status: "open").isShut)
        XCTAssertFalse(row(status: "newly_opened").isShut)
        XCTAssertFalse(row(status: "opening_soon").isShut)
        XCTAssertFalse(row().isShut)
    }

    // MARK: - Text and its source

    func testAIText() {
        let now = central(2026, 12, 20)
        var r = row()
        r.description = "Their words."
        r.aiWriteup = "Our draft."
        XCTAssertEqual(r.aboutText, "Their words.", "the write-up is never the About text")
        XCTAssertEqual(r.visibleWriteup(at: now), "Our draft.", "undated text is shown")
        XCTAssertEqual(RestaurantCopy.generatedLine(nil), "Generation date not recorded")

        r.writeupGeneratedAt = "2026-11-21T18:00:00Z"
        XCTAssertEqual(RestaurantCopy.generatedLine(r.writeupGeneratedAt), "Generated Nov 21, 2026")
        XCTAssertNotNil(r.visibleWriteup(at: now))
    }

    func testAITextIsHiddenAfterAYear() {
        let written = central(2025, 12, 20)
        let iso = ISO8601DateFormatter().string(from: written)
        var r = row()
        r.aiWriteup = "Our draft."
        r.writeupGeneratedAt = iso
        r.geoGeneratedAt = iso
        XCTAssertNotNil(r.visibleWriteup(at: written.addingTimeInterval(365 * 86_400)))
        XCTAssertTrue(r.showsLocalGuide(at: written.addingTimeInterval(365 * 86_400)))
        XCTAssertNil(r.visibleWriteup(at: written.addingTimeInterval(366 * 86_400)))
        XCTAssertFalse(r.showsLocalGuide(at: written.addingTimeInterval(366 * 86_400)))
    }

    func testAShutPlaceShowsNoAIText() {
        let now = central(2026, 12, 20)
        var r = row(status: "temporarily_closed")
        r.aiWriteup = "Our draft."
        r.description = "Drafted too."
        r.descriptionSource = "ai"
        XCTAssertNil(r.visibleWriteup(at: now))
        XCTAssertFalse(r.showsLocalGuide(at: now))
        XCTAssertNil(r.aboutText)
        r.descriptionSource = "restaurant"
        XCTAssertEqual(r.aboutText, "Drafted too.")
    }

    func testSourceLabels() {
        XCTAssertEqual(RestaurantCopy.sourceLabel("google"), "From Google")
        XCTAssertEqual(RestaurantCopy.sourceLabel("restaurant"), "From the restaurant")
        XCTAssertEqual(RestaurantCopy.sourceLabel("editor"), "From our editors")
        XCTAssertEqual(RestaurantCopy.sourceLabel("ai"), "AI-assisted")
        XCTAssertNil(RestaurantCopy.sourceLabel(nil))
        XCTAssertNil(RestaurantCopy.sourceLabel("crawler"))
    }

    // MARK: - Local guide

    func testLocalGuideFactsAreTrimmedAndCapped() {
        var r = row()
        r.geoKeyFacts = ["  One ", "", nil, "Two", "3", "4", "5", "6", "7"]
        XCTAssertEqual(RestaurantLocalGuide.facts(for: r), ["One", "Two", "3", "4", "5", "6"])
    }

    func testLocalGuideHasContent() {
        XCTAssertFalse(RestaurantLocalGuide.hasContent(row()))
        var r = row()
        r.geoSummary = "A burger bar."
        XCTAssertTrue(RestaurantLocalGuide.hasContent(r))
        r.geoSummary = "   "
        XCTAssertFalse(RestaurantLocalGuide.hasContent(r))
    }

    // MARK: - Card label

    func testUnratedRowLabelHasNoNoRating() {
        var r = row()
        r.city = "Des Moines"
        XCTAssertEqual(r.cardAccessibilityLabel, "Name, Des Moines")
    }

    func testRatedModerateRowLabel() {
        var r = row()
        r.city = "Des Moines"
        r.cuisine = "American"
        r.priceRange = "$$"
        r.rating = 4.5
        let label = r.cardAccessibilityLabel
        XCTAssertTrue(label.contains("moderate"))
        XCTAssertTrue(label.contains("rated 4.5"))
        XCTAssertEqual(label, "Name, American, moderate, rated 4.5, Des Moines")
    }

    func testClosedRowLabelSaysSo() {
        var r = row(business: "CLOSED_PERMANENTLY")
        r.city = "Ankeny"
        XCTAssertEqual(r.cardAccessibilityLabel, "Name, Permanently closed, Ankeny")
    }
}
