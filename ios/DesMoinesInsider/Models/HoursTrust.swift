import Foundation

/// Where a restaurant's hours and rating came from, and how old they are.
///
/// Pure, with the date passed in, so every case can be tested. The open or
/// closed evaluation in RestaurantHours is untouched: hours_json is a weekly
/// pattern and says nothing about a holiday, so on one the app says that
/// rather than claim a place is open.
enum HoursTrust {
    /// Google hours checked longer ago than this say so and ask for a call.
    static let freshDays = 30

    /// "Dec 20, 2026" in Des Moines.
    private static let dayFormatter: DateFormatter = {
        let f = DateFormatter()
        f.locale = Locale(identifier: "en_US_POSIX")
        f.timeZone = DesMoinesTime.timeZone
        f.dateFormat = "MMM d, yyyy"
        return f
    }()

    static func dayText(_ date: Date) -> String {
        dayFormatter.string(from: date)
    }

    /// The dated line under the hours, or nil when nothing true can be said:
    /// no periods, a source nobody recorded, or Google hours with no readable
    /// date.
    static func trustLine(hours: StoredHours?, at date: Date) -> String? {
        guard let hours, !hours.periods.isEmpty else { return nil }
        let source = hours.source?.trimmingCharacters(in: .whitespaces).lowercased() ?? ""
        if source == "owner" {
            guard let set = DateParser.parse(hours.setAt) else { return "Hours from the owner" }
            return "Hours from the owner, updated \(dayText(set))"
        }
        guard source.hasPrefix("google"), let checked = DateParser.parse(hours.fetchedAt) else { return nil }
        // Whole days, as the web counts them (src/lib/hoursTrust.ts).
        let age = (date.timeIntervalSince(checked) / 86_400).rounded(.down)
        return age <= Double(freshDays)
            ? "Hours from Google, checked \(dayText(checked))"
            : "Hours last checked \(dayText(checked)), call ahead"
    }

    // MARK: - Holidays

    /// The holiday on `date`'s Des Moines calendar day, for the days when
    /// restaurants most often keep other hours.
    static func holidayName(on date: Date) -> String? {
        let parts = DesMoinesTime.calendar.dateComponents([.year, .month, .day, .weekday], from: date)
        guard let year = parts.year, let month = parts.month, let day = parts.day else { return nil }
        switch (month, day) {
        case (1, 1): return "New Year's Day"
        case (7, 4): return "Fourth of July"
        case (12, 24): return "Christmas Eve"
        case (12, 25): return "Christmas Day"
        default: break
        }
        // The fourth Thursday of November is always the 22nd to the 28th.
        if month == 11, parts.weekday == 5, (22...28).contains(day) { return "Thanksgiving" }
        let easter = easterSunday(year: year)
        if month == easter.month, day == easter.day { return "Easter Sunday" }
        return nil
    }

    /// Gregorian Easter (the anonymous Meeus/Jones/Butcher computation).
    static func easterSunday(year: Int) -> (month: Int, day: Int) {
        let a = year % 19
        let b = year / 100
        let c = year % 100
        let d = b / 4
        let e = b % 4
        let f = (b + 8) / 25
        let g = (b - f + 1) / 3
        let h = (19 * a + b - d - g + 15) % 30
        let i = c / 4
        let k = c % 4
        let l = (32 + 2 * e + 2 * i - h - k) % 7
        let m = (a + 11 * h + 22 * l) / 451
        let n = h + l - 7 * m + 114
        return (n / 31, n % 31 + 1)
    }

    /// One notice for a list filtered by Open Now, or nil on an ordinary day.
    static func openNowNotice(at date: Date) -> String? {
        holidayName(on: date).map { "Today is \($0). Open Now goes by usual hours, so call ahead." }
    }
}

extension Restaurant {
    static let holidayHoursText = "Holiday hours, call ahead"

    /// The holiday whose hours nobody has confirmed, when the usual hours
    /// would say this place is open now or opens later today. Nil on other
    /// days, for a closed place, and once the day's usual hours are over.
    func unconfirmedHoliday(at date: Date) -> String? {
        guard openStatus(at: date).isOpen || opensLaterToday(at: date) else { return nil }
        return HoursTrust.holidayName(on: date)
    }

    private func opensLaterToday(at date: Date) -> Bool {
        RestaurantHours.opensLaterToday(hours: hoursJson, businessStatus: businessStatus, lifecycle: status, at: date)
    }

    /// One short hours line for a card, a badge or shared text: the usual
    /// status, or the holiday caution in place of an "Open" or an "opens 5 PM".
    func hoursLine(at date: Date = .now) -> String? {
        if unconfirmedHoliday(at: date) != nil { return Self.holidayHoursText }
        return openStatus(at: date).line
    }

    /// The longer line for the detail screen.
    func detailHoursLine(at date: Date) -> String? {
        guard let line = openStatus(at: date).line else { return nil }
        guard let holiday = unconfirmedHoliday(at: date) else { return line }
        return "Usual hours: \(line.prefix(1).lowercased())\(line.dropFirst()). \(holiday) hours not confirmed, call ahead."
    }

    /// "4.6 on Google, 312 reviews", or "4.6 on Google" when the count was
    /// never read. Nil without a rating.
    var ratingSourceText: String? {
        guard let rating else { return nil }
        let base = "\(String(format: "%.1f", rating)) on Google"
        guard let count = googleReviewCount, count > 0 else { return base }
        let shown = count.formatted(.number.locale(Locale(identifier: "en_US")))
        return "\(base), \(shown) review\(count == 1 ? "" : "s")"
    }

    /// "checked Dec 20, 2026", or nil when the date is missing or unreadable.
    var ratingCheckedText: String? {
        DateParser.parse(googleRatingCheckedAt).map { "checked \(HoursTrust.dayText($0))" }
    }
}
