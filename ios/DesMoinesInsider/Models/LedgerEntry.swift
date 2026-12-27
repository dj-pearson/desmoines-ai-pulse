import Foundation

/// One place that was announced, opened or closed: a row of the
/// `restaurant_ledger` function. `dateBasis` says what the date means, and the
/// text built here never claims more than that.
struct LedgerEntry: Identifiable, Codable, Hashable {
    enum Kind: String, Codable, CaseIterable, Identifiable {
        case opened, closed, announced

        var id: String { rawValue }

        var title: String {
            switch self {
            case .opened: return "Opened"
            case .closed: return "Closed"
            case .announced: return "On the way"
            }
        }
    }

    let entryId: String
    let kind: Kind
    /// Nil for an announcement that has no page here yet.
    var restaurantId: String?
    let name: String
    var cuisine: String?
    var city: String?
    var location: String?
    var latitude: Double?
    var longitude: Double?
    /// "yyyy-MM-dd". Nil when only a season was announced.
    var eventDate: String?
    var expectedTimeframe: String?
    /// expected, timeframe, opening_date, google_open, google_closed or
    /// marked_closed.
    var dateBasis: String?
    var sourceUrl: String?

    /// A place that was announced and then opened is two pieces of news.
    var id: String { "\(entryId):\(kind.rawValue)" }

    private enum CodingKeys: String, CodingKey {
        case kind, name, cuisine, city, location, latitude, longitude
        case entryId = "entry_id"
        case restaurantId = "restaurant_id"
        case eventDate = "event_date"
        case expectedTimeframe = "expected_timeframe"
        case dateBasis = "date_basis"
        case sourceUrl = "source_url"
    }

    /// One unreadable row, or a kind this version does not know, must not
    /// lose the rest.
    struct Lossy: Decodable {
        let entry: LedgerEntry?
        init(from decoder: Decoder) throws {
            entry = try? LedgerEntry(from: decoder)
        }
    }

    // MARK: - Text

    /// The web's ledgerLine (src/lib/restaurantLedger.ts): "Opened Dec 3",
    /// "Open by Dec 3", "Marked closed Dec 5", "Opening Jan 12, 2027" or
    /// "Opening Summer 2027".
    func dateText(at date: Date) -> String {
        let day = RestaurantOpenings.dayText(eventDate, at: date)
        switch kind {
        case .announced:
            // Only a saved copy can hold a date that has since passed.
            if RestaurantOpenings.isStale(openingDate: eventDate, timeframe: expectedTimeframe, at: date) {
                return RestaurantOpenings.label(openingDate: eventDate, timeframe: expectedTimeframe, at: date)
            }
            return (day ?? expectedTimeframe).map { "Opening \($0)" } ?? "Announced"
        case .opened:
            guard let day else { return "Opened" }
            // Google first listed it as open that day; it may have opened before.
            return dateBasis == "google_open" ? "Open by \(day)" : "Opened \(day)"
        case .closed:
            return day.map { "Marked closed \($0)" } ?? "Closed"
        }
    }

    /// "Thai, Ankeny", from the parts that are present.
    var detailText: String? {
        let parts = [cuisine, city ?? location].compactMap { $0 }.filter { !$0.isEmpty }
        return parts.isEmpty ? nil : parts.joined(separator: ", ")
    }

    var sourceLink: URL? { sourceUrl.flatMap { $0.safeWebURL } }

    /// Who says so: "Google Maps", the site's name, or that nobody wrote it down.
    var sourceText: String {
        if dateBasis == "google_open" || dateBasis == "google_closed" { return "Source: Google Maps" }
        if let host = sourceLink?.host?.lowercased() {
            return "Source: \(host.hasPrefix("www.") ? String(host.dropFirst(4)) : host)"
        }
        return "No source recorded"
    }

    // MARK: - What the list shows

    func isIn(_ areas: [LocationArea]) -> Bool {
        areas.isEmpty || areas.contains {
            $0.containsRestaurant(city: city, location: location, latitude: latitude, longitude: longitude)
        }
    }

    struct Section: Identifiable, Equatable {
        let title: String
        let entries: [LedgerEntry]
        var id: String { title }
    }

    /// What happened, by month, then what is on the way. The server's order is
    /// kept inside each section.
    static func sections(_ entries: [LedgerEntry], kind: Kind?, areas: [LocationArea]) -> [Section] {
        let shown = entries.filter { (kind == nil || $0.kind == kind) && $0.isIn(areas) }
        var months: [(title: String, entries: [LedgerEntry])] = []
        for entry in shown where entry.kind != .announced {
            let title = RestaurantOpenings.monthText(entry.eventDate) ?? "Date not known"
            if let index = months.firstIndex(where: { $0.title == title }) {
                months[index].entries.append(entry)
            } else {
                months.append((title, [entry]))
            }
        }
        let coming = shown.filter { $0.kind == .announced }
        return months.map { Section(title: $0.title, entries: $0.entries) }
            + (coming.isEmpty ? [] : [Section(title: Kind.announced.title, entries: coming)])
    }
}
