import Foundation

/// What a `com.desmoines.aipulse://auth-callback` link is asking for. The same
/// rules as Android's AuthCallbackRouter.
enum AuthCallback: Equatable {
    /// Not an auth callback; leave it to the content router.
    case notAuth
    /// The auth server redirected with an error instead of a code.
    case error(kind: AuthLinkProblem.Kind, description: String)
    case recovery
    case confirmation
}

enum AuthCallbackClassifier {
    static let host = "auth-callback"

    /// Where a provider's web sign-in comes back to. The same URL as
    /// SupabaseService's default, which the auth server already allows.
    static let providerRedirectURL = URL(string: "\(Config.appBundleId)://\(host)")

    /// The redirect a reset email asks for. `flow=recovery` is what tells the
    /// link apart from a confirmation when it comes back, on a phone that
    /// never recorded the request.
    static let recoveryRedirectURL = URL(string: "\(Config.appBundleId)://\(host)?flow=recovery")

    /// `recoveryPending`: a reset was asked for on this phone within the
    /// link's lifetime. Links from before `flow=recovery` carry nothing else.
    static func classify(_ url: URL, recoveryPending: Bool) -> AuthCallback {
        guard url.scheme?.lowercased() == Config.appBundleId.lowercased(),
              url.host?.lowercased() == host else { return .notAuth }

        let params = parameters(of: url)
        func value(_ key: String) -> String? {
            params[key].flatMap { $0.trimmingCharacters(in: .whitespaces).isEmpty ? nil : $0 }
        }

        // An error wins over everything: an expired link carries no usable
        // code.
        if let description = value("error_description") ?? value("error_code") ?? value("error") {
            let isExpired = value("error_code")?.lowercased() == "otp_expired"
                || description.lowercased().contains("expired")
            return .error(kind: isExpired ? .expired : .refused, description: description)
        }
        return isRecovery(params) || recoveryPending ? .recovery : .confirmation
    }

    static func isRecovery(_ params: [String: String]) -> Bool {
        params["flow"]?.lowercased() == "recovery" || params["type"]?.lowercased() == "recovery"
    }

    /// Query and fragment together. GoTrue has used both; the fragment wins.
    static func parameters(of url: URL) -> [String: String] {
        guard let parts = URLComponents(url: url, resolvingAgainstBaseURL: false) else { return [:] }
        var result: [String: String] = [:]
        for raw in [parts.percentEncodedQuery, parts.percentEncodedFragment] {
            for pair in (raw ?? "").split(separator: "&") {
                let halves = pair.split(separator: "=", maxSplits: 1, omittingEmptySubsequences: false)
                result[decode(halves[0])] = halves.count > 1 ? decode(halves[1]) : ""
            }
        }
        return result
    }

    private static func decode(_ text: Substring) -> String {
        let spaced = text.replacingOccurrences(of: "+", with: " ")
        return spaced.removingPercentEncoding ?? spaced
    }
}

/// An email link that did not work, and what to say about it.
struct AuthLinkProblem: Equatable, Identifiable {
    enum Kind: Equatable {
        /// Past its lifetime, or opened a second time.
        case expired
        /// The auth server was not reached. The same link still works.
        case network
        /// Anything else, most often a link opened on a different device from
        /// the one that asked for it.
        case refused
    }

    enum Purpose: Equatable { case recovery, confirmation }

    let kind: Kind
    let purpose: Purpose
    let url: URL
    /// Where the link was sent, when this phone asked for it.
    let email: String?

    var id: URL { url }

    /// The way back to a working link: the sign-in screen, set up for it.
    var signInEntry: SignInEntry {
        switch purpose {
        case .recovery: return .resetPassword(email: email)
        case .confirmation: return .resendConfirmation(email: email)
        }
    }

    var title: String {
        switch kind {
        case .expired: return "That link has expired or was already used"
        case .network: return "Couldn't reach Des Moines Insider"
        case .refused: return "That link didn't work"
        }
    }

    /// Someone already signed in has nothing to resend: a confirmation link
    /// opened twice did its job the first time.
    func offersNewLink(signedIn: Bool) -> Bool { kind != .network && !signedIn }

    func message(signedIn: Bool) -> String {
        if kind == .network {
            return "Check your connection, then try the same link again."
        }
        if signedIn {
            switch purpose {
            case .confirmation: return "You're already signed in, so there's nothing more to do."
            case .recovery: return "You're signed in. To change your password, open Settings, then Account Security."
            }
        }
        let next = purpose == .recovery
            ? "We can email you a new link to reset your password."
            : "We can email you a new confirmation link."
        return kind == .refused
            ? "Open the newest email on the phone that asked for it. " + next
            : next
    }
}

/// How a provider's web sign-in ended without an answer to exchange.
enum ProviderSignInError: Error {
    case cancelled
    case refused
}

/// Why the sign-in screen was opened.
enum SignInEntry: Equatable, Identifiable {
    case resetPassword(email: String?)
    case resendConfirmation(email: String?)

    var id: String {
        switch self {
        case .resetPassword: return "reset"
        case .resendConfirmation: return "resend"
        }
    }
}

/// Runs auth links and holds what they leave behind: whether a new password is
/// owed, and what to say when a link failed.
///
/// A failed link used to do nothing at all, and the "choose a new password"
/// flag was set before the link had been accepted, so a stale reset link
/// followed by Sign in with Apple landed on a password screen nobody asked
/// for.
@MainActor
@Observable
final class AuthLinkCoordinator {
    /// The user came in through an accepted reset link and has not chosen a
    /// password yet. Routes the app to SetNewPasswordView.
    private(set) var needsPasswordReset = false
    /// A reset link is being exchanged. The SDK reports "signed in" part way
    /// through; the app shows the launch screen meanwhile, not Home.
    private(set) var isCompletingRecovery = false
    var problem: AuthLinkProblem?

