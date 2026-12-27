import Foundation

/// The columns that say whether an event is on the lists, and where its page
/// should lead when it is not. A port of UnlistedRow / classifyUnlisted in
/// src/hooks/useEventBySlug.ts.
struct EventListing: Decodable, Equatable {
    let id: String
    var isMerged: Bool?
    var mergedInto: String?
    var isHidden: Bool?
    var archivedAt: String?

    enum CodingKeys: String, CodingKey {
        case id
        case isMerged = "is_merged"
        case mergedInto = "merged_into"
        case isHidden = "is_hidden"
        case archivedAt = "archived_at"
    }

    enum Verdict: Equatable {
        case visible
        /// A duplicate, folded into this other row.
        case merged(into: String)
        /// It happened, and the archive sweep retired it.
        case archived
        /// Hidden by a moderator, or merged with no survivor recorded.
        case gone
    }

    /// Hidden wins over everything else: a moderator's call is not overridden
    /// by the dedupe or archive sweeps.
    var verdict: Verdict {
        if isHidden == true { return .gone }
        if isMerged == true {
            guard let mergedInto, mergedInto != id else { return .gone }
            return .merged(into: mergedInto)
        }
        return archivedAt == nil ? .visible : .archived
    }

    /// Merge chains are short; this only stops a cycle in bad data.
    static let maxMergeHops = 3
}

/// A whole event row with its listing columns, read without the visibility
/// filters. `event` is nil when the row did not decode, which is not the same
/// as the row being gone.
struct EventListingRow: Decodable {
    let listing: EventListing
    let event: Event?

    init(listing: EventListing, event: Event?) {
        self.listing = listing
        self.event = event
    }

    init(from decoder: Decoder) throws {
        listing = try EventListing(from: decoder)
        event = try? Event(from: decoder)
    }
}
