/**
 * One run: read recent changes, work out who should hear about them, claim a
 * notice for each and send one email per person, then one push to each of their
 * devices. The database and both senders are passed in, so notify.test.ts runs
 * it whole.
 */
import type { PushDevice, PushSender } from "../_shared/push.ts";
import {
  type Burst,
  BURST_MS,
  buildChangeEmail,
  buildChangePush,
  changeKey,
  changesByEvent,
  type CurrentEvent,
  currentStanding,
  describeChange,
  type EventChange,
  findBursts,
  isMailable,
  isSettled,
  lastKnown,
  type MailItem,
  netChange,
  SETTLE_MS,
  subjectFor,
  WINDOW_MS,
  withoutBursts,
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
  /** Null when no push service is configured. */
  push: PushSender | null;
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
  /** Devices reached, and devices that should have been and were not. */
  pushesSent: number;
  pushFailures: number;
  /** Bulk corrections nobody was told about, not reported by an earlier run. */
  newBursts: Burst[];
}

const NOTHING = {
  changedEvents: 0,
  emailsSent: 0,
  suppressed: 0,
  sendFailures: 0,
  pushesSent: 0,
  pushFailures: 0,
  newBursts: [] as Burst[],
};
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

/**
 * The bursts to report now: settled, so the number is final, and not reported
 * before. Matched by overlap, because the start of an old burst moves as its
 * first changes leave the window. When the record can't be read or written the
 * burst is reported anyway; twice is better than never.
 */
// deno-lint-ignore no-explicit-any
async function claimBursts(supabase: any, bursts: readonly Burst[], now: Date): Promise<Burst[]> {
  const fresh: Burst[] = [];
  for (const burst of bursts) {
    if (now.getTime() - Date.parse(burst.end) < SETTLE_MS) continue;
    const { data, error } = await supabase
      .from("event_change_bursts")
      .select("id")
      .gte("last_change_at", burst.start)
      .lte("first_change_at", burst.end)
      .limit(1);
    if (!error && (data ?? []).length > 0) continue;
    fresh.push(burst);
    const { error: writeError } = await supabase
      .from("event_change_bursts")
      .insert({ first_change_at: burst.start, last_change_at: burst.end, event_count: burst.events });
    const failed = error ?? writeError;
    if (failed) console.error(`[notify-event-changes] burst not recorded: ${failed.message}`);
  }
  return fresh;
}

/**
 * Each person's devices we can send to. A failed read costs the pushes and not
 * the emails.
 */
async function readDevices(
  // deno-lint-ignore no-explicit-any
  supabase: any,
  push: PushSender | null,
  userIds: readonly string[],
): Promise<{ devices: Map<string, PushDevice[]>; failed: boolean }> {
  const devices = new Map<string, PushDevice[]>();
  if (!push) return { devices, failed: false };
  try {
    for (
      const row of await readByIds<PushDevice & { user_id: string }>("device_tokens", userIds, (ids) =>
        supabase
          .from("device_tokens")
          .select("user_id, device_token, platform")
          .in("user_id", ids)
          .order("id", { ascending: true }))
    ) {
      if (push.canReach(row.platform)) devices.set(row.user_id, [...(devices.get(row.user_id) ?? []), row]);
    }
    return { devices, failed: false };
  } catch (err) {
    console.error(`[notify-event-changes] ${err instanceof Error ? err.message : String(err)}; emailing only`);
    return { devices: new Map(), failed: true };
  }
}

interface Saved {
  user_id: string;
  event_id: string;
  created_at: string | null;
}

async function run(deps: NotifyDeps): Promise<NotifyResult> {
  const { supabase, now } = deps;
  const windowStart = now.getTime() - WINDOW_MS;
  // An hour more than is told about, so a burst half out of the window is still
  // seen whole. Otherwise its last 50 events would be mailed two days late.
  const since = new Date(windowStart - BURST_MS).toISOString();
  const changes = await readAll<EventChange>("event_changes", () =>
      supabase
        .from("event_changes")
        .select("event_id, old_start, new_start, old_status, new_status, changed_at")
        .gte("changed_at", since)
        .order("changed_at", { ascending: true })
        .order("id", { ascending: true }));
  const bursts = findBursts(changes);
  const recent = changes.filter((c) => Date.parse(c.changed_at) >= windowStart);
  const result = await tell(deps, withoutBursts(changesByEvent(recent), bursts));
  // Last, so a run that fails above leaves the burst for the next one to report.
  return { ...result, newBursts: await claimBursts(supabase, bursts, now) };
}

async function tell(
  { supabase, canSend, send, push, siteUrl, now }: NotifyDeps,
  byEvent: ReadonlyMap<string, EventChange[]>,
): Promise<NotifyResult> {
  const worthTelling = [...byEvent.values()].filter((changes) => {
    const { before, after } = netChange(changes);
    return describeChange(before, after) !== null;
  }).length;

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

  const { devices: devicesOf, failed: devicesUnread } = await readDevices(supabase, push, userIds);

  const result: NotifyResult = { ...NOTHING, changedEvents: worthTelling, pushFailures: devicesUnread ? 1 : 0 };
  for (const userId of userIds) {
    const email = emails.get(userId);
    const devices = devicesOf.get(userId) ?? [];
    if (optedOut.has(userId) || (!email && devices.length === 0)) continue;

    // Claimed before sending, so an overlapping run can't tell someone twice.
    // The email and the push go out on the same claim.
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
    const markTold = async () => {
      const { error } = await supabase
        .from("event_change_notices")
        .update({ sent_at: now.toISOString() })
        .in("id", ids);
      // The claim still stands, so this can't cause a second mail.
      if (error) console.error(`[notify-event-changes] sent_at not written for ${userId}: ${error.message}`);
    };
    const release = async () => {
      const { error } = await supabase.from("event_change_notices").delete().in("id", ids);
      if (error) console.error(`[notify-event-changes] claim not released for ${userId}: ${error.message}`);
    };

    let outcome: SendOutcome | "no address" = "no address";
    if (email) {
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
    }
    if (outcome === "failed") {
      // The next run tries both. Pushing now would either push again then, or
      // give up on the email for a notification the phone may never show.
      result.sendFailures++;
      await release();
      continue;
    }
    if (outcome === "sent") {
      result.emailsSent++;
      await markTold();
    } else if (outcome === "suppressed") {
      // Bounced, complained or unsubscribed: no email will ever go.
      result.suppressed++;
    }

    if (!push || devices.length === 0) continue;
    const message = buildChangePush(items);
    const pushed = await Promise.all(devices.map((device) => push.send(device, message)));
    const sent = pushed.filter((o) => o === "sent").length;
    const failed = pushed.filter((o) => o === "failed").length;
    result.pushesSent += sent;
    result.pushFailures += failed;
    for (const { device_token } of devices.filter((_, i) => pushed[i] === "gone")) {
      const { error } = await supabase.from("device_tokens").delete().eq("device_token", device_token);
      if (error) console.error(`[notify-event-changes] dead device token not removed: ${error.message}`);
    }
    // A failed push never undoes an email that went. Only someone the email
    // could not reach gets another try, and only if no device had it either.
    if (outcome === "sent") continue;
    if (sent > 0) await markTold();
    else if (failed > 0) await release();
  }
  return result;
}
