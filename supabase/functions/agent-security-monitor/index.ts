/**
 * SECURITY: verify_jwt = false
 * Reason: cron control-plane job; auth via requireAdminOrApiKey per WEB-SEC-001.
 * Risk level: MEDIUM (reads security signals, opens incident tasks — never locks
 *   a user or takes destructive action).
 *
 * agent-security-monitor (AOS-SEC-001) — Security Anomaly Detector
 *
 * Runs every 15 min. Reads login_attempts, rate_limit_entries, and
 * security_audit_logs for spikes/anomalies (credential stuffing, quota abuse,
 * unusual admin actions). Confident benign patterns are noted; ambiguous /
 * high-severity patterns open a tier-2/3 incident task with evidence. It NEVER
 * locks a user — remediation is always human-confirmed.
 *
 * Detection thresholds (documented in docs/AGENTIC_OS.md):
 *   - credential stuffing: >= 15 failed logins from one IP in 20 min (high),
 *     or one email failed from >= 5 distinct IPs in 20 min (high)
 *   - quota abuse: a client_id with request_count >= 300 across a 20-min window
 *     on any endpoint (medium)
 *   - unusual admin: >= 1 high-severity, or >= 10 admin_action, audit rows in
 *     20 min (medium/high)
 */
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { handleCors, getCorsHeaders } from "../_shared/cors.ts";
import { requireAdminOrApiKey } from "../_shared/apiKeyAuth.ts";
import { runAgent } from "../_shared/agentRun.ts";
import { createAgentTask } from "../_shared/agentTasks.ts";
import { notifyOps } from "../_shared/notifyOps.ts";
import { serviceKey } from "../_shared/supabaseKeys.ts";

const AGENT_KEY = "security-anomaly-detector";
const WINDOW_MIN = 20;

// Thresholds
const STUFF_IP_FAILS = 15;
const STUFF_EMAIL_IPS = 5;
const QUOTA_REQUESTS = 300;
const ADMIN_ACTION_BURST = 10;

// deno-lint-ignore no-explicit-any
type Client = any;

function json(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), { status, headers: { ...headers, "Content-Type": "application/json" } });
}

interface Incident {
  key: string; // dedupe key
  severity: "medium" | "high";
  title: string;
  evidence: Record<string, unknown>;
}

/**
 * WEB-BE-032. All three detector reads below dropped their error, and for a
 * DETECTOR that is the worst direction available: an unreadable table yields an
 * empty array, no incident is raised, and the run reports "all clear". The
 * comment on the login_attempts query records that this exact query used to
 * 42703, so "the credential-stuffing detector has never seen an attempt" is
 * measured history, not a hypothetical.
 *
 * It does NOT throw, unlike the work-list reads in the nurture and win-back
 * agents. Three independent detectors run here and one unreadable table must
 * not stop the other two. Instead the failure is raised through the SAME
 * channel as a real finding, which is where someone is already looking, and
 * createAgentTask/notifyOps dedupe on the key so a persistent failure opens one
 * task rather than one every fifteen minutes.
 */
function unreadable(table: string, error: { message?: string } | null): Incident | null {
  if (!error) return null;
  console.error(`[security-anomaly-detector] ${table} unreadable:`, error.message);
  return {
    key: `detector_source_unreadable:${table}`,
    severity: "high",
    title: `Security detector BLIND - ${table} could not be read`,
    evidence: { table, error: error.message ?? String(error) },
  };
}

