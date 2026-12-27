/**
 * A support reply has to reach the person who asked.
 *
 * send_reply ignored its own insert error, emailed nobody and answered ok, so
 * the admin read "Reply sent." over nothing. A signed-out person asking for a
 * human got a ticket with no way to answer it. A comment typed after a one-tap
 * rating was thrown away.
 *
 *   deno test --allow-read --allow-env supabase/functions/_tests/support-replies.test.ts
 */
import { assert, assertEquals, assertFalse, assertStringIncludes } from "jsr:@std/assert@1";
import type { SendEmailInput, SendEmailResult } from "../_shared/email.ts";
import { sendSupportReplyEmail } from "../_shared/supportReplyEmail.ts";
import { NEEDS_EMAIL_REPLY, parseContactEmail, resolveContact } from "../support-chat/contactEmail.ts";
import { sendReply } from "../support-console/sendReply.ts";
import { addLateComment } from "../support-csat-submit/lateComment.ts";

const read = (p: string) => Deno.readTextFileSync(new URL(p, import.meta.url));

type Answer = { data?: unknown; error?: { message: string } | null };
interface Write { table: string; op: string; values: unknown; filters: unknown[][] }

/** Answers each table from `answers`, keyed "table.op", and records writes. */
function fakeDb(answers: Record<string, Answer>, userEmail: string | null = null) {
  const writes: Write[] = [];
  const from = (table: string) => {
    const call: Write = { table, op: "select", values: null, filters: [] };
    const answer = () => ({ data: null, error: null, ...answers[`${table}.${call.op}`] });
    const chain: Record<string, unknown> = {};
    for (const op of ["insert", "update"]) {
      chain[op] = (values: unknown) => {
        call.op = op;
        call.values = values;
        writes.push(call);
        return chain;
      };
    }
    for (const f of ["select", "eq", "is"]) {
      chain[f] = (...args: unknown[]) => {
        if (f !== "select") call.filters.push([f, ...args]);
        return chain;
      };
    }
    chain.maybeSingle = () => Promise.resolve(answer());
    chain.then = (ok: (v: unknown) => unknown, no: (e: unknown) => unknown) => Promise.resolve(answer()).then(ok, no);
    return chain;
  };
  const auth = { admin: { getUserById: () => Promise.resolve({ data: { user: { email: userEmail } }, error: null }) } };
  return { client: { from, auth }, writes };
}

function fakeMail(result: SendEmailResult = { ok: true }) {
  const sent: SendEmailInput[] = [];
  return { sent, send: (input: SendEmailInput) => (sent.push(input), Promise.resolve(result)) };
}

// --- the email itself ------------------------------------------------------

Deno.test("an account holder is emailed at the account address, with a link to the thread", async () => {
  const { client } = fakeDb({ "support_tickets.select": { data: { user_id: "u1", contact_email: "typed@example.com" } } }, "account@example.com");
  const mail = fakeMail();
  assertEquals(await sendSupportReplyEmail(client, "t1", "Try <b>this</b>.\n\nThen that.", mail), { sent: true });
  const [m] = mail.sent;
  assertEquals([m.to, m.template, m.category, m.ref], ["account@example.com", "support_reply", "transactional", { type: "support_ticket", id: "t1" }]);
  assertStringIncludes(m.html!, "/support?ticket=t1");
  assertStringIncludes(m.html!, "Try &lt;b&gt;this&lt;/b&gt;.");
  assertStringIncludes(m.text!, "Then that.");
});

Deno.test("a signed-out person is emailed at the address they left, without a link they cannot open", async () => {
  const { client } = fakeDb({ "support_tickets.select": { data: { user_id: null, contact_email: "guest@example.com" } } });
  const mail = fakeMail();
  assertEquals((await sendSupportReplyEmail(client, "t1", "Hello", mail)).sent, true);
  assertEquals(mail.sent[0].to, "guest@example.com");
  assertFalse(mail.sent[0].html!.includes("/support?ticket="));
});

Deno.test("no address, a refused send and a thrown error all come back as a reason", async () => {
  const none = fakeDb({ "support_tickets.select": { data: { user_id: null, contact_email: null } } });
  assertEquals(await sendSupportReplyEmail(none.client, "t1", "x", fakeMail()), { sent: false, reason: "no email address on this ticket" });

  const { client } = fakeDb({ "support_tickets.select": { data: { user_id: null, contact_email: "g@example.com" } } });
  assertEquals(await sendSupportReplyEmail(client, "t1", "x", fakeMail({ ok: false, error: "all recipients suppressed" })), { sent: false, reason: "all recipients suppressed" });
  assertEquals(await sendSupportReplyEmail(client, "t1", "x", { send: () => Promise.reject(new Error("offline")) }), { sent: false, reason: "offline" });
});

// --- send_reply ------------------------------------------------------------

const REPLY = { id: "t1", text: "Hello", status: "awaiting_user" };

Deno.test("a saved reply whose email failed says so", async () => {
  const { client, writes } = fakeDb({});
  const res = await sendReply(client, REPLY, () => Promise.resolve({ sent: false, reason: "mail is down" }));
  assertEquals(res, { status: 200, body: { ok: true, emailed: false, emailError: "mail is down", statusError: null } });
  assertEquals(writes.map((w) => `${w.table}.${w.op}`), ["support_messages.insert", "support_tickets.update"]);
});

Deno.test("a sent reply says it was emailed", async () => {
  const res = await sendReply(fakeDb({}).client, REPLY, () => Promise.resolve({ sent: true }));
  assertEquals(res.body, { ok: true, emailed: true, emailError: null, statusError: null });
});

