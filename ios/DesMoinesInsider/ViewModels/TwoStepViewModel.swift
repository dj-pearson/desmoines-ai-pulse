import Foundation

/// The code screen for an account with two-step sign-in.
@MainActor
@Observable
final class TwoStepViewModel {
    var code = "" {
        didSet {
            let digits = String(code.filter { ("0"..."9").contains($0) }.prefix(Self.codeLength))
            if digits != code { code = digits }
            if digits != oldValue, !digits.isEmpty { message = nil }
        }
    }
    private(set) var message: String?
    private(set) var isVerifying = false
    private(set) var isSigningOut = false

    static let codeLength = 6

    var canSubmit: Bool { code.count == Self.codeLength && !isVerifying }

    private let auth: AccountSecurityProviding
    private let now: () -> Date
    private var challenge: SecondFactorChallenge?

    init(auth: AccountSecurityProviding = AuthService.shared, now: @escaping () -> Date = Date.init) {
        self.auth = auth
        self.now = now
    }

    /// Asks for a challenge up front so the first code does not wait for one.
    /// A failure here is quiet: submitting asks again and reports it.
    func prepare() async {
        guard challenge == nil else { return }
        challenge = try? await auth.startSecondFactorChallenge()
    }

    func submit() async {
        guard canSubmit else { return }
        isVerifying = true
        defer { isVerifying = false }
        message = nil
        do {
            let current = try await currentChallenge()
            // The server allows one try per challenge once it has answered.
            challenge = nil
            try await auth.verifySecondFactor(current, code: code)
        } catch {
            message = SecondFactorFailure.from(error).message
            code = ""
            await prepare()
        }
    }

    /// The one in hand, or a new one when it has run out.
    private func currentChallenge() async throws -> SecondFactorChallenge {
        if let challenge, challenge.expiresAt > now() { return challenge }
        return try await auth.startSecondFactorChallenge()
    }

    /// Ends this phone's session only.
    func useDifferentAccount() async {
        isSigningOut = true
        // The local session is gone whether or not the request went through.
        try? await auth.signOut(reason: .differentAccount)
        isSigningOut = false
    }
}
