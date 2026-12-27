import Foundation
import UIKit
import AuthenticationServices

/// ViewModel for authentication views (sign in, sign up).
@MainActor
@Observable
final class AuthViewModel {
    var email = "" {
        didSet {
            guard email != oldValue else { return }
            emailFieldHint = nil
        }
    }
    var password = "" {
        didSet {
            guard password != oldValue else { return }
            passwordError = nil
        }
    }
    var confirmPassword = ""
    var firstName = ""
    var lastName = ""
    /// "Email me weekly Des Moines picks" on the sign-up form. Off by default:
    /// marketing mail is opt-in (IOS-DD-ACCOUNT-01).
    var emailOptIn = false
    /// Required to create an account. Never ticked for the user.
    var atLeast13 = false
    var acceptedTerms = false
    /// Create Account was tapped with something missing, so the messages
    /// beside the two toggles show until they are answered.
    private var triedToSignUp = false

    static let ageMessage = "You need to be 13 or older to have an account. If you're a parent setting one up for a child, email privacy@desmoinesinsider.com."
    static let termsMessage = "Agree to the terms to continue."
    var ageError: String? { triedToSignUp && !atLeast13 ? Self.ageMessage : nil }
    var termsError: String? { triedToSignUp && !acceptedTerms ? Self.termsMessage : nil }

    /// Shown under the password field: a rule not met yet, or the server's
    /// refusal. Cleared when the password changes.
    private(set) var passwordError: String?

    var isSigningIn = false
    var isSigningUp = false
    private(set) var isSigningInWithGoogle = false
    var errorMessage: String?
    var showError = false
    var showVerificationAlert = false
    /// Neutral, non-error informational feedback (e.g. "reset email sent") so
    /// success messages aren't shown under the red "Sign In Error" alert
    /// (IOS-AUDIT-UX-017).
    var infoMessage: String?
    var showInfo = false

    /// The address waiting on a confirmation link, after a sign-up that
    /// returned no session or a sign-in refused as "email not confirmed".
    /// Drives the inline "Check your inbox" panel with Resend
    /// (IOS-DD-ACCOUNT-06). Survives clearForm on purpose.
    var pendingVerificationEmail: String?
    private(set) var isResending = false
    /// Seconds until Resend is enabled again (0 = enabled).
    private(set) var resendCooldownRemaining = 0
    private var resendTimer: Task<Void, Never>?
    private static let resendCooldown = 60

    /// Inline guidance under the email field, e.g. after Forgot Password with
    /// no address typed. Not an error alert: nothing failed
    /// (IOS-DD-ACCOUNT-15). Cleared when the email changes.
    var emailFieldHint: String?

    // MARK: - Rate Limiting

    /// Seconds remaining until login is re-enabled (0 = not locked out).
    private(set) var lockoutSecondsRemaining = 0
    private var failedAttemptTimestamps: [Date] = []
    private var lockoutTimer: Task<Void, Never>?
    private static let maxAttempts = 5
    private static let attemptWindow: TimeInterval = 300 // 5 minutes
    private static let lockoutDuration = 60 // seconds

    var isLockedOut: Bool { lockoutSecondsRemaining > 0 }

    /// Injected so the error/info routing below can be tested without a network
    /// round-trip (IOS-AUDIT-TEST-002). Defaults to the shared instance, so the
    /// single production call site, AuthView.swift:6, is unchanged.
    private let auth: AuthProviding
    private let interestPreferences: InterestPreferences

    init(auth: AuthProviding = AuthService.shared, interestPreferences: InterestPreferences = .shared) {
        self.auth = auth
        self.interestPreferences = interestPreferences
    }

    var isAuthenticated: Bool { auth.isAuthenticated }
    /// The password was right and the app is about to ask for a two-step code.
    var needsSecondFactor: Bool { auth.needsSecondFactor }
    var currentUser: UserProfile? { auth.currentProfile }

    // MARK: - Validation

    /// Returns true if the email has a valid format.
    var isEmailValid: Bool {
        let address = Self.trimmed(email)
        guard !address.isEmpty else { return true } // don't show error on empty
        let pattern = #"^[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}$"#
        return address.range(of: pattern, options: .regularExpression) != nil
    }

    var passwordsMatch: Bool {
        confirmPassword.isEmpty || password == confirmPassword
    }

    // MARK: - Sign In

