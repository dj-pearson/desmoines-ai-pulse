import Foundation

/// What a pending reminder was scheduled for, read back from the notification
/// itself so it survives a relaunch and needs no store of its own.
struct StoredReminder: Equatable {
    let eventId: String
    let title: String?
    /// Nil on a reminder set by an app version that did not record it.
    let start: Date?
    let hasSpecificTime: Bool
    let venue: String?

    private enum Key {
        static let eventId = "eventId"
        static let title = "title"
        static let start = "start"
        static let hasSpecificTime = "hasSpecificTime"
        static let venue = "venue"
    }

    init(eventId: String, title: String?, start: Date?, hasSpecificTime: Bool, venue: String?) {
        self.eventId = eventId
        self.title = title
        self.start = start
        self.hasSpecificTime = hasSpecificTime
        self.venue = venue
    }

    init(event: Event) {
        self.init(
            eventId: event.id, title: event.title, start: event.parsedDate,
            hasSpecificTime: event.hasSpecificTime, venue: event.venue
        )
    }

    init?(userInfo: [AnyHashable: Any]) {
        guard let eventId = userInfo[Key.eventId] as? String else { return nil }
        self.init(
            eventId: eventId,
            title: userInfo[Key.title] as? String,
            start: DateParser.parse(userInfo[Key.start] as? String),
            hasSpecificTime: userInfo[Key.hasSpecificTime] as? Bool ?? true,
            venue: userInfo[Key.venue] as? String
        )
    }

    /// Property-list values only: a notification's userInfo accepts nothing else.
    var userInfo: [String: Any] {
        var info: [String: Any] = [Key.eventId: eventId, Key.hasSpecificTime: hasSpecificTime]
        info[Key.title] = title
        info[Key.start] = start.map { DateParser.toISO($0) }
        info[Key.venue] = venue
        return info
    }
}

/// What the server says about a reminder's event now.
enum ReminderEventState {
    /// The row to follow: the event itself, or the one it was merged into.
    case found(Event)
    /// Retired as past by the archive sweep.
    case archived
    /// Answered, and confirmed off the site: hidden, deleted, or merged with
    /// no survivor.
    case gone
    /// Not answered: offline, a timeout, or a row that did not decode.
    case unknown

    /// Follows merges from `id` through `rows`, everything the read returned.
    static func resolve(_ id: String, in rows: [String: EventListingRow]) -> ReminderEventState {
        var current = id
        for _ in 0...EventListing.maxMergeHops {
            guard let row = rows[current] else { return .gone }
            switch row.listing.verdict {
            case .visible: return row.event.map { .found($0) } ?? .unknown
            case .archived: return .archived
            case .gone: return .gone
            case .merged(let survivor): current = survivor
            }
        }
        return .unknown
    }
}

enum ReminderAction: Equatable {
    case keep
    case reschedule
    case cancel(Reason)

    enum Reason: Equatable {
        case calledOff(EventStatus)
        case over
        case gone
    }
}

/// One reminder that no longer matched its event, and what was done.
struct ReminderChange: Equatable {
    let eventId: String
    let title: String
    /// Reads after the title or alone: "Moved to Sat, Jan 10 at 5:00 PM.
    /// Reminder updated."
    let text: String

    /// The one line shown for everything a check changed, or nil for nothing.
    /// `namingEvent` is false on the event's own screen, which has its title.
    static func summary(_ changes: [ReminderChange], namingEvent: Bool = true) -> String? {
        guard let first = changes.first else { return nil }
        if changes.count > 1 { return "\(changes.count) of your reminders changed" }
        return namingEvent ? "\(first.title): \(first.text)" : first.text
    }
}

enum EventReminder {
    /// What to do with a pending reminder. Pure.
    ///
    /// A request that failed is always `keep`: an hour late beats never. A
    /// reminder with no recorded start is rescheduled once, which records it.
    static func action(stored: StoredReminder, current: ReminderEventState, now: Date) -> ReminderAction {
        switch current {
        case .unknown: return .keep
        case .gone: return .cancel(.gone)
        case .archived: return .cancel(.over)
        case .found(let event):
            if event.isCalledOff { return .cancel(.calledOff(event.status)) }
            if event.isOver(at: now) { return .cancel(.over) }
            // No date any more: nothing to move it to, and nothing that says
            // it is off.
            guard let start = event.parsedDate else { return .keep }
            guard let storedStart = stored.start else { return .reschedule }
            let unchanged = stored.eventId == event.id
                && abs(storedStart.timeIntervalSince(start)) < 1
                && stored.hasSpecificTime == event.hasSpecificTime
                && samePlace(stored.venue, event.venue)
            return unchanged ? .keep : .reschedule
        }
    }

    /// The same venue, ignoring case and spacing.
    static func samePlace(_ a: String?, _ b: String?) -> Bool {
        normalized(a) == normalized(b)
    }

    private static func normalized(_ s: String?) -> String {
        (s ?? "").lowercased().split(whereSeparator: \.isWhitespace).joined(separator: " ")
    }

    // MARK: - Words

    /// "Sat, Jan 10 at 5:00 PM", or the day alone when no time is published.
    static func when(_ start: Date, hasSpecificTime: Bool) -> String {
        DesMoinesTime.words(start, hasSpecificTime ? "EEE, MMM d 'at' h:mm a" : "EEE, MMM d")
    }

    static func cancelled(_ reason: ReminderAction.Reason) -> String {
        switch reason {
        case .calledOff(let status): return "\(status.label ?? "Called off"). Reminder removed."
        case .over: return "Already over. Reminder removed."
        case .gone: return "No longer listed. Reminder removed."
        }
    }

    /// What a reschedule tells the user, or nil when nothing they were told
    /// has changed (an old reminder that only gained its record).
    static func rescheduled(stored: StoredReminder, to event: Event) -> String? {
        guard let storedStart = stored.start, let start = event.parsedDate else { return nil }
        let when = when(start, hasSpecificTime: event.hasSpecificTime)
        if abs(storedStart.timeIntervalSince(start)) >= 1 || stored.hasSpecificTime != event.hasSpecificTime {
            let timeSet = !stored.hasSpecificTime && event.hasSpecificTime
                && DesMoinesTime.dayKey(storedStart) == DesMoinesTime.dayKey(start)
            return "\(timeSet ? "Time set for" : "Moved to") \(when). Reminder updated."
        }
        if !samePlace(stored.venue, event.venue), let venue = event.venue, !venue.isEmpty {
            return "Now at \(venue). Reminder updated."
        }
        return nil
    }

    /// The new start leaves no time for a reminder.
    static func tooLate(_ event: Event) -> String {
        guard let start = event.parsedDate else { return "Reminder removed." }
        return "Now \(when(start, hasSpecificTime: event.hasSpecificTime)), too soon for a reminder. It was removed."
    }
}
