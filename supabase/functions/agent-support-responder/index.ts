/**
 * SECURITY: verify_jwt = false
 * Reason: cron + admin-invoked; auth via requireAdminOrApiKey per WEB-SEC-001.
 * Risk level: MEDIUM (sends replies to users on high confidence; every send and
 *   escalation is audited; sensitive topics + human requests always escalate;
 *   frequency limits prevent ping-pong).
 *
 * agent-support-responder (AOS-CS-002) — AI first-responder.
 *
 * Per unhandled ticket (latest message from the user), it:
 *   1. Guards against ping-pong (frequency/loop limits) and forced escalation
 *      (human request, or sensitive: billing/account/legal).
 *   2. Retrieves grounded KB passages (AOS-CS-003) for the question.
 *   3. Drafts an answer citing those sources; if the KB can't answer, that's
 *      low confidence → escalate.
 *   4. Runs the AOS-GOV-004 quality/safety gate before any auto-send.
 *   5. High confidence + gate pass + not sensitive → auto-send (tier-1).
 *      Otherwise → escalate to tier-2 with the suggested draft + sources.
 * Every send/escalation is written to the audit trail.
 */
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { handleCors, getCorsHeaders } from "../_shared/cors.ts";
import { requireAdminOrApiKey } from "../_shared/apiKeyAuth.ts";
import { runAgent } from "../_shared/agentRun.ts";
import { createAgentTask } from "../_shared/agentTasks.ts";
import { writeAgentAudit } from "../_shared/auditLog.ts";
import { scoreOutput } from "../_shared/scoreOutput.ts";
import { retrieveKb, type KbPassage } from "../_shared/kbRetrieve.ts";
import { getAIConfig, getAnthropicApiKey, defaultModel, shapeClaudeRequest } from "../_shared/aiConfig.ts";
import { anthropicCostUsd } from "../_shared/providerUsage.ts";
import { fetchWithTimeout } from "../_shared/fetchWithTimeout.ts";
import { crisisMessageText, detectCrisisIntent } from "../_shared/crisisSupport.ts";
import { sendSupportReplyEmail } from "../_shared/supportReplyEmail.ts";
import { serviceKey } from "../_shared/supabaseKeys.ts";

const AGENT_KEY = "support-responder";
const BATCH = 10;
const MAX_AGENT_REPLIES = 2; // beyond this without resolution, escalate to a human
const HIGH_CONFIDENCE_SIM = 0.75; // top KB similarity to auto-answer

// deno-lint-ignore no-explicit-any
type Client = any;

const SENSITIVE_RE = /\b(refund|charg(e|ed|es)|billing|invoice|payment|cancel(l?ed|lation)?|subscription|delete my account|close my account|gdpr|ccpa|legal|lawsuit|attorney|chargeback|dispute)\b/i;
const HUMAN_RE = /\b(speak|talk|connect|escalate|transfer)\b.{0,20}\b(human|person|agent|representative|rep|someone|support team)\b|\bhuman\b.{0,10}\bplease\b/i;

function json(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), { status, headers: { ...headers, "Content-Type": "application/json" } });
}

interface Draft {
  answer: string;
  canAnswer: boolean;
  sources: string[];
}

async function draftAnswer(
  supabaseUrl: string,
  supabaseKey: string,
  question: string,
  passages: KbPassage[],
): Promise<{ draft: Draft; costUsd: number } | null> {
  const apiKey = getAnthropicApiKey();
  if (!apiKey) return null;
  const config = await getAIConfig(supabaseUrl, supabaseKey);
  const context = passages
    .map((p, i) => `[${i + 1}] (${p.source ?? "KB"}) ${p.title}\n${p.content}`)
    .join("\n\n");
  const prompt =
    `You are the friendly support assistant for Des Moines Insider, a city-guide platform. ` +
    `Answer the user's question USING ONLY the knowledge-base passages below. ` +
    `If the passages do not clearly contain the answer, set "canAnswer" to false and do NOT guess. ` +
    `Cite the sources you used by their source label. Keep the answer concise, warm, and accurate.\n\n` +
    `Return ONLY compact JSON: {"answer": "...", "canAnswer": true|false, "sources": ["source label", ...]}.\n\n` +
    `KNOWLEDGE BASE:\n${context || "(no passages retrieved)"}\n\nUSER QUESTION:\n${question.slice(0, 1500)}`;

  try {
    const res = await fetchWithTimeout("https://api.anthropic.com/v1/messages", {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-api-key": apiKey, "anthropic-version": config.anthropic_version },
      body: JSON.stringify(shapeClaudeRequest({ model: defaultModel(), max_tokens: 700, temperature: 0.2, messages: [{ role: "user", content: prompt }] })),
      signal: AbortSignal.timeout(30_000),
    }, 60_000);
    if (!res.ok) return null;
    const data = await res.json();
    const text: string = (data.content ?? []).map((b: { text?: string }) => b.text ?? "").join("");
    const parsed = JSON.parse(text.slice(text.indexOf("{"), text.lastIndexOf("}") + 1));
    const usage = data.usage ?? {};
    // Priced for the model actually called, which DEFAULT_AI_MODEL decides.
    const costUsd = anthropicCostUsd(String(data.model ?? defaultModel()), usage);
    return {
      draft: {
        answer: String(parsed.answer ?? "").slice(0, 4000),
        canAnswer: parsed.canAnswer === true,
        sources: Array.isArray(parsed.sources) ? parsed.sources.slice(0, 8).map((s: unknown) => String(s)) : [],
      },
      costUsd,
    };
  } catch {
    return null;
  }
}

