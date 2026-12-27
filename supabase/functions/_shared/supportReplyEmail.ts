/**
 * Email a support reply to the person who asked.
 *
 * Replies were only ever rows in support_messages, and no client read them, so
 * nobody who asked for help was told there was an answer. Every writer of a
 * reply calls this after saving it.
 *
 * Never throws and never undoes the saved reply: the caller gets
 * { sent, reason } and decides who needs to know.
 */
import { renderEmail, SITE_URL } from "./emailLayout.ts";
import { sendEmail } from "./email.ts";
import { escapeHtml } from "./escapeHtml.ts";

// deno-lint-ignore no-explicit-any
type Client = any;

export interface SupportReplyEmailResult {
  sent: boolean;
  /** Why not, in words an admin can act on. Set whenever sent is false. */
  reason?: string;
}

export interface SupportReplyEmailDeps {
  send?: typeof sendEmail;
}

const paragraphs = (text: string): string =>
  text
    .split(/\n{2,}/)
    .map((p) => `<p>${escapeHtml(p).replace(/\n/g, "<br>")}</p>`)
    .join("");

export async function sendSupportReplyEmail(
  supabase: Client,
  ticketId: string,
  reply: string,
  deps: SupportReplyEmailDeps = {},
): Promise<SupportReplyEmailResult> {
  try {
    const { data: ticket, error } = await supabase
      .from("support_tickets")
      .select("user_id, contact_email")
      .eq("id", ticketId)
      .maybeSingle();
    if (error) return { sent: false, reason: `the ticket could not be read (${error.message})` };
    if (!ticket) return { sent: false, reason: "the ticket does not exist" };

    // An account's own address, not the one typed into a form: the form's is
    // unverified, and the reply may be about the account.
    let to: string | null = null;
    if (ticket.user_id) {
      const { data, error: userError } = await supabase.auth.admin.getUserById(ticket.user_id);
      if (userError) return { sent: false, reason: `the account could not be read (${userError.message})` };
      to = data?.user?.email ?? null;
    }
    to = to ?? ticket.contact_email ?? null;
    if (!to) return { sent: false, reason: "no email address on this ticket" };

    // Only someone who can sign in has a thread to open. Their question is not
    // quoted back: contact_email is whatever a stranger typed, and quoting would
    // let anyone send their own text to any address from our domain.
    const next = ticket.user_id
      ? { label: "Read the conversation and reply", url: `${SITE_URL}/support?ticket=${encodeURIComponent(ticketId)}` }
      : { label: "Need more help? Send us another message", url: `${SITE_URL}/contact` };

    const rendered = renderEmail({
      bodyHtml:
        `<h1 style="font-size:20px;">We answered your support request</h1>` +
        paragraphs(reply) +
        `<p><a href="${escapeHtml(next.url)}">${escapeHtml(next.label)}</a></p>`,
      bodyText: `We answered your support request\n\n${reply}\n\n${next.label}: ${next.url}`,
      category: "transactional",
      recipient: { email: to },
    });

    const result = await (deps.send ?? sendEmail)(
      {
        to,
        subject: "We answered your support request",
        html: rendered.html,
        text: rendered.text,
        category: "transactional",
        template: "support_reply",
        userId: ticket.user_id ?? null,
        ref: { type: "support_ticket", id: ticketId },
      },
      { supabase },
    );
    return result.ok ? { sent: true } : { sent: false, reason: result.error ?? "the mail provider refused it" };
  } catch (err) {
    return { sent: false, reason: err instanceof Error ? err.message : String(err) };
  }
}
