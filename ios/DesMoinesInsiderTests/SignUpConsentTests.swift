import XCTest
@testable import DesMoinesInsider

/// What an account made in the app leaves on record about terms, age and email.
@MainActor
final class SignUpConsentTests: XCTestCase {

    private func object(_ value: some Encodable) throws -> [String: Any] {
        try XCTUnwrap(JSONSerialization.jsonObject(with: JSONEncoder().encode(value)) as? [String: Any])
    }

    func testMetadataCarriesTheKeysTheServerReads() throws {
        let details = SignUpDetails(
            firstName: "Ada", lastName: nil, interests: ["Music", "food"], emailOptIn: false,
            atLeast13: true, acceptedTerms: true, answeredAt: Date(timeIntervalSince1970: 1_800_000_000)
        )
        let json = try object(SignUpMetadata(details))
        XCTAssertEqual(json["first_name"] as? String, "Ada")
        XCTAssertNil(json["last_name"])
        XCTAssertEqual(json["interests"] as? [String], ["music", "food"])

        let consent = try XCTUnwrap(json["consent"] as? [String: Any])
        XCTAssertEqual(consent["terms_accepted"] as? Bool, true)
        XCTAssertEqual(consent["terms_accepted_at"] as? String, "2027-01-15T08:00:00Z")
        XCTAssertEqual(consent["terms_version"] as? String, PolicyVersions.terms)
        XCTAssertEqual(consent["privacy_version"] as? String, PolicyVersions.privacy)
        XCTAssertEqual(consent["at_least_13"] as? Bool, true)
        XCTAssertEqual(consent["email_marketing_consent"] as? Bool, false)
        XCTAssertEqual(consent["sms_marketing_consent"] as? Bool, false)
        XCTAssertEqual(consent["personalization_consent"] as? Bool, false)

        // An explicit false: the lifecycle job reads a missing key as yes.
        let preferences = try XCTUnwrap(json["communication_preferences"] as? [String: Any])
        XCTAssertEqual(preferences["email_notifications"] as? Bool, false)
        XCTAssertEqual(preferences["sms_notifications"] as? Bool, false)
        XCTAssertEqual(preferences["event_recommendations"] as? Bool, false)
    }

    func testAnOptInReachesBothPlaces() throws {
        let json = try object(SignUpMetadata(SignUpDetails(emailOptIn: true)))
        XCTAssertEqual((json["consent"] as? [String: Any])?["email_marketing_consent"] as? Bool, true)
        XCTAssertEqual((json["communication_preferences"] as? [String: Any])?["email_notifications"] as? Bool, true)
    }

    // MARK: - Finish setting up

    private final class FakeStore: SetupConsentStoring {
        var hasTerms = false
        var error: Error?
        var checks = 0
        var rows: [SetupConsentRow] = []
        var emailChoice: Bool?
        func hasTermsRow(userId: String) async throws -> Bool {
            checks += 1
            if let error { throw error }
            return hasTerms
        }
        func saveEmailChoice(_ optIn: Bool) async throws {
            if let error { throw error }
            emailChoice = optIn
        }
        func insert(_ rows: [SetupConsentRow]) async throws {
            if let error { throw error }
            self.rows += rows
        }
    }

    private static let suiteName = "SignUpConsentTests"
    private let userId = "4B0C7F0E-0000-4000-8000-000000000001"

    private func makeService() -> (FinishSetupService, FakeStore) {
        let defaults = UserDefaults(suiteName: Self.suiteName)!
        defaults.removePersistentDomain(forName: Self.suiteName)
        let store = FakeStore()
        return (FinishSetupService(store: store, defaults: defaults), store)
    }

    func testAnAppleAccountWithNoTermsRowIsAskedOnce() async throws {
        let (service, store) = makeService()
        await service.check(userId: userId, providers: ["apple"], acceptedAtSignUp: false)
        XCTAssertEqual(service.pendingUserId, userId)

        try await service.submit(emailOptIn: false)
        XCTAssertNil(service.pendingUserId)
        XCTAssertEqual(store.emailChoice, false)
        XCTAssertEqual(store.rows.map(\.consent_type), ["terms", "marketing_email"])
        XCTAssertEqual(store.rows.map(\.granted), [true, false])
        XCTAssertEqual(store.rows[0].policy_version, PolicyVersions.terms)
        XCTAssertEqual(store.rows[0].metadata.at_least_13, true)

        await service.check(userId: userId, providers: ["apple"], acceptedAtSignUp: false)
        XCTAssertNil(service.pendingUserId)
        XCTAssertEqual(store.checks, 1, "answered, so not looked up again")
    }

    func testNobodyElseIsAsked() async {
        let (service, store) = makeService()
        await service.check(userId: userId, providers: ["email"], acceptedAtSignUp: false)
        XCTAssertNil(service.pendingUserId)
        await service.check(userId: userId, providers: ["apple"], acceptedAtSignUp: true)
        XCTAssertNil(service.pendingUserId)
        store.hasTerms = true
        await service.check(userId: userId, providers: ["apple"], acceptedAtSignUp: false)
        XCTAssertNil(service.pendingUserId)
    }

    func testAFailedCheckLetsThePersonInAndAsksNextLaunch() async {
        let (service, store) = makeService()
        store.error = URLError(.timedOut)
        await service.check(userId: userId, providers: ["apple"], acceptedAtSignUp: false)
        XCTAssertNil(service.pendingUserId)

        store.error = nil
        await service.check(userId: userId, providers: ["apple"], acceptedAtSignUp: false)
        XCTAssertEqual(service.pendingUserId, userId)
    }

    func testAFailedSaveKeepsAsking() async {
        let (service, store) = makeService()
        await service.check(userId: userId, providers: ["apple"], acceptedAtSignUp: false)
        store.error = URLError(.timedOut)
        do {
            try await service.submit(emailOptIn: true)
            XCTFail("the failure must reach the screen")
        } catch {}
        XCTAssertEqual(service.pendingUserId, userId)
    }

    func testRowsSendAnExplicitNullVersionForTheEmailRow() throws {
        let rows = SetupConsentRow.rows(userId: userId, emailOptIn: true)
        let json = try object(rows[1])
        XCTAssertTrue(json["policy_version"] is NSNull)
    }
}
