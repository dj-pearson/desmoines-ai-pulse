import Foundation
import os
import CryptoKit

/// Validates server certificates for Supabase API connections using public key pinning.
///
/// Instead of pinning a specific certificate (which rotates), we pin the
/// Subject Public Key Info (SPKI) hash of the Supabase domain's TLS certificate.
/// This approach survives certificate renewals as long as the same key pair is used.
///
/// Usage:
///     let delegate = CertificatePinningService.shared
///     let session = URLSession(configuration: .default, delegate: delegate, delegateQueue: nil)
final class CertificatePinningService: NSObject, URLSessionDelegate {
    static let shared = CertificatePinningService()

    /// Domains that require certificate pinning. Only Supabase API calls are pinned.
    private let pinnedDomains: Set<String> = ["supabase.co"]

    /// SHA-256 hashes of the Subject Public Key Info (SPKI) for pinned certificates.
    /// These cover the Supabase infrastructure CA chain.
    ///
    /// To update: run `openssl s_client -connect <host>:443 | openssl x509 -pubkey -noout | openssl pkey -pubin -outform der | openssl dgst -sha256 -binary | base64`
    ///
    /// We pin multiple hashes to support certificate rotation:
    /// - Current Supabase leaf certificate SPKI
    /// - Let's Encrypt R3 intermediate SPKI (backup)
    /// - ISRG Root X1 SPKI (backup)
    ///
    /// VERIFIED AGAINST THE LIVE HOST 2026-07-18 (IOS-AUDIT-SEC-001).
    /// Re-run `scripts/verify-cert-pins.sh` to reproduce; it prints the SPKI hash
    /// of every cert in the live chain so these can be diffed.
    ///
    /// Live chain for wtkhfqpmcegzcbngroui.supabase.co on that date:
    ///   leaf  CN=supabase.co                    ZcJbApTb7wyllleAjHw2vYAskqdT+DhMY9aPDFwAtf4=
    ///   int.  Google Trust Services, CN=WE1     kIdp6NNEd8wsugYyyIYFsi1ylMCED3hZbSR8ZFsa/A4=
    ///   root  GTS Root R4                      mEflZT5enoR1FuXLgYYGqnVEoZvmf9c2bVBpiOjYQ0c=
    ///
    /// Removed 2026-07-18: Let's Encrypt R3, ISRG Root X1, and DigiCert Global
    /// Root G2. None of them appear anywhere in Supabase's live chain, so they
    /// could never satisfy a legitimate connection — but because
    /// `urlSession(_:didReceive:)` accepts if *any* chain cert matches *any* pin,
    /// their presence meant a cert from any of those very widely-used CAs would
    /// pass pinning. They only ever widened the accept set. Removing them is a
    /// strict tightening with no rotation cost.
    ///
    /// STILL BROADER THAN IDEAL: `GTS Root R4` is a public root, so any
    /// Google-Trust-Services-issued certificate satisfies the pin. It is kept
    /// deliberately as the rotation backup — Supabase's leaf and intermediate
    /// both chain to it, so it is the one pin that survives a leaf or
    /// intermediate reissue. Narrowing to leaf+intermediate only would be
    /// stronger but would brick clients on the next rotation with no fallback.
    ///
    /// The leaf pin rotates (GTS issues short-lived certs, ~90 days), so it must
    /// NOT be the only pin — it is here to tighten the common case, while WE1
    /// carries continuity across leaf reissues.
    ///
    /// RE-VERIFIED 2026-08-24: all three pins still present in the live chain, and
    /// iOS CI verified the same chain on run 32698174510. The per-pin dates below
    /// are the date of the LAST live check, not of the pin - they said 2026-07-18
    /// while two re-verifications had happened since, which is the wrong way for a
    /// date on a security control to drift.
    /// `scripts/verify-cert-pins.sh` now checks this rather than only printing
    /// it, and runs in iOS CI, so drift fails a build instead of waiting to be
    /// noticed. Rotation procedure: docs/CERT_PIN_ROTATION.md.
    ///
    /// BEFORE FLIPPING `Config.certificatePinningEnforced` (IOS-AUDIT-SEC-013):
    /// re-run the verify script, confirm the leaf hash below still matches or
    /// update it, and confirm at least two pins in this set are present in the
    /// live chain so a single rotation cannot lock every client out.
    private let pinnedSPKIHashes: Set<String> = [
        // Supabase leaf, CN=supabase.co, last seen live 2026-08-24. Rotated since; harmless in a union.
        "ZcJbApTb7wyllleAjHw2vYAskqdT+DhMY9aPDFwAtf4=",
        // Google Trust Services WE6 intermediate (current Supabase issuer), read by the
        // iOS CI runner on 2026-12-23 and again on 2026-12-27 (issue 514).
        "LALux7WpkARY21N7EPPZqijs9P2Bo+RQ97hpPADIcnI=",
        // Google Trust Services WE1 intermediate (issuer until December 2026). Kept so a
        // switch back cannot fail; remove in a later release, never the one adding WE6.
        "kIdp6NNEd8wsugYyyIYFsi1ylMCED3hZbSR8ZFsa/A4=",
        // GTS Root R4 (current Supabase root), verified live 2026-12-27. Rotation backup; see note above.
        "mEflZT5enoR1FuXLgYYGqnVEoZvmf9c2bVBpiOjYQ0c=",
    ]

