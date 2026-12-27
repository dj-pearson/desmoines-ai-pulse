import XCTest
@testable import DesMoinesInsider

final class MemorySecrets: SecretStoring {
    var values: [String: String] = [:]
    func saveString(key: String, value: String) -> Bool { values[key] = value; return true }
    func loadString(key: String) -> String? { values[key] }
    func delete(key: String) -> Bool { values.removeValue(forKey: key) != nil }
}

/// Email links: what each one is, and what is left behind when it fails.
@MainActor
final class AuthCallbackTests: XCTestCase {
    private let base = "com.desmoines.aipulse://auth-callback"
    private let now = Date(timeIntervalSince1970: 1_800_000_000)
    private static let suiteName = "AuthCallbackTests"
    private var defaults: UserDefaults!
    private var secrets: MemorySecrets!

    override func setUp() async throws {
        defaults = UserDefaults(suiteName: Self.suiteName)
        defaults.removePersistentDomain(forName: Self.suiteName)
        secrets = MemorySecrets()
    }

    override func tearDown() async throws {
        defaults.removePersistentDomain(forName: Self.suiteName)
    }

    private func url(_ suffix: String) -> URL { URL(string: base + suffix)! }
    private func makeLinks() -> AuthLinkCoordinator { AuthLinkCoordinator(defaults: defaults, secrets: secrets) }

    // MARK: - Classifier (the same table as Android's AuthCallbackRouterTest)

    func testClassifier() {
        let expired = "Email link is invalid or has expired"
        let table: [(String, AuthCallback)] = [
            (base + "?code=abc-123", .confirmation),
            (base, .confirmation),
            ("COM.DESMOINES.AIPULSE://AUTH-CALLBACK?code=a", .confirmation),
            (base + "?code=r1&flow=recovery", .recovery),
            (base + "#access_token=t&type=recovery", .recovery),
            (base + "#error=access_denied&error_code=otp_expired&error_description=Email+link+is+invalid+or+has+expired",
             .error(kind: .expired, description: expired)),
            (base + "?error=server_error&error_description=Database%20error%20saving%20user",
             .error(kind: .refused, description: "Database error saving user")),
            (base + "?flow=recovery&code=a&error_code=otp_expired&error_description=gone",
             .error(kind: .expired, description: "gone")),
            (base + "?code=a&error_description=%20", .confirmation),
            ("com.desmoines.aipulse://event/42", .notAuth),
            ("com.desmoines.aipulse://ask-pulse?q=x", .notAuth),
            ("https://desmoinesinsider.com/auth-callback?code=x", .notAuth),
        ]
        for (text, expected) in table {
            XCTAssertEqual(
                AuthCallbackClassifier.classify(URL(string: text)!, recoveryPending: false), expected, text
            )
        }
    }

    func testAPendingResetMakesABareCodeARecoveryButNotAnErrorOrAnotherLink() {
        XCTAssertEqual(AuthCallbackClassifier.classify(url("?code=a"), recoveryPending: true), .recovery)
        XCTAssertEqual(
            AuthCallbackClassifier.classify(url("?error_code=otp_expired"), recoveryPending: true),
            .error(kind: .expired, description: "otp_expired")
        )
        XCTAssertEqual(
            AuthCallbackClassifier.classify(URL(string: "https://desmoinesinsider.com/events/1")!, recoveryPending: true),
            .notAuth
        )
    }

    func testTheResetRedirectClassifiesAsRecovery() throws {
        let redirect = try XCTUnwrap(AuthCallbackClassifier.recoveryRedirectURL)
        XCTAssertEqual(
            AuthCallbackClassifier.classify(URL(string: redirect.absoluteString + "&code=a")!, recoveryPending: false),
            .recovery
        )
    }

    func testAResetMarkerLastsAnHour() {
        XCTAssertTrue(AuthLinkCoordinator.isRecoveryPending(markedAt: now.addingTimeInterval(-600), now: now))
        XCTAssertFalse(AuthLinkCoordinator.isRecoveryPending(markedAt: now.addingTimeInterval(-7200), now: now))
        XCTAssertFalse(AuthLinkCoordinator.isRecoveryPending(markedAt: now.addingTimeInterval(60), now: now))
        XCTAssertFalse(AuthLinkCoordinator.isRecoveryPending(markedAt: nil, now: now))
    }

