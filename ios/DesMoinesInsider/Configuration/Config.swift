import Foundation

/// Central configuration for the Des Moines Insider iOS app.
///
/// Credentials are resolved in this order:
///   1. `GeneratedSecrets` (written by `scripts/generate-secrets.sh` at build time)
///   2. Info.plist build-setting substitution (`$(SUPABASE_URL)`)
///   3. If both are empty the app displays a configuration-error screen instead of crashing.
enum Config {
    // MARK: - Supabase

    /// Resolved Supabase project URL, or `nil` when credentials are missing.
    static let supabaseURL: URL? = {
        // 1. Generated secrets (most reliable — avoids xcconfig :// comment bug)
        if !GeneratedSecrets.supabaseURL.isEmpty,
           let url = URL(string: GeneratedSecrets.supabaseURL) {
            return url
        }
        // 2. Fallback: Info.plist build-setting substitution
        if let plistValue = Bundle.main.infoDictionary?["SUPABASE_URL"] as? String,
           !plistValue.isEmpty,
           !plistValue.hasPrefix("$("),        // still a build-setting variable reference
           let url = URL(string: plistValue) {
            return url
        }
        return nil
    }()

    /// Resolved Supabase anonymous key, or `nil` when credentials are missing.
    static let supabaseAnonKey: String? = {
        // 1. Generated secrets
        if !GeneratedSecrets.supabaseAnonKey.isEmpty {
            return GeneratedSecrets.supabaseAnonKey
        }
        // 2. Fallback: Info.plist
        if let plistValue = Bundle.main.infoDictionary?["SUPABASE_ANON_KEY"] as? String,
           !plistValue.isEmpty,
           !plistValue.hasPrefix("$(") {
            return plistValue
        }
        return nil
    }()

    /// `true` when both Supabase credentials are present and valid.
    static var isConfigured: Bool {
        supabaseURL != nil && supabaseAnonKey != nil
    }

    // MARK: - App

    static let appName = "Des Moines Insider"
    static let appBundleId = "com.desmoines.aipulse"
    static let siteURL = URL(string: "https://desmoinesinsider.com")!
    static let supportEmail = "support@desmoinesinsider.com"

    /// The App Store id ("Des Moines Insider - Events",
    /// itunes.apple.com/lookup?id=6759137729). Keep it equal to
    /// IOS_APP_STORE_ID in supabase/functions/version-check/index.ts. The App
    /// Clip does not need it: its SKOverlay.AppClipConfiguration always offers
    /// the parent app (IOS-DD-PLATFORM-04 / -21).
    static let appStoreId = "6759137729"

    /// The unassigned-id sentinel; an App Store URL ending in it is a dead page.
    static let appStoreIdPlaceholder = "0000000000"

    /// The app's App Store page once appStoreId is real, else the website, so
    /// the force-update screen's button always leads somewhere before the
    /// server supplies a storeUrl (IOS-DD-PLATFORM-09 / -21).
    static var appStoreURL: URL {
        guard appStoreId != appStoreIdPlaceholder,
              let url = URL(string: "https://apps.apple.com/app/id\(appStoreId)") else { return siteURL }
        return url
    }

    /// Marketing version (CFBundleShortVersionString), e.g. "1.2.0". Sent to the
    /// `version-check` edge function on launch (IOS-AUDIT-REL-001).
    static var appVersion: String {
        Bundle.main.infoDictionary?["CFBundleShortVersionString"] as? String ?? "1.0.0"
    }

    // MARK: - Defaults

    /// Des Moines, Iowa center coordinates
    static let defaultLatitude = 41.5868
    static let defaultLongitude = -93.625
    /// Where the Home ribbon's weather is for: downtown, for everyone. Fixed,
    /// so the third-party weather host never learns where a user is.
    static let weatherLatitude = 41.59
    static let weatherLongitude = -93.62
    static let defaultSearchRadiusMiles = 30.0

    // MARK: - Pagination

    static let defaultPageSize = 30
    static let maxPageSize = 100

    // MARK: - Cache

    static let cacheExpirationMinutes = 5

    // MARK: - Feature Flags

    static let enableAIFeatures = true
    static let enablePushNotifications = false

    /// Certificate pinning enforcement (IOS-AUDIT-SEC-001). The pinning delegate
    /// is ALWAYS installed on the Supabase URLSession, but enforcement (rejecting
    /// a non-pinned cert) only happens in Release when this is `true`. It ships
    /// `false` so the delegate runs report-only until the pinned SPKI hashes in
    /// CertificatePinningService are verified against the live Supabase host —
    /// flipping it on with stale hashes would block all API traffic. DEBUG is
    /// always report-only regardless.
    static let certificatePinningEnforced = false

    // MARK: - Testing

    /// `true` when the app is launched by XCUITest (Fastlane Snapshot, etc.).
    /// Debug builds only: the flag switches off the auth listener (and with it
    /// the biometric gate), the version check, ads and entitlement sync, so a
    /// Release binary must not honour it (IOS-DD-PLATFORM-16). Snapshot runs
    /// the Debug test configuration.
    static let isUITesting: Bool = {
        #if DEBUG
        return ProcessInfo.processInfo.arguments.contains("--uitesting")
        #else
        return false
        #endif
    }()

    /// Optional screen for Fastlane Snapshot to deep-link into for App Store
    /// screenshots (IOS-COMPLY-005). Passed as `--uiTestScreen <name>`, e.g.
    /// "discover", "tripPlanner", "paywall", or "hub". Only meaningful under
    /// `isUITesting`; returns nil when absent.
    static var uiTestScreen: String? {
        guard isUITesting else { return nil }
        let args = ProcessInfo.processInfo.arguments
        guard let idx = args.firstIndex(of: "--uiTestScreen"), idx + 1 < args.count else { return nil }
        return args[idx + 1]
    }
}
