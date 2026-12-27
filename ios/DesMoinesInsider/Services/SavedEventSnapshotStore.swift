import Foundation

/// What each saved event looked like when this account last saw it, so the
/// Saved tab can say what has changed. On the device only.
///
/// One entry for one account: the next account to sign in starts empty, and
/// signing out or deleting the account clears it.
@MainActor
final class SavedEventSnapshotStore {
    static let shared = SavedEventSnapshotStore()

    private struct Stored: Codable {
        let account: String
        var snapshots: [String: SavedEventSnapshot]
    }

    private static let key = "savedEventSnapshots_v1"
    private let defaults: UserDefaults

    init(defaults: UserDefaults = .standard) {
        self.defaults = defaults
    }

    /// The "Changed" group after a load. A load that could not read which
    /// events are saved (nil `savedIds`) may hold only part of the list, so it
    /// changes nothing: the group stays as it was and nothing is stored.
    func updates(
        after rows: [Event], savedIds: Set<String>?, account: String,
        previous: [SavedEventUpdate], now: Date = Date()
    ) -> [SavedEventUpdate] {
        guard let savedIds else { return previous }
        return updates(for: rows, account: account, savedIds: savedIds, now: now)
    }

    /// Stores events not seen before and compares nothing. For rows already in
    /// memory, which can be older than what the detail screen just showed.
    func remember(_ events: [Event], account: String) {
        var snapshots = load(account)
        for event in events where snapshots[event.id] == nil {
            snapshots[event.id] = SavedEventSnapshot(event: event)
        }
        save(snapshots, account)
    }

    /// Compares rows just read from the server with what was last seen. An
    /// event seen for the first time is stored and reports nothing. A changed
    /// one keeps its old snapshot until `acknowledge`, so the change is still
    /// there after the app closes. Past events are left out.
    ///
    /// - Parameter savedIds: every saved id, to forget the ones no longer saved.
    private func updates(
        for events: [Event], account: String, savedIds: Set<String>, now: Date
    ) -> [SavedEventUpdate] {
        var snapshots = load(account)
        snapshots = snapshots.filter { savedIds.contains($0.key) }
        var updates: [SavedEventUpdate] = []
        for event in events {
            let current = SavedEventSnapshot(event: event)
            guard let seen = snapshots[event.id] else {
                snapshots[event.id] = current
                continue
            }
            let changes = SavedEventChange.diff(old: seen, new: current)
            if changes.isEmpty {
                snapshots[event.id] = seen.filled(from: current)
            } else if !event.isOver(at: now) {
                updates.append(SavedEventUpdate(event: event, changes: changes))
            }
        }
        save(snapshots, account)
        return updates
    }

    /// The user has seen these rows as they are now. An event with no snapshot
    /// is not a saved one, and is not added.
    func acknowledge(_ events: [Event], account: String) {
        var snapshots = load(account)
        for event in events where snapshots[event.id] != nil {
            snapshots[event.id] = SavedEventSnapshot(event: event)
        }
        save(snapshots, account)
    }

    func clear() {
        defaults.removeObject(forKey: Self.key)
    }

    // MARK: - Storage

    private func load(_ account: String) -> [String: SavedEventSnapshot] {
        guard let data = defaults.data(forKey: Self.key),
              let stored = try? JSONDecoder().decode(Stored.self, from: data),
              stored.account == account else { return [:] }
        return stored.snapshots
    }

    private func save(_ snapshots: [String: SavedEventSnapshot], _ account: String) {
        guard let data = try? JSONEncoder().encode(Stored(account: account, snapshots: snapshots)) else { return }
        defaults.set(data, forKey: Self.key)
    }
}
