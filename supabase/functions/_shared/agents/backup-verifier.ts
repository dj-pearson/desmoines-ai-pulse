/**
 * agent backup-verifier (AOS-MAINT-003): is there a backup that restores?
 *
 * Daily:
 *  1. Restore drill: when the off-platform backup last restored into a scratch
 *     database (_shared/restoreDrill.ts). The only thing here that says a
 *     backup is restorable, so `ok` needs it.
 *  2. Platform backup recency: age of the newest Supabase backup, when
 *     SUPABASE_ACCESS_TOKEN is set.
 *  3. Live row counts of core tables. An empty table in production is worth a
 *     page, but it says NOTHING about a backup. Until WEB-OPS-031 this was
 *     reported as a "restore-sanity" check.
 *
 * Records to `backup_checks` and the ledger. A stale drill, a stale or missing
 * platform backup, or an empty or unreadable core table opens a tier-3 incident
 * and notifies ops. What can't be read is recorded as "Unavailable - <reason>",
 * is not ok, and does not page: a drill that fails opens its own GitHub issue.
 *
 * agent-backup-verify/index.ts is a thin HTTP wrapper around this module.
 */
import { createAgentTask } from "../agentTasks.ts";
import { notifyOps } from "../notifyOps.ts";
import { DRILL_STALE_DAYS, readRestoreDrill } from "../restoreDrill.ts";
import type { AgentRun } from "./types.ts";

const AGENT_KEY = "backup-verifier";
const STALE_HOURS = 26; // daily backups: >26h without a fresh backup is stale
const CORE_TABLES = ["events", "restaurants", "attractions", "profiles"];

function projectRef(): string | null {
  const explicit = Deno.env.get("SUPABASE_PROJECT_REF");
  if (explicit) return explicit;
  const url = Deno.env.get("SUPABASE_URL") || "";
  const m = url.match(/^https?:\/\/([a-z0-9]+)\.supabase\.co/i);
  return m ? m[1] : null;
}

interface BackupRecency {
  available: boolean; // could we query the Management API?
  reason?: string; // why not
  latestBackupAt: string | null;
  ageHours: number | null;
}

