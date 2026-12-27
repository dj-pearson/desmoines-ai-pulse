/**
 * notify-event-changes end to end over an in-memory database: who is mailed,
 * what it says, and who is not. Offline: neither file it runs imports anything
 * remote.
 */
import { strict as assert } from "node:assert";
import { notifyEventChanges, type OutgoingMail, type SendOutcome } from "./notify.ts";
import { burstMessage, describeChange, type EventChange } from "./logic.ts";
import type { PushMessage, PushOutcome } from "../_shared/push.ts";

type Row = Record<string, unknown>;

/** The few PostgREST calls notify.ts makes, over arrays. */
class FakeDb {
  seq = 0;
  constructor(public tables: Record<string, Row[]>, public missing: string[] = []) {}

  from(table: string) {
    const { tables, missing } = this;
    const nextSeq = () => ++this.seq;
    const filters: ((r: Row) => boolean)[] = [];
    let action: "select" | "insert" | "update" | "delete" = "select";
    let payload: Row = {};
    let range: [number, number] | null = null;
    let single = false;
    const run = () => {
      if (missing.includes(table)) {
        return { data: null, error: { code: "PGRST205", message: `Could not find the table 'public.${table}'` } };
      }
      const rows = (tables[table] ??= []);
      if (action === "insert") {
        const key = ["user_id", "event_id", "change_key"];
        if (table === "event_change_notices" && rows.some((r) => key.every((k) => r[k] === payload[k]))) {
          return { data: null, error: { code: "23505", message: "duplicate key" } };
        }
        const row = { id: `n${nextSeq()}`, sent_at: null, ...payload };
        rows.push(row);
        return { data: single ? row : [row], error: null };
      }
      const hit = rows.filter((r) => filters.every((f) => f(r)));
      if (action === "update") hit.forEach((r) => Object.assign(r, payload));
      if (action === "delete") tables[table] = rows.filter((r) => !hit.includes(r));
      return { data: range ? hit.slice(range[0], range[1] + 1) : hit, error: null };
    };
    const q = {
      select: () => q,
      insert: (row: Row) => (action = "insert", payload = row, q),
      update: (row: Row) => (action = "update", payload = row, q),
      delete: () => (action = "delete", q),
      eq: (c: string, v: unknown) => (filters.push((r) => r[c] === v), q),
      gte: (c: string, v: string) => (filters.push((r) => String(r[c]) >= v), q),
      lte: (c: string, v: string) => (filters.push((r) => String(r[c]) <= v), q),
      limit: () => q,
      in: (c: string, v: unknown[]) => (filters.push((r) => v.includes(r[c])), q),
      order: () => q,
      range: (a: number, b: number) => (range = [a, b], q),
      single: () => (single = true, q),
      then: (ok: (v: unknown) => unknown, bad: (e: unknown) => unknown) =>
        Promise.resolve().then(run).then(ok, bad),
    };
    return q;
  }
}

const NOW = new Date("2026-01-05T18:23:00.000Z");
const hoursAgo = (h: number, from = NOW) => new Date(from.getTime() - h * 3_600_000).toISOString();

const FRI_7PM = "2026-01-10T01:00:00.000Z"; // Fri Jan 9, 7 PM CST
const SAT_5PM = "2026-01-10T23:00:00.000Z"; // Sat Jan 10, 5 PM CST

const event = (over: Row = {}): Row => ({
  id: "e1",
  title: "Jazz Night",
  date: SAT_5PM,
  event_start_utc: SAT_5PM,
  end_date: null,
  event_status: null,
  time_tbd: false,
  is_hidden: false,
  is_merged: false,
  archived_at: null,
  ...over,
});

const change = (over: Partial<EventChange> = {}): Row => ({
  event_id: "e1",
  old_start: FRI_7PM,
  new_start: SAT_5PM,
  old_status: "scheduled",
  new_status: "scheduled",
  changed_at: hoursAgo(1),
  ...over,
});

const save = (user_id: string, created_at = hoursAgo(100), event_id = "e1"): Row => ({
  user_id,
  event_id,
  interaction_type: "favorite",
  created_at,
});

