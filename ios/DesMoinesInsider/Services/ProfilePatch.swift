import Foundation
import Supabase

// MARK: - Load state

/// Where the signed-in user's profile stands. `currentProfile == nil` used to
/// mean "no row", "not fetched yet" and "the fetch failed" all at once, so a
/// dropped connection looked like an account with nothing in it.
enum ProfileLoadState: Equatable {
    case idle
    case loading
    case loaded
    /// The server answered that there is no row (PGRST116).
    case missing
    /// The fetch failed. The last good profile is kept when there is one.
    case failed
}

/// What one profile request came back with.
enum ProfileFetchResult {
    case found(UserProfile)
    case missing
    case failed

    /// `.single()` answers PGRST116 for zero rows. Anything else (offline,
    /// timeout, 5xx, an expired token) says nothing about the row.
    static func from(error: Error) -> ProfileFetchResult {
        ServerErrorCode.of(error) == "PGRST116" ? .missing : .failed
    }

    /// The profile and state to hold after this result. Pure, so a failed
    /// refetch keeping the profile is something a test can assert.
    func resolve(previous: UserProfile?, userId: String) -> (profile: UserProfile?, state: ProfileLoadState) {
        switch self {
        case .found(let profile):
            return (profile, .loaded)
        case .missing:
            return (nil, .missing)
        case .failed:
            let kept = previous.flatMap { UserID.same($0.userId, userId) ? $0 : nil }
            return (kept, .failed)
        }
    }
}

/// User ids reach the app in two spellings: `UUID.uuidString` is upper case
/// and Postgres returns lower case.
enum UserID {
    static func same(_ a: String?, _ b: String?) -> Bool {
        guard let a, let b else { return false }
        return a.caseInsensitiveCompare(b) == .orderedSame
    }
}

/// The `code` of a PostgREST or Postgres error, read structurally for other
/// error types so a test can throw its own.
enum ServerErrorCode {
    static func of(_ error: Error) -> String? {
        if let postgrest = error as? PostgrestError { return postgrest.code }
        return Mirror(reflecting: error).children.first { $0.label == "code" }?.value as? String
    }
}

// MARK: - PATCH body

/// The profile columns a save changes, and nothing else.
///
/// Each field has three states: `nil` leaves the key out of the request,
/// `.some(nil)` sends JSON null (the user cleared it) and `.some(value)` sends
/// the value. Sending all five columns on every save is what let a form that
/// had loaded blank wipe the stored name, phone, location and interests when
/// one field was typed. The server guards every other column
/// (20261010000001).
struct ProfilePatch: Encodable, Equatable {
    var firstName: String??
    var lastName: String??
    var phone: String??
    var location: String??
    var interests: [String]?

    var isEmpty: Bool { self == ProfilePatch() }

    enum CodingKeys: String, CodingKey {
        case firstName = "first_name"
        case lastName = "last_name"
        case phone, location, interests
    }

    func encode(to encoder: Encoder) throws {
        var container = encoder.container(keyedBy: CodingKeys.self)
        // `encode` on an Optional writes null for nil; the outer `if let`
        // decides whether the key is there at all.
        if let firstName { try container.encode(firstName, forKey: .firstName) }
        if let lastName { try container.encode(lastName, forKey: .lastName) }
        if let phone { try container.encode(phone, forKey: .phone) }
        if let location { try container.encode(location, forKey: .location) }
        if let interests { try container.encode(interests, forKey: .interests) }
    }
}
