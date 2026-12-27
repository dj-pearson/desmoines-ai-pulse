import Foundation

/// Labels for places that have not opened yet, a port of openingLabel and
/// isStaleUpcoming in src/lib/restaurantOpenings.ts with the date injected.
///
/// Nothing clears an `opening_soon` status when the day passes, so a place
/// announced for October read as "Opens Oct 12" in December, which is next
/// October. A passed date is printed as what was announced, not confirmed.
enum RestaurantOpenings {
    private static func formatter(_ format: String) -> DateFormatter {
        let f = DateFormatter()
        f.locale = Locale(identifier: "en_US_POSIX")
        f.timeZone = DesMoinesTime.timeZone
        f.dateFormat = format
        return f
    }

    private static let isoDay = formatter("yyyy-MM-dd")
    private static let shortDay = formatter("MMM d")
    private static let longDay = formatter("MMM d, yyyy")

    /// The Des Moines day an opening_date names, as "yyyy-MM-dd". A bare date
    /// is taken as written; only a full timestamp is converted.
    static func openingDay(_ raw: String?) -> String? {
        guard let value = raw?.trimmingCharacters(in: .whitespacesAndNewlines), !value.isEmpty else { return nil }
        let head = String(value.prefix(10))
        if value.count > 10, let instant = DateParser.parse(value) { return isoDay.string(from: instant) }
        return isoDay.date(from: head) == nil ? nil : head
    }

    /// The first four-digit year in "Summer 2025" or "late 2026".
    static func timeframeYear(_ timeframe: String?) -> Int? {
        guard let timeframe,
              let range = timeframe.range(of: #"\b(19|20)\d{2}\b"#, options: .regularExpression) else { return nil }
        return Int(timeframe[range])
    }

    /// An upcoming opening that time has overtaken: its date is behind us, or
    /// it has no date and its timeframe names a past year.
    static func isStale(openingDate: String?, timeframe: String?, at date: Date) -> Bool {
        let today = isoDay.string(from: date)
        if let day = openingDay(openingDate) { return day < today }
        guard let year = timeframeYear(timeframe), let thisYear = Int(today.prefix(4)) else { return false }
        return year < thisYear
    }

    static func label(openingDate: String?, timeframe: String?, at date: Date) -> String {
        let stale = isStale(openingDate: openingDate, timeframe: timeframe, at: date)
        if let day = openingDay(openingDate), let parsed = isoDay.date(from: day) {
            let sameYear = day.prefix(4) == isoDay.string(from: date).prefix(4)
            let shown = (sameYear ? shortDay : longDay).string(from: parsed)
            return stale ? "Announced for \(shown), not confirmed" : "Opens \(shown)"
        }
        if let timeframe = timeframe?.trimmingCharacters(in: .whitespacesAndNewlines), !timeframe.isEmpty {
            return stale ? "Announced \(timeframe), not confirmed" : timeframe
        }
        return "Opening soon"
    }
}
