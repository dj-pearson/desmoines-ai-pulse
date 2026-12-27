import Foundation

/// "Has this place closed? Report it" on the restaurant detail screen.
///
/// report_restaurant_closed takes a report from anyone, signed in or not,
/// limits each reporter, and changes nothing on the listing. The copy says so.
@MainActor
@Observable
final class RestaurantClosureReportViewModel {
    static let noteLimit = 500
    static let failureText = "We couldn't send that. Please try again in a minute."

    var note = "" {
        didSet {
            if note.count > Self.noteLimit { note = String(note.prefix(Self.noteLimit)) }
        }
    }
    private(set) var isSending = false
    private(set) var isSent = false
    private(set) var errorMessage: String?

    let restaurantName: String
    private let restaurantId: String
    private let service: RestaurantClosureReporting

    init(restaurant: Restaurant, service: RestaurantClosureReporting = RestaurantsService.shared) {
        restaurantId = restaurant.id
        restaurantName = restaurant.name
        self.service = service
    }

    var successText: String {
        "Thanks. We received your report and will check \(restaurantName). The listing hasn't been changed."
    }

    /// Sends the report. A failure keeps the note so it can be sent again.
    func send() async {
        guard !isSending, !isSent else { return }
        isSending = true
        errorMessage = nil
        defer { isSending = false }
        let text = note.trimmingCharacters(in: .whitespacesAndNewlines)
        do {
            try await service.reportClosed(restaurantId: restaurantId, note: text.isEmpty ? nil : text)
            isSent = true
        } catch {
            errorMessage = Self.message(for: error)
        }
    }

    /// 54000 is the function's own limit ("You already reported this
    /// restaurant today"), written to be read. Anything else, a backend
    /// without the function included, gets one plain sentence.
    static func message(for error: Error) -> String {
        let fields = RestaurantsService.serverError(error)
        if fields.code == "54000", let message = fields.message, !message.isEmpty { return message }
        return failureText
    }
}
