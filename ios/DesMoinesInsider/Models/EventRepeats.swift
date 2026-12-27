import Foundation

/// A feed with its repeating events folded.
struct FoldedEvents {
    let events: [Event]
    /// Kept row id -> the later Des Moines days (yyyy-MM-dd) folded into it.
    let laterDays: [String: [String]]
    /// How many rows went into another card.
    let foldedCount: Int
}

/// One card per repeating event. A port of foldRepeats and moreDatesLabel in
/// src/components/events/eventsHubQuery.ts; EventRepeatsTests carries the
/// web's cases.
enum EventRepeats {
    /// What makes two rows the same show: its name, without a status notice,
    /// and its place. Nil without both, and such a row never folds.
    static func key(_ event: Event) -> String? {
        let title = EventSlug.titleSlug(EventStatus.splitTitle(event.title).title)
        let venue = (event.venue ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        let place = EventSlug.titleSlug(venue.isEmpty ? event.location : venue)
        return title.isEmpty || place.isEmpty ? nil : "\(title)|\(place)"
    }

    /// The first row stays and later rows with the same name and place on
    /// another Des Moines day fold into it. Two rows on one day are separate
    /// showtimes and both stay. A called-off row never folds and never hides
    /// a night that is on, and a paid listing is never folded away.
    static func fold(_ events: [Event]) -> FoldedEvents {
        var kept: [Event] = []
        var first: [String: (id: String, day: String)] = [:]
        var laterDays: [String: [String]] = [:]
        for event in events {
            guard let key = Self.key(event),
                  let start = event.startInstant,
                  !event.isActivelySponsored,
                  !event.isCalledOff else {
                kept.append(event)
                continue
            }
            let day = DesMoinesTime.dayKey(start)
            guard let head = first[key], head.day != day else {
                if first[key] == nil { first[key] = (event.id, day) }
                kept.append(event)
                continue
            }
            if laterDays[head.id]?.contains(day) != true {
                laterDays[head.id, default: []].append(day)
            }
        }
        return FoldedEvents(events: kept, laterDays: laterDays, foldedCount: events.count - kept.count)
    }

    /// "+3 more dates: Jan 14, Jan 21, Jan 28", naming three at most.
    static func moreDatesLabel(_ days: [String]) -> String {
        let named = days.prefix(3).compactMap { day in
            EventDayRange(from: day, to: nil)?.window().map { DesMoinesTime.words($0.start, "MMM d") }
        }
        return "+\(days.count) more \(days.count == 1 ? "date" : "dates"): "
            + named.joined(separator: ", ")
            + (days.count > named.count ? " and more" : "")
    }

    /// The rows that are `event` on another date, from a loose title search.
    /// Uses the fold's own key, so what the card folded is what detail lists.
    /// The web matches the title alone here, which would call a trivia night
    /// at another bar one of this one's dates. With no place to compare, a
    /// title is not enough to say two rows are the same show.
    static func otherDates(of event: Event, in rows: [Event], now: Date) -> [Event] {
        guard let key = Self.key(event) else { return [] }
        return rows.filter { $0.id != event.id && Self.key($0) == key && !$0.isOver(at: now) }
    }
}