    /// When `true`, pinning failures are logged but connections are NOT blocked.
    /// DEBUG is always report-only; Release enforces only once the pinned SPKI
    /// hashes have been verified against the live host and
    /// `Config.certificatePinningEnforced` is flipped on (IOS-AUDIT-SEC-001).
    /// This prevents stale hashes from bricking API connectivity on ship.
    var reportOnly: Bool {
        #if DEBUG
        return true
        #else
        return !Config.certificatePinningEnforced
        #endif
    }

    private override init() {
        super.init()
    }

    // MARK: - URLSessionDelegate

    func urlSession(
        _ session: URLSession,
        didReceive challenge: URLAuthenticationChallenge,
        completionHandler: @escaping (URLSession.AuthChallengeDisposition, URLCredential?) -> Void
    ) {
        guard challenge.protectionSpace.authenticationMethod == NSURLAuthenticationMethodServerTrust,
              let serverTrust = challenge.protectionSpace.serverTrust else {
            completionHandler(.performDefaultHandling, nil)
            return
        }

        let host = challenge.protectionSpace.host

        // Only pin connections to Supabase domains
        guard pinnedDomains.contains(where: { host.hasSuffix($0) }) else {
            completionHandler(.performDefaultHandling, nil)
            return
        }

        // Evaluate the server trust chain
        var error: CFError?
        guard SecTrustEvaluateWithError(serverTrust, &error) else {
            AppLogger.network.error("Certificate trust evaluation failed for \(host): \(error?.localizedDescription ?? "unknown")")
            completionHandler(.cancelAuthenticationChallenge, nil)
            return
        }

        let certificateChain = SecTrustCopyCertificateChain(serverTrust) as? [SecCertificate] ?? []

        switch decide(host: host, certificateChain: certificateChain, reportOnly: reportOnly) {
        case .notAPinnedHost:
            // Unreachable: the pinnedDomains guard above already returned. Kept
            // exhaustive so adding a case is a compile error, not a silent allow.
            completionHandler(.performDefaultHandling, nil)
        case .pinMatched:
            completionHandler(.useCredential, URLCredential(trust: serverTrust))
        case .mismatchAllowedReportOnly:
            AppLogger.network.warning("Certificate pinning mismatch for \(host) (report-only mode, connection allowed)")
            noteMismatch(host: host, blocked: false)
            completionHandler(.useCredential, URLCredential(trust: serverTrust))
        case .mismatchBlocked:
            AppLogger.network.error("Certificate pinning failed for \(host) - connection blocked")
            noteMismatch(host: host, blocked: true)
            completionHandler(.cancelAuthenticationChallenge, nil)
        }
    }

