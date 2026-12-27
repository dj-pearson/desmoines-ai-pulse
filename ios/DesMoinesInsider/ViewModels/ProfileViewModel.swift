import Foundation
import UIKit

/// ViewModel for the profile/settings screen.
@MainActor
@Observable
final class ProfileViewModel {
    var firstName = ""
    var lastName = ""
    var email = ""
    var phone = ""
    var location = ""
    /// Interest ids (InterestCatalog), never display strings.
    var selectedInterests: Set<String> = []

    /// What the form held when it was last loaded from the profile. Save is
    /// only enabled when something differs (IOS-DD-ACCOUNT-09).
    struct Snapshot: Equatable {
        var firstName = ""
        var lastName = ""
        var phone = ""
        var location = ""
        var interests: Set<String> = []
    }
    private(set) var savedSnapshot = Snapshot()

    /// Whose details the form holds. nil means nobody's: the profile has not
    /// loaded (or failed to), so there is nothing to compare an edit with and
    /// Save stays off.
    private(set) var loadedUserId: String?

    var isDirty: Bool { !pendingChanges.isEmpty }

    /// The form belongs to the signed-in account and can be edited.
    var canEdit: Bool { loadedUserId != nil && UserID.same(loadedUserId, auth.signedInUserId) }
    var canSave: Bool { canEdit && isDirty && !isSaving }
    var didFailToLoad: Bool { auth.profileLoadState == .failed && auth.currentProfile == nil }
    var isLoadingProfile: Bool { auth.profileLoadState == .loading && auth.currentProfile == nil }

    /// Only what differs from the last load, so a save cannot touch a column
    /// the user did not.
    var pendingChanges: ProfilePatch {
        Self.changes(from: savedSnapshot, to: currentSnapshot)
    }

    static func changes(from saved: Snapshot, to edited: Snapshot) -> ProfilePatch {
        func change(_ old: String, _ new: String) -> String?? {
            let value = nilIfBlank(new)
            return value == nilIfBlank(old) ? nil : .some(value)
        }
        return ProfilePatch(
            firstName: change(saved.firstName, edited.firstName),
            lastName: change(saved.lastName, edited.lastName),
            phone: change(saved.phone, edited.phone),
            location: change(saved.location, edited.location),
            interests: saved.interests == edited.interests
                ? nil
                : InterestCatalog.normalize(Array(edited.interests)).sorted()
        )
    }

    private var currentSnapshot: Snapshot {
        Snapshot(
            firstName: firstName,
            lastName: lastName,
            phone: phone,
            location: location,
            interests: selectedInterests
        )
    }

    /// Ids still on the profile that this build has no chip for (written by a
    /// newer client or the web). Shown as extra chips so they are never
    /// silently dropped on save.
    var unknownInterestIds: [String] {
        selectedInterests
            .filter { InterestCatalog.option(for: $0) == nil }
            .sorted()
    }

    private(set) var isSaving = false
    private(set) var isDeleting = false
    private(set) var errorMessage: String?

    /// True when the CURRENT errorMessage came from a failed deletion.
    ///
    /// ProfileView shows one shared "Error" alert for profile saves and for
    /// deletion, so a bare Retry button there would offer to retry the wrong
    /// thing (IOS-AUDIT-BUG-018 AC3).
    private(set) var deletionFailed = false

    /// Which of the three actions the current errorMessage is about.
    var errorTitle: String {
        if deletionFailed { return "Couldn't Delete Account" }
        return errorMessage == Self.signOutIncomplete ? "Signed Out" : "Couldn't Save"
    }

    /// The typed deletion failure, so the alert can offer Manage
    /// Subscription for the billing refusals (IOS-DD-ACCOUNT-08).
    private(set) var lastDeletionError: AccountDeletionService.DeletionError?
    /// "Profile saved" toast after a successful save.
    var toast: ToastMessage?
    var showDeleteConfirmation = false
    /// Set after a deletion whose server reply listed store subscriptions it
    /// could not cancel (IOS-DD-ACCOUNT-08). The view shows it once.
    var postDeletionNotice: String?

    private let auth: ProfileProviding

    private let refreshPicks: () async -> Void

    init(
        auth: ProfileProviding = AuthService.shared,
        refreshPicks: @escaping () async -> Void = { await ForYouService.shared.signalsChanged() }
    ) {
        self.auth = auth
        self.refreshPicks = refreshPicks
    }

    var isAuthenticated: Bool { auth.isAuthenticated }
    var profile: UserProfile? { auth.currentProfile }
    var loadState: ProfileLoadState { auth.profileLoadState }
    /// Signed in without a loaded profile is not a guest.
    var displayName: String { profile?.displayName ?? (isAuthenticated ? "Your profile" : "Guest") }
    var initials: String { profile?.initials ?? "?" }

    // MARK: - Load Profile Data

    /// Brings the form in line with the account. Called when the screen
    /// appears and whenever the account, its profile or the load state
    /// changes, in any order:
    /// - signed out: emptied, so the next account never sees these values
    /// - another account's profile: replaces the form
    /// - the same account's profile again: taken only when nothing is being
    ///   edited, so leaving the screen and coming back keeps unsaved edits
    /// - no profile because the fetch failed: the form is left alone
    func sync() {
        guard let userId = auth.signedInUserId else {
            clearForm()
            return
        }
        if loadedUserId != nil, !UserID.same(loadedUserId, userId) {
            clearForm()
        }
        if let profile = auth.currentProfile, UserID.same(profile.userId, userId) {
            // A save settles the form itself when it returns.
            if loadedUserId == nil || (!isDirty && !isSaving) {
                fill(from: profile)
                loadedUserId = userId
            }
        } else if auth.profileLoadState == .missing, loadedUserId == nil {
            // No row yet: an empty form is the truth, and saving creates it.
            clearForm()
            loadedUserId = userId
        }
    }