    /// The key older builds use, so a reset asked for before an update still
    /// counts.
    static let pendingRecoveryKey = "pending_password_recovery_at"
    static let pendingEmailKey = "pending_auth_link_email"

    private var isWorking = false
    private let defaults: UserDefaults
    private let secrets: SecretStoring

    init(defaults: UserDefaults = .standard, secrets: SecretStoring = KeychainService.shared) {
        self.defaults = defaults
        self.secrets = secrets
    }

    // MARK: - What was asked for

    func noteResetRequested(email: String, now: Date = Date()) {
        defaults.set(now, forKey: Self.pendingRecoveryKey)
        secrets.saveString(key: Self.pendingEmailKey, value: email)
    }

    func noteConfirmationSent(email: String) {
        defaults.removeObject(forKey: Self.pendingRecoveryKey)
        secrets.saveString(key: Self.pendingEmailKey, value: email)
    }

    /// Signed in some other way, or signed out: nothing is owed any more.
    func clear() {
        needsPasswordReset = false
        problem = nil
        forgetRequest()
    }

    private func forgetRequest() {
        defaults.removeObject(forKey: Self.pendingRecoveryKey)
        secrets.delete(key: Self.pendingEmailKey)
    }

    private var recoveryRequestedAt: Date? {
        defaults.object(forKey: Self.pendingRecoveryKey) as? Date
    }

    /// A reset link lives for an hour.
    static func isRecoveryPending(markedAt: Date?, now: Date) -> Bool {
        guard let markedAt else { return false }
        let age = now.timeIntervalSince(markedAt)
        return age >= 0 && age < 60 * 60
    }

    // MARK: - Password reset

    /// The SDK said so itself (an implicit-flow recovery link).
    func beginPasswordReset() {
        needsPasswordReset = true
        forgetRequest()
    }

    func finishPasswordReset() {
        needsPasswordReset = false
    }

    // MARK: - Opening a link

    /// `exchange` trades the link's code for a session and admits it. The
    /// request is only forgotten once that has worked, so a link that failed
    /// on a bad connection can be tried again.
    func open(_ url: URL, now: Date = Date(), exchange: (URL) async throws -> Void) async {
        let callback = AuthCallbackClassifier.classify(
            url,
            recoveryPending: Self.isRecoveryPending(markedAt: recoveryRequestedAt, now: now)
        )
        guard callback != .notAuth, !isWorking else { return }
        problem = nil

        if case .error(let kind, _) = callback {
            fail(kind, url: url)
            return
        }

        let params = AuthCallbackClassifier.parameters(of: url)
        if params["code"] == nil, params["message"] != nil {
            // "Confirmation link accepted, now confirm the other address":
            // progress, not a failure, and there is no session to fetch.
            return
        }

        isWorking = true
        isCompletingRecovery = callback == .recovery
        defer {
            isWorking = false
            isCompletingRecovery = false
        }
        do {
            try await exchange(url)
            if callback == .recovery { needsPasswordReset = true }
            forgetRequest()
        } catch {
            AppLogger.auth.warning("Auth link exchange failed: \(error.localizedDescription)")
            fail(Self.kind(of: error), url: url)
        }
    }

    // MARK: - Provider sign-in

    /// Google's answer comes back on the same URL as an email link, but the
    /// person is still on the sign-in screen, so a failure is thrown for that
    /// screen to show instead of becoming a `problem` about a link. It is never
    /// taken for a reset either, even with one pending on this phone.
    ///
    /// Returns false when they backed out, in the sheet or on Google's page.
    @discardableResult
    func signInWithProvider(
        sheet: () async throws -> URL,
        exchange: (URL) async throws -> Void
    ) async throws -> Bool {
        let url: URL
        do {
            url = try await sheet()
        } catch ProviderSignInError.cancelled {
            return false
        }

        if case .error(_, let description) = AuthCallbackClassifier.classify(url, recoveryPending: false) {
            let params = AuthCallbackClassifier.parameters(of: url)
            // Cancel on Google's page. The auth server's own refusals use the
            // same word but add an error_code.
            if params["error"] == "access_denied", params["error_code"] == nil { return false }
            AppLogger.auth.warning("Provider sign-in refused: \(description)")
            throw ProviderSignInError.refused
        }

        try await exchange(url)
        clear()
        return true
    }

    private func fail(_ kind: AuthLinkProblem.Kind, url: URL) {
        needsPasswordReset = false
        // A marker of any age says what the link was for, even though one past
        // its hour no longer turns a working link into a reset.
        let isRecovery = AuthCallbackClassifier.isRecovery(AuthCallbackClassifier.parameters(of: url))
            || recoveryRequestedAt != nil
        problem = AuthLinkProblem(
            kind: kind,
            purpose: isRecovery ? .recovery : .confirmation,
            url: url,
            email: secrets.loadString(key: Self.pendingEmailKey)
        )
    }

    static func kind(of error: Error) -> AuthLinkProblem.Kind {
        if AuthErrorMapper.classify(error) == .network { return .network }
        let text = (String(describing: error) + " " + error.localizedDescription).lowercased()
        // A code that was already traded has no flow state left on the server.
        let spent = ["expired", "flow_state_not_found", "no valid flow state"]
        return spent.contains { text.contains($0) } ? .expired : .refused
    }
}
