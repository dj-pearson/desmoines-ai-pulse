/**
 * One run: read recent changes, work out who should hear about them, claim a
 * notice for each and send one email per person. The database and the mailer
 * are passed in, so notify.test.ts runs it whole.
 */
import {
  buildChangeEmail,
  changeKey,
  changesByEvent,
  type CurrentEvent,
  currentStanding,
  describeChange,
  type EventChange,
  isMailable,
  isSettled,
  lastKnown,
  type MailItem,
  MAX_CHANGED_EVENTS,
  netChange,
  subjectFor,
  WINDOW_MS,
} from "./logic.ts";

export type SendOutcome = "sent" | "suppressed" | "failed";

export interface OutgoingMail {
  userId: string;
  email: string;
  subject: string;
  html: string;
  text: string;
  /** An event_change_notices.id of this person's, for the one-click opt-out. */
  alertsToken: string;
}

export interface NotifyDeps {
  // deno-lint-ignore no-explicit-any
  supabase: any;
  /** False when no provider is configured; claiming then would lose the mail. */
  canSend: boolean;
  send: (mail: OutgoingMail) => Promise<SendOutcome>;
  siteUrl: string;
  now: Date;
}

export interface NotifyResult {
  /** Set when the run stopped early, saying why. */
  skipped?: string;
  changedEvents: number;
  emailsSent: number;
  suppressed: number;
  sendFailures: number;
}

const NOTHING = { changedEvents: 0, emailsSent: 0, suppressed: 0, sendFailures: 0 };
const PAGE = 1000;
const IDS_PER_REQUEST = 100;

type DbError = { code?: string; message?: string } | null;

/** The migration has not been applied: Postgres says 42P01, PostgREST PGRST205. */
class MissingTable extends Error {}

function check(table: string, error: DbError): void {
  if (!error) return;
  if (error.code === "42P01" || error.code === "PGRST205") throw new MissingTable(`${table} does not exist yet`);
  throw new Error(`${table} read failed: ${error.message}`);
}

/** Every row of a read. PostgREST stops at 1000 without saying so. */
async function readAll<T>(
  table: string,
  // deno-lint-ignore no-explicit-any
  query: () => any,
): Promise<T[]> {
  const rows: T[] = [];
  for (let from = 0;; from += PAGE) {
    const { data, error } = await query().range(from, from + PAGE - 1);
    check(table, error);
    rows.push(...(data ?? []));
    if ((data ?? []).length < PAGE) return rows;
  }
}

/** readAll over a long id list, a slice at a time to keep the URL short. */
async function readByIds<T>(
  table: string,
  ids: readonly string[],
  // deno-lint-ignore no-explicit-any
  query: (slice: string[]) => any,
): Promise<T[]> {
  const rows: T[] = [];
  for (let i = 0; i < ids.length; i += IDS_PER_REQUEST) {
    rows.push(...await readAll<T>(table, () => query(ids.slice(i, i + IDS_PER_REQUEST))));
  }
  return rows;
}

export async function notifyEventChanges(deps: NotifyDeps): Promise<NotifyResult> {
  try {
    return await run(deps);
  } catch (err) {
    if (err instanceof MissingTable) return { ...NOTHING, skipped: err.message };
    throw err;
  }
}

/** A show put back on, or moved back, waits this long before the same mail goes out again. */
const REPEAT_AFTER_MS = 12 * 60 * 60 * 1000;

/**
 * Takes over a notice that was already sent, for news that is true again: told
 * cancelled, told back on, now cancelled once more. Without it the last mail
 * says the show is on. The caller only gets here when our latest mail said
 * something else, so a standing nobody has heard differently about never
 * repeats. Being called off is repeated at once; the rest waits, so a listing
 * that flips back and forth can't mail every hour.
 *
 * Matching on the old sent_at lets one of two overlapping runs have it.
 */
