// send-event-reminders - Cron job to send email reminders for upcoming events
// Runs every hour via pg_cron: */0 * * * *

import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { escapeHtml, escapeHtmlAttr } from "../_shared/escapeHtml.ts";
import { listUnsubscribeHeaders, renderEmail } from "../_shared/emailLayout.ts";
import { sendEmail } from "../_shared/email.ts";
import { requireAdminOrApiKey, timingSafeEqual } from "../_shared/apiKeyAuth.ts";
import {
  reminderEventUrl,
  reminderSubject,
  reminderWhen,
  reminderWhere,
  shouldSendReminder,
  timingPhrase,
} from "./content.ts";
import { serviceKey } from "../_shared/supabaseKeys.ts";
import { calledOffIds } from "../_shared/calledOffEvents.ts";

const SUPABASE_URL = Deno.env.get("SUPABASE_URL")!;
const SUPABASE_SERVICE_ROLE_KEY = serviceKey();

// Public site base for user-facing links. Never derive these from SUPABASE_URL
// (that points at the API host, not the marketing site the user should land on).
const SITE_BASE_URL = (
  Deno.env.get("VITE_SITE_URL") ||
  Deno.env.get("SITE_URL") ||
  "https://desmoinesinsider.com"
).replace(/\/+$/, "");

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers":
    "authorization, x-client-info, apikey, content-type",
};

interface Reminder {
  reminder_id: string;
  user_id: string;
  user_email: string;
  event_id: string;
  event_title: string;
  event_date: string;
  event_start_utc: string;
  event_venue: string;
  event_location: string;
  reminder_type: string;
  time_until_event: string;
}

