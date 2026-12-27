/**
 * notify-event-changes
 *
 * Hourly. Emails people, and pushes to their registered devices, when an event
 * they saved or set a reminder for is cancelled, postponed, put back on, or
 * moved. The changes come from
 * event_changes, filled by a trigger on events (migration 20261228001110);
 * the rules are in logic.ts and the run itself in notify.ts.
 *
 * When more than 50 events change within an hour, nobody is told about those: a
 * bulk correction cannot mail everyone. Other changes still go out, and one run
 * is marked failed for it, with the number.
 *
 * Auth: verify_jwt=false; requireAdminOrApiKey checks the caller in code.
 */
import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { getCorsHeaders, handleCors } from "../_shared/cors.ts";
import { requireAdminOrApiKey } from "../_shared/apiKeyAuth.ts";
import { runJob } from "../_shared/jobRunner.ts";
import { listUnsubscribeHeaders, renderEmail, SITE_URL } from "../_shared/emailLayout.ts";
import { resolveEmailProvider, sendEmail } from "../_shared/email.ts";
import { serviceKey } from "../_shared/supabaseKeys.ts";
import { pushSender } from "../_shared/push.ts";
import { burstMessage } from "./logic.ts";
import { notifyEventChanges } from "./notify.ts";

serve(async (req) => {
  const corsResponse = handleCors(req);
  if (corsResponse) return corsResponse;
  const corsHeaders = getCorsHeaders(req.headers.get("origin") || undefined);

  const authFailure = await requireAdminOrApiKey(req, corsHeaders);
  if (authFailure) return authFailure;

  const supabase = createClient(Deno.env.get("SUPABASE_URL")!, serviceKey());

  const job = await runJob("notify-event-changes", async (ctx) => {
    const result = await notifyEventChanges({
      supabase,
      canSend: resolveEmailProvider().kind !== "none",
      siteUrl: SITE_URL,
      now: new Date(),
      push: pushSender(),
      send: async (mail) => {
        const rendered = renderEmail({
          bodyHtml: mail.html,
          bodyText: mail.text,
          category: "marketing",
          recipient: { email: mail.email, alertsToken: mail.alertsToken, alertsFor: "saved-event" },
        });
        const sent = await sendEmail(
          {
            to: mail.email,
            from: "Des Moines Insider <events@desmoinesinsider.com>",
            subject: mail.subject,
            html: rendered.html,
            text: rendered.text,
            category: "marketing",
            template: "event_change",
            headers: listUnsubscribeHeaders(rendered),
            userId: mail.userId,
          },
          { supabase },
        );
        if (sent.ok) return "sent";
        if ((sent.suppressed?.length ?? 0) > 0) return "suppressed";
        console.error(`[notify-event-changes] send failed for ${mail.userId}: ${sent.error}`);
        return "failed";
      },
    });
    ctx.processed(result.emailsSent);
    ctx.failed(result.sendFailures + result.pushFailures);
    ctx.meta({ ...result });
    // Thrown after everyone else was told: this is what marks the run failed and
    // alerts the admin.
    if (result.newBursts.length > 0) throw new Error(burstMessage(result.newBursts));
    return result;
  });

  return new Response(
    JSON.stringify({ ok: job.ok, status: job.status, runId: job.runId, result: job.result, error: job.error }),
    { status: job.ok ? 200 : 500, headers: { ...corsHeaders, "Content-Type": "application/json" } },
  );
});
