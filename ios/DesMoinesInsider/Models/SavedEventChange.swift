import Foundation

/// What a saved event looked like when the user last saw it.
struct SavedEventSnapshot: Codable, Equatable {
    let title: String
    var start: Date?
    var hasSpecificTime: Bool
    var venue: String?
    let status: EventStatus

    init(title: String, start: Date?, hasSpecificTime: Bool, venue: String?, status: EventStatus) {
        self.title = title
        self.start = start
        self.hasSpecificTime = hasSpecificTime
        self.venue = venue
        self.status = status
    }

    init(event: Event) {
        self.init(
            title: event.title, start: event.parsedDate, hasSpecificTime: event.hasSpecificTime,
            venue: event.venue, status: event.status
        )
    }

    /// Fills in what was not known before. A venue appearing on a row that had
    /// none is not a change, but without this the next real one would be
    /// compared with a blank and missed. Everything else stays as last seen,
    /// so small shifts still add up to one that is reported.
    func filled(from new: SavedEventSnapshot) -> SavedEventSnapshot {
        var filled = self
        if filled.start == nil {
            filled.start = new.start
            filled.hasSpecificTime = new.hasSpecificTime
        }
        if (filled.venue ?? "").trimmingCharacters(in: .whitespaces).isEmpty { filled.venue = new.venue }
        return filled
    }
}

/// One thing that changed about a saved event since it was last seen.
enum SavedEventChange: Equatable {
    case cancelled
    case postponed
    case backOn
    /// To another Des Moines day.
    case movedDay(from: Date, to: Date)
    /// The same day, half an hour or more earlier or later.
    case newTime(from: Date, to: Date)
    case timeAnnounced(Date)
    case newVenue(String)

    /// Smaller shifts are a venue tidying its listing, not news.
    static let minTimeShift: TimeInterval = 30 * 60

    /// Oldest seen to newest, so an event that changed twice reads as one
    /// change. Pure.
    static func diff(old: SavedEventSnapshot, new: SavedEventSnapshot) -> [SavedEventChange] {
        // Once it is off, where and when it was going to be is not news.
        switch new.status {
        case .cancelled: return old.status == .cancelled ? [] : [.cancelled]
        case .postponed: return old.status == .postponed ? [] : [.postponed]
        case .scheduled: break
        }

        var changes: [SavedEventChange] = old.status == .scheduled ? [] : [.backOn]
        if let from = old.start, let to = new.start {
            if DesMoinesTime.dayKey(from) != DesMoinesTime.dayKey(to) {
                changes.append(.movedDay(from: from, to: to))
            } else if new.hasSpecificTime && !old.hasSpecificTime {
                changes.append(.timeAnnounced(to))
            } else if new.hasSpecificTime && old.hasSpecificTime,
                      abs(to.timeIntervalSince(from)) >= minTimeShift {
                changes.append(.newTime(from: from, to: to))
            }
        }
        let venues = [old.venue, new.venue].map { ($0 ?? "").trimmingCharacters(in: .whitespacesAndNewlines) }
        if !venues[0].isEmpty, !venues[1].isEmpty, !EventReminder.samePlace(venues[0], venues[1]) {
            changes.append(.newVenue(venues[1]))
        }
        return changes
    }

    var text: String {
        func day(_ date: Date) -> String { DesMoinesTime.words(date, "EEE, MMM d") }
        func time(_ date: Date) -> String { DesMoinesTime.words(date, "h:mm a") }
        switch self {
        case .cancelled: return "Cancelled"
        case .postponed: return "Postponed"
        case .backOn: return "Back on"
        case .movedDay(let from, let to): return "Moved from \(day(from)) to \(day(to))"
        case .newTime(let from, let to): return "Now at \(time(to)), was \(time(from))"
        case .timeAnnounced(let at): return "Time announced: \(time(at))"
        case .newVenue(let venue): return "Now at \(venue)"
        }
    }
}

/// A saved event with changes the user has not seen.
struct SavedEventUpdate: Identifiable {
    let event: Event
    let changes: [SavedEventChange]

    var id: String { event.id }

    /// "Moved from Fri, Jan 9 to Sat, Jan 10. Now at Noce"
    var text: String { changes.map(\.text).joined(separator: ". ") }
}