    // MARK: - Decision (testable seam)

    /// The outcome of the pin check for one connection.
    ///
    /// Split out of `urlSession(_:didReceive:completionHandler:)` because that
    /// method cannot be driven from a unit test: `URLAuthenticationChallenge`
    /// needs a `URLProtectionSpace` carrying a `SecTrust`, and no public
    /// initializer attaches one. Without this seam, ACs 2 and 3 of
    /// IOS-AUDIT-SEC-001 - reject a non-pinned cert when enforcing, allow and
    /// log it when report-only - can only be checked by pointing a real device
    /// at a MITM proxy, which is why they sat unverified.
    enum PinDecision: Equatable {
        case notAPinnedHost
        case pinMatched
        case mismatchAllowedReportOnly
        case mismatchBlocked
    }

    /// True when this service pins connections to `host`.
    func pins(host: String) -> Bool {
        pinnedDomains.contains(where: { host.hasSuffix($0) })
    }

    /// The pin decision for an already trust-validated certificate chain.
    ///
    /// `reportOnly` is a parameter rather than a read of the `reportOnly`
    /// property so a test can exercise both modes without a Release build.
    func decide(host: String, certificateChain: [SecCertificate], reportOnly: Bool) -> PinDecision {
        guard pins(host: host) else { return .notAPinnedHost }

        for certificate in certificateChain {
            if let spkiHash = spkiSHA256Hash(of: certificate), pinnedSPKIHashes.contains(spkiHash) {
                return .pinMatched
            }
        }

        return reportOnly ? .mismatchAllowedReportOnly : .mismatchBlocked
    }

    // MARK: - Mismatch telemetry (IOS-AUDIT-SEC-013 AC4)

    /// Hosts already reported this process run.
    ///
    /// A mismatch does not happen once. It happens on every request for as long
    /// as the bad chain is presented, which on a busy screen is dozens per
    /// minute -- and `log-error` is rate-limited to 60/minute per IP, so an
    /// unthrottled reporter would spend the whole budget on one device and
    /// starve the crash uploads sharing it. One report per host per run is
    /// enough to answer the only question the report-only window asks: is any
    /// real user seeing a chain we do not pin.
    private let mismatchLock = NSLock()
    private var reportedMismatchHosts: Set<String> = []

    /// Send one pin mismatch to the backend error sink.
    ///
    /// This is the AC4 requirement, and it is what makes flipping enforcement
    /// (AC2) a decision with evidence rather than a guess: while report-only,
    /// every mismatch a real device sees lands in `error_events` under
    /// component `ios-cert-pin`. A window with zero of them is the argument for
    /// enforcing; a window with any is the reason not to, and names the host.
    ///
    /// Deliberately carries no certificate material. The host and whether the
    /// connection was blocked are what a decision needs; a chain dump would be
    /// unique per connection, which would give every report its own cluster
    /// signature and make the count unreadable.
    func noteMismatch(host: String, blocked: Bool) {
        mismatchLock.lock()
        let isFirst = reportedMismatchHosts.insert(host).inserted
        mismatchLock.unlock()
        guard isFirst else { return }

        Task.detached {
            _ = await ErrorSink.send(
                message: "Certificate pin mismatch for \(host)",
                component: "ios-cert-pin",
                action: blocked ? "blocked" : "report_only",
                route: "ios/\(Config.appVersion)",
                severity: blocked ? "critical" : "warning"
            )
        }
    }

    /// Whether `host` has already been reported this run. Exposed for tests --
    /// the throttle is the part that silently stops reporting if it is wrong.
    func hasReportedMismatch(host: String) -> Bool {
        mismatchLock.lock()
        defer { mismatchLock.unlock() }
        return reportedMismatchHosts.contains(host)
    }

    /// Clear the throttle. Tests only.
    func resetMismatchThrottle() {
        mismatchLock.lock()
        reportedMismatchHosts.removeAll()
        mismatchLock.unlock()
    }

    // MARK: - SPKI Hash Extraction

