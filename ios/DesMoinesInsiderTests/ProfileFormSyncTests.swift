import XCTest
@testable import DesMoinesInsider

/// A failed profile fetch used to blank the form, and a save sent all five
/// columns, so typing one name on a weak connection erased the rest of the
/// profile on every platform.
@MainActor
final class ProfileFormSyncTests: XCTestCase {

    private final class FakeAuth: ProfileProviding {
        var signedInUserId: String?
        var currentProfile: UserProfile?
        var profileLoadState: ProfileLoadState = .idle
        var isAuthenticated: Bool { signedInUserId != nil }

        var saved: [ProfilePatch] = []
        var saveError: Error?
        var signOutError: Error?
        /// Runs while the save is on its way, then the row the server returns.
        var duringSave: () -> Void = {}
        var savedRow: UserProfile?
        /// What reloadProfile finds.
        var reloadResult: ProfileFetchResult = .failed

        func reloadProfile() async { apply(reloadResult) }

        func apply(_ result: ProfileFetchResult) {
            guard let signedInUserId else { return }
            (currentProfile, profileLoadState) = result.resolve(previous: currentProfile, userId: signedInUserId)
        }

        func saveProfile(_ patch: ProfilePatch) async throws {
            saved.append(patch)
            duringSave()
            if let saveError { throw saveError }
            if let savedRow { currentProfile = savedRow }
        }

        func signOut(reason: SignOutReason) async throws {
            signedInUserId = nil
            currentProfile = nil
            if let signOutError { throw signOutError }
        }
    }

    private func profile(_ userId: String, first: String? = "Ada", interests: [String] = ["food", "music"]) -> UserProfile {
        UserProfile(
            id: "row-\(userId)", userId: userId,
            firstName: first, lastName: "Lovelace", email: "\(userId)@example.com",
            phone: "515-555-0100", location: "Beaverdale", interests: interests,
            userRole: "user", createdAt: "2026-01-01T00:00:00Z", updatedAt: "2026-01-01T00:00:00Z"
        )
    }

    private func loaded() -> (FakeAuth, ProfileViewModel) {
        let auth = FakeAuth()
        auth.signedInUserId = "USER-A"
        auth.apply(.found(profile("user-a")))
        let vm = ProfileViewModel(auth: auth)
        vm.sync()
        return (auth, vm)
    }

    private func json(_ patch: ProfilePatch) throws -> [String: Any] {
        try XCTUnwrap(JSONSerialization.jsonObject(with: JSONEncoder().encode(patch)) as? [String: Any])
    }

    // MARK: - Load results

    func testOnlyAMissingRowReadsAsMissing() {
        struct CodedError: Error { let code: String }
        guard case .missing = ProfileFetchResult.from(error: CodedError(code: "PGRST116")) else {
            return XCTFail("PGRST116 is the server saying there is no row")
        }
        for error in [CodedError(code: "57014") as Error, URLError(.notConnectedToInternet), URLError(.timedOut)] {
            guard case .failed = ProfileFetchResult.from(error: error) else {
                return XCTFail("\(error) says nothing about the row")
            }
        }
    }

    func testAFailedRefetchKeepsTheSameAccountsProfileOnly() {
        let kept = ProfileFetchResult.failed.resolve(previous: profile("user-a"), userId: "USER-A")
        XCTAssertEqual(kept.profile?.firstName, "Ada")
        XCTAssertEqual(kept.state, .failed)

        let other = ProfileFetchResult.failed.resolve(previous: profile("user-a"), userId: "USER-B")
        XCTAssertNil(other.profile)
        XCTAssertEqual(other.state, .failed)
    }

    // MARK: - The form

    func testAFailedRefetchKeepsTheForm() {
        let (auth, vm) = loaded()
        auth.apply(.failed)
        vm.sync()
        XCTAssertEqual(vm.firstName, "Ada")
        XCTAssertEqual(vm.selectedInterests, ["food", "music"])
        XCTAssertFalse(vm.didFailToLoad, "there is still a profile to show")
        XCTAssertTrue(vm.canEdit)
    }

