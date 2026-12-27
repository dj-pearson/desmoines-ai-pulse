import XCTest
@testable import DesMoinesInsider

/// How far a sign-out reaches, and what it leaves for the next account.
@MainActor
final class SignOutHygieneTests: XCTestCase {

    func testOnlyTheButtonAndDeletionEndEverySession() {
        XCTAssertEqual(
            SignOutReason.allCases.filter(\.endsEverySession), [.userRequested, .accountDeleted],
            "an idle or locked phone must not sign the website out"
        )
    }

    /// What the next account on the phone could pick up. Holds whether or not
    /// the server answers.
    func testSigningOutLeavesNoInterestsOrOptInBehind() async {
        let savedInterests = InterestPreferences.shared.local
        let savedConsent = ConsentService.shared.emailConsent
        defer {
            InterestPreferences.shared.local = savedInterests
            ConsentService.shared.emailConsent = savedConsent
        }
        InterestPreferences.shared.local = ["music"]
        ConsentService.shared.emailConsent = true
        XCTAssertEqual(InterestPreferences.shared.local, ["music"])

        try? await AuthService.shared.signOut(reason: .inactivity)

        XCTAssertEqual(InterestPreferences.shared.local, [])
        XCTAssertFalse(ConsentService.shared.emailConsent)
        XCTAssertTrue(ForYouService.shared.recommendations.isEmpty)
        XCTAssertFalse(AuthService.shared.isAuthenticated)
        XCTAssertFalse(AuthService.shared.needsSecondFactor)
    }

    // MARK: - The name Apple gives once

    private func profile(first: String?, last: String?) throws -> UserProfile {
        var json: [String: Any] = [
            "id": "p1", "user_id": "u1",
            "created_at": "2026-01-01T00:00:00Z", "updated_at": "2026-01-01T00:00:00Z",
        ]
        json["first_name"] = first
        json["last_name"] = last
        return try JSONDecoder().decode(UserProfile.self, from: JSONSerialization.data(withJSONObject: json))
    }

    func testAnAppleNameFillsOnlyBlanks() throws {
        let name = try XCTUnwrap(AppleName(givenName: "Ada", familyName: "Lovelace"))
        XCTAssertEqual(name.patch(for: nil), ProfilePatch(firstName: "Ada", lastName: "Lovelace"))
        XCTAssertEqual(name.patch(for: try profile(first: "Augusta", last: " ")), ProfilePatch(lastName: "Lovelace"))
        XCTAssertTrue(name.patch(for: try profile(first: "A", last: "B")).isEmpty)
        XCTAssertNil(AppleName(givenName: " ", familyName: nil), "later sign-ins carry no name")
    }

    func testAnAppleNameWaitsOutFailuresThenIsForgotten() async throws {
        let store = AppleNameStore(secrets: MemorySecrets())
        store.save(try XCTUnwrap(AppleName(givenName: "Ada", familyName: "Lovelace")), for: "apple-1")
        let blank = try profile(first: nil, last: nil)
        var writes: [ProfilePatch] = []

        await store.apply(appleUserId: "apple-1", profile: nil, state: .failed) { writes.append($0) }
        XCTAssertTrue(writes.isEmpty, "an unread profile is not a blank one")

        await store.apply(appleUserId: "apple-1", profile: blank, state: .loaded) { _ in throw URLError(.timedOut) }
        XCTAssertNotNil(store.name(for: "apple-1"), "kept for the next launch")

        await store.apply(appleUserId: "apple-2", profile: blank, state: .loaded) { writes.append($0) }
        XCTAssertTrue(writes.isEmpty, "another Apple id's name")

        await store.apply(appleUserId: "apple-1", profile: blank, state: .loaded) { writes.append($0) }
        XCTAssertEqual(writes, [ProfilePatch(firstName: "Ada", lastName: "Lovelace")])
        XCTAssertNil(store.name(for: "apple-1"))
    }
}
