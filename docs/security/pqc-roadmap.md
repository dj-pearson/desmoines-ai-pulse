# Post-quantum cryptography roadmap

Des Moines Insider's plan for moving off quantum-vulnerable cryptography. The
inventory it acts on is [crypto-inventory.md](crypto-inventory.md); the work is
stories WEB-SEC-085 to WEB-SEC-092 in `prd.json`.

## Why now

On 2026-12-02 the Office of the National Cyber Director, NSA and CISA issued a
joint statement ("Recent Advances in Cryptographic and Cybersecurity
Capabilities"). It says AI labs have disclosed results that affect some
cryptography in use, that this is not an immediate and widespread threat, and
that industry should "expeditiously upgrade". It cites Executive Order 14412.
It names no algorithms and no dates, so this plan measures against the
published standards instead. The EO text itself has not been read for this
document; check it before treating the dates below as complete.

## The standards we hold to

| Source | What it says | What we take from it |
|---|---|---|
| NIST FIPS 203, 204, 205 (Aug 2024) | ML-KEM for key establishment; ML-DSA and SLH-DSA for signatures | The only post-quantum algorithms we accept |
| NSA CNSA 2.0 | AES-256, SHA-384/512, ML-KEM-1024, ML-DSA-87; web browsers, servers and cloud services support and prefer it now and use it exclusively by 2033 | AES-256 and SHA-256 minimum; prefer PQ key exchange everywhere we can set it |
| NIST IR 8547 (initial public draft, Nov 2024) | RSA and ECC at 112-bit security deprecated after 2030; all RSA and ECC disallowed after 2035 | Our hard deadlines for signatures. Check whether the final revision moved them |

CNSA 2.0 is written for national security systems; we are not one. Holding to
it anyway is how this plan exceeds the bar rather than meets it.

## Approved algorithms

New code uses only these. `npm run check-crypto-inventory` enforces the banned
list.

| Use | Approved | Banned |
|---|---|---|
| Symmetric encryption | AES-256-GCM, AES-256-SIV, ChaCha20-Poly1305 | AES-128, anything not AEAD |
| Hash, MAC | SHA-256 minimum, SHA-384+ for new signatures; HMAC-SHA256+ | MD5, SHA-1 |
| Key exchange (TLS) | X25519MLKEM768 hybrid; ML-KEM-1024 where offered | Classical-only, once every host we control offers hybrid |
| Signatures we choose | ML-DSA-65/87 when the platform supports it; until then ECDSA P-256+ or RSA-3072+ | RSA under 3072 bits for keys we generate |
| Signatures a vendor chooses | Whatever the vendor requires, on an explicit per-issuer allowlist (WEB-SEC-090) | Trusting the token's own `alg` header |

## Where we are (2026-12-03)

Symmetric and hash use already meets CNSA 2.0 except SHA-1 on one path we do
not control (AWS SNS SignatureVersion 1). Every quantum-vulnerable item is
public-key, and almost all of it is chosen by a vendor:

- **TLS key exchange** is the one with a present-day cost, because recorded
  traffic can be decrypted later. Measured 2026-12-03: the site and the Supabase
  host accept X25519MLKEM768 (`pq-tls-baseline.json`); Stripe and AWS SES do
  not. The Android app offers X25519 only on Android 14 and on Android 16, the
  newest (WEB-SEC-094). The
  edge runtime's outbound offer is not yet measured (WEB-SEC-086). iOS 26.2
  offers the hybrid group and iOS 17.5 and 18.5 do not: URLSession
  decides, so iOS users get hybrid key exchange by updating their OS.
- **Signatures we make** with our own keys but a vendor's algorithm: Google
  service-account RS256, App Store Server API ES256.
- **Signatures we verify**: Apple JWS (ECDSA), Google push tokens (RS256), AWS
  SNS (RSA).
- **iOS certificate pinning** rebuilds the SPKI from a table of four key types
  and gets no hash for anything else, so a post-quantum chain would fail the pin
  the day enforcement is on.

## Milestones

| By | What | Story |
|---|---|---|
| 2026-12-31 | Inventory and banned list enforced in `validate` | WEB-SEC-085 |
| 2026-12-31 | Pinning computes the hash for any key type; SHA-1 path gone | WEB-SEC-087, WEB-SEC-088 |
| 2027-01-31 | Hybrid PQ key exchange measured on every host we serve or call; gaps on hosts we control filed with the exact setting | WEB-SEC-086 |
| 2027-03-31 | Hybrid PQ TLS on every host we control (our own target, ahead of CNSA 2.0's 2033) | WEB-SEC-086 follow-ups |
| 2027-03-31 | One signer per vendor, per-issuer allowlists, Supabase JWT key type recorded, app TLS measured | WEB-SEC-089 to 092 |
| Each December | Re-read NIST, NSA and CISA guidance; update this file and the inventory; check vendors' PQ signature support | |
| 2030 | No RSA or ECC at 112-bit security anywhere we choose the algorithm | IR 8547 |
| 2035 | No RSA or ECC anywhere, vendor paths included, or the vendor is replaced | IR 8547 |

## Vendor signatures we verify, and what to watch

The accepted algorithms live in `supabase/functions/_shared/signatureAlgorithms.ts`.
A vendor adding a post-quantum or hybrid algorithm is a new entry there plus a
test, nothing else. Check these each December:

| Issuer | Accepted today | Where a change would show first |
|---|---|---|
| Apple (App Store JWS) | ES256 | The `alg` and certificate key type in signed transactions; Apple's App Store Server API release notes |
| Google Pub/Sub OIDC | RS256 | Key types (`kty`/`alg`) at https://www.googleapis.com/oauth2/v3/certs |
| AWS SNS | SignatureVersion 1 (SHA-1, until #497) and 2 (SHA-256), RSA | The SNS "Verifying message signatures" page; a new SignatureVersion value |
| Stripe webhooks | HMAC-SHA256, inside Stripe's SDK | Symmetric, nothing to migrate |

## Keys we hold

| Key | Where it lives | Rotation |
|---|---|---|
| Google service account (RS256) | edge secret `GOOGLE_SERVICE_ACCOUNT_JSON` (and the Play key the Android functions read) | Creation date is not visible from the repo. Check Google Cloud console > IAM & Admin > Service accounts > Keys each December; rotate any key older than 12 months |
| App Store Server API key (.p8, ES256) | edge secrets read by validate-ios-receipt | Same yearly check in App Store Connect > Users and Access > Integrations |
| `SOCIAL_ACCOUNT_ENC_KEY` (AES-256) | edge secret | Symmetric; no quantum reason to rotate |

## What would make this urgent

A credible public claim that RSA-2048 or P-256 has been broken in practice.
Then: rotate every key in the inventory marked "the key is ours", force hybrid
TLS where we can, and treat vendor-verified signatures (Apple, Google, AWS) as
untrusted until the vendor responds.