    func testAFailedFirstLoadCannotSave() async {
        let auth = FakeAuth()
        auth.signedInUserId = "USER-A"
        auth.apply(.failed)
        let vm = ProfileViewModel(auth: auth)
        vm.sync()
        XCTAssertTrue(vm.didFailToLoad)
        XCTAssertFalse(vm.canEdit)
        XCTAssertNotEqual(vm.displayName, "Guest")

        vm.firstName = "Grace"
        XCTAssertFalse(vm.canSave)
        await vm.saveProfile()
        XCTAssertTrue(auth.saved.isEmpty)
        XCTAssertNil(vm.toast)

        auth.reloadResult = .found(profile("user-a"))
        await vm.retryLoad()
        XCTAssertFalse(vm.didFailToLoad)
        XCTAssertEqual(vm.lastName, "Lovelace")
        XCTAssertTrue(vm.canEdit)
    }

    func testAnAccountWithNoRowCanFillTheFormIn() async {
        let auth = FakeAuth()
        auth.signedInUserId = "USER-A"
        auth.apply(.missing)
        let vm = ProfileViewModel(auth: auth)
        vm.sync()
        XCTAssertTrue(vm.canEdit)
        vm.firstName = "Grace"
        vm.sync()
        XCTAssertEqual(vm.firstName, "Grace", "reappearing keeps the edit")
        XCTAssertTrue(vm.canSave)
    }

    func testReappearingWithEditsKeepsThem() {
        let (_, vm) = loaded()
        vm.phone = "515-555-0199"
        vm.sync()
        XCTAssertEqual(vm.phone, "515-555-0199")
        XCTAssertTrue(vm.isDirty)
    }

    func testAServerSideChangeIsTakenWhenNothingIsBeingEdited() {
        let (auth, vm) = loaded()
        auth.apply(.found(profile("user-a", interests: ["family"])))
        vm.sync()
        XCTAssertEqual(vm.selectedInterests, ["family"])
    }

    func testAnAccountSwitchShowsNothingOfThePreviousUser() {
        let (auth, vm) = loaded()
        vm.phone = "515-555-0199"

        auth.signedInUserId = "USER-B"
        auth.currentProfile = nil
        auth.profileLoadState = .loading
        vm.sync()
        XCTAssertEqual([vm.firstName, vm.lastName, vm.email, vm.phone, vm.location], ["", "", "", "", ""])
        XCTAssertTrue(vm.selectedInterests.isEmpty)
        XCTAssertFalse(vm.canEdit)

        auth.apply(.found(profile("user-b", first: "Grace")))
        vm.sync()
        XCTAssertEqual(vm.firstName, "Grace")
        XCTAssertEqual(vm.phone, "515-555-0100")
    }

    func testSigningOutEmptiesTheForm() {
        let (auth, vm) = loaded()
        auth.signedInUserId = nil
        auth.currentProfile = nil
        vm.sync()
        XCTAssertEqual(vm.firstName, "")
        XCTAssertFalse(vm.canSave)
    }

    // MARK: - What a save sends

    func testOnlyChangedKeysAreEncoded() async throws {
        let (auth, vm) = loaded()
        vm.firstName = " Grace "
        await vm.saveProfile()
        let body = try json(XCTUnwrap(auth.saved.first))
        XCTAssertEqual(Set(body.keys), ["first_name"])
        XCTAssertEqual(body["first_name"] as? String, "Grace")
    }

    func testAClearedFieldEncodesNull() async throws {
        let (auth, vm) = loaded()
        vm.phone = "   "
        vm.selectedInterests = []
        await vm.saveProfile()
        let body = try json(XCTUnwrap(auth.saved.first))
        XCTAssertEqual(Set(body.keys), ["phone", "interests"])
        XCTAssertTrue(body["phone"] is NSNull)
        XCTAssertEqual(body["interests"] as? [String], [])
    }

    func testAFailedSaveKeepsTheEditAndSaysSo() async {
        let (auth, vm) = loaded()
        auth.saveError = AuthService.AuthError.profileNotSaved
        vm.location = "Sherman Hill"
        await vm.saveProfile()
        XCTAssertNil(vm.toast)
        XCTAssertEqual(vm.errorMessage, "Your profile wasn't saved. Please try again.")
        XCTAssertEqual(vm.location, "Sherman Hill")
        XCTAssertTrue(vm.canSave)
    }

