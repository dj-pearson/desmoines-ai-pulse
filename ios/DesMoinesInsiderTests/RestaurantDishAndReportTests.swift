import XCTest
@testable import DesMoinesInsider

/// Rows of `search_dishes`: what decodes, what is shown and in what order.
final class RestaurantDishMatchTests: XCTestCase {

    /// Noon on Tue 2026-09-29 in Des Moines.
    private let noon = DesMoinesTime.calendar.date(from: DateComponents(year: 2026, month: 9, day: 29, hour: 12))!

    private func match(_ id: String, open: Bool = false, status: String? = nil, city: String? = nil) -> DishMatch {
        var r = Restaurant(id: id, name: id)
        r.status = status
        r.city = city
        if open {
            r.hoursJson = StoredHours(periods: [.init(open: .init(day: 2, hour: 11), close: .init(day: 2, hour: 22))])
        }
        return DishMatch(restaurant: r, dish: "Pho")
    }

    func testOpenPlacesComeFirstAndAtMostFiveShow() {
        let rows = [match("a"), match("b", open: true), match("c"), match("d", open: true), match("e"), match("f")]
        XCTAssertEqual(DishMatch.arranged(rows, areas: [], at: noon).map(\.id), ["b", "d", "a", "c", "e"])
    }

    func testShutPlacesAndOtherAreasAreLeftOut() {
        let rows = [
            match("shut", status: "temporarily_closed", city: "Ankeny"),
            match("dsm", city: "Des Moines"),
            match("ankeny", city: "Ankeny"),
        ]
        XCTAssertEqual(DishMatch.arranged(rows, areas: [], at: noon).map(\.id), ["dsm", "ankeny"])
        XCTAssertEqual(DishMatch.arranged(rows, areas: [.ankeny], at: noon).map(\.id), ["ankeny"])
    }

    func testDecoding() throws {
        let rows = try JSONDecoder().decode([DishMatch.Lossy].self, from: Data("""
        [{"restaurant_id":"r1","restaurant_data":{"id":"r1","name":"A Dong"},"item_name":"Pho","section_name":"Soup",
          "price":"12.50","captured_at":"2026-10-11T18:00:00Z","match_count":4},
         {"restaurant_id":"r2","restaurant_data":{"id":"r2","name":"Old Menu"},"item_name":"Pho","section_name":null,
          "price":null,"captured_at":null,"match_count":1},
         {"restaurant_id":"r3","item_name":"no restaurant"}]
        """.utf8)).compactMap(\.match)

        XCTAssertEqual(rows.map(\.id), ["r1", "r2"], "one unreadable row does not lose the rest")
        XCTAssertEqual(rows[0].price, "$12.50")
        XCTAssertEqual(rows[0].menuDateText, "menu from Oct 11, 2026")
        XCTAssertEqual(rows[0].moreText, "and 3 more")
        XCTAssertNil(rows[1].price, "no price is shown for an old menu")
        XCTAssertNil(rows[1].menuDateText)
        XCTAssertNil(rows[1].moreText)
    }

    func testPriceTextKeepsTheMenusWords() {
        XCTAssertEqual(DishMatch.priceText("Market Price"), "Market Price")
        XCTAssertEqual(DishMatch.priceText("$12-15"), "$12-15")
        XCTAssertNil(DishMatch.priceText("  "))
    }
}

/// "Has this place closed? Report it".
@MainActor
final class RestaurantClosureReportViewModelTests: XCTestCase {

    @MainActor
    private final class FakeReporter: RestaurantClosureReporting {
        var error: Error?
        private(set) var sent: [(id: String, note: String?)] = []

        func reportClosed(restaurantId: String, note: String?) async throws {
            sent.append((restaurantId, note))
            if let error { throw error }
        }
    }

    private struct ServerError: Error {
        let code: String?
        let message: String
    }

    private func viewModel(_ fake: FakeReporter) -> RestaurantClosureReportViewModel {
        RestaurantClosureReportViewModel(restaurant: Restaurant(id: "r1", name: "Zombie Burger"), service: fake)
    }

    func testASentReportSaysTheListingIsUnchanged() async {
        let fake = FakeReporter()
        let vm = viewModel(fake)
        vm.note = "  "
        await vm.send()
        XCTAssertTrue(vm.isSent)
        XCTAssertNil(fake.sent.first?.note, "a blank note is no note")
        XCTAssertEqual(
            vm.successText,
            "Thanks. We received your report and will check Zombie Burger. The listing hasn't been changed."
        )
        await vm.send()
        XCTAssertEqual(fake.sent.count, 1)
    }

    func testAFailureKeepsTheNote() async {
        let fake = FakeReporter()
        fake.error = URLError(.timedOut)
        let vm = viewModel(fake)
        vm.note = "Papered windows"
        await vm.send()
        XCTAssertFalse(vm.isSent)
        XCTAssertFalse(vm.isSending)
        XCTAssertEqual(vm.note, "Papered windows")
        XCTAssertEqual(vm.errorMessage, RestaurantClosureReportViewModel.failureText)
    }

    func testOnlyTheServersOwnLimitMessageIsShown() {
        typealias VM = RestaurantClosureReportViewModel
        XCTAssertEqual(
            VM.message(for: ServerError(code: "54000", message: "You already reported this restaurant today")),
            "You already reported this restaurant today"
        )
        XCTAssertEqual(VM.message(for: ServerError(code: "PGRST202", message: "Could not find the function")), VM.failureText)
        XCTAssertEqual(VM.message(for: ServerError(code: "42501", message: "permission denied")), VM.failureText)
        XCTAssertEqual(VM.message(for: ServerError(code: "54000", message: "")), VM.failureText)
    }

    func testTheNoteStopsAtTheLimit() {
        let vm = viewModel(FakeReporter())
        vm.note = String(repeating: "a", count: 600)
        XCTAssertEqual(vm.note.count, 500)
    }
}
