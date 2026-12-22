/**
 * SECURITY: verify_jwt = false
 * Reason: cron control-plane job; auth via requireAdminOrApiKey per WEB-SEC-001.
 * Risk level: MEDIUM (sends B2B outreach — step-1 approval-gated, CAN-SPAM
 *   compliant, suppression-checked, frequency-capped, quality-gated, audited).
 *
 * agent-outreach (AOS-PROSPECT-004) — guardrailed outreach sequencing.
 *
 * Sends a personalized multi-step sequence to QUALIFIED leads with a
 * business-contact email. Guardrails:
 *   - the step-1 template must be APPROVED (createApproval → AOS-CORE-007);
 *     until then the sequence cannot auto-run.
 *   - suppression list + opt-out respected; sequence halts on reply
 *     (outreach_stopped) — the agent never negotiates or commits pricing.
 *   - CAN-SPAM: emailLayout marketing footer (physical address + one-click
 *     unsubscribe); frequency cap between steps; AOS-GOV-004 quality gate;
 *     every send audited.
 */
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { handleCors, getCorsHeaders } from "../_shared/cors.ts";
import { requireAdminOrApiKey } from "../_shared/apiKeyAuth.ts";
import { runAgent } from "../_shared/agentRun.ts";
import { scoreOutput } from "../_shared/scoreOutput.ts";
import { createApproval } from "../_shared/agentApprovals.ts";
import { writeAgentAudit } from "../_shared/auditLog.ts";
import { listUnsubscribeHeaders, renderEmail } from "../_shared/emailLayout.ts";
import { sendEmail } from "../_shared/email.ts";
import { ensureOutreachUnsubscribeToken, isOutreachSuppressed } from "../_shared/outreachSuppression.ts";
import { serviceKey } from "../_shared/supabaseKeys.ts";

const AGENT_KEY = "outreach-sequencer";
const BATCH = 100;
const STEP_GAP_DAYS = 4; // frequency cap between steps
const MAX_STEP = 3;
const DAY = 24 * 60 * 60 * 1000;

// deno-lint-ignore no-explicit-any
type Client = any;

function json(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), { status, headers: { ...headers, "Content-Type": "application/json" } });
}

