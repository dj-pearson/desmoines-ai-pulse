/**
 * The console's send_reply, apart from the HTTP around it so it can be tested.
 *
 * It used to ignore both database errors, send nothing to the person, and
 * answer { ok: true }, so an admin read "Reply sent." over a reply nobody got.
 */
import { sendSupportReplyEmail, type SupportReplyEmailResult } from "../_shared/supportReplyEmail.ts";

// deno-lint-ignore no-explicit-any
type Client = any;

/** support_ticket_status in the database. Anything else fails the update. */
export const TICKET_STATUSES = ["new", "ai_handling", "awaiting_user", "escalated", "resolved", "closed"];

export interface SendReplyResult {
  status: number;
  body:
    | { error: string }
    | {
      ok: true;
      /** False means the reply is saved and the person was not told. */
      emailed: boolean;
      emailError: string | null;
      /** Set when the reply saved but the ticket kept its old status. */
      statusError: string | null;
    };
}

export async function sendReply(
  supabase: Client,
  input: { id: string; text: string; status: string },
  email: (supabase: Client, id: string, text: string) => Promise<SupportReplyEmailResult> = sendSupportReplyEmail,
): Promise<SendReplyResult> {
  if (!input.id) return { status: 400, body: { error: "id required" } };
  if (!TICKET_STATUSES.includes(input.status)) {
    return { status: 400, body: { error: `unknown status: ${input.status}` } };
  }

  const { error: insertError } = await supabase
    .from("support_messages")
    .insert({ ticket_id: input.id, sender: "admin", body: input.text, metadata: { via: "console" } });
  if (insertError) return { status: 500, body: { error: `The reply was not saved: ${insertError.message}` } };

  const { error: updateError } = await supabase
    .from("support_tickets")
    .update({ status: input.status, updated_at: new Date().toISOString() })
    .eq("id", input.id);

  const mail = await email(supabase, input.id, input.text);
  return {
    status: 200,
    body: {
      ok: true,
      emailed: mail.sent,
      emailError: mail.sent ? null : mail.reason ?? "unknown reason",
      statusError: updateError ? updateError.message : null,
    },
  };
}
