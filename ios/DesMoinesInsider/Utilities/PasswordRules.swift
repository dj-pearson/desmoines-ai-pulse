import Foundation

/// The password rules the auth server enforces (supabase/config.toml
/// password_requirements), in the website's order and words
/// (src/lib/passwordStrength.ts).
///
/// The old meter called "abcdefg1" medium and let it through, and the server
/// then refused it with raw text.
enum PasswordRule: String, CaseIterable, Identifiable {
    case length, lowercase, uppercase, number, symbol

    var id: String { rawValue }

    /// Supabase's own symbol set. A character outside it (a space, an accent)
    /// does not count as a symbol to the server either.
    static let symbols = Set(#"!@#$%^&*()_+-=[]{};'\:"|<>?,./`~"#)

    static let minimumLength = 8
    static let maximumLength = 128

    var label: String {
        switch self {
        case .length: return "At least 8 characters"
        case .lowercase: return "A lowercase letter"
        case .uppercase: return "An uppercase letter"
        case .number: return "A number"
        case .symbol: return "A symbol, like ! or -"
        }
    }

    private var instruction: String {
        switch self {
        case .length: return "Use at least 8 characters."
        case .lowercase: return "Add a lowercase letter."
        case .uppercase: return "Add an uppercase letter."
        case .number: return "Add a number."
        case .symbol: return "Add a symbol, like ! or -."
        }
    }

    func isMet(by password: String) -> Bool {
        switch self {
        case .length: return password.utf16.count >= Self.minimumLength
        case .lowercase: return password.contains { ("a"..."z").contains($0) }
        case .uppercase: return password.contains { ("A"..."Z").contains($0) }
        case .number: return password.contains { ("0"..."9").contains($0) }
        case .symbol: return password.contains { Self.symbols.contains($0) }
        }
    }

    /// What to fix first, or nil when the server will take the password.
    static func problem(with password: String) -> String? {
        if password.utf16.count > maximumLength { return "Keep it under 128 characters." }
        return allCases.first { !$0.isMet(by: password) }?.instruction
    }
}
