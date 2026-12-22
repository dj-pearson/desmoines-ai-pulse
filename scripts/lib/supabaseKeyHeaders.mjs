/**
 * The headers a script authenticates to Supabase with, for either generation of
 * API key (WEB-SEC-112).
 *
 * A legacy anon or service_role key is a JWT and goes in both headers: an edge
 * function with verify_jwt on answers 401 "Missing authorization header" to one
 * sent on `apikey` alone. A publishable or secret key (`sb_publishable_...`,
 * `sb_secret_...`) is not a JWT, and Supabase says to send it on `apikey` only.
 *
 * Plain .mjs because half its callers run under `node`, not tsx. The site's and
 * the edge functions' copies are src/lib/supabaseKeyHeaders.ts and
 * supabase/functions/_shared/supabaseKeys.ts; the test compares all three.
 *
 * @param {string} key
 * @returns {Record<string, string>}
 */
export function supabaseKeyHeaders(key) {
  return /^sb_(publishable|secret)_/.test(key)
    ? { apikey: key }
    : { apikey: key, Authorization: `Bearer ${key}` };
}
