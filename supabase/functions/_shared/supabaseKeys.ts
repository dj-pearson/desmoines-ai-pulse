/**
 * Both generations of Supabase API key (WEB-SEC-112).
 *
 * The legacy `anon` and `service_role` keys are JWTs. Their replacements,
 * `sb_publishable_...` and `sb_secret_...`, are opaque strings, and they break
 * two things the functions here assumed:
 *
 *   1. They go on the `apikey` header, not `Authorization: Bearer`. Recent
 *      supabase-js never sends one as a bearer, so a receiver that only reads
 *      Authorization sees an anonymous caller.
 *   2. The runtime injects them as SUPABASE_SECRET_KEYS / SUPABASE_PUBLISHABLE_KEYS,
 *      a JSON object keyed by name. SUPABASE_SERVICE_ROLE_KEY and
 *      SUPABASE_ANON_KEY keep holding the legacy pair.
 *
 * https://supabase.com/docs/guides/getting-started/migrating-to-new-api-keys
 *
 * With no new keys on the project, everything here returns what the code read
 * before. No imports, so a test can load it without a network.
 */

type EnvGet = (name: string) => string | undefined;
const denoEnv: EnvGet = (name) => Deno.env.get(name);

/** A publishable or secret key: not a JWT, so never a bearer token. */
export function isOpaqueKey(key: string | null | undefined): boolean {
  return /^sb_(publishable|secret)_/.test(key ?? "");
}

/** The injected JSON object, as name -> key. Anything malformed is no keys. */
function keyMap(raw: string | undefined): Record<string, string> {
  if (!raw) return {};
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    return Object.fromEntries(
      Object.entries(parsed).filter((e): e is [string, string] => typeof e[1] === "string" && e[1] !== ""),
    );
  } catch {
    return {};
  }
}

/**
 * Whether the legacy service_role key still counts as a machine caller.
 *
 * Disabling the legacy keys in the Supabase dashboard stops the API gateway
 * accepting them. It does not stop our own handlers, which compare a string
 * against SUPABASE_SERVICE_ROLE_KEY and would keep honouring the leaked key.
 * `supabase secrets set ACCEPT_LEGACY_SERVICE_KEY=false` closes that.
 */
function legacyAccepted(get: EnvGet): boolean {
  return (get("ACCEPT_LEGACY_SERVICE_KEY") ?? "").trim().toLowerCase() !== "false";
}

/** Every key that identifies a server-to-server caller. */
export function acceptedServiceKeys(get: EnvGet = denoEnv): string[] {
  const keys = Object.values(keyMap(get("SUPABASE_SECRET_KEYS")));
  const legacy = get("SUPABASE_SERVICE_ROLE_KEY");
  if (legacy && legacyAccepted(get)) keys.push(legacy);
  return keys;
}

/**
 * The elevated key this function should use: the secret key named `default`,
 * else the legacy service_role key. "" when neither is set, as
 * `Deno.env.get(...) ?? ""` was.
 */
export function serviceKey(get: EnvGet = denoEnv): string {
  return keyMap(get("SUPABASE_SECRET_KEYS")).default || get("SUPABASE_SERVICE_ROLE_KEY") || "";
}

/**
 * The low-privilege key for a client that runs as the caller, under RLS: the
 * publishable key named `default`, else the legacy anon key, else "".
 */
export function publicKey(get: EnvGet = denoEnv): string {
  return keyMap(get("SUPABASE_PUBLISHABLE_KEYS")).default || get("SUPABASE_ANON_KEY") || "";
}

/**
 * Headers that authenticate `key` to PostgREST or to another edge function.
 * A legacy key keeps its bearer, which older receivers and `verify_jwt` read.
 */
export function supabaseKeyHeaders(key: string): Record<string, string> {
  return isOpaqueKey(key) ? { apikey: key } : { apikey: key, Authorization: `Bearer ${key}` };
}
