/**
 * Two policy shapes that read as a guard and are not one (WEB-SEC-101).
 *
 *   dead_role_claim      auth.jwt() ->> 'role' = 'admin'
 *     A Supabase user's token carries role 'authenticated'. 'admin' is never
 *     there, so the policy matches nobody and the admin it was written for is
 *     locked out without an error.
 *   session_only_write   a write policy that only asks for a session,
 *     auth.role() = 'authenticated'. Anyone who signs up can write.
 *
 * 20260317000001_create_restaurant_menus.sql had both on the same two tables
 * and nothing said so for nine months. Only a condition that is the WHOLE
 * expression counts: `is_admin() OR <dead claim>` works, and
 * `auth.role() = 'authenticated' AND user_id = auth.uid()` is an ownership test.
 * auth.jwt() -> 'app_metadata' ->> 'role' is a different claim and is not
 * matched.
 *
 * Used by scripts/audit-rls.ts; run by scripts/__tests__/role-claim-policies.test.mjs.
 */

/** Roles a PostgREST request can really carry. */
const REAL_ROLES = new Set(['anon', 'authenticated', 'service_role']);

/** Lower-cased, with the harmless wrappers gone: casts, parens, (SELECT ...), pg_catalog spacing. */
function normalize(expression) {
  return (expression ?? '')
    .toLowerCase()
    .replace(/::[a-z_]+(\[\])?/g, '')
    .replace(/\(\s*select\s+(auth\.(?:role|jwt|uid)\(\))(?:\s+as\s+[a-z_]+)?\s*\)/g, '$1')
    .replace(/auth\.(role|jwt|uid)\(\)/g, 'auth.$1<>')
    .replace(/[()]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

const CLAIM = String.raw`(?:auth\.role<>|auth\.jwt<> ?->> ?'role')`;
const EQUALS = new RegExp(String.raw`^${CLAIM} ?= ?'([a-z_]+)'$`);
const ONE_OF = new RegExp(String.raw`^${CLAIM} ?(?:in|= ?any) ?(?:array ?\[)? ?('[a-z_]+'(?: ?, ?'[a-z_]+')*) ?\]?$`);

/** The roles an expression lets in when a role test is all it is, else null. */
export function rolesOnly(expression) {
  const text = normalize(expression);
  if (!text) return null;
  const roles = [];
  for (const branch of text.split(/ or /)) {
    const one = branch.match(EQUALS);
    const many = branch.match(ONE_OF);
    if (one) roles.push(one[1]);
    else if (many) roles.push(...[...many[1].matchAll(/'([a-z_]+)'/g)].map((m) => m[1]));
    else return null;
  }
  return roles;
}

/** The expressions that decide whether a write goes through, by command. */
function writeTests(policy) {
  switch (policy.command) {
    case 'INSERT':
      return [policy.withCheck];
    case 'UPDATE':
    case 'DELETE':
      return [policy.using];
    case 'ALL':
      return [policy.using, policy.withCheck];
    default:
      return [];
  }
}

/**
 * @param {Iterable<{ name: string, table: string, command: string, using: string | null, withCheck: string | null, file: string }>} policies
 * @returns {{ rule: 'dead_role_claim' | 'session_only_write', table: string, name: string, command: string, file: string }[]}
 */
export function roleClaimFindings(policies) {
  const out = [];
  for (const p of policies) {
    const at = { table: p.table, name: p.name, command: p.command, file: p.file };
    const dead = [p.using, p.withCheck].some((e) => rolesOnly(e)?.every((r) => !REAL_ROLES.has(r)));
    if (dead) out.push({ rule: 'dead_role_claim', ...at });
    if (writeTests(p).some((e) => rolesOnly(e)?.includes('authenticated'))) out.push({ rule: 'session_only_write', ...at });
  }
  return out;
}
