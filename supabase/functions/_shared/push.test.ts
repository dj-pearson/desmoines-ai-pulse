/**
 * Run with:
 *   deno test supabase/functions/_shared/push.test.ts
 *
 * What goes over the wire to FCM and APNs, and how each answer is read. fetch is
 * replaced, and the keys are made here.
 */
import { strict as assert } from "node:assert";
import { pushSender } from "./push.ts";

const b64 = (buf: ArrayBuffer) => btoa(String.fromCharCode(...new Uint8Array(buf)));
const pem = async (key: CryptoKey) =>
  `-----BEGIN PRIVATE KEY-----\n${b64(await crypto.subtle.exportKey("pkcs8", key))}\n-----END PRIVATE KEY-----\n`;

const ec = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"]);
const rsa = await crypto.subtle.generateKey(
  { name: "RSASSA-PKCS1-v1_5", modulusLength: 3072, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" },
  true,
  ["sign", "verify"],
);
const FCM = {
  FCM_SERVICE_ACCOUNT_KEY: JSON.stringify({
    project_id: "proj",
    client_email: "push@proj.test",
    private_key: await pem(rsa.privateKey),
  }),
};
const APNS = { APNS_KEY_ID: "KEY1", APNS_TEAM_ID: "TEAM1", APNS_PRIVATE_KEY: await pem(ec.privateKey) };
const env = (vars: Record<string, string>) => (name: string) => vars[name];

const MESSAGE = { title: "Jazz Night", body: "Cancelled.", data: { type: "event", id: "e1" } };

interface Call {
  url: string;
  headers: Headers;
  body: string;
}

/** Runs `fn` with fetch answering from `reply`, and returns what was asked. */
async function wire(reply: (url: string) => Response, fn: () => Promise<unknown>): Promise<Call[]> {
  const calls: Call[] = [];
  const real = globalThis.fetch;
  globalThis.fetch = ((url: string, init: RequestInit) => {
    calls.push({ url: String(url), headers: new Headers(init.headers), body: String(init.body) });
    return Promise.resolve(reply(String(url)));
  }) as typeof fetch;
  try {
    await fn();
  } finally {
    globalThis.fetch = real;
  }
  return calls;
}

const google = (answer: () => Response) => (url: string) =>
  url.includes("oauth2.googleapis.com") ? Response.json({ access_token: "tok" }) : answer();

Deno.test("no secrets, no sender; each platform needs its own", () => {
  assert.equal(pushSender(env({})), null);
  assert.equal(pushSender(env({ APNS_KEY_ID: "KEY1" })), null);
  assert.equal(pushSender(env({ FCM_SERVICE_ACCOUNT_KEY: "not json" })), null);
  const android = pushSender(env(FCM))!;
  assert.deepEqual(["android", "ios", "web"].map(android.canReach), [true, false, false]);
  assert.equal(pushSender(env(APNS))!.canReach("ios"), true);
});

Deno.test("Android gets a data message the app draws itself, on one access token", async () => {
  const push = pushSender(env(FCM))!;
  const calls = await wire(google(() => Response.json({ name: "m" })), async () => {
    for (const t of ["d1", "d2"]) assert.equal(await push.send({ device_token: t, platform: "android" }, MESSAGE), "sent");
  });
  assert.deepEqual(calls.map((c) => new URL(c.url).hostname), [
    "oauth2.googleapis.com",
    "fcm.googleapis.com",
    "fcm.googleapis.com",
  ]);
  assert.match(calls[1].url, /\/v1\/projects\/proj\/messages:send$/);
  assert.equal(calls[1].headers.get("authorization"), "Bearer tok");
  const { message } = JSON.parse(calls[1].body);
  assert.equal(message.token, "d1");
  assert.deepEqual(message.data, { type: "event", id: "e1", title: "Jazz Night", body: "Cancelled." });
  assert.equal("notification" in message, false);
});

Deno.test("only UNREGISTERED means an Android token is dead", async () => {
  const push = pushSender(env(FCM))!;
  const send = () => push.send({ device_token: "d1", platform: "android" }, MESSAGE);
  await wire(google(() => Response.json({ error: { details: [{ errorCode: "UNREGISTERED" }] } }, { status: 404 })), async () => {
    assert.equal(await send(), "gone");
  });
  for (const status of [404, 400, 403, 503]) {
    await wire(google(() => Response.json({ error: {} }, { status })), async () => assert.equal(await send(), "failed"));
  }
});

Deno.test("iOS gets an alert signed with the APNs key", async () => {
  const push = pushSender(env(APNS))!;
  const [call] = await wire(() => new Response(null, { status: 200 }), async () => {
    assert.equal(await push.send({ device_token: "abc", platform: "ios" }, MESSAGE), "sent");
  });
  assert.equal(call.url, "https://api.push.apple.com/3/device/abc");
  assert.equal(call.headers.get("apns-topic"), "com.desmoines.aipulse");
  assert.equal(call.headers.get("apns-push-type"), "alert");
  assert.deepEqual(JSON.parse(call.body), {
    type: "event",
    id: "e1",
    aps: { alert: { title: "Jazz Night", body: "Cancelled." }, sound: "default" },
  });

  const [head, claims, sig] = call.headers.get("authorization")!.replace("bearer ", "").split(".");
  const bytes = (s: string) => Uint8Array.from(atob(s.replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0));
  const json = (s: string) => JSON.parse(new TextDecoder().decode(bytes(s)));
  assert.deepEqual(json(head), { alg: "ES256", kid: "KEY1" });
  assert.equal(json(claims).iss, "TEAM1");
  assert.ok(
    await crypto.subtle.verify(
      { name: "ECDSA", hash: "SHA-256" },
      ec.publicKey,
      bytes(sig),
      new TextEncoder().encode(`${head}.${claims}`),
    ),
  );
});

Deno.test("an iOS token is dead on 410 alone, and a thrown request is a failure", async () => {
  const push = pushSender(env(APNS))!;
  const send = () => push.send({ device_token: "abc", platform: "ios" }, MESSAGE);
  await wire(() => Response.json({ reason: "Unregistered" }, { status: 410 }), async () => assert.equal(await send(), "gone"));
  await wire(() => Response.json({ reason: "BadDeviceToken" }, { status: 400 }), async () =>
    assert.equal(await send(), "failed"));
  await wire(() => {
    throw new Error("socket closed");
  }, async () => assert.equal(await send(), "failed"));
});
