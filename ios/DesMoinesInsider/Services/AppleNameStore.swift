import Foundation

/// The name on an Apple credential. Apple sends it once, on the first
/// authorization, and never again.
struct AppleName: Codable, Equatable {
    var givenName: String?
    var familyName: String?

    init?(givenName: String?, familyName: String?) {
        let given = ProfileViewModel.nilIfBlank(givenName ?? "")
        let family = ProfileViewModel.nilIfBlank(familyName ?? "")
        guard given != nil || family != nil else { return nil }
        self.givenName = given
        self.familyName = family
    }

    /// The blanks this name can fill. Whatever is already on the profile is
    /// the user's and stays.
    func patch(for profile: UserProfile?) -> ProfilePatch {
        var patch = ProfilePatch()
        if let givenName, ProfileViewModel.nilIfBlank(profile?.firstName ?? "") == nil {
            patch.firstName = .some(givenName)
        }
        if let familyName, ProfileViewModel.nilIfBlank(profile?.lastName ?? "") == nil {
            patch.lastName = .some(familyName)
        }
        return patch
    }
}

/// Keeps that name, by Apple user id, until it is on the profile.
@MainActor
final class AppleNameStore {
    static let key = "apple_names_v1"
    private let secrets: SecretStoring

    init(secrets: SecretStoring = KeychainService.shared) {
        self.secrets = secrets
    }

    func save(_ name: AppleName, for appleUserId: String) {
        var names = all
        names[appleUserId] = name
        write(names)
    }

    func name(for appleUserId: String) -> AppleName? { all[appleUserId] }

    func remove(_ appleUserId: String) {
        var names = all
        guard names.removeValue(forKey: appleUserId) != nil else { return }
        write(names)
    }

    /// Fills the blanks once the profile is known, then forgets the name. A
    /// failed write keeps it for the next launch; a failed profile load is
    /// not evidence of a blank name, so nothing is written on one.
    func apply(
        appleUserId: String?,
        profile: UserProfile?,
        state: ProfileLoadState,
        save: (ProfilePatch) async throws -> Void
    ) async {
        guard let appleUserId, let name = name(for: appleUserId),
              state == .loaded || state == .missing else { return }
        let patch = name.patch(for: profile)
        guard !patch.isEmpty else {
            remove(appleUserId)
            return
        }
        do {
            try await save(patch)
            remove(appleUserId)
        } catch {
            AppLogger.auth.warning("Could not save the name from Apple; will retry at next launch")
        }
    }

    private var all: [String: AppleName] {
        guard let text = secrets.loadString(key: Self.key) else { return [:] }
        return (try? JSONDecoder().decode([String: AppleName].self, from: Data(text.utf8))) ?? [:]
    }

    private func write(_ names: [String: AppleName]) {
        guard !names.isEmpty else {
            secrets.delete(key: Self.key)
            return
        }
        guard let data = try? JSONEncoder().encode(names) else { return }
        secrets.saveString(key: Self.key, value: String(decoding: data, as: UTF8.self))
    }
}
