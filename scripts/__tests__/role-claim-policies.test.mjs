#!/usr/bin/env node
/**
 * audit-rls flags a policy that rests only on a role claim (WEB-SEC-101).
 *
 *   node scripts/__tests__/role-claim-policies.test.mjs
 *
 * The real migrations are the main case: replayed up to the day before the
 * fix, the rule names the six menu policies it was written for; replayed whole,
 * it names nothing.
 */
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { computeExposure } from '../check-identity-read-policies.mjs';
import { roleClaimFindings, rolesOnly } from '../lib/roleClaimPolicies.mjs';

let bad = 0;
const ck = (name, ok, detail = '') => {
  console.log((ok ? '  ok    ' : '  FAIL  ') + name + (ok || !detail ? '' : `\n        ${detail}`));
  if (!ok) bad++;
};

const DIR = 'supabase/migrations';
const files = readdirSync(DIR).filter((f) => f.endsWith('.sql')).sort();
const audit = (list) =>
  roleClaimFindings(computeExposure(list, new Set(), new Map()).current.values()).map((f) => `${f.rule}:${f.table}:${f.name}`);
const upTo = (last) => files.filter((f) => f < last).map((file) => ({ file, sql: readFileSync(join(DIR, file), 'utf8') }));

const before = audit(upTo('20261228011010'));
ck('before the fix: both signed-in INSERT policies on the menu tables', ['restaurant_menus', 'restaurant_menu_items']
  .every((t) => before.some((k) => k.startsWith(`session_only_write:${t}:`))), before.join(' '));
ck('before the fix: all four dead admin policies', before.filter((k) => /^dead_role_claim:restaurant_menu/.test(k)).length === 4, before.join(' '));
const now = audit(upTo('99999999999999'));
ck('today: none', now.length === 0, now.join(' '));

// One table through the parser, then the shapes on their own.
const one = (policy) => audit([{ file: 'x.sql', sql: `CREATE POLICY "p" ON public.t ${policy};` }]).map((k) => k.split(':')[0]);
const cases = [
  ["FOR INSERT WITH CHECK (auth.role() = 'authenticated')", ['session_only_write']],
  ["FOR INSERT WITH CHECK ((select auth.role()) = 'authenticated'::text)", ['session_only_write']],
  ["FOR ALL USING (auth.role() = 'authenticated' OR auth.role() = 'service_role')", ['session_only_write']],
  ["FOR ALL USING (public.is_admin()) WITH CHECK (auth.role() = 'authenticated')", ['session_only_write']],
  ["FOR UPDATE USING (auth.role() IN ('authenticated', 'service_role'))", ['session_only_write']],
  ["FOR DELETE USING (auth.jwt() ->> 'role' = 'admin')", ['dead_role_claim']],
  ["FOR SELECT USING ((auth.jwt() ->> 'role'::text) = 'admin'::text)", ['dead_role_claim']],
  ["FOR UPDATE USING (auth.jwt() ->> 'role' IN ('admin', 'root_admin'))", ['dead_role_claim']],
  // Counter-checks: none of these is the bug.
  ["FOR SELECT USING (auth.role() = 'authenticated')", []],
  ["FOR ALL USING (auth.role() = 'service_role')", []],
  ["FOR INSERT WITH CHECK (auth.role() = 'authenticated' AND user_id = auth.uid())", []],
  ["FOR ALL USING (public.is_admin() OR auth.jwt() ->> 'role' = 'admin')", []],
  ["FOR ALL USING (auth.jwt() -> 'app_metadata' ->> 'role' = 'admin')", []],
  ["FOR INSERT TO authenticated WITH CHECK (public.is_admin())", []],
];
for (const [policy, want] of cases) {
  const got = one(policy);
  ck(policy, JSON.stringify(got) === JSON.stringify(want), `got ${JSON.stringify(got)}`);
}
ck('a dropped policy is not counted', audit([
  { file: 'a.sql', sql: `CREATE POLICY "p" ON t FOR INSERT WITH CHECK (auth.role() = 'authenticated');` },
  { file: 'b.sql', sql: 'DROP POLICY IF EXISTS "p" ON public.t;' },
]).length === 0);
ck('no expression is no claim', rolesOnly(null) === null && rolesOnly('true') === null);

console.log(bad ? `\n${bad} failed` : '\nall passed');
process.exit(bad ? 1 : 0);
