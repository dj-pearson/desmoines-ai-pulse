/**
 * What a person may see of their own support ticket, and how it is worded.
 * The database policy (support_messages_user_read) hides the same rows; this
 * repeats it because an admin's session reads every row through another policy.
 */

export interface SupportMessage {
  id: string;
  sender: "user" | "agent" | "admin" | "system";
  body: string;
  metadata: unknown;
  created_at: string;
}

export interface SupportRequest {
  id: string;
  subject: string | null;
  body: string;
  status: string;
  created_at: string;
  csat_score: number | null;
  /** Oldest first, already filtered to what the owner may see. */
  messages: SupportMessage[];
}

export const MAX_REPLY_LENGTH = 4000;

export function isVisibleToOwner(message: SupportMessage): boolean {
  if (message.sender === "system") return false;
  const meta = (message.metadata ?? {}) as { internal?: unknown; draft?: unknown };
  return meta.internal !== true && meta.draft !== true;
}

export function lastMessage(request: SupportRequest): SupportMessage | null {
  return request.messages[request.messages.length - 1] ?? null;
}

/** Time of the newest reply from our side, or null when nobody has answered. */
export function lastReplyAt(request: SupportRequest): string | null {
  return [...request.messages].reverse().find((m) => m.sender !== "user")?.created_at ?? null;
}

export function requestStatus(request: SupportRequest): string {
  if (request.status === "resolved") return "Resolved";
  if (request.status === "closed") return "Closed";
  const last = lastMessage(request);
  if (request.status === "awaiting_user" && last && last.sender !== "user") return "We replied";
  if (request.status === "escalated") return "With our team";
  return "We have it";
}

export function isFinished(request: SupportRequest): boolean {
  return request.status === "resolved" || request.status === "closed";
}

/** "In-app chat: How do I..." is our label, not something they wrote. */
export function requestTitle(request: SupportRequest): string {
  return (request.subject ?? "").replace(/^(In-app chat|Contact): /, "").trim() || "Support request";
}
