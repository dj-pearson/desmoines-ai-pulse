/**
 * How a signed-out person can be answered.
 *
 * A ticket with neither an account nor an address promised a follow-up that had
 * nowhere to go. Such a chat now opens no ticket and asks for an address.
 */

export const NEEDS_EMAIL_REPLY = "Leave your email and a person will answer.";

const EMAIL_RE = /^[^\s@<>"',;]+@[^\s@<>"',;]+\.[^\s@<>"',;.]{2,}$/;

/** The address, trimmed, or null when it is missing or not one. */
export function parseContactEmail(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const email = raw.trim();
  return email.length <= 254 && EMAIL_RE.test(email) ? email : null;
}

export interface Reachable {
  /** For support_tickets.contact_email; null for an account, whose own address is used. */
  contactEmail: string | null;
  /** True = open no ticket, ask for the address first. */
  needsEmail: boolean;
  /** The last message was an address and nothing else: they are answering us. */
  emailOnlyMessage: boolean;
}

/**
 * @param field body.contactEmail, from a client with the email field.
 * @param lastUser the newest message. A client without the field shows the
 *   request as plain text, so people type the address into the chat.
 */
export function resolveContact(userId: string | null, field: unknown, lastUser: string): Reachable {
  if (userId) return { contactEmail: null, needsEmail: false, emailOnlyMessage: false };
  const fromField = parseContactEmail(field);
  const fromMessage = fromField ? null : parseContactEmail(lastUser);
  const contactEmail = fromField ?? fromMessage;
  return { contactEmail, needsEmail: contactEmail === null, emailOnlyMessage: fromMessage !== null };
}