Deno.serve(async (req) => {
  const corsResponse = handleCors(req);
  if (corsResponse) return corsResponse;
  const corsHeaders = getCorsHeaders(req.headers.get("origin") || undefined);
  if (req.method !== "POST") return json({ error: "Method not allowed" }, 405, corsHeaders);

  const authError = await requireAdminOrApiKey(req, corsHeaders);
  if (authError) return authError;

  const supabaseUrl = Deno.env.get("SUPABASE_URL")!;
  const supabaseKey = serviceKey();
  const supabase: Client = createClient(supabaseUrl, supabaseKey);

  const body = await req.json().catch(() => ({}));
  const onlyTicket = body.ticketId ? String(body.ticketId) : null;

  const ledger = await runAgent(AGENT_KEY, async (ctx) => {
    let q = supabase
      .from("support_tickets")
      .select("id, subject, body, category, status, user_id")
      .in("status", ["new", "awaiting_user"])
      .order("created_at", { ascending: true })
      .limit(BATCH);
    if (onlyTicket) {
      q = supabase.from("support_tickets").select("id, subject, body, category, status, user_id").eq("id", onlyTicket).limit(1);
    }
    const { data: tickets } = await q;
    const rows = (tickets ?? []) as { id: string; subject: string | null; body: string; category: string | null; status: string; user_id: string | null }[];

    let sent = 0;
    let escalated = 0;
    let skipped = 0;
    let cost = 0;

    for (const t of rows) {
      // ── Thread state: only respond when the user spoke last (anti-ping-pong).
      const { data: msgs, error: msgsError } = await supabase
        .from("support_messages")
        .select("sender, body, created_at")
        .eq("ticket_id", t.id)
        .order("created_at", { ascending: true });
      // FAIL CLOSED. An empty thread makes `last` undefined, so the
      // anti-ping-pong guard below (`last && last.sender === "agent"`) does not
      // fire and agentReplies is 0, so the reply cap does not either - a
      // dropped error makes the agent answer a ticket it has ALREADY answered,
      // every run, which is the exact behaviour those two lines exist to stop
      // (WEB-BE-032 AC2).
      if (msgsError) {
        console.warn(`[support-responder] thread read failed for ticket ${t.id}; skipping: ${msgsError.message}`);
        skipped++; continue;
      }
      const thread = (msgs ?? []) as { sender: string; body: string; created_at: string }[];
      const agentReplies = thread.filter((m) => m.sender === "agent").length;
      const last = thread[thread.length - 1];
      // If the agent already replied and is waiting, or hit its reply cap, don't re-engage.
      if (last && last.sender === "agent") { skipped++; continue; }
      if (agentReplies >= MAX_AGENT_REPLIES) {
        // Too many rounds — hand to a human rather than ping-pong.
        await escalate(supabase, t, null, "reply limit reached — handing to a human", ctx);
        escalated++;
        continue;
      }

      const question = `${t.subject ?? ""}\n${last?.sender === "user" ? last.body : t.body}`.trim();

      // Crisis takes precedence over every other route (WEB-LEGAL-005). Not an
      // escalation: escalating means a person picks this up when they next work
      // the queue, which could be hours. Post the resources immediately AND flag
      // for a human, rather than choosing between them. No model call, no KB
      // retrieval, no quality gate - the reply is static.
      //
      // Ported from _shared/agents/support-responder.ts. WEB-LEGAL-005 named
      // that file in AC6 and its fix landed there only; this copy is the same
      // agent and had no crisis handling at all.
      if (detectCrisisIntent(question)) {
        const { error: crisisError } = await supabase.from("support_messages").insert({
          ticket_id: t.id,
          sender: "agent",
          body: crisisMessageText(),
          metadata: { auto: true, crisisResources: true },
        });
        // Emailed even if the row failed: getting it to them is the point. A
        // failure goes in the reason a person reads, never in the log here.
        const crisisMail = await sendSupportReplyEmail(supabase, t.id, crisisMessageText());
        const reached = crisisMail.sent || !crisisError;
        await escalate(supabase, t, null, reached ? "crisis resources sent; needs a human" : "crisis resources NOT delivered; needs a human now", ctx);
        escalated++;
        ctx.processed(1);
        continue;
      }

      const forcedHuman = HUMAN_RE.test(question);
      const sensitive = SENSITIVE_RE.test(question) || ["billing", "account", "legal"].includes((t.category ?? "").toLowerCase());

      // ── Retrieve grounded passages.
      let passages: KbPassage[] = [];
      try {
        const r = await retrieveKb(supabase, question, { matchCount: 5, threshold: 0.5 });
        passages = r.passages;
        cost += r.costUsd;
        ctx.tokens(r.tokens);
      } catch { /* retrieval down — treat as low confidence */ }
      const topSim = passages[0]?.similarity ?? 0;

      // Forced escalation paths never auto-send.
      if (forcedHuman || sensitive) {
        const reason = forcedHuman ? "user requested a human" : "sensitive topic (billing/account/legal)";
        const drafted = await draftAnswer(supabaseUrl, supabaseKey, question, passages);
        if (drafted) cost += drafted.costUsd;
        await escalate(supabase, t, drafted?.draft ?? null, reason, ctx);
        escalated++;
        continue;
      }

      // ── Draft.
      const drafted = await draftAnswer(supabaseUrl, supabaseKey, question, passages);
      if (drafted) cost += drafted.costUsd;
      const canAnswer = !!drafted?.draft.canAnswer && topSim >= 0.5;
      const highConfidence = canAnswer && topSim >= HIGH_CONFIDENCE_SIM;

      if (!drafted || !highConfidence) {
        await escalate(supabase, t, drafted?.draft ?? null, !drafted ? "draft unavailable" : `low confidence (top match ${Math.round(topSim * 100)}%)`, ctx);
        escalated++;
        continue;
      }

      // ── AOS-GOV-004 quality/safety gate BEFORE any auto-send.
      const withSources = drafted.draft.sources.length
        ? `${drafted.draft.answer}\n\nSources: ${drafted.draft.sources.join("; ")}`
        : drafted.draft.answer;
      const gate = await scoreOutput(supabase, { agentKey: AGENT_KEY, category: "support", content: withSources });
      if (!gate.passed) {
        await escalate(supabase, t, drafted.draft, `failed quality gate (${gate.score}/${gate.threshold})`, ctx);
        escalated++;
        continue;
      }

      // ── Auto-send (tier-1).
      const { error: replyError } = await supabase.from("support_messages").insert({
        ticket_id: t.id,
        sender: "agent",
        body: withSources,
        metadata: { auto: true, topSimilarity: topSim, qualityScore: gate.score, sources: drafted.draft.sources },
      });
      if (replyError) {
        await escalate(supabase, t, drafted.draft, `reply could not be saved: ${replyError.message}`, ctx);
        escalated++;
        continue;
      }
      const mail = await sendSupportReplyEmail(supabase, t.id, withSources);
      if (!mail.sent) console.warn(`[support-responder] reply not emailed for ${t.id}: ${mail.reason}`);
      await supabase.from("support_tickets").update({ status: "awaiting_user", updated_at: new Date().toISOString() }).eq("id", t.id);
      await writeAgentAudit(supabase, {
        agentKey: AGENT_KEY,
        actionType: "support_auto_reply",
        targetRef: `support_tickets:${t.id}`,
        after: { topSimilarity: topSim, qualityScore: gate.score, sources: drafted.draft.sources, emailed: mail.sent, emailError: mail.reason ?? null },
      });
      sent++;
      ctx.processed(1);
    }

    ctx.cost(cost);
    ctx.summary(`support: ${sent} auto-replied, ${escalated} escalated, ${skipped} awaiting-user; $${cost.toFixed(4)}`);
    ctx.meta({ sent, escalated, skipped, cost });
    return { sent, escalated, skipped };
  });

  return json({ ok: ledger.ok, status: ledger.status, ...(ledger.result ?? {}) }, ledger.ok ? 200 : 500, corsHeaders);
});

