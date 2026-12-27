import Foundation
import Supabase

/// What one event category has collected from this account in the last 90
/// days: the activity For You is ranked by. One row of get_my_taste_signals().
struct TasteSignal: Decodable, Identifiable, Equatable {
    enum Direction: Equatable { case more, less }

    /// As stored. Empty for events that have no category.
    let category: String
    let likes: Int
    let boosts: Int
    let opens: Int
    let skips: Int
    let saves: Int
    let views: Int
    let direction: Direction

    var id: String { category }

    init(
        category: String, likes: Int = 0, boosts: Int = 0, opens: Int = 0,
        skips: Int = 0, saves: Int = 0, views: Int = 0, direction: Direction = .more
    ) {
        self.category = category
        self.likes = likes
        self.boosts = boosts
        self.opens = opens
        self.skips = skips
        self.saves = saves
        self.views = views
        self.direction = direction
    }

    private enum CodingKeys: String, CodingKey {
        case category, likes, boosts, opens, skips, saves, views, direction
    }

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        func count(_ key: CodingKeys) throws -> Int { try c.decodeIfPresent(Int.self, forKey: key) ?? 0 }
        category = try c.decodeIfPresent(String.self, forKey: .category) ?? ""
        likes = try count(.likes)
        boosts = try count(.boosts)
        opens = try count(.opens)
        skips = try count(.skips)
        saves = try count(.saves)
        views = try count(.views)
        direction = try c.decodeIfPresent(String.self, forKey: .direction) == "less" ? .less : .more
    }

    var name: String {
        category.trimmingCharacters(in: .whitespaces).isEmpty ? "Other events" : category
    }

    /// "Music: 6 likes, 2 saves", or "Showing you less Sports: 4 skips". The
    /// row is this sentence, for the eye and for VoiceOver alike.
    var sentence: String {
        let counts = countPhrases
        let subject = direction == .less ? "Showing you less \(name)" : name
        return counts.isEmpty ? subject : "\(subject): \(counts.joined(separator: ", "))"
    }

    /// Every count above zero, with what decided the direction first.
    private var countPhrases: [String] {
        let positive = [
            Self.phrase(boosts, "boost"), Self.phrase(likes, "like"), Self.phrase(saves, "save"),
            Self.phrase(opens, "open"), Self.phrase(views, "view"),
        ]
        let skipped = [Self.phrase(skips, "skip")]
        return (direction == .less ? skipped + positive : positive + skipped).compactMap { $0 }
    }

    private static func phrase(_ count: Int, _ noun: String) -> String? {
        guard count > 0 else { return nil }
        return "\(count) \(noun)\(count == 1 ? "" : "s")"
    }
}

@MainActor
protocol TasteSignalsStoring {
    func fetch() async throws -> [TasteSignal]
    /// nil forgets every category. Events without one are "", never nil.
    func forget(category: String?) async throws
}

/// "What Shapes Your Picks": the signals behind For You, and taking them back.
///
/// The server functions ship separately. Until they exist `isAvailable` stays
/// false and Settings shows no link; nothing else depends on them.
@MainActor
@Observable
final class TasteSignalsService {
    static let shared = TasteSignalsService()

    enum State: Equatable { case loading, loaded, failed }

    private(set) var isAvailable = false
    private(set) var state: State = .loading
    private(set) var signals: [TasteSignal] = []
    private(set) var errorMessage: String?

    private var didCheck = false
    /// Bumped by reset(), so an answer for the last account is dropped.
    private var generation = 0
    private let store: TasteSignalsStoring
    private let refreshPicks: () async -> Void

    init(
        store: TasteSignalsStoring = SupabaseTasteSignalsStore(),
        refreshPicks: @escaping () async -> Void = { await ForYouService.shared.signalsChanged() }
    ) {
        self.store = store
        self.refreshPicks = refreshPicks
    }

    /// Asked when Settings opens. The answer holds for the session, except a
    /// failure that says nothing either way (offline), which is asked again.
    func checkAvailability() async {
        guard !didCheck else { return }
        await load()
    }

    func load() async {
        let ranFor = generation
        if signals.isEmpty { state = .loading }
        do {
            let rows = try await store.fetch()
            guard ranFor == generation else { return }
            signals = rows
            state = .loaded
            isAvailable = true
            didCheck = true
        } catch {
            guard ranFor == generation else { return }
            state = .failed
            if ForYouService.isMissingFunctionError(error) {
                isAvailable = false
                didCheck = true
            } else {
                AppLogger.network.warning("Taste signals load failed: \(error.localizedDescription)")
            }
        }
    }

    func remove(_ signal: TasteSignal) async {
        await forget(
            category: signal.category,
            keeping: signals.filter { $0.id != signal.id },
            failure: "Couldn't remove \(signal.name). It still counts. Try again."
        )
    }

    func clearAll() async {
        await forget(category: nil, keeping: [], failure: "Couldn't clear your signals. They still count. Try again.")
    }

    func clearError() { errorMessage = nil }

    /// Optimistic: the row goes at once and comes back if the server says no.
    private func forget(category: String?, keeping rest: [TasteSignal], failure: String) async {
        let ranFor = generation
        let removed = signals.enumerated().filter { !rest.contains($0.element) }
        guard !removed.isEmpty else { return }
        signals = rest
        errorMessage = nil
        do {
            try await store.forget(category: category)
        } catch {
            guard ranFor == generation else { return }
            // Put back only what this call took, at its old place: another
            // removal may have finished meanwhile.
            for (index, signal) in removed where !signals.contains(where: { $0.id == signal.id }) {
                signals.insert(signal, at: min(index, signals.count))
            }
            errorMessage = failure
            return
        }
        guard ranFor == generation else { return }
        await refreshPicks()
    }

    /// The next account has its own signals.
    func reset() {
        generation += 1
        signals = []
        state = .loading
        errorMessage = nil
        didCheck = false
        isAvailable = false
    }
}

@MainActor
struct SupabaseTasteSignalsStore: TasteSignalsStoring {
    nonisolated init() {}

    func fetch() async throws -> [TasteSignal] {
        guard let supabase = SupabaseService.shared.client else { throw AuthService.AuthError.notConfigured }
        return try await supabase.rpc("get_my_taste_signals").execute().value
    }

    func forget(category: String?) async throws {
        guard let supabase = SupabaseService.shared.client else { throw AuthService.AuthError.notConfigured }
        struct Params: Encodable {
            let p_category: String?
            /// Sent as an explicit null: "all" is what null means here.
            func encode(to encoder: Encoder) throws {
                var c = encoder.container(keyedBy: CodingKeys.self)
                try c.encode(p_category, forKey: .p_category)
            }
            enum CodingKeys: String, CodingKey { case p_category }
        }
        try await supabase.rpc("forget_taste_signal", params: Params(p_category: category)).execute()
    }
}
