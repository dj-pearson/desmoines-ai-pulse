/**
 * Send Feedback Reply
 *
 * Admin-only. Given a contact_submission id and HTML body, sends an
 * email to the submitter via SES (_shared/email.ts), records a feedback_replies row,
 * and flips the parent submission to status='responded' (stamping
 * responded_at if blank).
 *
 * Story: FEEDBACK-REPLY-001
 */

import { serve } from "https://deno.land/std@0.190.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.45.0";
import {
  handleCors,
  getCorsHeaders,
  isOriginAllowed,
} from "../_shared/cors.ts";
import { checkRateLimit, addRateLimitHeaders } from "../_shared/rateLimit.ts";
import { sendEmail } from "../_shared/email.ts";
import { requireAdminOrApiKey, type AdminCaller } from "../_shared/apiKeyAuth.ts";
import { serviceKey } from "../_shared/supabaseKeys.ts";

const SUPPORT_FROM =
  Deno.env.get("SUPPORT_FROM")
    ?? Deno.env.get("NEWSLETTER_FROM")
    ?? "Des Moines Insider <support@desmoinesinsider.com>";

serve(async (req) => {
  const corsResponse = handleCors(req);
  if (corsResponse) return corsResponse;

  const origin = req.headers.get("origin") || "";
  const corsHeaders = getCorsHeaders(
    isOriginAllowed(origin) ? origin : undefined,
  );

  const rateLimit = checkRateLimit(req, {
    windowMs: 15 * 60 * 1000,
    max: 30,
    message: "Too many support replies.",
  });
  if (!rateLimit.success && rateLimit.response) {
    return addRateLimitHeaders(rateLimit.response, rateLimit);
  }

  if (req.method !== "POST") {
    return new Response(JSON.stringify({ error: "Method not allowed" }), {
      status: 405,
      headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  }

  try {
    const supabase = createClient(
      Deno.env.get("SUPABASE_URL") ?? "",
      serviceKey(),
    );

    // WEB-SEC-023: was a hand-rolled gate on profiles.role keyed by the row PK.
    const caller: AdminCaller = { user: null };
    const authFailure = await requireAdminOrApiKey(req, corsHeaders, caller);
    if (authFailure) return authFailure;

    // The reply is attributed to the admin who sent it (sent_by), so a shared
    // key with no user identity cannot drive this endpoint.
    const user = caller.user;
    if (!user) {
      return new Response(
        JSON.stringify({ error: "This endpoint requires an admin user session" }),
        {
          status: 401,
          headers: { ...corsHeaders, "Content-Type": "application/json" },
        },
      );
    }

    const { submission_id, body_html } = await req.json().catch(() => ({}));
    if (!submission_id || !body_html) {
      return new Response(
        JSON.stringify({ error: "submission_id and body_html required" }),
        {
          status: 400,
          headers: { ...corsHeaders, "Content-Type": "application/json" },
        },
      );
    }

    const { data: submission, error: lookupError } = await supabase
      .from("contact_submissions")
      .select("id, name, email, subject, status, responded_at")
      .eq("id", submission_id)
      .single();
    if (lookupError || !submission) {
      return new Response(
        JSON.stringify({ error: "Submission not found" }),
        {
          status: 404,
          headers: { ...corsHeaders, "Content-Type": "application/json" },
        },
      );
    }

    const replySubject = submission.subject?.startsWith("Re:")
      ? submission.subject
      : `Re: ${submission.subject ?? "Your message to Des Moines Insider"}`;

    // Transactional: a reply to a message the person sent us.
    const sent = await sendEmail(
      {
        to: submission.email,
        from: SUPPORT_FROM,
        subject: replySubject,
        html: body_html,
        category: "transactional",
        template: "feedback_reply",
        ref: { type: "contact_submission", id: String(submission_id) },
      },
      { supabase },
    );
    if (!sent.ok) throw new Error(`Reply not sent: ${sent.error}`);
    // Column name predates SES; it holds whichever provider's id sent it.
    const messageId = sent.messageId ?? null;

    const { error: insertError } = await supabase
      .from("feedback_replies")
      .insert({
        submission_id,
        direction: "admin_to_user",
        body_html,
        sent_by: user.id,
        resend_message_id: messageId,
      });
    if (insertError) throw insertError;

    // Flip the parent submission to responded if not already.
    const patch: Record<string, unknown> = { status: "responded" };
    if (!submission.responded_at) {
      patch.responded_at = new Date().toISOString();
    }
    await supabase
      .from("contact_submissions")
      .update(patch)
      .eq("id", submission_id);

    return new Response(
      JSON.stringify({ ok: true, message_id: messageId }),
      {
        status: 200,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      },
    );
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    console.error("send-feedback-reply error:", message);
    return new Response(JSON.stringify({ error: message }), {
      status: 500,
      headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  }
});
