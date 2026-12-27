import Foundation
import Supabase

/// What the sign-up form collected besides the address and password.
struct SignUpDetails: Equatable {
    var firstName: String?
    var lastName: String?
    var interests: [String] = []
    var emailOptIn = false
    var atLeast13 = false
    var acceptedTerms = false
    var answeredAt = Date()
}

/// The user metadata an email sign-up sends. handle_new_user stores the
/// profile and preferences from it and record_signup_consent writes the
/// consent rows, the same keys as the website's Auth.tsx.
///
/// The app used to send only `email_marketing_consent`, so no terms row was
/// ever written for an account made here, and with no
/// `communication_preferences` the lifecycle emails read a "no" as a yes.
struct SignUpMetadata: Encodable {
    struct Consent: Encodable {
        let terms_accepted: Bool
        let terms_accepted_at: String
        let terms_version: String
        let privacy_version: String
        let at_least_13: Bool
        let email_marketing_consent: Bool
        let sms_marketing_consent: Bool
        let personalization_consent: Bool
    }

    struct Preferences: Encodable {
        let email_notifications: Bool
        let sms_notifications: Bool
        let event_recommendations: Bool
    }

    let first_name: String?
    let last_name: String?
    let interests: [String]?
    let consent: Consent
    let communication_preferences: Preferences

    init(_ details: SignUpDetails) {
        first_name = details.firstName
        last_name = details.lastName
        let ids = InterestCatalog.normalize(details.interests)
        interests = ids.isEmpty ? nil : ids
        consent = Consent(
            terms_accepted: details.acceptedTerms,
            terms_accepted_at: ISO8601DateFormatter().string(from: details.answeredAt),
            terms_version: PolicyVersions.terms,
            privacy_version: PolicyVersions.privacy,
            at_least_13: details.atLeast13,
            email_marketing_consent: details.emailOptIn,
            sms_marketing_consent: false,
            personalization_consent: false
        )
        communication_preferences = Preferences(
            email_notifications: details.emailOptIn,
            sms_notifications: false,
            event_recommendations: false
        )
    }
}

/// One consent_records row from the "Finish setting up" screen. The website's
/// OAuth step writes the same ones (AuthCallback.tsx).
struct SetupConsentRow: Encodable, Equatable {
    let user_id: String
    let consent_type: String
    let granted: Bool
    let source: String
    let policy_version: String?
    let metadata: Metadata

    struct Metadata: Encodable, Equatable {
        var privacy_version: String?
        var at_least_13: Bool?
        var writer = "oauth_finish_setup"
        var platform = "ios"
    }

    static func rows(userId: String, emailOptIn: Bool) -> [SetupConsentRow] {
        [
            SetupConsentRow(
                user_id: userId, consent_type: "terms", granted: true, source: "signup",
                policy_version: PolicyVersions.terms,
                metadata: Metadata(privacy_version: PolicyVersions.privacy, at_least_13: true)
            ),
            SetupConsentRow(
                user_id: userId, consent_type: "marketing_email", granted: emailOptIn, source: "signup",
                policy_version: nil, metadata: Metadata()
            ),
        ]
    }

    /// `policy_version` is sent as null rather than left out: PostgREST takes
    /// the columns of a multi-row insert from the first row.
    func encode(to encoder: Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(user_id, forKey: .user_id)
        try c.encode(consent_type, forKey: .consent_type)
        try c.encode(granted, forKey: .granted)
        try c.encode(source, forKey: .source)
        try c.encode(policy_version, forKey: .policy_version)
        try c.encode(metadata, forKey: .metadata)
    }

    private enum CodingKeys: String, CodingKey {
        case user_id, consent_type, granted, source, policy_version, metadata
    }
}

@MainActor
protocol SetupConsentStoring {
    func hasTermsRow(userId: String) async throws -> Bool
    /// The email choice, where the senders read it.
    func saveEmailChoice(_ optIn: Bool) async throws
    func insert(_ rows: [SetupConsentRow]) async throws
}

/// Asks an Apple account for the age and terms answers Apple does not pass
/// along. Shown until answered; a check that could not run lets the person in
/// and asks at the next launch.
@MainActor
@Observable
final class FinishSetupService {
    static let shared = FinishSetupService()

    /// The account that still owes the answers. Routes the app to
    /// FinishSetupView.
    private(set) var pendingUserId: String?

    private let store: SetupConsentStoring
    private let defaults: UserDefaults

    init(store: SetupConsentStoring = SupabaseSetupConsentStore(), defaults: UserDefaults = .standard) {
        self.store = store
        self.defaults = defaults
    }

    private func recordedKey(_ userId: String) -> String { "terms_on_record_v1.\(userId.lowercased())" }

    /// `providers` are the account's identities; `acceptedAtSignUp` is the
    /// flag an email sign-up leaves in its metadata.
    func check(userId: String, providers: [String], acceptedAtSignUp: Bool) async {
        guard !acceptedAtSignUp, !providers.contains("email"), !providers.isEmpty,
              !defaults.bool(forKey: recordedKey(userId)) else {
            pendingUserId = nil
            return
        }
        do {
            if try await store.hasTermsRow(userId: userId) {
                defaults.set(true, forKey: recordedKey(userId))
                pendingUserId = nil
            } else {
                pendingUserId = userId
            }
        } catch {
            pendingUserId = nil
            AppLogger.auth.warning("Terms check failed; will ask at next launch")
        }
    }

    /// The preference goes first because writing it twice is harmless; the
    /// log rows are append-only, so they are the last thing that can fail.
    func submit(emailOptIn: Bool) async throws {
        guard let userId = pendingUserId else { return }
        try await store.saveEmailChoice(emailOptIn)
        try await store.insert(SetupConsentRow.rows(userId: userId, emailOptIn: emailOptIn))
        defaults.set(true, forKey: recordedKey(userId))
        pendingUserId = nil
    }

    /// Our write failed, which is not the user's problem to sit through.
    func postpone() { pendingUserId = nil }

    func reset() { pendingUserId = nil }
}

@MainActor
struct SupabaseSetupConsentStore: SetupConsentStoring {
    private var supabase: SupabaseClient? { SupabaseService.shared.client }

    nonisolated init() {}

    func hasTermsRow(userId: String) async throws -> Bool {
        guard let supabase else { throw AuthService.AuthError.notConfigured }
        struct Row: Decodable { let id: Int }
        let rows: [Row] = try await supabase
            .from("consent_records")
            .select("id")
            .eq("user_id", value: userId)
            .eq("consent_type", value: "terms")
            .eq("granted", value: true)
            .limit(1)
            .execute()
            .value
        return !rows.isEmpty
    }

    func saveEmailChoice(_ optIn: Bool) async throws {
        try await AccountEmailPreferenceService.shared.recordFirstAnswer(optIn)
        if optIn {
            try await EmailPreferencesService.shared.setWeeklyDigest(true)
        }
    }

    func insert(_ rows: [SetupConsentRow]) async throws {
        guard let supabase else { throw AuthService.AuthError.notConfigured }
        try await supabase
            .from("consent_records")
            .insert(rows, returning: .minimal)
            .execute()
    }
}
