/**
 * Edge functions work with both generations of Supabase key (WEB-SEC-112).
 *
 *   deno test --allow-read --allow-env supabase/functions/_tests/supabase-key-formats.test.ts
 *
 * Every key below is made up and short enough that the secret scanners, which
 * now look for real-length sb_ keys, do not match it.
 */
import { strict as assert } from "node:assert";
import { classifyCaller, isInternalRequest, isMachineCaller, presentedCredentials } from "../_shared/callerKind.ts";
import { acceptedServiceKeys, publicKey, serviceKey, supabaseKeyHeaders } from "../_shared/supabaseKeys.ts";
import { recordVersionCheck } from "../_shared/versionCheckLog.ts";
import { shouldVerifyBearer } from "../_shared/errorPolicy.ts";
import { scrubPii } from "../_shared/scrubPii.ts";

const LEGACY = "legacy.service.jwt";
const SECRET = "sb_secret_default1";
const CRON = "sb_secret_cron1";
const PUBLISHABLE = "sb_publishable_web1";
const BOTH = {
  SUPABASE_SERVICE_ROLE_KEY: LEGACY,
  SUPABASE_SECRET_KEYS: JSON.stringify({ default: SECRET, cron: CRON }),
};
const env = (vars: Record<string, string>) => (name: string) => vars[name];
const req = (headers: Record<string, string>) => new Request("https://example.com/", { headers });

const NAMES = ["SUPABASE_SERVICE_ROLE_KEY", "SUPABASE_SECRET_KEYS", "ACCEPT_LEGACY_SERVICE_KEY", "EDGE_FUNCTION_API_KEY"];
function withEnv(vars: Record<string, string>, fn: () => void) {
  const before = NAMES.map((n) => [n, Deno.env.get(n)] as const);
  try {
    for (const n of NAMES) vars[n] === undefined ? Deno.env.delete(n) : Deno.env.set(n, vars[n]);
    fn();
  } finally {
    for (const [n, v] of before) v === undefined ? Deno.env.delete(n) : Deno.env.set(n, v);
  }
}

Deno.test("a secret key is a machine caller on apikey, and on Authorization as pg_cron sends it", () => {
  withEnv(BOTH, () => {
    assert.equal(isInternalRequest(req({ apikey: SECRET })), true);
    assert.equal(isInternalRequest(req({ apikey: CRON })), true, "any named secret key counts");
    assert.equal(isInternalRequest(req({ Authorization: `Bearer ${SECRET}` })), true);
    assert.equal(isInternalRequest(req({ Authorization: `Bearer ${LEGACY}` })), true, "legacy still works");
  });
});

Deno.test("a publishable key, a wrong secret key and a user are not machine callers", () => {
  withEnv(BOTH, () => {
    for (const headers of [
      { apikey: PUBLISHABLE },
      { apikey: SECRET + "x" },
      { apikey: "" },
      { apikey: PUBLISHABLE, Authorization: "Bearer user.session.jwt" },
      {},
    ] as Record<string, string>[]) {
      assert.equal(isInternalRequest(req(headers)), false, JSON.stringify(headers));
    }
  });
  // Nothing configured: an empty or present apikey must not match an unset key.
  withEnv({}, () => {
    assert.equal(isInternalRequest(req({ apikey: "" })), false);
    assert.equal(isInternalRequest(req({ apikey: SECRET })), false);
  });
});

Deno.test("ACCEPT_LEGACY_SERVICE_KEY=false refuses the leaked key and keeps the new ones", () => {
  withEnv({ ...BOTH, ACCEPT_LEGACY_SERVICE_KEY: "false" }, () => {
    assert.equal(isInternalRequest(req({ Authorization: `Bearer ${LEGACY}` })), false);
    assert.equal(isInternalRequest(req({ apikey: LEGACY })), false);
    assert.equal(isInternalRequest(req({ apikey: SECRET })), true);
  });
});

Deno.test("the key a function uses: the default secret key, else the legacy one", () => {
  assert.equal(serviceKey(env(BOTH)), SECRET);
  assert.equal(serviceKey(env({ SUPABASE_SERVICE_ROLE_KEY: LEGACY })), LEGACY);
  assert.equal(serviceKey(env({})), "");
  for (const raw of ["", "not json", "[]", "null", '{"default":5}', '{"other":"sb_secret_x"}']) {
    const vars = { SUPABASE_SERVICE_ROLE_KEY: LEGACY, SUPABASE_SECRET_KEYS: raw };
    assert.equal(serviceKey(env(vars)), LEGACY, raw);
    assert.ok(acceptedServiceKeys(env(vars)).includes(LEGACY), raw);
  }
});

