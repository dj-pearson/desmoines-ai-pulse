/**
 * The backup verifier reports the restore drill, not a live row count
 * (WEB-OPS-031). Runs the agent with a stubbed GitHub API and database.
 * Offline.
 */
import { strict as assert } from "node:assert";
import type { AgentRunContext } from "../_shared/agentRun.ts";
import type { AgentRunEnv } from "../_shared/agents/types.ts";

// No key may turn this suite into a real mail or Management API call.
for (const k of ["SUPABASE_ACCESS_TOKEN", "AWS_SES_ACCESS_KEY_ID", "AWS_SES_SECRET_ACCESS_KEY"]) Deno.env.delete(k);

const { run } = await import("../_shared/agents/backup-verifier.ts");

const daysAgo = (n: number) => new Date(Date.now() - n * 86_400_000).toISOString();
const runs = (...workflow_runs: { head_branch: string; updated_at: string }[]) => () =>
  Promise.resolve(Response.json({ workflow_runs }));

/** Runs the agent once; every live table holds `liveRows` rows. */
async function verify(github: () => Promise<Response>, liveRows = 500) {
  const inserts: { table: string; row: Record<string, unknown> }[] = [];
  const updates: string[] = [];
  const builder = (table: string) => {
    const self: Record<string, unknown> = {
      then: (ok: (v: unknown) => unknown) => Promise.resolve({ data: [{ id: "open-incident" }], count: liveRows, error: null }).then(ok),
      single: () => Promise.resolve({ data: { id: "new" }, error: null }),
      maybeSingle: () => Promise.resolve({ data: null, error: null }),
      insert: (row: Record<string, unknown>) => (inserts.push({ table, row }), self),
      upsert: (row: Record<string, unknown>) => (inserts.push({ table, row }), self),
      update: () => (updates.push(table), self),
    };
    for (const m of ["select", "eq", "in", "is", "gt", "gte", "lt", "or", "not", "order", "limit"]) self[m] = () => self;
    return self;
  };
  let summary = "";
  const noop = () => {};
  const ctx = { processed: noop, failed: noop, escalated: noop, tokens: noop, cost: noop, skip: noop, meta: noop, summary: (s: string) => { summary = s; } };
  const realFetch = globalThis.fetch;
  globalThis.fetch = ((url: string | URL | Request) =>
    String(url).startsWith("https://api.github.com/") ? github() : Promise.reject(new Error("no network"))) as typeof fetch;
  try {
    await run(ctx as unknown as AgentRunContext, { supabase: { from: builder } } as unknown as AgentRunEnv);
  } finally {
    globalThis.fetch = realFetch;
  }
  const check = inserts.find((i) => i.table === "backup_checks")!.row;
  return { check, summary, incident: inserts.some((i) => i.table === "agent_tasks"), resolved: updates.includes("agent_tasks") };
}

Deno.test("healthy live tables alone don't verify a backup", async () => {
  for (const [github, reason] of [
    [runs(), /no restore drill has ever succeeded/],
    [() => Promise.resolve(new Response("", { status: 403 })), /GitHub answered 403/],
    [() => Promise.reject(new TypeError("offline")), /could not read the restore drill's runs/],
    [runs({ head_branch: "claude/edited-drill", updated_at: daysAgo(1) }), /no restore drill has ever succeeded/],
  ] as const) {
    const r = await verify(github);
    assert.equal(r.check.ok, false);
    assert.equal(r.check.method, "unavailable");
    assert.match((r.check.details as { restoreUnavailable: string }).restoreUnavailable, reason);
    assert.match(r.summary, /UNVERIFIED; restore drill Unavailable - /);
    assert.equal(r.incident, false, "an unreadable drill is not a failed one");
    assert.equal(r.resolved, false, "nor does it close an open incident");
  }
});

Deno.test("a recent drill verifies the backup and closes the open incident", async () => {
  const r = await verify(runs({ head_branch: "develop", updated_at: daysAgo(3) }, { head_branch: "develop", updated_at: daysAgo(10) }));
  assert.equal(r.check.ok, true);
  assert.equal(r.check.method, "restore_drill");
  assert.match(r.summary, /OK; restore drill last passed/);
  assert.equal(r.incident, false);
  assert.equal(r.resolved, true);
});

Deno.test("a drill that stopped passing, or an empty live table, opens an incident", async () => {
  const stale = await verify(runs({ head_branch: "develop", updated_at: daysAgo(20) }));
  assert.equal(stale.check.ok, false);
  assert.equal(stale.incident, true);
  assert.match(stale.summary, /last successful restore drill was 20 days ago/);

  const empty = await verify(runs({ head_branch: "main", updated_at: daysAgo(1) }), 0);
  assert.equal(empty.incident, true);
  assert.match(empty.summary, /a live core table has 0 rows/);
  assert.doesNotMatch(empty.summary, /restore-sanity/);
});