function world(over: Record<string, Row[]> = {}, missing: string[] = []) {
  const db = new FakeDb({
    events: [event()],
    event_changes: [change()],
    event_change_notices: [],
    user_event_interactions: [save("ann")],
    user_event_reminders: [],
    user_email_preferences: [],
    profiles: ["ann", "bob"].map((u) => ({ id: `p-${u}`, user_id: u, email: `${u}@example.com` })),
    ...over,
  }, missing);
  const mail: OutgoingMail[] = [];
  const pushes: { token: string; message: PushMessage }[] = [];
  let outcome: SendOutcome | "throw" = "sent";
  let pushOutcome: PushOutcome = "sent";
  return {
    db,
    mail,
    pushes,
    pushWith: (o: PushOutcome) => (pushOutcome = o),
    failWith: (o: typeof outcome) => (outcome = o),
    run: (now = NOW, canSend = true) =>
      notifyEventChanges({
        supabase: db,
        canSend,
        siteUrl: "https://site.test",
        now,
        push: {
          canReach: (platform) => platform !== "web",
          send: (device, message) => {
            if (pushOutcome === "sent") pushes.push({ token: device.device_token, message });
            return Promise.resolve(pushOutcome);
          },
        },
        send: (m) => {
          if (outcome === "throw") return Promise.reject(new Error("socket closed"));
          if (outcome === "sent") mail.push(m);
          return Promise.resolve(outcome);
        },
      }),
  };
}

const cancelled = { event_status: "cancelled", date: FRI_7PM, event_start_utc: FRI_7PM };
const cancel = (at: number) => change({ new_start: FRI_7PM, new_status: "cancelled", changed_at: hoursAgo(at) });

Deno.test("one change mails its saver once; the next run mails nobody", async () => {
  const w = world();
  const first = await w.run();
  assert.equal(first.emailsSent, 1);
  assert.equal(w.mail[0].email, "ann@example.com");
  assert.equal(w.mail[0].subject, "Change to an event you saved: Jazz Night");
  assert.match(w.mail[0].text, /Moved from Fri, Jan 9 at 7:00 PM to Sat, Jan 10 at 5:00 PM\./);
  assert.match(w.mail[0].text, /https:\/\/site\.test\/events\/jazz-night-2026-01-10\?utm_source=event-change/);
  assert.equal(w.mail[0].alertsToken, w.db.tables.event_change_notices[0].id);

  assert.equal((await w.run()).emailsSent, 0);
  assert.equal((await w.run(new Date(NOW.getTime() + 3_600_000))).emailsSent, 0);
  assert.equal(w.mail.length, 1);
});

Deno.test("two savers get one each, and a reminder counts as a save", async () => {
  const w = world({ user_event_reminders: [save("bob"), save("ann")] });
  assert.equal((await w.run()).emailsSent, 2);
  assert.deepEqual(w.mail.map((m) => m.email).sort(), ["ann@example.com", "bob@example.com"]);
});

Deno.test("two changed events are one email", async () => {
  const w = world({
    events: [event(), event({ id: "e2", title: "Opera", ...cancelled })],
    event_changes: [change(), { ...cancel(2), event_id: "e2" }],
    user_event_interactions: [save("ann"), save("ann", hoursAgo(90), "e2")],
  });
  await w.run();
  assert.equal(w.mail.length, 1);
  assert.equal(w.mail[0].subject, "Changes to 2 events you saved");
  assert.match(w.mail[0].text, /Cancelled, according to its listing\. It was planned for Fri, Jan 9 at 7:00 PM\./);
});

Deno.test("saved after the change, opted out, or no address: nothing", async () => {
  const late = world({ user_event_interactions: [save("ann", hoursAgo(0.5))] });
  assert.equal((await late.run()).emailsSent, 0);

  const out = world({ user_email_preferences: [{ user_id: "ann", event_alerts_enabled: false }] });
  assert.equal((await out.run()).emailsSent, 0);
  assert.equal(out.db.tables.event_change_notices.length, 0, "and nothing is claimed for them");

  const nobody = world({ profiles: [{ user_id: "ann", email: null }] });
  assert.equal((await nobody.run()).emailsSent, 0);

  // Only a favorite is a save.
  const viewer = world({ user_event_interactions: [{ ...save("ann"), interaction_type: "view" }] });
  assert.equal((await viewer.run()).emailsSent, 0);
});

Deno.test("changed and changed back sends nothing", async () => {
  const w = world({
    events: [event({ date: FRI_7PM, event_start_utc: FRI_7PM })],
    event_changes: [
      change({ changed_at: hoursAgo(5) }),
      change({ old_start: SAT_5PM, new_start: FRI_7PM, changed_at: hoursAgo(2) }),
    ],
  });
  assert.equal((await w.run()).emailsSent, 0);
});

