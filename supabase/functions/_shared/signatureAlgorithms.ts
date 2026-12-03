/**
 * The signature algorithms we accept from each third party, in one place
 * (WEB-SEC-090).
 *
 * Every verifier already refused algorithms it did not expect; each did it
 * with its own string comparison in its own file. That is safe today and
 * awkward later: when Apple, Google or AWS start signing with a post-quantum
 * algorithm (ML-DSA) or a hybrid, adding it should be one edit to a table
 * whose other entries a reviewer can see, not a search for string literals.
 *
 * The rule each verifier follows: read the token's `alg` (or SNS
 * SignatureVersion), look it up for THAT issuer, and refuse anything not
 * listed. The token's own header never chooses the algorithm; it can only pick
 * from this list. `none` and the HMAC family can never appear for an issuer
 * that signs with a public key, which is what algorithm-confusion attacks
 * (an RS256 key reused as an HS256 secret) rely on.
 *
 * What we watch for each issuer, so a change is noticed rather than
 * remembered, is in docs/security/pqc-roadmap.md.
 */

// crypto-inventory: algorithm table

/** JWS `alg` values accepted per JWT/JWS issuer. */
export const JWS_ALGORITHMS = {
  /** App Store signed transactions and notifications (x5c chain to Apple's root). */
  apple: ["ES256"],
  /** OIDC tokens Google Pub/Sub attaches to Play real-time developer notifications. */
  googlePubSub: ["RS256"],
} as const satisfies Record<string, readonly string[]>;

export type JwsIssuer = keyof typeof JWS_ALGORITHMS;

/**
 * AWS SNS SignatureVersion -> WebCrypto hash. Version 1 (SHA-1) remains only
 * until the SES topic is switched to version 2 (WEB-SEC-088, on-dj #497).
 */
export const SNS_SIGNATURE_VERSIONS: Readonly<Record<string, "SHA-1" | "SHA-256">> = {
  "1": "SHA-1",
  "2": "SHA-256",
};

/** True when `alg` is on `issuer`'s list. Exact, case-sensitive match (RFC 7515). */
export function isAllowedJwsAlg(issuer: JwsIssuer, alg: unknown): boolean {
  return typeof alg === "string" && (JWS_ALGORITHMS[issuer] as readonly string[]).includes(alg);
}

/** Throws unless `alg` is on `issuer`'s list. `what` names the token in the error. */
export function assertAllowedJwsAlg(issuer: JwsIssuer, alg: unknown, what: string): void {
  if (!isAllowedJwsAlg(issuer, alg)) throw new Error(`Unsupported ${what} algorithm: ${String(alg)}`);
}

/** The hash for an SNS SignatureVersion, or null when the version is not accepted. */
export function snsSignatureHash(version: unknown): "SHA-1" | "SHA-256" | null {
  return typeof version === "string" && Object.hasOwn(SNS_SIGNATURE_VERSIONS, version)
    ? SNS_SIGNATURE_VERSIONS[version]
    : null;
}
