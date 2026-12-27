-- The person who opened a support ticket is about to read its thread (/support,
-- "Your requests"). Three things had to change first.
--
-- 1. support_messages_user_read (20260709000035) returned every row on the
--    ticket: admins' internal notes, the automated rating prompts, and reply
--    drafts the AI responder stored but never sent (metadata.draft).
-- 2. support_messages_user_insert checked who owns the ticket and nothing
--    else, so an owner could write a message as sender 'admin'.
-- 3. Nothing moved a ticket when its owner wrote back, so a reply to a
--    resolved ticket, or to a person, stayed out of the queue.
--
-- BACKWARD COMPATIBILITY: both policies are tighter. No web, iOS or Android
-- release reads or writes support_messages (checked 2026-12-27), and edge
-- functions use the service role, which skips RLS. Admin policies are separate
-- and unchanged. Safe to run again.

DROP POLICY IF EXISTS "support_messages_user_read" ON public.support_messages;
CREATE POLICY "support_messages_user_read" ON public.support_messages
  FOR SELECT TO authenticated USING (
    sender <> 'system'
    AND COALESCE(metadata ->> 'internal', '') <> 'true'
    AND COALESCE(metadata ->> 'draft', '') <> 'true'
    AND EXISTS (SELECT 1 FROM public.support_tickets t WHERE t.id = ticket_id AND t.user_id = auth.uid())
  );

DROP POLICY IF EXISTS "support_messages_user_insert" ON public.support_messages;
CREATE POLICY "support_messages_user_insert" ON public.support_messages
  FOR INSERT TO authenticated WITH CHECK (
    sender = 'user'
    AND metadata IS NULL
    AND char_length(btrim(body)) >= 1
    AND char_length(body) <= 4000
    AND EXISTS (SELECT 1 FROM public.support_tickets t WHERE t.id = ticket_id AND t.user_id = auth.uid())
  );

-- A message from the person who asked goes back to a human when the ticket was
-- finished, or when a human is who they are answering. Otherwise the status is
-- left alone, so the assistant answers its own thread on its next run.
-- SECURITY DEFINER because owners have no UPDATE on support_tickets.
CREATE OR REPLACE FUNCTION public.support_message_reopen_ticket()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_status public.support_ticket_status;
  v_last_reply public.support_sender;
BEGIN
  SELECT status INTO v_status FROM public.support_tickets WHERE id = NEW.ticket_id;

  -- The latest reply they can see. An unsent draft is not one.
  SELECT m.sender INTO v_last_reply
  FROM public.support_messages m
  WHERE m.ticket_id = NEW.ticket_id
    AND m.sender IN ('agent', 'admin')
    AND COALESCE(m.metadata ->> 'draft', '') <> 'true'
    AND COALESCE(m.metadata ->> 'internal', '') <> 'true'
  ORDER BY m.created_at DESC
  LIMIT 1;

  IF v_status IN ('resolved', 'closed') OR v_last_reply = 'admin' THEN
    UPDATE public.support_tickets
    SET status = 'escalated', resolved_at = NULL
    WHERE id = NEW.ticket_id;
  END IF;
  RETURN NULL;
END;
$$;

REVOKE ALL ON FUNCTION public.support_message_reopen_ticket() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_support_message_reopen_ticket ON public.support_messages;
CREATE TRIGGER trg_support_message_reopen_ticket
  AFTER INSERT ON public.support_messages
  FOR EACH ROW
  WHEN (NEW.sender = 'user')
  EXECUTE FUNCTION public.support_message_reopen_ticket();
