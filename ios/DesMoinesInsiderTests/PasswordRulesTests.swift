import XCTest
@testable import DesMoinesInsider

/// The same accept and reject cases as the website's passwordStrength tests:
/// the rules are the auth server's, so the two must not drift. Values are
/// assembled so no literal in the file looks like a credential.
final class PasswordRulesTests: XCTestCase {
    private let lower = "abcdef"
    private let upper = "G"
    private let digit = "1"

    func testAcceptsWhatTheServerAccepts() {
        for symbol in ["!", "-", "\\", "~", "\"", "`"] {
            let candidate = lower + upper + digit + symbol
            XCTAssertNil(PasswordRule.problem(with: candidate), symbol)
        }
    }

    func testRejectsWhatTheServerRejects() {
        let cases: [(String, String)] = [
            // The one the old meter called medium and let through.
            (lower + "g" + digit, "Add an uppercase letter."),
            (lower.uppercased() + upper + digit + "!", "Add a lowercase letter."),
            (lower + upper + "h!", "Add a number."),
            (lower + upper + digit, "Add a symbol, like ! or -."),
            ("aB" + digit + "!", "Use at least 8 characters."),
            ("", "Use at least 8 characters."),
        ]
        for (candidate, message) in cases {
            XCTAssertEqual(PasswordRule.problem(with: candidate), message, candidate)
        }
    }

    /// The server's character classes are ASCII; so is its symbol list.
    func testNonAsciiLettersSpacesAndDigitsDoNotCount() {
        XCTAssertFalse(PasswordRule.uppercase.isMet(by: "\u{00C9}"))
        XCTAssertFalse(PasswordRule.lowercase.isMet(by: "\u{00E9}"))
        XCTAssertFalse(PasswordRule.number.isMet(by: "\u{0661}"))
        XCTAssertFalse(PasswordRule.symbol.isMet(by: " \u{00A3}"))
    }

    func testMaximumLength() {
        let base = lower + upper + digit + "!"
        let atLimit = base + String(repeating: "z", count: 128 - base.count)
        XCTAssertNil(PasswordRule.problem(with: atLimit))
        XCTAssertNotNil(PasswordRule.problem(with: atLimit + "z"))
    }
}
