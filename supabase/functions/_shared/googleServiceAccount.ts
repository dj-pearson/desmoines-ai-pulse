/**
 * Signs the JWT assertion a Google service account exchanges for an OAuth2
 * access token (https://developers.google.com/identity/protocols/oauth2/service-account).
 *
 * WHY ONE MODULE (WEB-SEC-089). The same RS256 signing code was copied into
 * google-indexing-api, regenerate-sitemaps, validate-android-receipt and
 * play-rtdn-webhook. Google chooses the algorithm, so we cannot move it to a
 * post-quantum one yet (docs/security/pqc-roadmap.md); when Google offers one,
 * this is the only file that changes. The copies had already drifted: two
 * stripped a literal "\n" from the PEM (how the key looks when the JSON is
 * pasted into a secret with escaped newlines) and two did not.
 *
 * Only the crypto is shared. Each caller still posts the assertion to
 * GOOGLE_TOKEN_URL itself, because they treat a failed exchange differently
 * (play-rtdn-webhook retries transient failures; the others report and stop).
 */

export const GOOGLE_TOKEN_URL = "https://oauth2.googleapis.com/token";

/** The JWS algorithm Google requires for service-account assertions. */
export const GOOGLE_ASSERTION_ALG = "RS256";
const WEBCRYPTO_ALG = { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" } as const;

/** Assertions are valid for at most one hour (Google's limit). */
const LIFETIME_SECONDS = 60 * 60;

export interface GoogleServiceAccount {
  client_email: string;
  private_key: string;
}

function base64Url(bytes: Uint8Array): string {
  let binary = "";
  for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i]);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

const base64UrlJson = (value: unknown) => base64Url(new TextEncoder().encode(JSON.stringify(value)));

/**
 * The PKCS#8 DER inside a service-account PEM. Accepts real newlines and the
 * literal two-character "\n" a JSON secret often carries.
 */
export function pemToPkcs8(pem: string): Uint8Array<ArrayBuffer> {
  const body = pem
    .replace(/-----BEGIN PRIVATE KEY-----/g, "")
    .replace(/-----END PRIVATE KEY-----/g, "")
    .replace(/\\n/g, "")
    .replace(/\s+/g, "");
  const binary = atob(body);
  const out = new Uint8Array(new ArrayBuffer(binary.length));
  for (let i = 0; i < binary.length; i++) out[i] = binary.charCodeAt(i);
  return out;
}

/**
 * A signed assertion for `scope`, ready to post to GOOGLE_TOKEN_URL with
 * grant_type urn:ietf:params:oauth:grant-type:jwt-bearer.
 *
 * `nowSeconds` exists for tests.
 */
export async function signGoogleAssertion(
  account: GoogleServiceAccount,
  scope: string,
  nowSeconds: number = Math.floor(Date.now() / 1000),
): Promise<string> {
  const key = await crypto.subtle.importKey("pkcs8", pemToPkcs8(account.private_key), WEBCRYPTO_ALG, false, ["sign"]);
  const header = base64UrlJson({ alg: GOOGLE_ASSERTION_ALG, typ: "JWT" });
  const payload = base64UrlJson({
    iss: account.client_email,
    scope,
    aud: GOOGLE_TOKEN_URL,
    iat: nowSeconds,
    exp: nowSeconds + LIFETIME_SECONDS,
  });
  const signingInput = `${header}.${payload}`;
  const signature = await crypto.subtle.sign(WEBCRYPTO_ALG.name, key, new TextEncoder().encode(signingInput));
  return `${signingInput}.${base64Url(new Uint8Array(signature))}`;
}

/** The request body that exchanges an assertion for an access token. */
export function assertionExchangeBody(assertion: string): URLSearchParams {
  return new URLSearchParams({ grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer", assertion });
}
