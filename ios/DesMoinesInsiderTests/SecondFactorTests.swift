import XCTest
@testable import DesMoinesInsider

/// Two-step sign-in and the Account Security screen.
@MainActor
final class SecondFactorTests: XCTestCase {

    private struct Failure: LocalizedError {
        let text: String
        var errorDescription: String? { text }
    }

    private final class FakeAccount: AccountSecurityProviding {
        var accountEmail: String? = "a@b.com"
        var signInProviders = ["email"]
        var hasTwoStep = true
        var challengesStarted = 0
        var challengeLifetime: TimeInterval = 300
        var now = Date(timeIntervalSince1970: 1_800_000_000)
        var verifyError: Error?
        var verified: [(challenge: String, code: String)] = []
        var changeError: Error?
        var changed: [(password: String, code: String)] = []
        var othersError: Error?
        var othersCount = 0
        var resets: [String] = []
        var reasons: [SignOutReason] = []

        func startSecondFactorChallenge() async throws -> SecondFactorChallenge {
            challengesStarted += 1
            return SecondFactorChallenge(
                factorId: "f", id: "c\(challengesStarted)", expiresAt: now.addingTimeInterval(challengeLifetime)
            )
        }
        func verifySecondFactor(_ challenge: SecondFactorChallenge, code: String) async throws {
            verified.append((challenge.id, code))
            if let verifyError { throw verifyError }
        }
        func sendPasswordChangeCode() async throws {}
        func changePassword(to newPassword: String, code: String) async throws {
            if let changeError { throw changeError }
            changed.append((newPassword, code))
        }
        func signOutOtherDevices() async throws {
            othersCount += 1
            if let othersError { throw othersError }
        }
        func resetPassword(email: String) async throws { resets.append(email) }
        func signOut(reason: SignOutReason) async throws { reasons.append(reason) }
    }

    // MARK: - The gate

    func testOnlyAnUnansweredFactorBlocks() async {
        let blocked = await SecondFactorGate.isOwed { ("aal1", "aal2") }
        XCTAssertTrue(blocked)
        let answered = await SecondFactorGate.isOwed { ("aal2", "aal2") }
        XCTAssertFalse(answered)
        let noFactor = await SecondFactorGate.isOwed { ("aal1", "aal1") }
        XCTAssertFalse(noFactor)
        let unknown = await SecondFactorGate.isOwed { (nil, nil) }
        XCTAssertFalse(unknown)
        let unreadable = await SecondFactorGate.isOwed { throw URLError(.timedOut) }
        XCTAssertFalse(unreadable, "our failed lookup must not lock anyone out")
    }

    // MARK: - The code

    private func makeTwoStep() -> (TwoStepViewModel, FakeAccount) {
        let account = FakeAccount()
        return (TwoStepViewModel(auth: account, now: { account.now }), account)
    }

    func testCodeKeepsSixDigitsOnly() {
        let (vm, _) = makeTwoStep()
        vm.code = "12a 34"
        XCTAssertEqual(vm.code, "1234")
        XCTAssertFalse(vm.canSubmit)
        vm.code = "12345678"
        XCTAssertEqual(vm.code, "123456")
        XCTAssertTrue(vm.canSubmit)
    }

    func testARightCodeUsesThePreparedChallenge() async {
        let (vm, account) = makeTwoStep()
        await vm.prepare()
        vm.code = "123456"
        await vm.submit()
        XCTAssertEqual(account.verified.map(\.challenge), ["c1"])
        XCTAssertNil(vm.message)
    }

    func testAWrongCodeSaysSoAndTheNextTryHasAFreshChallenge() async {
        let (vm, account) = makeTwoStep()
        await vm.prepare()
        account.verifyError = Failure(text: "Invalid TOTP code entered")
        vm.code = "123456"
        await vm.submit()
        XCTAssertEqual(vm.message, SecondFactorFailure.wrongCode.message)
        XCTAssertEqual(vm.code, "")

        account.verifyError = nil
        vm.code = "654321"
        XCTAssertNil(vm.message, "typing clears it")
        await vm.submit()
        XCTAssertEqual(account.verified.map(\.challenge), ["c1", "c2"])
    }

