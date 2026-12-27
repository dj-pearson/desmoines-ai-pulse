import { useCallback, useState } from "react";
import { supabase } from "@/integrations/supabase/client";
import { handleError } from "@/lib/errorHandler";

export interface ChatMessage {
  role: "user" | "assistant";
  content: string;
  sources?: string[];
  escalated?: boolean;
  /** The request failed; the UI offers the contact form in its place. */
  failed?: boolean;
}

interface ChatResponse {
  reply?: string;
  sources?: string[];
  escalated?: boolean;
  /** No ticket yet: a signed-out person has to leave an address first. */
  needsEmail?: boolean;
  ticketId?: string | null;
  error?: string;
}

/**
 * In-app support chat wired to the CS first-responder (AOS-CS-006). Grounded KB
 * answers; unresolved chats or a human request escalate to a ticket.
 */
export function useSupportChat(onTicketOpened?: () => void) {
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [loading, setLoading] = useState(false);
  const [ticketId, setTicketId] = useState<string | null>(null);
  const [needsEmail, setNeedsEmail] = useState(false);
  // Kept for the rest of the conversation, so nobody is asked twice.
  const [contactEmail, setContactEmail] = useState<string | undefined>();

  const call = useCallback(async (history: ChatMessage[], talkToHuman = false, email?: string) => {
    setLoading(true);
    try {
      const { data, error } = await supabase.functions.invoke("support-chat", {
        body: {
          messages: history.map((m) => ({ role: m.role, content: m.content })),
          talkToHuman,
          ...(email ? { contactEmail: email } : {}),
        },
      });
      if (error) throw error;
      const res = data as ChatResponse;
      if (res.error) throw new Error(res.error);
      setNeedsEmail(res.needsEmail === true);
      if (res.ticketId) {
        setTicketId(res.ticketId);
        onTicketOpened?.();
      }
      const assistant: ChatMessage = {
        role: "assistant",
        content: res.reply ?? "Sorry, I couldn't respond just now.",
        sources: res.sources,
        escalated: res.escalated,
      };
      setMessages((prev) => [...prev, assistant]);
    } catch (e) {
      handleError(e, { component: "useSupportChat", action: "call" });
      // Flagged so the chat can render a real link to /contact. The text alone
      // named a form it gave no way to reach, and "Talk to a human" goes
      // through this same function, so it failed the same way.
      setMessages((prev) => [
        ...prev,
        { role: "assistant", content: "Something went wrong. Please try again, or send us a message instead.", failed: true },
      ]);
    } finally {
      setLoading(false);
    }
  }, [onTicketOpened]);

  const send = useCallback(
    async (text: string) => {
      const trimmed = text.trim();
      if (!trimmed || loading) return;
      const userMsg: ChatMessage = { role: "user", content: trimmed };
      const next = [...messages, userMsg];
      setMessages(next);
      await call(next, false, contactEmail);
    },
    [messages, loading, call, contactEmail],
  );

  const talkToHuman = useCallback(async () => {
    if (loading) return;
    await call(messages, true, contactEmail);
  }, [messages, loading, call, contactEmail]);

  /**
   * Resend with the address. As "talk to a human", because by now either they
   * asked for one or the assistant could not answer; asking it again would
   * cost another model call to reach the same place.
   */
  const leaveEmail = useCallback(
    async (email: string) => {
      if (loading) return;
      setContactEmail(email);
      await call(messages, true, email);
    },
    [messages, loading, call],
  );

  return { messages, loading, ticketId, needsEmail, send, talkToHuman, leaveEmail };
}