Deno.test("a caller-level client uses the default publishable key, else the legacy anon one", () => {
  const anon = { SUPABASE_ANON_KEY: "anon.jwt.key" };
  assert.equal(publicKey(env({ ...anon, SUPABASE_PUBLISHABLE_KEYS: JSON.stringify({ default: PUBLISHABLE }) })), PUBLISHABLE);
  assert.equal(publicKey(env(anon)), "anon.jwt.key");
  assert.equal(publicKey(env({})), "");
  for (const raw of ["", "not json", "[]", "null", '{"default":5}', '{"other":"sb_publishable_x"}']) {
    assert.equal(publicKey(env({ ...anon, SUPABASE_PUBLISHABLE_KEYS: raw })), "anon.jwt.key", raw);
  }
  // Never the elevated key, whatever else is set.
  assert.equal(publicKey(env({ SUPABASE_SERVICE_ROLE_KEY: LEGACY, SUPABASE_SECRET_KEYS: JSON.stringify({ default: SECRET }) })), "");
});

Deno.test("what a function sends to a sibling is what the sibling accepts, for both formats", () => {
  for (const key of [LEGACY, SECRET]) {
    const headers = supabaseKeyHeaders(key);
    assert.equal("Authorization" in headers, key === LEGACY);
    const kind = classifyCaller(presentedCredentials(req(headers)), { serviceKeys: [LEGACY, SECRET] });
    assert.ok(isMachineCaller(kind), key);
  }
});

Deno.test("version-check records with a secret key on apikey alone", async () => {
  let sent: Headers | undefined;
  const fetchImpl = ((_u: string, init: RequestInit) => {
    sent = new Headers(init.headers);
    return Promise.resolve(new Response("null"));
  }) as unknown as typeof fetch;
  const res = await recordVersionCheck("ios", "1.2.3", { url: "https://x.supabase.co", serviceKey: SECRET, fetchImpl });
  assert.equal(res.ok, true);
  assert.equal(sent!.get("apikey"), SECRET);
  assert.equal(sent!.get("Authorization"), null);
});

Deno.test("an sb_ bearer is not looked up as a user, and is scrubbed from stored errors", () => {
  assert.equal(shouldVerifyBearer(PUBLISHABLE, "other"), false);
  assert.equal(shouldVerifyBearer("user.jwt.token", "other"), true);
  const scrubbed = scrubPii(`401 for sb_secret_${"a1B2_".repeat(4)} from host`);
  assert.equal(scrubbed, "401 for <key> from host");
});

Deno.test("every function a scheduled job calls takes a non-JWT key and authorizes in code", async () => {
  const root = new URL("../../../", import.meta.url);
  const config = await Deno.readTextFile(new URL("supabase/config.toml", root));
  const off = new Set([...config.matchAll(/^\[functions\.([\w-]+)\]\s*\n(?:#.*\n)*verify_jwt = false/gm)].map((m) => m[1]));
  const targets = new Set<string>();
  for await (const f of Deno.readDir(new URL("supabase/migrations/", root))) {
    if (!f.name.endsWith(".sql")) continue;
    const sql = await Deno.readTextFile(new URL(`supabase/migrations/${f.name}`, root));
    for (const m of sql.matchAll(/functions\/v1\/([a-z0-9]+(?:-[a-z0-9]+)*)(?![a-z0-9-])/g)) targets.add(m[1]);
  }
  assert.ok(targets.size > 40, `only ${targets.size} targets found; the scan is broken`);
  const failures: string[] = [];
  for (const fn of targets) {
    let src: string;
    try {
      src = await Deno.readTextFile(new URL(`supabase/functions/${fn}/index.ts`, root));
    } catch {
      continue; // a retired function named in an old migration
    }
    if (!off.has(fn)) failures.push(`${fn}: needs verify_jwt = false in supabase/config.toml`);
    // geocode-location is public and rate limited, by its own design.
    if (fn === "geocode-location") continue;
    if (!/requireAdminOrApiKey\(|requireApiKey\(|isInternalRequest\(/.test(src)) failures.push(`${fn}: no caller check`);
  }
  assert.deepEqual(failures, []);
});
