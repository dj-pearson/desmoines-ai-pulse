import Foundation

/// The event a web link leads to, and whether it is a past one.
struct EventLookup {
    let event: Event
    /// Retired by the archive sweep: shown as a past event.
    let isArchived: Bool
}

/// A row in one of the candidate reads: what a slug is derived from, plus
/// where the row leads when the lists no longer show it.
struct EventLinkCandidate {
    let candidate: EventSlug.Candidate
    let listing: EventListing
}

/// The reads the resolver needs. EventsService is the real one; tests keep the
/// rows in memory.
protocol EventLinkSource: Sendable {
    /// Rows the slug could name: its day and one either side, or by title for
    /// a slug with no date. `listed` false asks for the merged and archived
    /// rows instead, never hidden ones.
    func linkCandidates(slug: String, listed: Bool) async throws -> [EventLinkCandidate]
    /// Rows that were once on this Des Moines day and have moved. Nil when the
    /// server has no previous_days column yet.
    func movedCandidates(from day: String, listed: Bool) async throws -> [EventLinkCandidate]?
    /// The visible row, or nil when there is none.
    func visibleEvent(id: String) async throws -> Event?
    func fetchArchivedEvent(id: String) async throws -> Event?
    /// The row's listing columns, whatever they say, or nil for no such row.
    func fetchListing(id: String) async throws -> EventListing?
}

/// Opens a web event link the way the site does: a port of fetchEventBySlug in
/// src/hooks/useEventBySlug.ts. A failed read throws, so the screen can offer a
/// retry; only a completed look that found nothing returns nil.
struct EventLinkResolver {
    let source: EventLinkSource

    /// A UUID or a web slug.
    func resolve(_ link: String) async throws -> EventLookup? {
        if UUID(uuidString: link) != nil {
            if let event = try await source.visibleEvent(id: link) { return EventLookup(event: event, isArchived: false) }
            return try await resolveUnlisted(try await source.fetchListing(id: link))
        }

        let listed = pick(link, from: try await source.linkCandidates(slug: link, listed: true))
        let unlisted = listed == nil
            ? pick(link, from: try await source.linkCandidates(slug: link, listed: false))
            : nil

        // Only a row whose link this is outranks one known to have had it. The
        // other matches are guesses ("the one show that day whose title shares
        // a word"), and would hand a moved event's link to another event.
        if !isExact(link, listed ?? unlisted), let moved = try await resolveMoved(link) { return moved }

        if let listed, let event = try await source.visibleEvent(id: listed.listing.id) {
            return EventLookup(event: event, isArchived: false)
        }
        return try await resolveUnlisted(unlisted?.listing)
    }

    /// The event that used to be on this slug's day and has moved.
    private func resolveMoved(_ slug: String) async throws -> EventLookup? {
        guard let day = EventSlug.movedFromDay(slug),
              let listed = try await source.movedCandidates(from: day, listed: true) else { return nil }
        // Listed rows first: a merged copy must not answer for the event.
        if let moved = pickMoved(slug, from: listed) {
            return try await source.visibleEvent(id: moved.listing.id).map { EventLookup(event: $0, isArchived: false) }
        }
        let unlisted = try await source.movedCandidates(from: day, listed: false) ?? []
        return try await resolveUnlisted(pickMoved(slug, from: unlisted)?.listing)
    }

    /// Where a row off the lists leads: its survivor, a past event, or nowhere.
    private func resolveUnlisted(_ row: EventListing?) async throws -> EventLookup? {
        var row = row
        for _ in 0..<EventListing.maxMergeHops {
            guard case .merged(let survivor)? = row?.verdict else { break }
            if let event = try await source.visibleEvent(id: survivor) { return EventLookup(event: event, isArchived: false) }
            row = try await source.fetchListing(id: survivor)
        }
        guard let row, row.verdict == .archived else { return nil }
        return try await source.fetchArchivedEvent(id: row.id).map { EventLookup(event: $0, isArchived: true) }
    }

    // MARK: - Picking

    private func pick(_ slug: String, from rows: [EventLinkCandidate]) -> EventLinkCandidate? {
        guard let match = EventSlug.pick(slug, from: rows.map(\.candidate)) else { return nil }
        return rows.first { $0.listing.id == match.id }
    }

    private func pickMoved(_ slug: String, from rows: [EventLinkCandidate]) -> EventLinkCandidate? {
        guard let match = EventSlug.pickMoved(slug, from: rows.map(\.candidate)) else { return nil }
        return rows.first { $0.listing.id == match.id }
    }

    private func isExact(_ slug: String, _ row: EventLinkCandidate?) -> Bool {
        guard let row else { return false }
        return EventSlug.slug(title: row.candidate.title, start: row.candidate.start) == slug
    }
}
