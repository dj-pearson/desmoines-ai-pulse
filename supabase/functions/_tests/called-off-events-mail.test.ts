/**
 * No mail promotes a cancelled or postponed event (WEB-BE-082).
 * Offline: a fetch stub stands in for PostgREST and no mailer is configured.
 */
import { strict as assert } from "node:assert";
import { calledOffIds, withoutCalledOff } from "../_shared/calledOffEvents.ts";

type Answer = { data: { id: string; event_status: string | null }[] | null; error: { message: string } | null };

function client(answer: (ids: string[]) => Answer) {
  const requests: string[][] = [];
  const db = {
    from: () => ({ select: () => ({ in: (_: string, ids: string[]) => { requests.push(ids); return Promise.resolve(answer(ids)); } }) }),
  };
  return { db, requests };
}

const statuses = (map: Record<string, string>) => (ids: string[]): Answer => ({
  data: ids.map((id) => ({ id, event_status: map[id] ?? null })),
  error: null,
});

Deno.test("cancelled and postponed events are dropped, the rest keep their order", async () => {
  const { db } = client(statuses({ b: "cancelled", c: "postponed", d: "scheduled" }));
  const events = ["d", "a", "b", "c"].map((id) => ({ id, title: `Show ${id}` }));
  assert.deepEqual((await withoutCalledOff(db, events)).map((e) => e.id), ["d", "a"]);
});

Deno.test("before the migration only the title's own notice counts, and nothing throws", async () => {
  const { db } = client(() => ({ data: null, error: { message: "column events.event_status does not exist" } }));
  const off = await calledOffIds(db, [{ id: "a", title: "CANCELLED: Jazz Night" }, { id: "b", title: "Jazz Night" }]);
  assert.deepEqual([...off], ["a"]);
});

Deno.test("a long list is read in chunks and a cancellation in the last one still counts", async () => {
  const events = Array.from({ length: 250 }, (_, i) => ({ id: `e${i}`, title: "Show" }));
  const { db, requests } = client(statuses({ e249: "cancelled" }));
  assert.deepEqual([...(await calledOffIds(db, [...events, events[0]]))], ["e249"]);
  assert.deepEqual(requests.map((r) => r.length), [100, 100, 50]);
  assert.equal((await calledOffIds(db, [])).size, 0);
  assert.equal(requests.length, 3, "nothing to check, nothing asked");
});

// The esm.sh supabase-js client starts a timer in its auth client.
Deno.test({
  name: "the newsletter digest leaves the cancelled show out of its subject and body",
  sanitizeOps: false,
  sanitizeResources: false,
  fn: async () => {
    for (const [k, v] of Object.entries({ SUPABASE_URL: "http://db.test", SUPABASE_SERVICE_ROLE_KEY: "service-test", ADMIN_ALERT_EMAIL: "" })) Deno.env.set(k, v);
    const realFetch = globalThis.fetch;
    const realServe = Deno.serve;
    let handler: ((req: Request) => Promise<Response>) | null = null;
    let sent: { subject: string; body_html: string } | null = null;
    const json = (body: unknown) => new Response(JSON.stringify(body), { headers: { "content-type": "application/json" } });
    globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
      const req = new Request(input, init);
      const url = new URL(req.url);
      const table = url.pathname.replace("/rest/v1/", "");
      if (table === "events") {
        if (url.searchParams.get("select")?.replace(/\s/g, "") === "id,event_status") {
          return json([{ id: "off", event_status: "cancelled" }, { id: "on", event_status: null }]);
        }
        const date = new Date().toISOString();
        return json([{ id: "off", title: "Opera Night", date }, { id: "on", title: "Jazz Night", date }]);
      }
      if (table === "newsletter_subscribers") return new Response(null, { headers: { "content-range": "*/12" } });
      if (table === "newsletter_campaigns" && req.method === "POST") {
        sent = await req.json();
        return json({ id: crypto.randomUUID() });
      }
      return json([]);
    }) as typeof fetch;
    // deno-lint-ignore no-explicit-any
    (Deno as any).serve = (h: typeof handler) => { handler = h; };
    try {
      await import(new URL("../assemble-weekly-digest/index.ts", import.meta.url).href);
      const res = await handler!(new Request("https://fn.test", { method: "POST", headers: { Authorization: "Bearer service-test" }, body: "{}" }));
      assert.equal(res.status, 200, await res.text());
      assert.ok(sent!.body_html.includes("Jazz Night") && sent!.subject.includes("Jazz Night"));
      assert.ok(!sent!.body_html.includes("Opera Night") && !sent!.subject.includes("Opera Night"));
    } finally {
      globalThis.fetch = realFetch;
      // deno-lint-ignore no-explicit-any
      (Deno as any).serve = realServe;
    }
  },
});

// The other senders use std's serve() or a scheduled runner. This finds every
// function that both reads events and mails people, so a new one is held to it.
Deno.test("every sender that lists events checks whether they are on", async () => {
  const root = new URL("../", import.meta.url);
  const READS_EVENTS = /\.from\(\s*["']events["']\)|get_pending_reminders|get_user_weekly_digest_content/;
  const MAILS_READERS = /await sendEmail\(|await sendNurtureEmail\(|from\(["']newsletter_campaigns["']\)\s*\.insert/;
  const senders: string[] = [];
  const unchecked: string[] = [];
  async function walk(dir: URL) {
    for await (const entry of Deno.readDir(dir)) {
      if (entry.isDirectory && entry.name !== "_tests") await walk(new URL(`${entry.name}/`, dir));
      if (!entry.name.endsWith(".ts") || entry.name.endsWith(".test.ts")) continue;
      const url = new URL(entry.name, dir);
      const src = await Deno.readTextFile(url);
      if (!READS_EVENTS.test(src) || !MAILS_READERS.test(src)) continue;
      const name = url.pathname.slice(root.pathname.length);
      // Answers one submitter about their own event; promotes nothing.
      if (name === "notify-event-submission/index.ts") continue;
      senders.push(name);
      if (!/await (calledOffIds|withoutCalledOff)\(/.test(src)) unchecked.push(name);
    }
  }
  await walk(root);
  for (const known of ["send-event-reminders", "send-weekly-digest", "saved-search-alerts", "assemble-weekly-digest", "weekly-digest-personal", "dormant-reengagement"]) {
    assert.ok(senders.some((s) => s.includes(known)), `${known} is still found by this scan`);
  }
  assert.deepEqual(unchecked, []);
});