serve(async (req) => {
  if (req.method === "OPTIONS") {
    return new Response(null, { headers: corsHeaders });
  }

  try {
    // Authenticate the caller. FAIL CLOSED: the previous check only verified a
    // header was PRESENT — any non-empty Authorization passed. Now accept, in
    // order: a matching CRON_SECRET bearer, or — via requireAdminOrApiKey — the
    // EDGE_FUNCTION_API_KEY, the service-role key (the pg_cron caller sends
    // `Bearer <service_role_key>`), or an admin user JWT. If none match the
    // request is rejected; if nothing is configured it still cannot pass, so it
    // can never run unauthenticated.
    const cronSecret = Deno.env.get("CRON_SECRET");
    const authHeaderRaw =
      req.headers.get("Authorization") || req.headers.get("authorization") || "";
    const bearer = authHeaderRaw.toLowerCase().startsWith("bearer ")
      ? authHeaderRaw.slice(7).trim()
      : "";
    const cronOk = !!cronSecret && !!bearer && timingSafeEqual(bearer, cronSecret);
    if (!cronOk) {
      const authFailure = await requireAdminOrApiKey(req, corsHeaders);
      if (authFailure) return authFailure;
    }

    // Create Supabase client with service role
    const supabase = createClient(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY);

    // Get pending reminders
    const { data: reminders, error: remindersError } = await supabase
      .rpc("get_pending_reminders");

    if (remindersError) {
      console.error("Error fetching reminders:", remindersError);
      return new Response(
        JSON.stringify({ error: "Failed to fetch reminders", details: remindersError }),
        { status: 500, headers: { "Content-Type": "application/json" } }
      );
    }

    // Hour-level reminders for an event with no announced time are dropped
    // here as well as in the RPC (WEB-FEAT-058). They are left pending, not
    // claimed, so the RPC's "event hasn't started" filter retires them.
    const fetched = (reminders ?? []) as Reminder[];
    const timed = fetched.filter(shouldSendReminder);
    const skippedUntimed = fetched.length - timed.length;
    // Left pending for the same reason: if the event is back on before the
    // window closes, the next hourly run sends it (WEB-BE-082).
    const calledOff = await calledOffIds(supabase, timed.map((r) => ({ id: r.event_id, title: r.event_title })));
    const sendable = timed.filter((r) => !calledOff.has(r.event_id));
    const skippedCalledOff = timed.length - sendable.length;

    if (sendable.length === 0) {
      return new Response(
        JSON.stringify({ message: "No reminders to send", count: 0, skipped_untimed: skippedUntimed, skipped_called_off: skippedCalledOff }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      );
    }

    console.log(`Found ${sendable.length} reminders to send (${skippedUntimed} untimed, ${skippedCalledOff} cancelled or postponed skipped)`);

    // Send emails for each reminder
    const results = await Promise.allSettled(
      sendable.map((reminder: Reminder) => sendReminderEmail(reminder, supabase))
    );

    // Count successes and failures
    const successes = results.filter((r) => r.status === "fulfilled").length;
    const failures = results.filter((r) => r.status === "rejected").length;

    return new Response(
      JSON.stringify({
        message: "Reminder batch processed",
        total: sendable.length,
        skipped_untimed: skippedUntimed,
        skipped_called_off: skippedCalledOff,
        successes,
        failures,
        results: results.map((r, i) => ({
          reminder_id: sendable[i].reminder_id,
          status: r.status,
          error: r.status === "rejected" ? r.reason : null,
        })),
      }),
      { status: 200, headers: { "Content-Type": "application/json" } }
    );
  } catch (error) {
    console.error("Fatal error in send-event-reminders:", error);
    return new Response(
      JSON.stringify({ error: "Internal server error" }),
      { status: 500, headers: { "Content-Type": "application/json" } }
    );
  }
});

async function sendReminderEmail(reminder: Reminder, supabase: any) {
  try {
    // Atomically CLAIM this reminder BEFORE doing any sending. Flip sent_at from
    // NULL → now() conditionally: if another (overlapping) cron run already
    // claimed it, zero rows are affected and we skip — so a crash mid-send or a
    // duplicate invocation can never double-send. This makes delivery at-most-once.
    const { data: claimedRows, error: claimError } = await supabase
      .from("user_event_reminders")
      .update({ sent_at: new Date().toISOString(), updated_at: new Date().toISOString() })
      .eq("id", reminder.reminder_id)
      .is("sent_at", null)
      .select("id");

    if (claimError) {
      throw new Error(`Failed to claim reminder: ${claimError.message}`);
    }
    if (!claimedRows || claimedRows.length === 0) {
      console.log(`↷ Reminder ${reminder.reminder_id} already claimed — skipping`);
      return { success: false, skipped: "already_claimed" };
    }

    // Subject, time, place and link come from content.ts, which is tested.
    // The subject is plain text and is never HTML-escaped; the body is.
    const eventTime = reminderWhen(reminder);
    const timeUntil = timingPhrase(reminder);
    const where = reminderWhere(reminder);
    const subject = reminderSubject(reminder);
    const eventUrl = reminderEventUrl(reminder, SITE_BASE_URL);

    const bodyHtml = `
  <div style="background: linear-gradient(135deg, #2D1B69 0%, #8B0000 50%, #DC143C 100%); padding: 30px; text-align: center; border-radius: 10px 10px 0 0;">
    <h1 style="color: white; margin: 0; font-size: 24px;">⏰ Event Reminder</h1>
  </div>

  <div style="background: #f9f9f9; padding: 30px; border-radius: 0 0 10px 10px; border: 1px solid #ddd; border-top: none;">
    <p style="font-size: 16px; margin-top: 0;">
      Hi there! This is a friendly reminder about your upcoming event:
    </p>

    <div style="background: white; padding: 20px; border-radius: 8px; border-left: 4px solid #DC143C; margin: 20px 0;">
      <h2 style="margin: 0 0 15px 0; color: #2D1B69; font-size: 22px;">
        ${escapeHtml(reminder.event_title)}
      </h2>

      <p style="margin: 8px 0; font-size: 16px;">
        <strong>📅 When:</strong> ${escapeHtml(eventTime)}
      </p>

      ${where ? `
        <p style="margin: 8px 0; font-size: 16px;">
          <strong>📍 Where:</strong> ${escapeHtml(where.place)}
        </p>
      ` : ''}

      ${where?.address ? `
        <p style="margin: 8px 0; font-size: 14px; color: #666;">
          ${escapeHtml(where.address)}
        </p>
      ` : ''}
    </div>

    <div style="text-align: center; margin: 30px 0;">
      <a href="${escapeHtmlAttr(eventUrl)}"
         style="background: #DC143C; color: white; padding: 14px 28px; text-decoration: none; border-radius: 6px; font-size: 16px; font-weight: bold; display: inline-block;">
        View Event Details
      </a>
    </div>

    <p style="font-size: 14px; color: #666; margin-top: 30px; padding-top: 20px; border-top: 1px solid #ddd;">
      Don't miss out! We'll see you there! 🎉
    </p>
    `;

    const bodyText = `
Event Reminder: ${reminder.event_title}

Your event ${timeUntil}.

When: ${eventTime}${where ? `\nWhere: ${where.place}${where.address ? `, ${where.address}` : ""}` : ""}

View event details: ${eventUrl}

Don't miss out! We'll see you there!
    `.trim();

    const rendered = renderEmail({
      bodyHtml,
      bodyText,
      // Event reminders are opted-in notifications, but we still render the
      // full marketing footer so users always have a visible unsubscribe.
      category: "marketing",
      recipient: {
        email: reminder.user_email,
        // WEB-FEAT-059: the footer link and the one-click header cancel this
        // event's remaining reminders (cancel_event_reminders_by_token). They
        // used to carry the newsletter token, so stopping a reminder ended
        // the newsletter and every other marketing email instead.
        reminderToken: reminder.reminder_id,
        preferencesPath: "/my-events?tab=reminders",
      },
    });
    const sent = await sendEmail(
      {
        to: reminder.user_email,
        from: "Des Moines Insider <events@desmoinesinsider.com>",
        subject,
        html: rendered.html,
        text: rendered.text,
        category: "marketing",
        template: `event_reminder_${reminder.reminder_type}`,
        headers: listUnsubscribeHeaders(rendered),
        ref: { type: "event", id: String(reminder.event_id) },
      },
      { supabase },
    );
    if (!sent.ok) throw new Error(`Reminder not sent: ${sent.error}`);
    const emailResult = { id: sent.messageId ?? null };
    console.log(`✓ Sent ${reminder.reminder_type} reminder for event ${reminder.event_id} to ${reminder.user_email}`);

    // Mark reminder as sent
    await supabase.rpc("mark_reminder_sent", {
      p_reminder_id: reminder.reminder_id,
      p_status: "sent",
    });

    return { success: true, email_id: emailResult.id };
  } catch (error) {
    console.error(`✗ Failed to send reminder ${reminder.reminder_id}:`, error);

    // Mark reminder as failed
    await supabase.rpc("mark_reminder_sent", {
      p_reminder_id: reminder.reminder_id,
      p_status: "failed",
      p_error_message: error.message,
    });

    throw error;
  }
}