    func retryLoad() async {
        await auth.reloadProfile()
        sync()
    }

    private func clearForm() {
        firstName = ""
        lastName = ""
        email = ""
        phone = ""
        location = ""
        selectedInterests = []
        savedSnapshot = currentSnapshot
        loadedUserId = nil
    }

    private func fill(from profile: UserProfile) {
        let saved = Self.snapshot(of: profile)
        firstName = saved.firstName
        lastName = saved.lastName
        email = profile.email ?? ""
        phone = saved.phone
        location = saved.location
        selectedInterests = saved.interests
        savedSnapshot = saved
    }

    private static func snapshot(of profile: UserProfile) -> Snapshot {
        Snapshot(
            firstName: profile.firstName ?? "",
            lastName: profile.lastName ?? "",
            phone: profile.phone ?? "",
            location: profile.location ?? "",
            interests: Set(InterestCatalog.normalize(profile.interests))
        )
    }

    /// After a save: a field that still holds what was sent takes the saved
    /// value, and one that was edited meanwhile keeps the edit, unsaved.
    private func settle(sent: Snapshot, saved: UserProfile) {
        let row = Self.snapshot(of: saved)
        if firstName == sent.firstName { firstName = row.firstName }
        if lastName == sent.lastName { lastName = row.lastName }
        if phone == sent.phone { phone = row.phone }
        if location == sent.location { location = row.location }
        if selectedInterests == sent.interests { selectedInterests = row.interests }
        savedSnapshot = row
    }

    func toggleInterest(_ id: String) {
        if selectedInterests.contains(id) {
            selectedInterests.remove(id)
        } else {
            selectedInterests.insert(id)
        }
    }

    // MARK: - Save Profile

    func saveProfile() async {
        guard canSave else { return }
        let sent = currentSnapshot
        let changes = pendingChanges
        isSaving = true
        errorMessage = nil

        do {
            try await auth.saveProfile(changes)
            if let profile = auth.currentProfile, UserID.same(profile.userId, loadedUserId) {
                settle(sent: sent, saved: profile)
            }
            toast = .success("Profile saved")
            // Interests order the For You fallback on Home.
            if changes.interests != nil {
                Task { await refreshPicks() }
            }
            UINotificationFeedbackGenerator().notificationOccurred(.success)
        } catch {
            AppLogger.auth.warning("Profile save failed: \(error.localizedDescription)")
            errorMessage = AuthErrorMapper.classify(error) == .network
                ? "Couldn't reach Des Moines Insider, so your changes aren't saved. They're still here. Check your connection and try again."
                : "Your profile wasn't saved. Please try again."
        }

        isSaving = false
    }

    nonisolated static func nilIfBlank(_ value: String) -> String? {
        let trimmed = value.trimmingCharacters(in: .whitespacesAndNewlines)
        return trimmed.isEmpty ? nil : trimmed
    }

    // MARK: - Clear Error

    func clearError() {
        errorMessage = nil
        deletionFailed = false
        lastDeletionError = nil
    }

    // MARK: - Delete Account

    func deleteAccount() async {
        // Re-authenticate first (IOS-DD-ACCOUNT-08). A cancel is the user
        // changing their mind, not an error.
        guard await AccountDeletionService.confirmIdentity() else { return }

        isDeleting = true
        errorMessage = nil
        deletionFailed = false
        lastDeletionError = nil

        do {
            // XPLAT-001: this used to POST an empty body, which the edge
            // function has rejected with a 400 since the two-step token flow
            // landed. AccountDeletionService speaks the current contract and is
            // shared with SettingsView.
            let result = try await AccountDeletionService.shared.deleteAccount()
            // A store subscription keeps billing after the account is gone.
            // ProfileView shows this after the sign-out (it outlives it).
            postDeletionNotice = AccountDeletionService.notice(for: result.storeSubscriptionsStillActive)
            // IOS-AUDIT-BUG-018 AC2: best effort, so a failing sign-out after a
            // SUCCESSFUL delete is not reported as a failed deletion. signOut
            // purges local state in a defer either way.
            try? await auth.signOut(reason: .accountDeleted)
        } catch {
            errorMessage = AccountDeletionService.message(for: error)
            deletionFailed = true
            lastDeletionError = error as? AccountDeletionService.DeletionError
        }

        isDeleting = false
    }

    // MARK: - Sign Out

    func signOut() async {
        do {
            try await auth.signOut(reason: .userRequested)
        } catch {
            // The session on this phone is gone either way; only the request
            // that ends the others failed.
            AppLogger.auth.warning("Sign-out request failed: \(error.localizedDescription)")
            errorMessage = Self.signOutIncomplete
        }
    }

    static let signOutIncomplete =
        "You're signed out on this phone. We couldn't confirm that your other devices were signed out too. To end those sessions, sign in again and use Sign Out Other Devices in Account Security."
}