Deno.test("a reply that did not save is an error, and nobody is emailed", async () => {
  const { client, writes } = fakeDb({ "support_messages.insert": { error: { message: "no such ticket" } } });
  let mailed = 0;
  const res = await sendReply(client, REPLY, () => (mailed++, Promise.resolve({ sent: true })));
  assertEquals(res.status, 500);
  assert("error" in res.body && res.body.error.includes("no such ticket"));
  assertEquals([mailed, writes.length], [0, 1]);
});

Deno.test("a failed status update is reported, not hidden, and the reply still goes out", async () => {
  const { client } = fakeDb({ "support_tickets.update": { error: { message: "denied" } } });
  const res = await sendReply(client, REPLY, () => Promise.resolve({ sent: true }));
  assertEquals(res.body, { ok: true, emailed: true, emailError: null, statusError: "denied" });
  assertEquals((await sendReply(client, { ...REPLY, status: "assigned" })).status, 400, "not in the enum");
});

Deno.test("both responder copies email what they post, crisis reply included", () => {
  for (const f of ["../_shared/agents/support-responder.ts", "../agent-support-responder/index.ts"]) {
    const src = read(f);
    assertStringIncludes(src, "sendSupportReplyEmail(supabase, t.id, withSources)", f);
    assertStringIncludes(src, "sendSupportReplyEmail(supabase, t.id, crisisMessageText())", f);
  }
});

// --- support-chat ----------------------------------------------------------

Deno.test("a signed-out person is asked for an address; an account is not", () => {
  assertEquals(resolveContact(null, undefined, "talk to a human"), { contactEmail: null, needsEmail: true, emailOnlyMessage: false });
  assertEquals(resolveContact(null, "not-an-email", "help").needsEmail, true);
  assertEquals(resolveContact(null, " me@example.com ", "help"), { contactEmail: "me@example.com", needsEmail: false, emailOnlyMessage: false });
  assertEquals(resolveContact("u1", "other@example.com", "help"), { contactEmail: null, needsEmail: false, emailOnlyMessage: false });
});

Deno.test("an address typed as the message is taken as the answer", () => {
  assertEquals(resolveContact(null, undefined, "me@example.com"), { contactEmail: "me@example.com", needsEmail: false, emailOnlyMessage: true });
  assertEquals(resolveContact(null, undefined, "my email me@example.com does not work").emailOnlyMessage, false);
  for (const bad of ["a@b", "a b@example.com", "a@example.com, b@example.com", "<a@example.com>", 5, `${"x".repeat(250)}@example.com`]) {
    assertEquals(parseContactEmail(bad), null, String(bad));
  }
});

Deno.test("support-chat asks before it opens a ticket or spends the daily cap", () => {
  const src = read("../support-chat/index.ts");
  const handler = src.slice(src.indexOf("Deno.serve("));
  const ask = handler.indexOf("if (wantsHumanNow && contact.needsEmail)");
  assert(ask > 0 && ask < handler.indexOf("anonTicketDenied(") && ask < handler.indexOf("openTicket("));
  const unresolved = handler.slice(handler.indexOf("if (!d || !d.canAnswer)"));
  const askAgain = unresolved.indexOf("if (contact.needsEmail)");
  assert(askAgain > 0 && askAgain < unresolved.indexOf("anonTicketDenied(") && askAgain < unresolved.indexOf("openTicket("));
  assertEquals(NEEDS_EMAIL_REPLY, "Leave your email and a person will answer.");
});

// --- the comment after a one-tap rating ------------------------------------

Deno.test("a late comment fills an empty one and never replaces one", async () => {
  const empty = fakeDb({ "support_csat.update": { data: [{ id: "c1" }] } });
  assertEquals(await addLateComment(empty.client, "t1", "Slow"), "saved");
  assertEquals(empty.writes[0].filters, [["eq", "ticket_id", "t1"], ["is", "comment", null]]);
  assertEquals(await addLateComment(fakeDb({ "support_csat.update": { data: [] } }).client, "t1", "Slow"), "already_commented");
  assertEquals(await addLateComment(fakeDb({ "support_csat.update": { error: { message: "x" } } }).client, "t1", "Slow"), "failed");

  // Only the owner gets that far.
  const src = read("../support-csat-submit/index.ts");
  assert(src.indexOf("requesterId !== ticket.user_id") < src.indexOf("await addLateComment("));
});

// --- the policies the inbox reads through ----------------------------------

Deno.test("owners cannot read internal notes or drafts, or write as anyone else", () => {
  const sql = read("../../migrations/20261228081110_support_thread_visibility_and_reopen.sql");
  const policy = (name: string) => {
    const start = sql.indexOf(`CREATE POLICY "${name}"`);
    assert(start > sql.indexOf(`DROP POLICY IF EXISTS "${name}"`) && start > 0, `${name} is not recreated`);
    return sql.slice(start, sql.indexOf(";", start));
  };
  const readPolicy = policy("support_messages_user_read");
  for (const part of ["sender <> 'system'", "'internal', '') <> 'true'", "'draft', '') <> 'true'", "t.user_id = auth.uid()"]) {
    assertStringIncludes(readPolicy.replaceAll("metadata ->> ", ""), part);
  }
  const insertPolicy = policy("support_messages_user_insert");
  for (const part of ["sender = 'user'", "metadata IS NULL", "<= 4000", ">= 1", "t.user_id = auth.uid()"]) {
    assertStringIncludes(insertPolicy, part);
  }
});
