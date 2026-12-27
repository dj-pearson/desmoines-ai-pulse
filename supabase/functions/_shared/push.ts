/**
 * Sends one notification to one device: FCM's HTTP v1 API for Android, APNs for
 * iOS. They are the services the apps already register with
 * (register-device-token), so there is no third-party push vendor.
 *
 * Secrets, each platform on its own (docs/API_REFERENCE.md):
 *   FCM_SERVICE_ACCOUNT_KEY                          the Firebase project's service-account JSON
 *   APNS_KEY_ID, APNS_TEAM_ID, APNS_PRIVATE_KEY      an APNs auth key (.p8)
 *
 * A platform with no secrets isn't sent to; pushSender() is null when neither
 * has them. Both apps ship with push off today, so this waits on the keys and
 * on the app builds that turn it on.
 *
 * `data` holds the keys both DeepLinkHandlers read: `url`, or `type` with `id`.
 */
import { fetchWithTimeout } from "./fetchWithTimeout.ts";
import {
  assertionExchangeBody,
  GOOGLE_TOKEN_URL,
  type GoogleServiceAccount,
  pemToPkcs8,
  signGoogleAssertion,
} from "./googleServiceAccount.ts";

export interface PushDevice {
  device_token: string;
  platform: string;
}

export interface PushMessage {
  title: string;
  body: string;
  data: Record<string, string>;
}

/** "gone": the app was removed or the token replaced, so the row can go. */
export type PushOutcome = "sent" | "gone" | "failed";

export interface PushSender {
  canReach: (platform: string) => boolean;
  send: (device: PushDevice, message: PushMessage) => Promise<PushOutcome>;
}

const FCM_SCOPE = "https://www.googleapis.com/auth/firebase.messaging";
const APNS_HOST = "https://api.push.apple.com";
/** PRODUCT_BUNDLE_IDENTIFIER in ios/project.yml. */
const APNS_TOPIC = "com.desmoines.aipulse";
/** News about an event is stale after a day; a phone that was off skips it. */
const TTL_SECONDS = 24 * 60 * 60;
const TIMEOUT_MS = 10_000;

type Send = (token: string, message: PushMessage) => Promise<PushOutcome>;
type Env = (name: string) => string | undefined;

/** The bearer value, made on first use and shared by the rest of the run. */
function once(make: () => Promise<string>): () => Promise<string> {
  let made: Promise<string> | null = null;
  return () => (made ??= make());
}

async function failure(service: string, res: Response): Promise<PushOutcome> {
  console.error(`[push] ${service} answered ${res.status}: ${(await res.text()).slice(0, 300)}`);
  return "failed";
}

function fcm(account: GoogleServiceAccount & { project_id: string }): Send {
  const bearer = once(async () => {
    const res = await fetchWithTimeout(
      GOOGLE_TOKEN_URL,
      { method: "POST", body: assertionExchangeBody(await signGoogleAssertion(account, FCM_SCOPE)) },
      TIMEOUT_MS,
    );
    if (!res.ok) throw new Error(`Google token exchange answered ${res.status}`);
    return (await res.json()).access_token;
  });

  return async (token, { title, body, data }) => {
    const res = await fetchWithTimeout(
      `https://fcm.googleapis.com/v1/projects/${account.project_id}/messages:send`,
      {
        method: "POST",
        headers: { Authorization: `Bearer ${await bearer()}`, "Content-Type": "application/json" },
        // No `notification` block. With one, Android draws the notification
        // itself while the app is in the background, and the tap then carries
        // raw keys DeepLinkHandler does not read. PushNotificationService
        // draws it from `data` in every state.
        body: JSON.stringify({
          message: {
            token,
            data: { ...data, title, body },
            android: { priority: "HIGH", ttl: `${TTL_SECONDS}s` },
          },
        }),
      },
      TIMEOUT_MS,
    );
    if (res.ok) {
      await res.body?.cancel();
      return "sent";
    }
    if (res.status === 404) {
      const text = await res.text();
      // A wrong project id is a 404 too, and must not empty device_tokens.
      if (text.includes("UNREGISTERED")) return "gone";
      return failure("FCM", new Response(text, { status: 404 }));
    }
    return failure("FCM", res);
  };
}

const base64Url = (bytes: Uint8Array) =>
  btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const jsonPart = (value: unknown) => base64Url(new TextEncoder().encode(JSON.stringify(value)));

/** The ES256 provider token APNs takes. Apple accepts one for up to an hour. */
export async function apnsProviderToken(
  key: { keyId: string; teamId: string; privateKey: string },
  nowSeconds = Math.floor(Date.now() / 1000),
): Promise<string> {
  const signer = await crypto.subtle.importKey(
    "pkcs8",
    pemToPkcs8(key.privateKey),
    { name: "ECDSA", namedCurve: "P-256" },
    false,
    ["sign"],
  );
  const input = `${jsonPart({ alg: "ES256", kid: key.keyId })}.${jsonPart({ iss: key.teamId, iat: nowSeconds })}`;
  const signature = await crypto.subtle.sign(
    { name: "ECDSA", hash: "SHA-256" },
    signer,
    new TextEncoder().encode(input),
  );
  return `${input}.${base64Url(new Uint8Array(signature))}`;
}

function apns(key: { keyId: string; teamId: string; privateKey: string }): Send {
  const bearer = once(() => apnsProviderToken(key));
  return async (token, { title, body, data }) => {
    const res = await fetchWithTimeout(
      `${APNS_HOST}/3/device/${encodeURIComponent(token)}`,
      {
        method: "POST",
        headers: {
          authorization: `bearer ${await bearer()}`,
          "apns-topic": APNS_TOPIC,
          "apns-push-type": "alert",
          "apns-expiration": String(Math.floor(Date.now() / 1000) + TTL_SECONDS),
        },
        body: JSON.stringify({ ...data, aps: { alert: { title, body }, sound: "default" } }),
      },
      TIMEOUT_MS,
    );
    if (res.ok || res.status === 410) {
      await res.body?.cancel();
      return res.ok ? "sent" : "gone";
    }
    return failure("APNs", res);
  };
}

/** The configured platforms' senders, or null when there are none. */
export function pushSender(env: Env = (name) => Deno.env.get(name)): PushSender | null {
  const senders = new Map<string, Send>();

  const fcmKey = env("FCM_SERVICE_ACCOUNT_KEY");
  if (fcmKey) {
    try {
      const account = JSON.parse(fcmKey);
      if (!account.project_id || !account.client_email || !account.private_key) throw new Error("a field is missing");
      senders.set("android", fcm(account));
    } catch {
      // Never log the value or the parser's quote of it.
      console.error("[push] FCM_SERVICE_ACCOUNT_KEY is not a service-account JSON; Android pushes are off");
    }
  }
  const keyId = env("APNS_KEY_ID");
  const teamId = env("APNS_TEAM_ID");
  const privateKey = env("APNS_PRIVATE_KEY");
  if (keyId && teamId && privateKey) senders.set("ios", apns({ keyId, teamId, privateKey }));

  if (senders.size === 0) return null;
  return {
    canReach: (platform) => senders.has(platform),
    send: async (device, message) => {
      const send = senders.get(device.platform);
      if (!send) return "failed";
      try {
        return await send(device.device_token, message);
      } catch (err) {
        console.error(`[push] ${device.platform} send threw: ${err instanceof Error ? err.message : String(err)}`);
        return "failed";
      }
    },
  };
}