async function reclaim(
  // deno-lint-ignore no-explicit-any
  supabase: any,
  userId: string,
  event: CurrentEvent,
  sentAt: ReadonlyMap<string, string>,
  now: Date,
): Promise<string | null> {
  const standing = currentStanding(event);
  const key = changeKey(standing);
  const sent = sentAt.get(`${userId}|${event.id}|${key}`);
  if (!sent) return null;
  if (standing.status === "scheduled" && now.getTime() - Date.parse(sent) < REPEAT_AFTER_MS) return null;
  const { data, error } = await supabase
    .from("event_change_notices")
    .update({ claimed_at: now.toISOString(), sent_at: null })
    .eq("user_id", userId)
    .eq("event_id", event.id)
    .eq("change_key", key)
    .eq("sent_at", sent)
    .select("id");
  if (error) console.error(`[notify-event-changes] reclaim failed for ${userId}: ${error.message}`);
  return data?.[0]?.id ?? null;
}

interface Saved {
  user_id: string;
  event_id: string;
  created_at: string | null;
}

async function run({ supabase, canSend, send, siteUrl, now }: NotifyDeps): Promise<NotifyResult> {
  const since = new Date(now.getTime() - WINDOW_MS).toISOString();
  const byEvent = changesByEvent(
    await readAll<EventChange>("event_changes", () =>
      supabase
        .from("event_changes")
        .select("event_id, old_start, new_start, old_status, new_status, changed_at")
        .gte("changed_at", since)
        .order("changed_at", { ascending: true })
        .order("id", { ascending: true })),
  );

  // Counted before anything is filtered: a bulk time correction must stop the
  // whole run, including the part of it that has already settled.
  const worthTelling = [...byEvent.values()].filter((changes) => {
    const { before, after } = netChange(changes);
    return describeChange(before, after) !== null;
  }).length;
  if (worthTelling > MAX_CHANGED_EVENTS) {
    throw new Error(
      `${worthTelling} events changed in the last 48 hours, more than ${MAX_CHANGED_EVENTS}. ` +
        `That looks like a data correction, so nobody was emailed.`,
    );
  }

  const settled = [...byEvent.entries()].filter(([, changes]) => isSettled(changes, now)).map(([id]) => id);
  if (settled.length === 0) return { ...NOTHING, changedEvents: worthTelling };

  const events = new Map<string, CurrentEvent>();
  for (
    const event of await readByIds<CurrentEvent>("events", settled, (ids) =>
      supabase
        .from("events")
        .select(
          "id, title, date, end_date, event_start_utc, event_status, time_tbd, is_hidden, is_merged, archived_at",
        )
        .in("id", ids)
        .order("id", { ascending: true }))
  ) {
    if (isMailable(event, now)) events.set(event.id, event);
  }
  const eventIds = [...events.keys()];
  if (eventIds.length === 0) return { ...NOTHING, changedEvents: worthTelling };

  const saves = [
    ...await readByIds<Saved>("user_event_interactions", eventIds, (ids) =>
      supabase
        .from("user_event_interactions")
        .select("user_id, event_id, created_at")
        .eq("interaction_type", "favorite")
        .in("event_id", ids)
        .order("id", { ascending: true })),
    ...await readByIds<Saved>("user_event_reminders", eventIds, (ids) =>
      supabase
        .from("user_event_reminders")
        .select("user_id, event_id, created_at")
        .in("event_id", ids)
        .order("id", { ascending: true })),
  ];
  // The earliest save or reminder decides what someone knew.
  const savedAt = new Map<string, string>();
  for (const save of saves) {
    if (!save.created_at) continue;
    const key = `${save.user_id}|${save.event_id}`;
    const known = savedAt.get(key);
    if (!known || Date.parse(save.created_at) < Date.parse(known)) savedAt.set(key, save.created_at);
  }

  const told = new Map<string, { change_key: string; sent_at: string }>();
  const sentAt = new Map<string, string>();
  for (
    const notice of await readByIds<{ user_id: string; event_id: string; change_key: string; sent_at: string | null }>(
      "event_change_notices",
      eventIds,
      (ids) =>
        supabase
          .from("event_change_notices")
          .select("user_id, event_id, change_key, sent_at")
          .in("event_id", ids)
          .order("id", { ascending: true }),
    )
  ) {
    if (!notice.sent_at) continue;
    const key = `${notice.user_id}|${notice.event_id}`;
    sentAt.set(`${key}|${notice.change_key}`, notice.sent_at);
    const latest = told.get(key);
    if (!latest || Date.parse(notice.sent_at) > Date.parse(latest.sent_at)) {
      told.set(key, { change_key: notice.change_key, sent_at: notice.sent_at });
    }
  }

  const perUser = new Map<string, MailItem[]>();
  for (const [key, at] of savedAt) {
    const [userId, eventId] = key.split("|");
    const event = events.get(eventId)!;
    const before = lastKnown(byEvent.get(eventId)!, at, told.get(key) ?? null);
    const text = before && describeChange(before, currentStanding(event));
    if (!text) continue;
    perUser.set(userId, [...(perUser.get(userId) ?? []), { event, text }]);
  }
  const userIds = [...perUser.keys()];
  if (userIds.length === 0) return { ...NOTHING, changedEvents: worthTelling };
  if (!canSend) throw new Error(`no email provider configured; ${userIds.length} person(s) have changes pending`);

  // profiles is keyed on user_id here; its own id is a different value.
  const emails = new Map<string, string>();
  for (
    const p of await readByIds<{ user_id: string; email: string | null }>("profiles", userIds, (ids) =>
      supabase.from("profiles").select("user_id, email").in("user_id", ids).order("user_id", { ascending: true }))
  ) {
    if (p.email) emails.set(p.user_id, p.email);
  }
  const optedOut = new Set(
    (await readByIds<{ user_id: string; event_alerts_enabled: boolean | null }>(
      "user_email_preferences",
      userIds,
      (ids) =>
        supabase
          .from("user_email_preferences")
          .select("user_id, event_alerts_enabled")
          .in("user_id", ids)
          .order("user_id", { ascending: true }),
    )).filter((p) => p.event_alerts_enabled === false).map((p) => p.user_id),
  );

  const result: NotifyResult = { ...NOTHING, changedEvents: worthTelling };
  for (const userId of userIds) {
    const email = emails.get(userId);
    if (!email || optedOut.has(userId)) continue;

    // Claimed before sending, so an overlapping run can't tell someone twice.
    const claimed: { id: string; item: MailItem }[] = [];
    for (const item of perUser.get(userId)!) {
      const { data, error } = await supabase
        .from("event_change_notices")
        .insert({ user_id: userId, event_id: item.event.id, change_key: changeKey(currentStanding(item.event)) })
        .select("id")
        .single();
      if (error?.code === "23505") {
        const again = await reclaim(supabase, userId, item.event, sentAt, now);
        if (again) claimed.push({ id: again, item });
        continue;
      }
      if (error) {
        console.error(`[notify-event-changes] claim failed for ${userId}: ${error.message}`);
        result.sendFailures++;
        continue;
      }
      claimed.push({ id: data.id, item });
    }
    if (claimed.length === 0) continue;

    const items = claimed.map((c) => c.item);
    const ids = claimed.map((c) => c.id);
    let outcome: SendOutcome;
    try {
      outcome = await send({
        userId,
        email,
        subject: subjectFor(items),
        ...buildChangeEmail(items, siteUrl),
        alertsToken: ids[0],
      });
    } catch (err) {
      console.error(`[notify-event-changes] send threw for ${userId}:`, err);
      outcome = "failed";
    }

    if (outcome === "sent") {
      result.emailsSent++;
      const { error } = await supabase
        .from("event_change_notices")
        .update({ sent_at: now.toISOString() })
        .in("id", ids);
      // The claim still stands, so this can't cause a second mail.
      if (error) console.error(`[notify-event-changes] sent_at not written for ${userId}: ${error.message}`);
    } else if (outcome === "suppressed") {
      // Bounced, complained or unsubscribed. The claim stays: nothing to retry.
      result.suppressed++;
    } else {
      result.sendFailures++;
      const { error } = await supabase.from("event_change_notices").delete().in("id", ids);
      if (error) console.error(`[notify-event-changes] claim not released for ${userId}: ${error.message}`);
    }
  }
  return result;
}
