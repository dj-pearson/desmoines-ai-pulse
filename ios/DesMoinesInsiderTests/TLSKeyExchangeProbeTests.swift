import XCTest
@testable import DesMoinesInsider

/// Which TLS key-exchange group this device's networking stack negotiates with
/// the Supabase host (WEB-SEC-092).
///
/// Harvest-now-decrypt-later: app traffic recorded today under a classical-only
/// key exchange (X25519) can be decrypted once a large quantum computer exists;
/// under the hybrid X25519MLKEM768 it cannot. The server side is measured
/// weekly by scripts/check-pq-tls.mjs. Whether the *client* offers the hybrid
/// group depends on the OS, so it has to be measured on a device or simulator.
///
/// Supabase is behind Cloudflare, whose `/cdn-cgi/trace` page reports the
/// group the client negotiated as a `kex=` line. The probe fetches it through
/// the same pinned URLSession setup the Supabase client uses.
///
/// Lives in the test target on purpose: it measures, it ships nothing.
enum TLSKeyExchangeProbe {
    static let hybridGroup = "X25519MLKEM768"

    /// The `kex=` value from a Cloudflare trace body, or nil if absent.
    static func keyExchange(fromTrace body: String) -> String? {
        for line in body.split(whereSeparator: \.isNewline) where line.hasPrefix("kex=") {
            let value = line.dropFirst(4).trimmingCharacters(in: .whitespaces)
            return value.isEmpty ? nil : value
        }
        return nil
    }

    /// True when the negotiated group is a post-quantum hybrid.
    static func isPostQuantum(_ kex: String) -> Bool {
        kex.uppercased().contains("MLKEM")
    }

    /// Fetches `<host>/cdn-cgi/trace` and returns the negotiated group.
    static func measure(host: URL, session: URLSession) async throws -> String? {
        var components = URLComponents(url: host, resolvingAgainstBaseURL: false)
        components?.path = "/cdn-cgi/trace"
        components?.query = nil
        guard let url = components?.url else { return nil }
        let (data, _) = try await session.data(from: url)
        return keyExchange(fromTrace: String(decoding: data, as: UTF8.self))
    }
}

/// WEB-SEC-092. The parser is tested offline. The measurement test talks to the
/// live Supabase host from whatever simulator runtime CI uses, prints the
/// negotiated key-exchange group, and SKIPS (never fails) when there is no
/// network or no Supabase URL, because it is a measurement, not a guard.
/// Read the result in the iOS CI log: search for "PQ-TLS-PROBE".
final class TLSKeyExchangeProbeTests: XCTestCase {

    func testParsesTheKexLine() {
        let body = "fl=1\nh=x.supabase.co\ntls=TLSv1.3\nkex=X25519MLKEM768\nsni=plaintext\n"
        XCTAssertEqual(TLSKeyExchangeProbe.keyExchange(fromTrace: body), "X25519MLKEM768")
    }

    func testMissingOrEmptyKexIsNil() {
        XCTAssertNil(TLSKeyExchangeProbe.keyExchange(fromTrace: "tls=TLSv1.3\n"))
        XCTAssertNil(TLSKeyExchangeProbe.keyExchange(fromTrace: "kex=\n"))
        XCTAssertNil(TLSKeyExchangeProbe.keyExchange(fromTrace: ""))
    }

    func testOnlyHybridGroupsCountAsPostQuantum() {
        XCTAssertTrue(TLSKeyExchangeProbe.isPostQuantum("X25519MLKEM768"))
        XCTAssertFalse(TLSKeyExchangeProbe.isPostQuantum("X25519"))
        XCTAssertFalse(TLSKeyExchangeProbe.isPostQuantum("P-256"))
    }

    func testMeasureOnThisRuntime() async throws {
        // The production project host, not Config.supabaseURL: CI builds carry
        // placeholder secrets, and what is measured here is the client's offer,
        // which needs a server known to accept the hybrid group. This host did
        // on 2026-12-03 (pq-tls-baseline.json).
        let host = URL(string: "https://wtkhfqpmcegzcbngroui.supabase.co")!
        let session = URLSession(configuration: .ephemeral, delegate: CertificatePinningService.shared, delegateQueue: nil)
        let kex: String?
        do {
            kex = try await TLSKeyExchangeProbe.measure(host: host, session: session)
        } catch {
            throw XCTSkip("No network: \(error.localizedDescription)")
        }
        let os = ProcessInfo.processInfo.operatingSystemVersionString
        print("PQ-TLS-PROBE ios=\(os) kex=\(kex ?? "absent") pq=\(kex.map(TLSKeyExchangeProbe.isPostQuantum) ?? false)")
        guard kex != nil else { throw XCTSkip("Trace page returned no kex line") }
    }
}