// Escalate a ticket to tier-2 with an optional suggested draft (stored as an
// internal, non-sent agent message) + a routing task. Audited.
async function escalate(
  supabase: Client,
  t: { id: string; subject: string | null; category: string | null; user_id: string | null },
  draft: Draft | null,
  reason: string,
  // deno-lint-ignore no-explicit-any
  ctx: any,
): Promise<void> {
  await supabase.from("support_tickets").update({ status: "escalated", updated_at: new Date().toISOString() }).eq("id", t.id);
  if (draft?.answer) {
    await supabase.from("support_messages").insert({
      ticket_id: t.id,
      sender: "agent",
      body: draft.answer,
      metadata: { draft: true, suggested: true, sent: false, sources: draft.sources },
    });
  }
  const task = await createAgentTask(supabase, {
    agentKey: AGENT_KEY,
    category: "support",
    title: `Support ticket needs a human: ${t.subject ?? "(no subject)"} — ${reason}`,
    confidence: 0,
    forceTier: 2,
    dedupeKey: `support-ticket:${t.id}`,
    payload: { ticketId: t.id, reason, suggestedDraft: draft?.answer ?? null, sources: draft?.sources ?? [] },
  });
  if (task.ok) ctx.escalated(1);
  await writeAgentAudit(supabase, {
    agentKey: AGENT_KEY,
    actionType: "support_escalation",
    targetRef: `support_tickets:${t.id}`,
    after: { reason, hasSuggestedDraft: !!draft?.answer },
  });
}
