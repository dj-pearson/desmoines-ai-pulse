import Foundation

/// How long an event runs, in Des Moines time. A port of eventRunLabel and
/// isRunningFromEarlierDay in src/lib/eventTiming.ts; EventTimingTests carries
/// the web's cases.
extension Event {
    /// The end as the moment it stops counting: a date-only end covers that
    /// whole day.
    private var runEnd: Date? {
        guard let end = explicitEnd else { return nil }
        let calendar = DesMoinesTime.calendar
        guard end == calendar.startOfDay(for: end) else { return end }
        return calendar.date(byAdding: .day, value: 1, to: end) ?? end
    }

    /// Started on an earlier Des Moines day and still on: day two of a
    /// festival. False for a called-off event.
    func isRunningFromEarlierDay(at now: Date) -> Bool {
        guard let start = parsedDate, explicitEnd != nil, !isCalledOff, !isOver(at: now) else { return false }
        return DesMoinesTime.dayKey(start) < DesMoinesTime.dayKey(now)
    }

    /// "Runs through Sun, Aug 23" once a multi-day run is under way,
    /// "Aug 13 - Aug 23" before it starts, "7:00 - 10:00 PM CT" for a timed
    /// single day. Nil with no end, an end before the start, or once over.
    func runLabel(at now: Date) -> String? {
        guard let start = parsedDate, let end = explicitEnd, let stop = runEnd, !isOver(at: now) else { return nil }

        let startDay = DesMoinesTime.dayKey(start)
        if DesMoinesTime.dayKey(end) > startDay {
            if startDay < DesMoinesTime.dayKey(now) {
                return "Runs through \(DesMoinesTime.words(end, "EEE, MMM d"))"
            }
            return "\(DesMoinesTime.words(start, "MMM d")) - \(DesMoinesTime.words(end, "MMM d"))"
        }

        // One day: a time range, only when both ends are real times.
        guard hasSpecificTime, stop == end, end > start else { return nil }
        let sameHalf = DesMoinesTime.words(start, "a") == DesMoinesTime.words(end, "a")
        let from = DesMoinesTime.words(start, sameHalf ? "h:mm" : "h:mm a")
        return "\(from) - \(DesMoinesTime.words(end, "h:mm a")) CT"
    }

    /// "Through Sun, Aug 23" for a run already under way, so its card doesn't
    /// lead with a start date that has gone by. Nil for everything else.
    func cardRunLabel(at now: Date) -> String? {
        guard isRunningFromEarlierDay(at: now), let end = explicitEnd else { return nil }
        return "Through \(DesMoinesTime.words(end, "EEE, MMM d"))"
    }

    // MARK: - Moved

    /// The Des Moines day this event was last listed on before it moved, as
    /// "Fri, Jan 9". Nil when it never moved, moved back, or is over or
    /// called off.
    func movedFromDay(at now: Date) -> String? {
        guard let start = parsedDate, !isCalledOff, !isOver(at: now),
              let last = EventDayRange.validDay(previousDays?.last),
              last != DesMoinesTime.dayKey(start),
              let day = EventDayRange(from: last, to: nil)?.window()?.start else { return nil }
        return DesMoinesTime.words(day, "EEE, MMM d")
    }
}