async function fetchBackupRecency(): Promise<BackupRecency> {
  const token = Deno.env.get("SUPABASE_ACCESS_TOKEN");
  const ref = projectRef();
  const unread = (reason: string) => ({ available: false, reason, latestBackupAt: null, ageHours: null });
  if (!token || !ref) return unread("SUPABASE_ACCESS_TOKEN is not set");
  try {
    const res = await fetch(`https://api.supabase.com/v1/projects/${ref}/database/backups`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    if (!res.ok) return unread(`Management API answered ${res.status}`);
    const body = await res.json().catch(() => ({}));
    // Response shape: { backups: [{ inserted_at | created_at, status, ... }], ... }
    const backups: { inserted_at?: string; created_at?: string; status?: string }[] = Array.isArray(body?.backups)
      ? body.backups
      : Array.isArray(body)
        ? body
        : [];
    const times = backups
      .map((b) => b.inserted_at || b.created_at)
      .filter((t): t is string => !!t)
      .map((t) => new Date(t).getTime())
      .filter((t) => !Number.isNaN(t));
    if (times.length === 0) return { available: true, latestBackupAt: null, ageHours: null };
    const latest = Math.max(...times);
    return {
      available: true,
      latestBackupAt: new Date(latest).toISOString(),
      ageHours: Math.round(((Date.now() - latest) / (60 * 60 * 1000)) * 10) / 10,
    };
  } catch {
    return unread("Management API could not be reached");
  }
}

export const run: AgentRun = async (ctx, { supabase }) => {
  const drill = await readRestoreDrill();
  const recency = await fetchBackupRecency();

  // Live data, not a backup check. A count that could not be read is not a
  // count of zero: it is reported as its own problem (WEB-BE-032).
  const rowCounts: Record<string, number | null> = {};
  let emptyCoreTable = false;
  const unreadableTables: string[] = [];
  for (const table of CORE_TABLES) {
    const { count, error } = await supabase.from(table).select("id", { count: "exact", head: true });
    if (error) {
      rowCounts[table] = null;
      unreadableTables.push(table);
      console.error(`[backup-verifier] count(${table}) failed:`, error.message);
      continue;
    }
    rowCounts[table] = count ?? 0;
    if ((count ?? 0) === 0) emptyCoreTable = true;
  }

  const staleRecency = recency.available && (recency.ageHours == null || recency.ageHours > STALE_HOURS);
  const problems = [
    unreadableTables.length > 0 && `live tables could not be counted: ${unreadableTables.join(", ")}`,
    emptyCoreTable && `a live core table has 0 rows (${JSON.stringify(rowCounts)})`,
    drill.stale && `last successful restore drill was ${drill.ageDays} days ago (limit ${DRILL_STALE_DAYS})`,
    staleRecency &&
      (recency.ageHours == null
        ? "no platform backup found via the Management API"
        : `latest platform backup is ${recency.ageHours}h old (> ${STALE_HOURS}h)`),
  ].filter((p): p is string => !!p);
  const method = !drill.unavailable ? "restore_drill" : recency.available ? "management_api" : "unavailable";
  // ok means a backup is proven to restore. A drill nobody could read proves
  // nothing, whatever the live tables hold.
  const ok = problems.length === 0 && !drill.unavailable;

  await supabase.from("backup_checks").insert({
    method,
    ok,
    latest_backup_at: recency.latestBackupAt,
    backup_age_hours: recency.ageHours,
    row_counts: rowCounts,
    details: {
      problems,
      restoreDrill: drill,
      restoreUnavailable: drill.unavailable,
      recencyUnavailable: recency.reason ?? null,
      staleThresholdHours: STALE_HOURS,
      emptyCoreTable,
      unreadableTables,
    },
  });

  let incident = false;
  if (problems.length > 0) {
    const reason = problems.join("; ");
    const task = await createAgentTask(supabase, {
      agentKey: AGENT_KEY,
      category: "maintain",
      title: `Backup verification FAILED — ${reason}`,
      confidence: 0,
      forceTier: 3,
      dedupeKey: "backup-verification-failed",
      payload: { method, reason, drill, recency, rowCounts, staleThresholdHours: STALE_HOURS },
    });
    if (task.ok) {
      incident = true;
      ctx.escalated(1);
    }
    await notifyOps(supabase, {
      severity: "high",
      title: "Backup verification FAILED",
      body: reason,
      dedupeKey: "backup-verification-failed",
      capWindowMs: 12 * 60 * 60 * 1000,
    });
  } else if (ok) {
    // Recovery: resolve any open backup incident once verification passes. Not
    // on an unavailable drill, which hasn't shown that anything recovered.
    const { data: open, error: openError } = await supabase
      .from("agent_tasks")
      .select("id")
      .eq("agent_key", AGENT_KEY)
      .eq("dedupe_key", "backup-verification-failed")
      .in("status", ["open", "escalated", "assigned", "auto_resolving"])
      .limit(1);
    // Recovery read: is there an open backup incident to resolve. A dropped
    // error leaves a resolved incident open, which is noise rather than a
    // missed alert - the verification itself already passed to get here.
    if (openError) console.warn(`[backup-verifier] open-incident read failed: ${openError.message}`);
    const openRows = (open ?? []) as { id: string }[];
    if (openRows.length > 0) {
      await supabase
        .from("agent_tasks")
        .update({
          status: "resolved",
          resolution: { auto: true, reason: "backup verification passed", method },
          updated_at: new Date().toISOString(),
        })
        .eq("id", openRows[0].id);
    }
  }

  ctx.processed(CORE_TABLES.length);
  ctx.summary(
    `backup verify: ${ok ? "OK" : problems.length > 0 ? "FAILED" : "UNVERIFIED"}; restore drill ` +
      (drill.unavailable ? `Unavailable - ${drill.unavailable}` : `last passed ${drill.lastSuccessAt}`) +
      `; platform backup ` +
      (recency.available ? `${recency.ageHours ?? "?"}h old` : `Unavailable - ${recency.reason}`) +
      (problems.length > 0 ? `; ${problems.join("; ")}` : ""),
  );
  ctx.meta({ ok, method, drill, recency, rowCounts, incident });
  return { ok, method, restoreDrill: drill, ageHours: recency.ageHours, incident };
};
