import Foundation

/// Versions of the documents the sign-up terms toggle agrees to.
///
/// The website's copy (src/lib/policyVersions.ts) is the source. A consent row
/// written here has to name the same text, so scripts/check-policy-versions.mjs
/// fails when the two differ.
enum PolicyVersions {
    static let terms = "2026-03-10"
    static let privacy = "2025-11-25"
}