    func signIn() async {
        trimEmail()
        guard !email.isEmpty, !password.isEmpty else {
            setError("Please enter your email and password.")
            return
        }
        guard isEmailValid else {
            setError("Please enter a valid email address.")
            return
        }
        guard !isLockedOut else {
            setError("Too many attempts. Try again in \(lockoutSecondsRemaining) seconds.")
            return
        }

        isSigningIn = true
        errorMessage = nil

        do {
            try await auth.signIn(email: email, password: password)
            failedAttemptTimestamps = []
            pendingVerificationEmail = nil
            clearForm()
        } catch {
            let failure = AuthErrorMapper.classify(error)
            if failure == .emailNotConfirmed {
                // Right password, unconfirmed address. Not a guess, so it does
                // not count toward the lockout, and the answer is a Resend
                // button rather than an error (IOS-DD-ACCOUNT-06).
                pendingVerificationEmail = email
            } else {
                // Only a wrong password is a guess. Counting being offline or
                // rate-limited locked people out for a bad connection.
                if failure == .invalidCredentials { recordFailedAttempt() }
                setError(AuthErrorMapper.message(for: failure, mode: .signIn))
            }
        }

        isSigningIn = false
    }

    // MARK: - Sign Up

    func signUp() async {
        trimEmail()
        guard !email.isEmpty, !password.isEmpty else {
            setError("Please enter your email and password.")
            return
        }
        guard isEmailValid else {
            setError("Please enter a valid email address.")
            return
        }
        triedToSignUp = true
        passwordError = PasswordRule.problem(with: password)
        guard passwordError == nil, atLeast13, acceptedTerms else {
            UINotificationFeedbackGenerator().notificationOccurred(.error)
            return
        }
        guard password == confirmPassword else {
            setError("Passwords do not match.")
            return
        }

        isSigningUp = true
        errorMessage = nil

        do {
            // Interests come from onboarding now, not the form (the web
            // dropped them from sign-up too); the trigger stores them.
            let outcome = try await auth.signUp(
                email: email,
                password: password,
                details: SignUpDetails(
                    firstName: ProfileViewModel.nilIfBlank(firstName),
                    lastName: ProfileViewModel.nilIfBlank(lastName),
                    interests: interestPreferences.local,
                    emailOptIn: emailOptIn,
                    atLeast13: atLeast13,
                    acceptedTerms: acceptedTerms
                )
            )
            // This answer went with the account. An earlier one given on this
            // phone must not follow whoever signs in here next.
            ConsentService.shared.emailConsent = false
            switch outcome {
            case .checkInbox:
                pendingVerificationEmail = email
                showVerificationAlert = true
            case .signedIn:
                pendingVerificationEmail = nil
            }
            clearForm()
        } catch {
            let failure = AuthErrorMapper.classify(error)
            let message = AuthErrorMapper.message(for: failure, mode: .signUp)
            if failure == .weakPassword {
                passwordError = message
                UINotificationFeedbackGenerator().notificationOccurred(.error)
            } else {
                setError(message)
            }
        }

        isSigningUp = false
    }

    // MARK: - Apple Sign-In

    func handleAppleSignIn(result: Result<ASAuthorization, Error>) async {
        switch result {
        case .success(let authorization):
            guard let credential = authorization.credential as? ASAuthorizationAppleIDCredential else {
                setError("Invalid Apple credentials.")
                return
            }
            do {
                try await auth.signInWithApple(credential: credential)
            } catch {
                setError(AuthErrorMapper.message(for: AuthErrorMapper.classify(error), mode: .signIn))
            }
        case .failure(let error):
            // Treat user-initiated dismissals (cancel, or the sheet being
            // dismissed → .unknown / .notInteractive) as no-ops rather than
            // presenting a hard "Sign In Error" (IOS-AUDIT-UX-029).
            let dismissCodes: Set<Int> = [
                ASAuthorizationError.canceled.rawValue,
                ASAuthorizationError.unknown.rawValue,
                ASAuthorizationError.notInteractive.rawValue,
            ]
            if !dismissCodes.contains((error as NSError).code) {
                setError(error.localizedDescription)
            }
        }
    }

    // MARK: - Google Sign-In

    static let googleFailed = "Google sign-in didn't finish. Try again, or sign in another way."

    /// Backing out of Google's sheet says nothing: the person knows.
    func signInWithGoogle() async {
        guard !isSigningInWithGoogle else { return }
        isSigningInWithGoogle = true
        errorMessage = nil
        defer { isSigningInWithGoogle = false }
        do {
            try await auth.signInWithGoogle()
        } catch {
            let failure = AuthErrorMapper.classify(error)
            switch failure {
            case .network, .rateLimited:
                setError(AuthErrorMapper.message(for: failure, mode: .signIn))
            default:
                setError(Self.googleFailed)
            }
        }
    }