    /// The whole form used to be refilled from the saved row, which erased
    /// anything typed while a slow save was on its way.
    func testTypingDuringASaveIsKept() async {
        let (auth, vm) = loaded()
        vm.firstName = " Grace "
        vm.location = "Sherman Hill"
        auth.savedRow = profile("user-a", first: "Grace")
        auth.duringSave = {
            XCTAssertFalse(vm.canSave, "one save at a time")
            vm.location = "Sherman Hill, Des Moines"
            vm.toggleInterest("sports")
            vm.sync()
        }
        await vm.saveProfile()
        XCTAssertEqual(vm.firstName, "Grace", "an untouched field takes the saved value")
        XCTAssertEqual(vm.location, "Sherman Hill, Des Moines")
        XCTAssertTrue(vm.selectedInterests.contains("sports"))
        XCTAssertEqual(vm.savedSnapshot.firstName, "Grace")
        XCTAssertTrue(vm.canSave, "what was typed meanwhile is not saved yet")

        // And the next save sends only that.
        auth.duringSave = {}
        await vm.saveProfile()
        XCTAssertNil(auth.saved.last?.firstName)
        XCTAssertEqual(auth.saved.last?.location, .some(.some("Sherman Hill, Des Moines")))
    }

    func testASaveWithNothingTypedMeanwhileLeavesNothingToSave() async {
        let (auth, vm) = loaded()
        vm.firstName = "Grace"
        auth.savedRow = profile("user-a", first: "Grace")
        await vm.saveProfile()
        XCTAssertFalse(vm.isDirty)
    }

    // MARK: - What a failure says

    private struct DatabaseError: LocalizedError {
        var errorDescription: String? { "new row violates row-level security policy for table \"profiles\"" }
    }

    func testAFailedSaveNeverShowsTheDatabasesWords() async {
        let (auth, vm) = loaded()
        auth.saveError = DatabaseError()
        vm.location = "Sherman Hill"
        await vm.saveProfile()
        XCTAssertEqual(vm.errorMessage, "Your profile wasn't saved. Please try again.")
        XCTAssertEqual(vm.errorTitle, "Couldn't Save")

        auth.saveError = URLError(.notConnectedToInternet)
        await vm.saveProfile()
        XCTAssertEqual(
            vm.errorMessage,
            "Couldn't reach Des Moines Insider, so your changes aren't saved. They're still here. Check your connection and try again."
        )
    }

    func testAFailedSignOutRequestSaysWhatIsAndIsNotDone() async {
        let (auth, vm) = loaded()
        auth.signOutError = URLError(.timedOut)
        await vm.signOut()
        XCTAssertFalse(vm.isAuthenticated)
        XCTAssertEqual(vm.errorTitle, "Signed Out")
        XCTAssertEqual(vm.errorMessage, ProfileViewModel.signOutIncomplete)
    }

    func testDeletionMessages() {
        typealias Failure = AccountDeletionService.DeletionError
        let generic = "Your account was not deleted. Please try again or contact privacy@desmoinesinsider.com."
        XCTAssertEqual(AccountDeletionService.message(for: DatabaseError()), generic)
        XCTAssertEqual(AccountDeletionService.message(for: Failure.notConfigured), generic)
        XCTAssertEqual(
            AccountDeletionService.message(for: Failure.server(status: 409, code: nil, message: "Cancel your plan first.")),
            "Cancel your plan first."
        )
        XCTAssertTrue(AccountDeletionService.message(for: URLError(.timedOut)).contains("can't tell whether"))
    }

    /// Interests order the For You fallback, so Home has to hear of it.
    func testSavingInterestsRefreshesThePicksAndSavingANameDoesNot() async {
        let auth = FakeAuth()
        auth.signedInUserId = "USER-A"
        auth.apply(.found(profile("user-a")))
        let refreshed = expectation(description: "picks refreshed")
        let vm = ProfileViewModel(auth: auth, refreshPicks: { refreshed.fulfill() })
        vm.sync()
        vm.firstName = "Grace"
        await vm.saveProfile()
        // A second fulfil would fail the test, so the name save above must
        // not have asked.
        vm.toggleInterest("sports")
        await vm.saveProfile()
        await fulfillment(of: [refreshed], timeout: 5)
    }

    func testNilIfBlankTrims() {
        XCTAssertNil(ProfileViewModel.nilIfBlank("   "))
        XCTAssertEqual(ProfileViewModel.nilIfBlank(" Ada "), "Ada")
    }
}
