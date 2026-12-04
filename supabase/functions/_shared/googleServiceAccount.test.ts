/**
 * The shared Google service-account signer (WEB-SEC-089): the assertion is a
 * well-formed RS256 JWT with the claims Google checks, its signature verifies
 * under the account's public key, and both PEM shapes a secret can hold give
 * the same key.
 *
 *   deno test supabase/functions/_shared/googleServiceAccount.test.ts
 *
 * The key pair is generated here for the test; no real credential is used.
 */
import { assert, assertEquals, assertRejects } from "jsr:@std/assert@1";
import {
  assertionExchangeBody,
  GOOGLE_ASSERTION_ALG,
  GOOGLE_TOKEN_URL,
  pemToPkcs8,
  signGoogleAssertion,
} from "./googleServiceAccount.ts";

const ALG = { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" } as const;

async function testAccount() {
  const pair = await crypto.subtle.generateKey(
    { ...ALG, modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]) },
    true,
    ["sign", "verify"],
  );
  const der = new Uint8Array(await crypto.subtle.exportKey("pkcs8", pair.privateKey));
  let b64 = "";
  for (const b of der) b64 += String.fromCharCode(b);
  const body = btoa(b64).match(/.{1,64}/g)!.join("\n");
  const pem = `-----BEGIN PRIVATE KEY-----\n${body}\n-----END PRIVATE KEY-----\n`;
  return { publicKey: pair.publicKey, pem };
}

function decodeSegment(seg: string): Uint8Array<ArrayBuffer> {
  const bin = atob(seg.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat((4 - (seg.length % 4)) % 4));
  const out = new Uint8Array(new ArrayBuffer(bin.length));
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}
const json = (seg: string) => JSON.parse(new TextDecoder().decode(decodeSegment(seg)));

Deno.test("assertion carries the header and claims Google checks", async () => {
  const { pem } = await testAccount();
  const jwt = await signGoogleAssertion({ client_email: "sa@x.iam.gserviceaccount.com", private_key: pem }, "scope-a", 1_000_000);
  const [h, p] = jwt.split(".");
  assertEquals(json(h), { alg: GOOGLE_ASSERTION_ALG, typ: "JWT" });
  assertEquals(json(p), {
    iss: "sa@x.iam.gserviceaccount.com",
    scope: "scope-a",
    aud: GOOGLE_TOKEN_URL,
    iat: 1_000_000,
    exp: 1_003_600,
  });
});

Deno.test("signature verifies under the account's public key, and not after tampering", async () => {
  const { publicKey, pem } = await testAccount();
  const jwt = await signGoogleAssertion({ client_email: "a@b", private_key: pem }, "s");
  const [h, p, s] = jwt.split(".");
  const ok = await crypto.subtle.verify(ALG.name, publicKey, decodeSegment(s), new TextEncoder().encode(`${h}.${p}`));
  assert(ok, "signature did not verify");
  const forged = `${h}.${btoa(JSON.stringify({ iss: "evil" })).replace(/=+$/, "")}`;
  const bad = await crypto.subtle.verify(ALG.name, publicKey, decodeSegment(s), new TextEncoder().encode(forged));
  assert(!bad, "signature verified over a different payload");
});

Deno.test("a PEM with literal \\n sequences reads the same as one with newlines", async () => {
  const { pem } = await testAccount();
  const escaped = pem.replace(/\n/g, "\\n");
  assertEquals(pemToPkcs8(escaped), pemToPkcs8(pem));
});

Deno.test("a key that is not PKCS#8 is refused, not signed with", async () => {
  await assertRejects(() => signGoogleAssertion({ client_email: "a@b", private_key: "-----BEGIN PRIVATE KEY-----\nAAAA\n-----END PRIVATE KEY-----" }, "s"));
});

Deno.test("exchange body is the jwt-bearer grant", () => {
  const body = assertionExchangeBody("x.y.z");
  assertEquals(body.get("grant_type"), "urn:ietf:params:oauth:grant-type:jwt-bearer");
  assertEquals(body.get("assertion"), "x.y.z");
});