    func testAnExpiredChallengeIsReplacedBeforeItIsUsed() async {
        let (vm, account) = makeTwoStep()
        await vm.prepare()
        account.now = account.now.addingTimeInterval(301)
        vm.code = "123456"
        await vm.submit()
        XCTAssertEqual(account.verified.map(\.challenge), ["c2"])
    }

    func testFailureCopy() {
        XCTAssertEqual(SecondFactorFailure.from(Failure(text: "mfa_challenge_expired")), .expired)
        XCTAssertEqual(SecondFactorFailure.from(Failure(text: "mfa_verification_failed")), .wrongCode)
        XCTAssertEqual(SecondFactorFailure.from(URLError(.notConnectedToInternet)), .network)
    }

    func testADifferentAccountEndsThisSessionOnly() async {
        let (vm, account) = makeTwoStep()
        await vm.useDifferentAccount()
        XCTAssertEqual(account.reasons, [.differentAccount])
        XCTAssertFalse(SignOutReason.differentAccount.endsEverySession)
    }

    // MARK: - Account Security

    private let newPassword = "Aa1!" + String(repeating: "z", count: 6)

    func testChangingThePasswordSignsOutTheOthers() async {
        let account = FakeAccount()
        let vm = AccountSecurityViewModel(auth: account)
        await vm.sendCode()
        XCTAssertEqual(vm.step, .codeSent)
        vm.code = " 112233 "
        vm.newPassword = "short"
        XCTAssertFalse(vm.canSavePassword)
        vm.newPassword = newPassword
        await vm.savePassword()

        XCTAssertEqual(account.changed.map(\.code), ["112233"])
        XCTAssertEqual(account.othersCount, 1)
        XCTAssertEqual(vm.notice, AccountSecurityViewModel.passwordChanged)
        XCTAssertEqual(vm.step, .idle)
        XCTAssertEqual(vm.newPassword, "")
    }

    func testAPasswordChangeThatLeavesOthersSignedInSaysSo() async {
        let account = FakeAccount()
        account.othersError = URLError(.timedOut)
        let vm = AccountSecurityViewModel(auth: account)
        await vm.sendCode()
        vm.code = "112233"
        vm.newPassword = newPassword
        await vm.savePassword()
        XCTAssertEqual(vm.notice, AccountSecurityViewModel.passwordChangedOthersRemain)
    }

    func testARefusedCodeKeepsTheFormAndTheOtherSessions() async {
        let account = FakeAccount()
        account.changeError = Failure(text: "reauthentication_not_valid")
        let vm = AccountSecurityViewModel(auth: account)
        await vm.sendCode()
        vm.code = "000000"
        vm.newPassword = newPassword
        await vm.savePassword()
        XCTAssertEqual(vm.step, .codeSent)
        XCTAssertEqual(vm.newPassword, newPassword)
        XCTAssertEqual(vm.passwordMessage, AuthErrorMapper.message(for: .badReauthenticationCode, mode: .reset))
        XCTAssertEqual(account.othersCount, 0)
    }

    func testAFailedSignOutOfOthersIsPlain() async {
        let account = FakeAccount()
        account.othersError = URLError(.notConnectedToInternet)
        let vm = AccountSecurityViewModel(auth: account)
        await vm.signOutOthers()
        XCTAssertEqual(vm.notice, AccountSecurityViewModel.signOutOthersFailed)
        XCTAssertEqual(vm.notice?.title, "Couldn't sign out other devices")
    }

    func testAnAppleOnlyAccountSetsAPasswordByEmail() async {
        let account = FakeAccount()
        account.signInProviders = ["apple"]
        let vm = AccountSecurityViewModel(auth: account)
        XCTAssertFalse(vm.hasPassword)
        XCTAssertEqual(vm.signInMethods, ["Apple"])
        await vm.sendSetPasswordEmail()
        XCTAssertEqual(account.resets, ["a@b.com"])
        XCTAssertEqual(vm.notice?.title, "Check your email")
    }
}