    // MARK: - Sign Out

    func signOut() async {
        do {
            try await auth.signOut(reason: .userRequested)
        } catch {
            setError(error.localizedDescription)
        }
    }

    // MARK: - Reset Password

    func resetPassword() async {
        trimEmail()
        guard !email.isEmpty, isEmailValid else {
            emailFieldHint = "Enter your email above, then tap Forgot Password."
            return
        }
        do {
            try await auth.resetPassword(email: email)
            setInfo("Password reset email sent. Open the link on this iPhone to choose a new password.")
        } catch {
            setError(AuthErrorMapper.message(for: AuthErrorMapper.classify(error), mode: .reset))
        }
    }

    /// Sets the form up for a link that failed: the address is filled in when
    /// this phone knows it, and the way to a new link is one tap away.
    func apply(_ entry: SignInEntry) {
        switch entry {
        case .resetPassword(let address):
            if let address { email = address }
            emailFieldHint = address == nil
                ? "Enter your email, then tap Forgot Password for a new link."
                : "Tap Forgot Password for a new link."
        case .resendConfirmation(let address?):
            email = address
            pendingVerificationEmail = address
        case .resendConfirmation(nil):
            emailFieldHint = "Sign in with your email and password, and we'll offer a new confirmation link."
        }
    }

    // MARK: - Verification email

    /// Resends the confirmation link to `pendingVerificationEmail`, then
    /// holds the button for 60 seconds (GoTrue rate-limits resends anyway).
    func resendVerification() async {
        guard let address = pendingVerificationEmail,
              resendCooldownRemaining == 0,
              !isResending else { return }
        isResending = true
        defer { isResending = false }
        do {
            try await auth.resend(email: address)
            setInfo("Sent. Check your inbox.")
            startResendCooldown()
        } catch {
            setError(AuthErrorMapper.message(for: AuthErrorMapper.classify(error), mode: .signUp))
        }
    }

    /// "Use a different email" on the Check your inbox panel.
    func clearPendingVerification() {
        pendingVerificationEmail = nil
        resendTimer?.cancel()
        resendCooldownRemaining = 0
    }

    private func startResendCooldown() {
        resendCooldownRemaining = Self.resendCooldown
        resendTimer?.cancel()
        resendTimer = Task {
            while resendCooldownRemaining > 0 {
                try? await Task.sleep(for: .seconds(1))
                guard !Task.isCancelled else { return }
                resendCooldownRemaining -= 1
            }
        }
    }

    // MARK: - Helpers

    private static func trimmed(_ text: String) -> String {
        text.trimmingCharacters(in: .whitespacesAndNewlines)
    }

    /// Autofill and paste leave a trailing space, which the server refuses.
    private func trimEmail() {
        let address = Self.trimmed(email)
        if address != email { email = address }
    }

    private func clearForm() {
        email = ""
        password = ""
        confirmPassword = ""
        firstName = ""
        lastName = ""
        emailOptIn = false
        atLeast13 = false
        acceptedTerms = false
        triedToSignUp = false
        passwordError = nil
    }

    private func setError(_ message: String) {
        errorMessage = message
        showError = true
        UINotificationFeedbackGenerator().notificationOccurred(.error)
    }

    /// Neutral success/info feedback — distinct from setError so it isn't shown
    /// as a "Sign In Error" with an error haptic (IOS-AUDIT-UX-017).
    private func setInfo(_ message: String) {
        infoMessage = message
        showInfo = true
        UINotificationFeedbackGenerator().notificationOccurred(.success)
    }

    // MARK: - Rate Limiting

    private func recordFailedAttempt() {
        let now = Date()
        failedAttemptTimestamps.append(now)

        // Remove attempts outside the window
        failedAttemptTimestamps = failedAttemptTimestamps.filter {
            now.timeIntervalSince($0) < Self.attemptWindow
        }

        if failedAttemptTimestamps.count >= Self.maxAttempts {
            startLockout()
        }
    }

    private func startLockout() {
        lockoutSecondsRemaining = Self.lockoutDuration
        lockoutTimer?.cancel()
        lockoutTimer = Task {
            while lockoutSecondsRemaining > 0 {
                try? await Task.sleep(for: .seconds(1))
                guard !Task.isCancelled else { return }
                lockoutSecondsRemaining -= 1
            }
            failedAttemptTimestamps = []
        }
    }
}
