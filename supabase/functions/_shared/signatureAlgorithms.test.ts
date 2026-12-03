/**
 * Per-issuer signature algorithm allowlists (WEB-SEC-090).
 *
 *   deno test supabase/functions/_shared/signatureAlgorithms.test.ts
 */
import { assert, assertEquals, assertThrows } from "jsr:@std/assert@1";
import {
  assertAllowedJwsAlg,
  isAllowedJwsAlg,
  JWS_ALGORITHMS,
  snsSignatureHash,
} from "./signatureAlgorithms.ts";

Deno.test("each issuer accepts exactly its listed algorithm", () => {
  assert(isAllowedJwsAlg("apple", "ES256"));
  assert(isAllowedJwsAlg("googlePubSub", "RS256"));
  assertEquals(JWS_ALGORITHMS.apple, ["ES256"]);
  assertEquals(JWS_ALGORITHMS.googlePubSub, ["RS256"]);
});

Deno.test("none, HMAC and another issuer's algorithm are refused", () => {
  for (const alg of ["none", "None", "HS256", "HS384", "HS512", "", undefined, null, 256, ["ES256"]]) {
    assert(!isAllowedJwsAlg("apple", alg), `apple accepted ${String(alg)}`);
    assert(!isAllowedJwsAlg("googlePubSub", alg), `googlePubSub accepted ${String(alg)}`);
  }
  assert(!isAllowedJwsAlg("apple", "RS256"));
  assert(!isAllowedJwsAlg("googlePubSub", "ES256"));
});

Deno.test("matching is exact and case-sensitive", () => {
  assert(!isAllowedJwsAlg("apple", "es256"));
  assert(!isAllowedJwsAlg("apple", "ES256 "));
  assert(!isAllowedJwsAlg("googlePubSub", "rs256"));
});

Deno.test("no issuer that signs with a public key lists none or an HMAC algorithm", () => {
  for (const [issuer, algs] of Object.entries(JWS_ALGORITHMS)) {
    for (const alg of algs) assert(!/^(none|HS\d+)$/i.test(alg), `${issuer} lists ${alg}`);
  }
});

Deno.test("assertAllowedJwsAlg names the token and the refused value", () => {
  assertThrows(() => assertAllowedJwsAlg("apple", "HS256", "JWS"), Error, "Unsupported JWS algorithm: HS256");
  assertAllowedJwsAlg("apple", "ES256", "JWS");
});

Deno.test("SNS: versions 1 and 2 map to their hashes; anything else, including inherited keys, is null", () => {
  assertEquals(snsSignatureHash("1"), "SHA-1");
  assertEquals(snsSignatureHash("2"), "SHA-256");
  for (const v of ["3", "0", "", "toString", "__proto__", "constructor", 2, null, undefined]) {
    assertEquals(snsSignatureHash(v), null, `version ${String(v)}`);
  }
});