Deno.serve(async (req) => {
  const corsResponse = handleCors(req);
  if (corsResponse) return corsResponse;
  const corsHeaders = getCorsHeaders(req.headers.get("origin") || undefined);
  if (req.method !== "POST") return json({ error: "Method not allowed" }, 405, corsHeaders);

  const authError = await requireAdminOrApiKey(req, corsHeaders);
  if (authError) return authError;

  const supabase: Client = createClient(
    Deno.env.get("SUPABASE_URL")!,
    serviceKey(),
  );

  // Budgeted, audited, kill-switch aware via the agent run wrapper.
  const ledger = await runAgent(AGENT_KEY, async (ctx) => {
    const sinceIso = new Date(Date.now() - WINDOW_MIN * 60 * 1000).toISOString();
    const incidents: Incident[] = [];

    // ── 1. Credential stuffing (failed logins) ──────────────────────────────
    const { data: fails, error: failsError } = await supabase
      .from("login_attempts")
      // Real columns are client_ip and attempted_at; ip_address / attempt_time
      // belong to failed_login_attempts, a SEPARATE table with 0 rows and no
      // writer anywhere in the codebase. This query named one table and the
      // other table's columns, so it 42703d and the credential-stuffing
      // detector has never seen an attempt (WEB-QA-017).
      //
      // NO success FILTER, and its absence is the point rather than an
      // omission: check-login-attempt INSERTs on record_failure and DELETEs
      // the email's rows on record_success, so every row here is already a
      // failure. There is no success column because success is not stored.
      .select("email, client_ip")
      .gte("attempted_at", sinceIso)
      .limit(5000);
    const login_attemptsBlind = unreadable("login_attempts", failsError);
    if (login_attemptsBlind) incidents.push(login_attemptsBlind);

    const byIp = new Map<string, number>();
    const byEmailIps = new Map<string, Set<string>>();
    for (const r of (fails ?? []) as { email: string; client_ip: string | null }[]) {
      const ip = r.client_ip ?? "unknown";
      byIp.set(ip, (byIp.get(ip) ?? 0) + 1);
      if (!byEmailIps.has(r.email)) byEmailIps.set(r.email, new Set());
      byEmailIps.get(r.email)!.add(ip);
    }
    for (const [ip, count] of byIp) {
      if (ip !== "unknown" && count >= STUFF_IP_FAILS) {
        incidents.push({
          key: `credential_stuffing_ip:${ip}`,
          severity: "high",
          title: `Credential stuffing from ${ip} (${count} failed logins/${WINDOW_MIN}m)`,
          evidence: { ip, failedLogins: count, windowMin: WINDOW_MIN },
        });
      }
    }
    for (const [email, ips] of byEmailIps) {
      if (ips.size >= STUFF_EMAIL_IPS) {
        incidents.push({
          key: `credential_stuffing_email:${email}`,
          severity: "high",
          title: `Distributed login attempts on one account (${ips.size} IPs/${WINDOW_MIN}m)`,
          evidence: { email, distinctIps: ips.size, windowMin: WINDOW_MIN },
        });
      }
    }

    // ── 2. Quota abuse (rate-limit pressure) ────────────────────────────────
    const { data: rl, error: rlError } = await supabase
      .from("rate_limit_entries")
      .select("client_id, endpoint, request_count")
      .gte("window_start", sinceIso)
      .limit(5000);
    const rate_limit_entriesBlind = unreadable("rate_limit_entries", rlError);
    if (rate_limit_entriesBlind) incidents.push(rate_limit_entriesBlind);
    const byClient = new Map<string, number>();
    for (const r of (rl ?? []) as { client_id: string; request_count: number }[]) {
      byClient.set(r.client_id, (byClient.get(r.client_id) ?? 0) + (r.request_count ?? 0));
    }
    for (const [client, total] of byClient) {
      if (total >= QUOTA_REQUESTS) {
        incidents.push({
          key: `quota_abuse:${client}`,
          severity: "medium",
          title: `Quota abuse from ${client} (${total} requests/${WINDOW_MIN}m)`,
          evidence: { clientId: client, requests: total, windowMin: WINDOW_MIN },
        });
      }
    }

    // ── 3. Unusual admin activity / high-severity security events ───────────
    const { data: audit, error: auditError } = await supabase
      .from("security_audit_logs")
      .select("event_type, severity, identifier, action")
      .gte("created_at", sinceIso)
      .limit(5000);
    const security_audit_logsBlind = unreadable("security_audit_logs", auditError);
    if (security_audit_logsBlind) incidents.push(security_audit_logsBlind);
    const rows = (audit ?? []) as { event_type: string; severity: string; identifier: string; action: string | null }[];
    const highSev = rows.filter((r) => r.severity === "high");
    const adminActions = rows.filter((r) => r.event_type === "admin_action");
    if (highSev.length >= 1) {
      incidents.push({
        key: `high_severity_security_events`,
        severity: "high",
        title: `${highSev.length} high-severity security event(s) in ${WINDOW_MIN}m`,
        evidence: { count: highSev.length, sample: highSev.slice(0, 5) },
      });
    }
    if (adminActions.length >= ADMIN_ACTION_BURST) {
      incidents.push({
        key: `admin_action_burst`,
        severity: "medium",
        title: `Unusual admin-action burst (${adminActions.length}/${WINDOW_MIN}m)`,
        evidence: { count: adminActions.length },
      });
    }

    // A run that could not read a source has not scanned it, and the summary
    // is what a human reads first.
    const blindSources = incidents
      .filter((i) => i.key.startsWith("detector_source_unreadable:"))
      .map((i) => i.key.split(":")[1]);

    // ── Open incident tasks (idempotent via dedupe key) ─────────────────────
    let opened = 0;
    for (const inc of incidents) {
      const task = await createAgentTask(supabase, {
        agentKey: AGENT_KEY,
        category: "security",
        title: inc.title,
        confidence: 0, // rule-based finding, always human-confirmed
        forceTier: inc.severity === "high" ? 3 : 2,
        dedupeKey: inc.key,
        payload: { anomaly: inc.key, severity: inc.severity, evidence: inc.evidence },
      });
      if (task.ok) {
        opened++;
        ctx.escalated(1);
      }
    }

    if (incidents.length > 0) {
      await notifyOps(supabase, {
        severity: incidents.some((i) => i.severity === "high") ? "high" : "medium",
        title: `Security anomalies detected (${incidents.length})`,
        body: incidents.map((i) => `- ${i.title}`).join("\n"),
        dedupeKey: "security-anomaly-summary",
      });
    }

    ctx.processed(rows.length + (fails?.length ?? 0) + (rl?.length ?? 0));
    ctx.summary(`scanned ${rows.length} audit + ${fails?.length ?? 0} logins + ${rl?.length ?? 0} rl rows; ` +
      `${opened} incident(s)` +
      (blindSources.length ? ` - BLIND on ${blindSources.join(", ")}` : ""));
    ctx.meta({ incidents: incidents.map((i) => i.key), opened });
    return { incidents: incidents.length, opened };
  });

  return json({ ok: ledger.ok, status: ledger.status, ...(ledger.result ?? {}) }, ledger.ok ? 200 : 500, corsHeaders);
});