Deno.test("told it was cancelled, then told it is back on", async () => {
  const w = world({ events: [event(cancelled)], event_changes: [cancel(1)] });
  await w.run();
  assert.match(w.mail[0].text, /Cancelled/);

  // Put back inside the window: the net change is nothing, but Ann was told otherwise.
  const later = new Date(NOW.getTime() + 10 * 3_600_000);
  Object.assign(w.db.tables.events[0], { event_status: "scheduled" });
  w.db.tables.event_changes.push(
    change({ old_start: FRI_7PM, new_start: FRI_7PM, old_status: "cancelled", changed_at: hoursAgo(2, later) }),
  );
  assert.equal((await w.run(later)).emailsSent, 1);
  assert.match(w.mail[1].text, /Back on, according to its listing\. It is set for Fri, Jan 9 at 7:00 PM\./);
  assert.equal((await w.run(later)).emailsSent, 0);
});

Deno.test("cancelled, back on, cancelled again: the last word is mailed, once", async () => {
  const w = world({ events: [event(cancelled)], event_changes: [cancel(1)] });
  await w.run();
  const flip = async (event_status: string, hours: number) => {
    const at = new Date(NOW.getTime() + hours * 3_600_000);
    const old_status = w.db.tables.events[0].event_status as "cancelled" | "scheduled";
    Object.assign(w.db.tables.events[0], { event_status });
    w.db.tables.event_changes.push(
      change({ old_start: FRI_7PM, old_status, new_start: FRI_7PM, new_status: event_status as "cancelled", changed_at: hoursAgo(1, at) }),
    );
    return (await w.run(at)).emailsSent;
  };
  assert.equal(await flip("scheduled", 3), 1);
  assert.equal(await flip("cancelled", 5), 1);
  assert.match(w.mail[2].text, /Cancelled/);
  assert.equal((await w.run(new Date(NOW.getTime() + 6 * 3_600_000))).emailsSent, 0);
  assert.equal(w.db.tables.event_change_notices.length, 2);

  // Back on for the second time inside 12 hours waits, then goes out.
  assert.equal(await flip("scheduled", 8), 0);
  assert.equal((await w.run(new Date(NOW.getTime() + 16 * 3_600_000))).emailsSent, 1);
  assert.match(w.mail[3].text, /Back on/);
});

Deno.test("an event still changing waits half an hour", async () => {
  const w = world({ event_changes: [change({ changed_at: hoursAgo(0.4) })] });
  assert.equal((await w.run()).emailsSent, 0);
  assert.equal((await w.run(new Date(NOW.getTime() + 3_600_000))).emailsSent, 1);
});

Deno.test("hidden, merged, archived and finished events are not mailed about", async () => {
  for (
    const over of [
      { is_hidden: true },
      { is_merged: true },
      { archived_at: hoursAgo(1) },
      { date: hoursAgo(5), event_start_utc: hoursAgo(5) },
    ]
  ) {
    assert.equal((await world({ events: [event(over)] }).run()).emailsSent, 0, JSON.stringify(over));
  }
});

const HOUR = 3_600_000;
const later = (hours: number) => new Date(NOW.getTime() + hours * HOUR);
const CORRECTED = { old_start: "2026-01-11T01:00:00.000Z", new_start: "2026-01-12T01:00:00.000Z" };

/** `n` events moved a day within an hour, one every 40 seconds; Ann saved the first. */
function correction(n: number, over: Record<string, Row[]> = {}) {
  return world({
    events: Array.from({ length: n }, (_, i) =>
      event({ id: `e${i}`, date: CORRECTED.new_start, event_start_utc: CORRECTED.new_start })),
    event_changes: Array.from({ length: n }, (_, i) =>
      change({ event_id: `e${i}`, ...CORRECTED, changed_at: new Date(NOW.getTime() - HOUR + i * 40_000).toISOString() })),
    user_event_interactions: [save("ann", hoursAgo(100), "e0")],
    ...over,
  });
}

Deno.test("more than 50 events changed in an hour tell nobody and are reported once; 50 are mailed", async () => {
  const w = correction(51);
  assert.deepEqual((await w.run()).newBursts, [], "not until it has settled, so the number is final");
  const first = await w.run(later(1));
  assert.deepEqual(first.newBursts.map((b) => b.events), [51]);
  assert.match(burstMessage(first.newBursts), /^51 events changed .* nobody was told/);
  for (let h = 2; h < 60; h++) assert.deepEqual((await w.run(later(h))).newBursts, [], `hour ${h}`);
  assert.equal(w.mail.length, 0, "nor as the burst slides out of the 48 hours");
  assert.equal(w.db.tables.event_change_notices.length, 0);

  const small = correction(50);
  assert.equal((await small.run(later(1))).emailsSent, 1);
  assert.deepEqual((await small.run(later(1))).newBursts, []);
});

