/**
 * The list of taste signals and the For You ranking must use the same evidence.
 *
 * "What shapes your picks" is only true while get_my_taste_signals reads
 * exactly what get_personalized_recommendations_v2 scores. Both go through
 * _taste_evidence; these assertions fail if either grows its own copy.
 *
 *   deno test --allow-read supabase/functions/_tests/taste-signals-contract.test.ts
 */
import { assert, assertEquals, assertFalse, assertStringIncludes } from "jsr:@std/assert@1";

const DIR = new URL("../../migrations/", import.meta.url);
const read = (name: string) => Deno.readTextFileSync(new URL(name, DIR));
const V2 = "public.get_personalized_recommendations_v2(";

/** The newest migration that defines `fn`, so a later rewrite is judged too. */
function latest(fn: string): string {
  const names = [...Deno.readDirSync(DIR)].map((f) => f.name).filter((n) => n.endsWith(".sql")).sort().reverse();
  for (const name of names) {
    const sql = read(name);
    const start = sql.indexOf(`CREATE OR REPLACE FUNCTION ${fn}`);
    if (start === -1) continue;
    const quote = /AS (\$\w*\$)/.exec(sql.slice(start))![1];
    const open = sql.indexOf(quote, start) + quote.length;
    return sql.slice(start, sql.indexOf(quote, open) + quote.length).replace(/--.*$/gm, "");
  }
  throw new Error(`${fn} is not defined by any migration`);
}

Deno.test("the ranking and the list read one definition of evidence", () => {
  for (const [name, fn] of [["v2", latest(V2)], ["the list", latest("public.get_my_taste_signals(")]]) {
    assertStringIncludes(fn, "public._taste_evidence(", name);
    for (const own of ["swipe_interactions", "user_event_interactions", "user_taste_exclusions", "INTERVAL '90 days'"]) {
      assertFalse(fn.includes(own), `${name} has its own reading of ${own}`);
    }
  }
});

Deno.test("evidence keeps the ranking's window, rows and weights, and honours removals", () => {
  const ev = latest("public._taste_evidence(");
  for (const part of [
    "si.created_at >= NOW() - INTERVAL '90 days'",
    "si.item_type = 'event'",
    "uei.interaction_type IN ('favorite', 'view')",
    "WHEN 'boost' THEN 50",
    "WHEN 'like' THEN 30",
    "WHEN 'detail' THEN 10",
    "WHEN 'skip' THEN -40",
    "r.happened_at <= x.excluded_at",
  ]) assertStringIncludes(ev, part);
  // The exclusion sits outside the UNION, so it covers swipes and history.
  assert(ev.indexOf("user_taste_exclusions") > ev.indexOf("UNION ALL"));
});

Deno.test("v2 keeps the shape shipped callers read, its opt-in guard, and nothing for nobody", () => {
  const signature = (sql: string) => sql.slice(0, sql.indexOf("LANGUAGE plpgsql")).replace(/\s+/g, " ");
  const before = read("20261108000105_for_you_v2_honours_personalization_opt_in.sql");
  const old = before.slice(before.indexOf(`CREATE OR REPLACE FUNCTION ${V2}`));
  const now = latest(V2);
  assertEquals(signature(now), signature(old));
  assertStringIncludes(now, "-> 'event_recommendations' = 'true'::jsonb");
  assertStringIncludes(now, "WHERE EXISTS (SELECT 1 FROM evidence)");
});

Deno.test("only the signed-in person can read or remove their signals", () => {
  const sql = read("20261228081210_taste_signals.sql");
  assertStringIncludes(sql, "REVOKE ALL ON FUNCTION public._taste_evidence(uuid) FROM PUBLIC, anon, authenticated;");
  for (const fn of ["get_my_taste_signals()", "forget_taste_signal(text)"]) {
    assertStringIncludes(sql, `REVOKE ALL ON FUNCTION public.${fn} FROM PUBLIC, anon;`);
    assertStringIncludes(sql, `GRANT EXECUTE ON FUNCTION public.${fn} TO authenticated;`);
  }
  assertEquals([...sql.matchAll(/CREATE POLICY[^;]*FOR (\w+)/g)].map((m) => m[1]), ["SELECT"]);
});
