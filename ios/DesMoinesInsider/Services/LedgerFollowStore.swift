import Foundation

/// The areas whose openings and closings someone follows, and which entries
/// they have already seen. Kept on this phone only; nothing is sent.
///
/// Seen entries are stored by id, not as a last-visit date: an opening can be
/// entered weeks after its opening date, and a date would call it old news.
@MainActor
@Observable
final class LedgerFollowStore {
    static let shared = LedgerFollowStore()

    private static let areasKey = "dining_ledger_follow_v1"
    private static let seenKey = "dining_ledger_seen_v1"

    /// LocationArea raw values. Empty follows every area; nil follows nothing.
    private(set) var areas: Set<String>?
    private(set) var seen: Set<String>

    private let defaults: UserDefaults

    init(defaults: UserDefaults = .standard) {
        self.defaults = defaults
        areas = defaults.stringArray(forKey: Self.areasKey).map(Set.init)
        seen = Set(defaults.stringArray(forKey: Self.seenKey) ?? [])
    }

    /// Follows `areas` in place of any earlier choice. What is on screen now
    /// counts as seen, so only later changes are new.
    func follow(_ areas: Set<String>, alreadySeen ids: [String]) {
        self.areas = areas
        defaults.set(areas.sorted(), forKey: Self.areasKey)
        markSeen(ids)
    }

    /// Replaces the list, so ids that left the ledger do not pile up.
    func markSeen(_ ids: [String]) {
        guard areas != nil else { return }
        seen = Set(ids)
        defaults.set(ids, forKey: Self.seenKey)
    }

    func unfollow() {
        areas = nil
        seen = []
        defaults.removeObject(forKey: Self.areasKey)
        defaults.removeObject(forKey: Self.seenKey)
    }
}