Deno.test("a correction that straddles the clock hour is one burst", async () => {
  // 30 before 18:00 and 30 after: neither half is over 50.
  const w = correction(60);
  assert.deepEqual((await w.run(later(2))).newBursts.map((b) => b.events), [60]);
  assert.equal(w.mail.length, 0);
});

Deno.test("a show cancelled the day after a correction is still told, with its corrected time", async () => {
  const w = correction(60);
  await w.run(later(1));
  Object.assign(w.db.tables.events[0], { event_status: "cancelled" });
  w.db.tables.event_changes.push(change({
    event_id: "e0",
    old_start: CORRECTED.new_start,
    new_start: CORRECTED.new_start,
    new_status: "cancelled",
    changed_at: later(20).toISOString(),
  }));
  const run = await w.run(later(21));
  assert.deepEqual([run.emailsSent, run.newBursts.length], [1, 0]);
  assert.match(w.mail[0].text, /Cancelled.*planned for Sun, Jan 11 at 7:00 PM/);
});

Deno.test("another event's change on the day of a correction is told", async () => {
  const w = correction(60);
  w.db.tables.events.push(event({ id: "real" }));
  w.db.tables.event_changes.push(change({ event_id: "real", changed_at: hoursAgo(10) }));
  w.db.tables.user_event_interactions.push(save("bob", hoursAgo(100), "real"));
  const run = await w.run(later(1));
  assert.deepEqual(w.mail.map((m) => m.email), ["bob@example.com"]);
  assert.equal(run.newBursts.length, 1);
});

Deno.test("a small time nudge across thousands of rows is not a burst", async () => {
  const w = correction(200);
  for (const c of w.db.tables.event_changes) c.new_start = "2026-01-11T01:01:00.000Z";
  assert.deepEqual((await w.run(later(1))).newBursts, []);
});

Deno.test("before its migration a burst is reported by every run, and the rest is still told", async () => {
  const w = correction(51);
  w.db.missing.push("event_change_bursts");
  assert.equal((await w.run(later(1))).newBursts.length, 1);
  assert.equal((await w.run(later(2))).newBursts.length, 1);
});

const phone = (user_id: string, device_token: string, platform = "android"): Row => ({ user_id, device_token, platform });

Deno.test("a push follows the email once, to every device of theirs", async () => {
  const w = world({ device_tokens: [phone("ann", "a1"), phone("ann", "a2", "ios"), phone("ann", "w", "web"), phone("bob", "b1")] });
  const first = await w.run();
  assert.deepEqual([first.emailsSent, first.pushesSent, first.pushFailures], [1, 2, 0]);
  assert.deepEqual(w.pushes.map((p) => p.token), ["a1", "a2"]);
  assert.equal(w.pushes[0].message.title, "Jazz Night");
  assert.match(w.pushes[0].message.body, /^Moved from Fri, Jan 9 at 7:00 PM to Sat, Jan 10/);
  assert.deepEqual(w.pushes[0].message.data, { type: "event", id: "e1" });
  await w.run();
  assert.equal(w.pushes.length, 2);
});

Deno.test("two changed events are one push, which opens Saved", async () => {
  const w = world({
    events: [event(), event({ id: "e2", title: "Opera", ...cancelled })],
    event_changes: [change(), { ...cancel(2), event_id: "e2" }],
    user_event_interactions: [save("ann"), save("ann", hoursAgo(90), "e2")],
    device_tokens: [phone("ann", "a1")],
  });
  await w.run();
  assert.equal(w.pushes.length, 1);
  assert.deepEqual(w.pushes[0].message, {
    title: "Changes to 2 events you saved",
    body: "Jazz Night, Opera",
    data: { url: "com.desmoines.aipulse://favorites" },
  });
});

Deno.test("opted out of event alerts: no push either", async () => {
  const w = world({
    device_tokens: [phone("ann", "a1")],
    user_email_preferences: [{ user_id: "ann", event_alerts_enabled: false }],
  });
  await w.run();
  assert.equal(w.pushes.length, 0);
});

Deno.test("a failed push leaves the email alone, and a failed email holds the push for the retry", async () => {
  const w = world({ device_tokens: [phone("ann", "a1")] });
  w.pushWith("failed");
  const first = await w.run();
  assert.deepEqual([first.emailsSent, first.sendFailures, first.pushFailures], [1, 0, 1]);
  assert.ok(w.db.tables.event_change_notices[0].sent_at);
  w.pushWith("sent");
  await w.run();
  assert.deepEqual([w.mail.length, w.pushes.length], [1, 0]);

  const m = world({ device_tokens: [phone("ann", "a1")] });
  m.failWith("failed");
  await m.run();
  assert.equal(m.pushes.length, 0);
  m.failWith("sent");
  await m.run();
  assert.deepEqual([m.mail.length, m.pushes.length], [1, 1]);
});