function fill(t: string, name: string): string {
  return t.replace(/\{\{business_name\}\}/g, name);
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
  const from = Deno.env.get("OUTREACH_FROM") || Deno.env.get("NURTURE_FROM") || "Des Moines Insider <partnerships@desmoinesinsider.com>";

  const ledger = await runAgent(AGENT_KEY, async (ctx) => {
    const now = Date.now();

    // ── Guardrail: step-1 template must be approved before ANY auto-run. ──
    const { data: templates, error: templatesError } = await supabase.from("outreach_templates").select("step, subject, body, approved").order("step");
    // WEB-BE-032. This one already failed in the SAFE direction and did so
    // silently: a dropped error left tByStep empty, step1 undefined, and the
    // guardrail below stopped the sequence - which is right, and is
    // indistinguishable from the template genuinely not being approved. Someone
    // chasing "why is outreach not sending" would have gone looking for an
    // approval that was already granted.
    if (templatesError) console.error(`[outreach-sequencer] outreach_templates read failed; treating step 1 as unapproved: ${templatesError.message}`);
    const tByStep = new Map<number, { subject: string; body: string; approved: boolean }>();
    for (const t of (templates ?? []) as { step: number; subject: string; body: string; approved: boolean }[]) tByStep.set(t.step, t);
    const step1 = tByStep.get(1);
    if (!step1?.approved) {
      // Queue the one-time approval (deduped) and stop — nothing sends.
      await createApproval(supabase, { agentKey: AGENT_KEY, actionType: "send_outreach", payload: { step: 1, reason: "approve outreach step-1 template before the sequence runs" } });
      ctx.summary("step-1 template not approved — approval queued, no sends");
      return { sent: 0, blocked: "awaiting_template_approval" };
    }

    // ── Qualified leads with a contact email, sequence not stopped. ───────
    const { data: leads, error: leadsError } = await supabase
      .from("crm_leads")
      .select("id, business_name, contact_email")
      .eq("status", "qualified")
      .eq("outreach_stopped", false)
      .not("contact_email", "is", null)
      .limit(BATCH);
    // THE work list. A dropped error sent no outreach at all and reported
    // success, indistinguishable from having no qualified leads.
    if (leadsError) throw new Error(`outreach-sequencer: could not read qualified leads: ${leadsError.message}`);
    const rows = (leads ?? []) as { id: string; business_name: string; contact_email: string }[];

    let sent = 0, skipped = 0, gated = 0, done = 0;

    for (const l of rows) {
      const email = l.contact_email;
      if (await isOutreachSuppressed(supabase, email, "agent-outreach")) { skipped++; continue; }

      // Determine next step from prior sends + cadence.
      const { data: prior, error: priorError } = await supabase.from("outreach_sends").select("step, created_at").eq("lead_id", l.id).order("created_at", { ascending: false });
      // FAIL CLOSED. An empty list makes lastStep 0, which RESTARTS THE SEQUENCE
    // at step 1 for a lead that may already have had all of them - a cold
    // outreach email sent again to someone who has stopped replying.
    if (priorError) {
      console.warn(`[outreach-sequencer] prior sends read failed for lead ${l.id}; skipping: ${priorError.message}`);
      skipped++; continue;
    }
    const sends = (prior ?? []) as { step: number; created_at: string }[];
      const lastStep = sends.length ? Math.max(...sends.map((s) => s.step)) : 0;
      if (lastStep >= MAX_STEP) { done++; continue; }
      if (sends.length && now - new Date(sends[0].created_at).getTime() < STEP_GAP_DAYS * DAY) { skipped++; continue; }
      const nextStep = lastStep + 1;
      const tpl = tByStep.get(nextStep);
      if (!tpl?.approved) { skipped++; continue; } // every step template must be approved

      const subject = fill(tpl.subject, l.business_name);
      const bodyText = fill(tpl.body, l.business_name);

      // Quality/safety gate before any send.
      const gate = await scoreOutput(supabase, { agentKey: AGENT_KEY, category: "prospect", content: `${subject}\n\n${bodyText}` });
      if (!gate.passed) { gated++; continue; }

      // AOS-PROSPECT-009: the footer and List-Unsubscribe carry this lead's
      // opt-out token. No token, no send: the old footer linked to /unsubscribe
      // with nothing, which shows "invalid link" to a prospect who never signed up.
      const outreachToken = await ensureOutreachUnsubscribeToken(supabase, l.id, "agent-outreach");
      if (!outreachToken) { skipped++; continue; }

      // CAN-SPAM compliant render (physical address + one-click unsubscribe).
      const rendered = renderEmail({
        bodyHtml: `<p>${bodyText.replace(/\n/g, "<br>")}</p>`,
        bodyText,
        recipient: { email, outreachToken },
        category: "marketing",
      });

      // Same send as _shared/agents/outreach-sequencer.ts (the scheduled copy):
      // SES via sendEmail, List-Unsubscribe on the message, suppression checked.
      const res = await sendEmail(
        {
          to: email,
          from,
          subject,
          html: rendered.html,
          text: rendered.text,
          category: "marketing",
          template: `outreach_step_${nextStep}`,
          headers: listUnsubscribeHeaders(rendered),
          ref: { type: "crm_lead", id: l.id },
        },
        { supabase },
      );
      let status: string;
      const messageId: string | null = res.messageId ?? null;
      if (res.ok) { status = "queued"; sent++; }
      else if (res.provider === "none" || (res.suppressed?.length ?? 0) > 0) status = "skipped";
      else status = "failed";

      await supabase.from("outreach_sends").insert({ lead_id: l.id, step: nextStep, email, resend_message_id: messageId, status });
      if (nextStep === 1) await supabase.from("crm_leads").update({ status: "contacted" }).eq("id", l.id);
      await writeAgentAudit(supabase, { agentKey: AGENT_KEY, actionType: "outreach_sent", targetRef: `crm_leads:${l.id}`, after: { step: nextStep, status, qualityScore: gate.score } });
    }

    ctx.processed(rows.length);
    ctx.summary(`outreach: ${sent} sent, ${skipped} skipped, ${gated} quality-gated, ${done} sequence-complete`);
    ctx.meta({ sent, skipped, gated, done });
    return { sent, skipped, gated, done };
  });

  return json({ ok: ledger.ok, status: ledger.status, ...(ledger.result ?? {}) }, ledger.ok ? 200 : 500, corsHeaders);
});
