import Foundation

/// Settings > Account Security: how the account is signed in to, its password
/// and its other sessions.
@MainActor
@Observable
final class AccountSecurityViewModel {
    enum PasswordStep: Equatable {
        case idle
        /// The code is in the user's inbox.
        case codeSent
    }

    private(set) var step: PasswordStep = .idle
    var code = "" { didSet { if code != oldValue { passwordMessage = nil } } }
    var newPassword = "" { didSet { if newPassword != oldValue { passwordMessage = nil } } }
    private(set) var passwordMessage: String?
    private(set) var isWorking = false
    private(set) var isSigningOutOthers = false

    /// What an alert says after an action. Failures say plainly that nothing
    /// changed.
    struct Notice: Equatable, Identifiable {
        let title: String
        let message: String
        var id: String { title }
    }
    var notice: Notice?

    static let signOutOthersFailed = Notice(
        title: "Couldn't sign out other devices",
        message: "They are still signed in. Check your connection and try again."
    )
    static let passwordChanged = Notice(
        title: "Password changed",
        message: "Your other devices are signed out. This one stays signed in."
    )
    static let passwordChangedOthersRemain = Notice(
        title: "Password changed",
        message: "Your other devices are still signed in, because signing them out failed. Tap Sign Out Other Devices to try again."
    )

    private let auth: AccountSecurityProviding

    init(auth: AccountSecurityProviding = AuthService.shared) {
        self.auth = auth
    }

    var email: String? { auth.accountEmail }
    var hasPassword: Bool { auth.signInProviders.contains("email") }
    var hasTwoStep: Bool { auth.hasTwoStep }

    /// "Email and password", "Apple", in the order they were added.
    var signInMethods: [String] {
        auth.signInProviders.map { provider in
            switch provider {
            case "email": return "Email and password"
            case "apple": return "Apple"
            case "google": return "Google"
            default: return provider.capitalized
            }
        }
    }

    var canSavePassword: Bool {
        step == .codeSent && !isWorking
            && !code.trimmingCharacters(in: .whitespaces).isEmpty
            && PasswordRule.problem(with: newPassword) == nil
    }

    // MARK: - Change password

    func sendCode() async {
        guard !isWorking else { return }
        isWorking = true
        defer { isWorking = false }
        do {
            try await auth.sendPasswordChangeCode()
            step = .codeSent
            code = ""
            passwordMessage = nil
        } catch {
            passwordMessage = Self.text(for: error)
        }
    }

    func savePassword() async {
        guard canSavePassword else { return }
        isWorking = true
        defer { isWorking = false }
        do {
            try await auth.changePassword(
                to: newPassword,
                code: code.trimmingCharacters(in: .whitespaces)
            )
        } catch {
            passwordMessage = Self.text(for: error)
            return
        }
        cancelPasswordChange()
        do {
            try await auth.signOutOtherDevices()
            notice = Self.passwordChanged
        } catch {
            notice = Self.passwordChangedOthersRemain
        }
    }

    func cancelPasswordChange() {
        step = .idle
        code = ""
        newPassword = ""
        passwordMessage = nil
    }

    /// An Apple or Google account has no password to change; the reset email
    /// is how it gets one.
    func sendSetPasswordEmail() async {
        guard let email, !isWorking else { return }
        isWorking = true
        defer { isWorking = false }
        do {
            try await auth.resetPassword(email: email)
            notice = Notice(
                title: "Check your email",
                message: "We sent a link to \(email). Open it on this iPhone to choose a password."
            )
        } catch {
            notice = Notice(title: "Couldn't send the email", message: Self.text(for: error))
        }
    }

    // MARK: - Other devices

    func signOutOthers() async {
        guard !isSigningOutOthers else { return }
        isSigningOutOthers = true
        defer { isSigningOutOthers = false }
        do {
            try await auth.signOutOtherDevices()
            notice = Notice(title: "Other devices signed out", message: "Only this device is still signed in.")
        } catch {
            notice = Self.signOutOthersFailed
        }
    }

    private static func text(for error: Error) -> String {
        AuthErrorMapper.message(for: AuthErrorMapper.classify(error), mode: .reset)
    }
}