Deno.test("someone email can't reach is told by push, and only them is a failed push retried for", async () => {
  for (const how of ["suppressed", "no address"] as const) {
    const w = world({
      device_tokens: [phone("ann", "a1")],
      ...(how === "no address" ? { profiles: [{ user_id: "ann", email: null }] } : {}),
    });
    w.failWith(how === "suppressed" ? "suppressed" : "sent");
    w.pushWith("failed");
    await w.run();
    assert.equal(w.db.tables.event_change_notices.length, 0, "released: nothing reached them");
    w.pushWith("sent");
    await w.run();
    await w.run();
    assert.deepEqual([w.mail.length, w.pushes.length], [0, 1], how);
    assert.ok(w.db.tables.event_change_notices[0].sent_at, "so what they were told last is known");
  }
});

Deno.test("a dead token is removed and is not a failure; an unreadable token table costs only the pushes", async () => {
  const w = world({ device_tokens: [phone("ann", "a1"), phone("bob", "b1")] });
  w.pushWith("gone");
  assert.equal((await w.run()).pushFailures, 0);
  assert.deepEqual(w.db.tables.device_tokens.map((d) => d.device_token), ["b1"]);

  const m = world({}, ["device_tokens"]);
  const run = await m.run();
  assert.deepEqual([run.emailsSent, run.pushFailures, run.skipped], [1, 1, undefined]);
});

Deno.test("a failed or thrown send is retried by the next run; a suppressed one is not", async () => {
  for (const how of ["failed", "throw"] as const) {
    const w = world();
    w.failWith(how);
    const first = await w.run();
    assert.deepEqual([first.emailsSent, first.sendFailures], [0, 1]);
    assert.equal(w.db.tables.event_change_notices.length, 0, "the claim is released");
    w.failWith("sent");
    assert.equal((await w.run()).emailsSent, 1);
  }
  const w = world();
  w.failWith("suppressed");
  assert.equal((await w.run()).suppressed, 1);
  w.failWith("sent");
  assert.equal((await w.run()).emailsSent, 0);
});

Deno.test("no mail provider fails the run before anything is claimed", async () => {
  const w = world();
  await assert.rejects(() => w.run(NOW, false), /no email provider configured/);
  assert.equal(w.db.tables.event_change_notices.length, 0);
});

Deno.test("before the migration it stops with a reason; any other failure is raised", async () => {
  for (const table of ["event_changes", "event_change_notices"]) {
    const result = await world({}, [table]).run();
    assert.equal(result.skipped, `${table} does not exist yet`);
    assert.equal(result.emailsSent, 0);
  }
});

Deno.test("what is worth telling", () => {
  const on = (start: string) => ({ status: "scheduled" as const, start });
  // Same day: half an hour is the line.
  assert.equal(describeChange(on("2026-01-10T01:00:00Z"), on("2026-01-10T01:29:00Z")), null);
  assert.equal(
    describeChange(on("2026-01-10T01:00:00Z"), on("2026-01-10T01:30:00Z")),
    "Now starts at 7:30 PM, not 7:00 PM, on Fri, Jan 9.",
  );
  // A placeholder time is not a time, on either side: ours, SeatGeek's, or time_tbd.
  assert.equal(describeChange(on("2026-01-10T01:31:58Z"), on("2026-01-09T18:00:00Z")), null);
  assert.equal(describeChange(on("2026-01-09T09:30:00Z"), on("2026-01-10T01:00:00Z")), null);
  assert.equal(describeChange(on("2026-01-10T01:00:00Z"), { ...on("2026-01-09T18:00:00Z"), timeTbd: true }), null);
  // A new day is news, and the placeholder is left out of the sentence.
  assert.equal(
    describeChange(on("2026-01-10T01:31:58Z"), on("2026-01-10T23:00:00Z")),
    "Moved from Fri, Jan 9 to Sat, Jan 10 at 5:00 PM.",
  );
  // 11 PM to 1 AM is another Central day although UTC's day is the same.
  assert.match(describeChange(on("2026-01-10T05:00:00Z"), on("2026-01-10T07:00:00Z"))!, /^Moved from Fri, Jan 9/);
  assert.equal(
    describeChange(on("2025-12-31T01:00:00Z"), on("2026-01-03T01:00:00Z")),
    "Moved from Tue, Dec 30, 2025 at 7:00 PM to Fri, Jan 2, 2026 at 7:00 PM.",
  );
});
