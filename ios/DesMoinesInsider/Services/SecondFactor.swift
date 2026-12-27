import Foundation

/// Whether a session still owes a two-step code. Same rule as the website's
/// readAssuranceLevel (AuthCallback.tsx).
enum SecondFactorGate {
    static func owes(current: String?, next: String?) -> Bool {
        current == "aal1" && next == "aal2"
    }

    /// A level that can't be read lets the person in, as on the web: locking
    /// people out over our own failed lookup is worse than the gap.
    static func isOwed(readLevels: () async throws -> (current: String?, next: String?)) async -> Bool {
        do {
            let levels = try await readLevels()
            return owes(current: levels.current, next: levels.next)
        } catch {
            AppLogger.auth.warning("Could not read the assurance level: \(error.localizedDescription)")
            return false
        }
    }
}

/// One question put to the authenticator app.
struct SecondFactorChallenge: Equatable {
    let factorId: String
    let id: String
    let expiresAt: Date
}

enum SecondFactorFailure: Equatable {
    case wrongCode
    case expired
    case network
    case other(String)

    static func from(_ error: Error) -> SecondFactorFailure {
        if AuthErrorMapper.classify(error) == .network { return .network }
        let text = (String(describing: error) + " " + error.localizedDescription).lowercased()
        if text.contains("mfa_challenge_expired") || text.contains("challenge") && text.contains("expired") {
            return .expired
        }
        if text.contains("mfa_verification_failed") || text.contains("invalid totp") {
            return .wrongCode
        }
        return .other(AuthErrorMapper.message(for: AuthErrorMapper.classify(error), mode: .signIn))
    }

    var message: String {
        switch self {
        case .wrongCode: return "That code didn't match. Check your authenticator app and try the newest one."
        case .expired: return "That took too long. Enter the newest code from your authenticator app."
        case .network: return AuthErrorMapper.message(for: .network, mode: .signIn)
        case .other(let text): return text
        }
    }
}

/// The slice of AuthService the two-step and Account Security screens drive.
@MainActor
protocol AccountSecurityProviding: AnyObject {
    var accountEmail: String? { get }
    /// Provider names from `identities`, e.g. ["email", "apple"].
    var signInProviders: [String] { get }
    var hasTwoStep: Bool { get }

    func startSecondFactorChallenge() async throws -> SecondFactorChallenge
    func verifySecondFactor(_ challenge: SecondFactorChallenge, code: String) async throws
    func sendPasswordChangeCode() async throws
    func changePassword(to newPassword: String, code: String) async throws
    func signOutOtherDevices() async throws
    func resetPassword(email: String) async throws
    func signOut(reason: SignOutReason) async throws
}

/// Why a session is ending, which decides how far the sign-out reaches. An
/// idle phone used to sign an admin out of the web console too, because every
/// path ended all sessions.
enum SignOutReason: CaseIterable {
    /// The Sign Out button.
    case userRequested
    case accountDeleted
    case inactivity
    case launchExpiry
    case lockScreen
    case declinedTerms
    case differentAccount

    var endsEverySession: Bool {
        switch self {
        case .userRequested, .accountDeleted: return true
        case .inactivity, .launchExpiry, .lockScreen, .declinedTerms, .differentAccount: return false
        }
    }
}
