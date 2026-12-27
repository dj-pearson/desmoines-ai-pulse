import Foundation

/// Whether an event is still on: events.event_status, or the notice a source
/// types into the title ("Opera in the Park/CANCELLED"). A port of
/// supabase/functions/_shared/eventStatus.ts. EventStatusTests carries that
/// file's title cases, and src/lib/__tests__/iosEventStatusParity.test.ts
/// fails when one is missing there.
enum EventStatus: String, Codable, Hashable {
    case scheduled, cancelled, postponed

    /// "Cancelled", "Postponed", or nil for an event that is on.
    var label: String? {
        switch self {
        case .scheduled: return nil
        case .cancelled: return "Cancelled"
        case .postponed: return "Postponed"
        }
    }

    /// Shown beside `label`, so the state never rests on colour alone.
    var icon: String {
        switch self {
        case .scheduled: return "calendar"
        case .cancelled: return "xmark.circle.fill"
        case .postponed: return "calendar.badge.clock"
        }
    }

    /// The sentence the detail screen leads with, word for word from
    /// eventStatusNotice in src/lib/eventStatus.ts. It says "the date below",
    /// so it goes above the date.
    var notice: String? {
        switch self {
        case .scheduled:
            return nil
        case .cancelled:
            return "This event has been cancelled, according to its listing."
        case .postponed:
            return "This event has been postponed, according to its listing. The date below is the original one."
        }
    }

    // MARK: - Title notices

    private struct TitleNotice {
        let regex: NSRegularExpression
        let status: Int
        let title: Int
    }

    /// A notice is in capitals and set off by punctuation, or in brackets.
    /// Anything looser reads a show called "Cancelled: A Comedy" as called
    /// off. Same patterns, same order as TITLE_NOTICES.
    private static let titleNotices: [TitleNotice] = {
        let separator = #"(?:[:|]|/+|[-\u2013\u2014*]+)"#
        let patterns: [(pattern: String, ignoreCase: Bool, status: Int, title: Int)] = [
            (#"^\s*[\[(]\s*(cancell?ed|postponed)\s*[\])][\s:-]*(\S.*)$"#, true, 1, 2),
            (#"^\W*(CANCELL?ED|POSTPONED)\s*"# + separator + #"\s*(\w.*)$"#, false, 1, 2),
            (#"^(.*\S)\s*[\[(]\s*(cancell?ed|postponed)\s*[\])]\W*$"#, true, 2, 1),
            (#"^(.*\w\W*?)\s*"# + separator + #"\s*(CANCELL?ED|POSTPONED)\W*$"#, false, 2, 1),
        ]
        return patterns.compactMap { entry in
            guard let regex = try? NSRegularExpression(
                pattern: entry.pattern,
                options: entry.ignoreCase ? [.caseInsensitive] : []
            ) else { return nil }
            return TitleNotice(regex: regex, status: entry.status, title: entry.title)
        }
    }()

    /// The status a title announces, and the title without the notice.
    static func splitTitle(_ title: String) -> (status: EventStatus?, title: String) {
        let whole = NSRange(title.startIndex..., in: title)
        for notice in titleNotices {
            guard let match = notice.regex.firstMatch(in: title, range: whole),
                  let word = Range(match.range(at: notice.status), in: title),
                  let rest = Range(match.range(at: notice.title), in: title) else { continue }
            let status: EventStatus = title[word].lowercased() == "postponed" ? .postponed : .cancelled
            return (status, title[rest].trimmingCharacters(in: .whitespacesAndNewlines))
        }
        return (nil, title)
    }
}

// MARK: - Event

/// Which plan-making buttons an event screen or a Saved row offers.
struct EventActionAvailability: Equatable {
    let calendar: Bool
    let reminder: Bool
}

extension Event {
    /// The row's own column first, then its title, then "scheduled".
    var status: EventStatus {
        eventStatus ?? EventStatus.splitTitle(title).status ?? .scheduled
    }

    /// Cancelled or postponed: it is not happening on the date it shows.
    var isCalledOff: Bool { status != .scheduled }

    /// The event has ended. One rule for the whole app: `isOver`.
    func isPast(at now: Date = Date()) -> Bool { isOver(at: now) }

    /// The one short word a card, row or strip carries: "Cancelled" or
    /// "Postponed" when the event is off, else its urgency.
    func badgeLabel(at now: Date = Date()) -> String? {
        status.label ?? urgency(at: now)
    }

    /// Nothing new goes on the calendar, and no new reminder is offered, once
    /// the event is over or called off. A reminder that is already set stays,
    /// so it can be cancelled.
    func actionAvailability(
        at now: Date = Date(),
        reminderSet: Bool,
        isArchived: Bool = false
    ) -> EventActionAvailability {
        let canPlan = parsedDate != nil && !isArchived && !isCalledOff && !isPast(at: now)
        return EventActionAvailability(calendar: canPlan, reminder: canPlan || reminderSet)
    }

    /// Why a review can't be written yet, or nil when it can. The web opens
    /// reviews once the event has started (src/pages/EventDetails.tsx); an
    /// untimed event counts from the start of its Des Moines day, because its
    /// stored hour is a placeholder. A called-off event never took place.
    func reviewsClosedCopy(at now: Date = Date(), isArchived: Bool = false) -> String? {
        if isCalledOff { return "No reviews. This event was called off." }
        if isArchived || isPast(at: now) { return nil }
        let opens = parsedDate.map { hasSpecificTime ? $0 : DesMoinesTime.calendar.startOfDay(for: $0) }
        if let opens, opens <= now { return nil }
        return "No reviews yet. They open once the event has started."
    }
}
