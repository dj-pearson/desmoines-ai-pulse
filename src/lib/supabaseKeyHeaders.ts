/**
 * Headers for a plain fetch to PostgREST with a public key, in either format
 * (WEB-SEC-112). A legacy anon key is a JWT and is sent as the bearer too. A
 * publishable key (`sb_publishable_...`) is not a JWT and belongs on `apikey`
 * only. No imports: the Pages Functions bundle this file.
 *
 * The edge functions' copy is supabase/functions/_shared/supabaseKeys.ts.
 */
export function supabaseKeyHeaders(key: string): Record<string, string> {
  return /^sb_(publishable|secret)_/.test(key)
    ? { apikey: key }
    : { apikey: key, Authorization: `Bearer ${key}` };
}