    /// Base64 SHA-256 of the certificate's DER-encoded SubjectPublicKeyInfo --
    /// the same bytes `openssl x509 -pubkey -noout | openssl pkey -pubin
    /// -outform der | openssl dgst -sha256` hashes.
    ///
    /// The SPKI is read straight out of the certificate DER (WEB-SEC-087).
    /// Until 2026-12-03 it was rebuilt from `SecKeyCopyExternalRepresentation`
    /// plus a hard-coded AlgorithmIdentifier header for four key types
    /// (RSA-2048/4096, EC P-256/384), and every other key -- RSA-3072, Ed25519,
    /// and any post-quantum or hybrid key such as ML-DSA -- returned nil. A nil
    /// hash matches no pin, so the day Supabase's chain moved to such a key,
    /// enforcement would have refused every Supabase request. Reading the bytes
    /// the certificate already carries works for every algorithm, including
    /// ones that do not exist yet.
    ///
    /// Internal rather than private so CertificatePinningTests can compare it
    /// with openssl for real certificates of several key types.
    func spkiSHA256Hash(of certificate: SecCertificate) -> String? {
        let der = SecCertificateCopyData(certificate) as Data
        guard let spki = Self.subjectPublicKeyInfo(fromCertificateDER: der) else {
            AppLogger.network.error("SPKI pinning: certificate DER did not parse; skipping cert")
            return nil
        }
        return Data(SHA256.hash(data: spki)).base64EncodedString()
    }

    /// The complete SubjectPublicKeyInfo TLV (tag, length and value) from an
    /// X.509 certificate, or nil if the DER is not shaped like one.
    ///
    ///   Certificate ::= SEQUENCE { tbsCertificate, signatureAlgorithm, signature }
    ///   TBSCertificate ::= SEQUENCE {
    ///     [0] version OPTIONAL, serialNumber, signature, issuer, validity,
    ///     subject, subjectPublicKeyInfo, ... }
    ///
    /// Only definite-length DER is accepted (X.509 requires DER), and every
    /// length is bounds-checked, so a malformed certificate yields nil rather
    /// than a read past the end.
    static func subjectPublicKeyInfo(fromCertificateDER der: Data) -> Data? {
        let bytes = [UInt8](der)
        guard let cert = derElement(bytes, at: 0), cert.tag == 0x30,
              let tbs = derElement(bytes, at: cert.contentStart), tbs.tag == 0x30 else { return nil }

        var offset = tbs.contentStart
        // Skip the optional [0] EXPLICIT version.
        if let first = derElement(bytes, at: offset), first.tag == 0xA0 {
            offset = first.end
        }
        // serialNumber, signature, issuer, validity, subject.
        for _ in 0..<5 {
            guard let element = derElement(bytes, at: offset), element.end <= tbs.end else { return nil }
            offset = element.end
        }
        guard let spki = derElement(bytes, at: offset), spki.tag == 0x30, spki.end <= tbs.end else { return nil }
        return Data(bytes[spki.start..<spki.end])
    }

    /// One DER element starting at `index`: its tag, where its content starts,
    /// and where the whole element (header + content) ends.
    private static func derElement(
        _ bytes: [UInt8],
        at index: Int
    ) -> (tag: UInt8, start: Int, contentStart: Int, end: Int)? {
        guard index >= 0, index + 2 <= bytes.count else { return nil }
        let tag = bytes[index]
        let first = bytes[index + 1]
        var length = 0
        var contentStart = index + 2
        if first < 0x80 {
            length = Int(first)
        } else {
            let count = Int(first & 0x7F)
            // 0x80 is BER indefinite length, which DER forbids; more than four
            // length bytes would describe a certificate over 4 GB.
            guard count >= 1, count <= 4, index + 2 + count <= bytes.count else { return nil }
            for i in 0..<count {
                length = (length << 8) | Int(bytes[index + 2 + i])
            }
            contentStart = index + 2 + count
        }
        let end = contentStart + length
        guard end <= bytes.count else { return nil }
        return (tag, index, contentStart, end)
    }
}