    // MARK: - Opening a link

    func testAResetIsOwedOnlyAfterTheExchangeSucceeds() async {
        let links = makeLinks()
        links.noteResetRequested(email: "a@b.com", now: now)
        await links.open(url("?code=a&flow=recovery"), now: now) { _ in
            XCTAssertFalse(links.needsPasswordReset, "not before the link has been accepted")
            XCTAssertTrue(links.isCompletingRecovery, "the app covers Home meanwhile")
        }
        XCTAssertTrue(links.needsPasswordReset)
        XCTAssertFalse(links.isCompletingRecovery)
        XCTAssertNil(links.problem)
        XCTAssertNil(defaults.object(forKey: AuthLinkCoordinator.pendingRecoveryKey), "the request is spent")
    }

    func testAConfirmationNeverOwesAPassword() async {
        let links = makeLinks()
        await links.open(url("?code=a"), now: now) { _ in XCTAssertFalse(links.isCompletingRecovery) }
        XCTAssertFalse(links.needsPasswordReset)
        XCTAssertNil(links.problem)
    }

    func testAnExpiredResetLinkExplainsItselfWithoutCallingTheServer() async {
        let links = makeLinks()
        links.noteResetRequested(email: "a@b.com", now: now.addingTimeInterval(-3 * 3600))
        await links.open(url("?error_code=otp_expired"), now: now) { _ in XCTFail("no code to exchange") }

        XCTAssertFalse(links.needsPasswordReset)
        XCTAssertEqual(links.problem?.title, "That link has expired or was already used")
        XCTAssertEqual(links.problem?.signInEntry, .resetPassword(email: "a@b.com"))
        XCTAssertEqual(links.problem?.offersNewLink(signedIn: false), true)
        XCTAssertEqual(links.problem?.offersNewLink(signedIn: true), false)
    }

    func testAnExpiredConfirmationOffersAResend() async {
        let links = makeLinks()
        links.noteConfirmationSent(email: "new@b.com")
        await links.open(url("?error_code=otp_expired"), now: now) { _ in }
        XCTAssertEqual(links.problem?.signInEntry, .resendConfirmation(email: "new@b.com"))
    }

    func testAUsedCodeReadsAsUsed() async {
        struct Spent: LocalizedError { var errorDescription: String? { "invalid flow state, no valid flow state found" } }
        let links = makeLinks()
        await links.open(url("?code=a&flow=recovery"), now: now) { _ in throw Spent() }
        XCTAssertEqual(links.problem?.kind, .expired)
        XCTAssertFalse(links.needsPasswordReset, "a failed link must not leave a password screen behind")
    }

    /// The link is still good; the same URL works on the next try.
    func testANetworkFailureKeepsTheRequestAndCanBeRetried() async throws {
        let links = makeLinks()
        links.noteResetRequested(email: "a@b.com", now: now)
        await links.open(url("?code=a"), now: now) { _ in throw URLError(.notConnectedToInternet) }

        let problem = try XCTUnwrap(links.problem)
        XCTAssertEqual(problem.kind, .network)
        XCTAssertFalse(problem.offersNewLink(signedIn: false))
        XCTAssertFalse(links.needsPasswordReset)

        await links.open(problem.url, now: now) { _ in }
        XCTAssertTrue(links.needsPasswordReset)
        XCTAssertNil(links.problem)
    }

    /// signIn, Sign in with Apple and sign-out all call clear(). Without it a
    /// failed reset turned the next sign-in into "Choose a new password".
    func testClearForgetsAFailedReset() async {
        let links = makeLinks()
        links.noteResetRequested(email: "a@b.com", now: now)
        links.beginPasswordReset()
        links.clear()
        XCTAssertFalse(links.needsPasswordReset)
        await links.open(url("?code=google"), now: now) { _ in }
        XCTAssertFalse(links.needsPasswordReset)
    }

    func testOtherLinksAreLeftAlone() async {
        let links = makeLinks()
        await links.open(URL(string: "com.desmoines.aipulse://event/42")!, now: now) { _ in XCTFail("not ours") }
        XCTAssertNil(links.problem)
    }
}
