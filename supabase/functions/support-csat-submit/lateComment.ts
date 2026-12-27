// deno-lint-ignore no-explicit-any
type Client = any;

export type LateComment = "saved" | "already_commented" | "failed";

/**
 * Add a comment to a rating that was given without one.
 *
 * A one-tap link records the score at once, and the comment typed afterwards
 * was answered with alreadyRated and dropped. Only an empty comment is filled:
 * the condition is in the UPDATE, so two submissions cannot overwrite each
 * other. The caller has already checked that this is the ticket's owner.
 */
export async function addLateComment(supabase: Client, ticketId: string, comment: string): Promise<LateComment> {
  const { data, error } = await supabase
    .from("support_csat")
    .update({ comment })
    .eq("ticket_id", ticketId)
    .is("comment", null)
    .select("id");
  if (error) {
    console.error(`[support-csat-submit] late comment failed: ${error.message}`);
    return "failed";
  }
  return (data ?? []).length > 0 ? "saved" : "already_commented";
}
