/**
 * Apple push from the relay. Uses token auth: a .p8 key from the Apple
 * developer account, held as Worker secrets. Without those secrets the relay
 * runs fine and simply sends no pushes.
 *
 * The push only ever says one of the fixed lines in PUSH_TEXT. The phone
 * opens the app and fetches the real message, sealed, from the relay.
 */

import { PUSH_TEXT, type PushAlert, type PushMeta } from "../../shared/relay-protocol";
import { b64urlEncode } from "./crypto";

export type PushResult = "sent" | "gone" | "failed" | "off";

export interface PushSender {
  send(target: { token: string; sandbox: boolean }, alert: PushAlert, roomId: string, meta?: PushMeta): Promise<PushResult>;
}

export interface ApnsEnv {
  APNS_KEY_P8?: string;
  APNS_KEY_ID?: string;
  APNS_TEAM_ID?: string;
  APNS_TOPIC?: string;
}

export function apnsSender(env: ApnsEnv, fetcher: typeof fetch = fetch): PushSender {
  const ready = !!(env.APNS_KEY_P8 && env.APNS_KEY_ID && env.APNS_TEAM_ID && env.APNS_TOPIC);
  let cached: { jwt: string; at: number } | null = null;
  let key: CryptoKey | null = null;

  async function jwt(now: number): Promise<string> {
    // Apple wants a token newer than an hour and refreshed no more than every 20 minutes.
    if (cached && now - cached.at < 40 * 60_000) return cached.jwt;
    key ??= await crypto.subtle.importKey("pkcs8", pemBody(env.APNS_KEY_P8!), { name: "ECDSA", namedCurve: "P-256" }, false, ["sign"]);
    const enc = (o: unknown) => b64urlEncode(new TextEncoder().encode(JSON.stringify(o)));
    const head = `${enc({ alg: "ES256", kid: env.APNS_KEY_ID })}.${enc({ iss: env.APNS_TEAM_ID, iat: Math.floor(now / 1000) })}`;
    const sig = await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, key, new TextEncoder().encode(head));
    cached = { jwt: `${head}.${b64urlEncode(sig)}`, at: now };
    return cached.jwt;
  }

  return {
    async send(target, alert, roomId, meta) {
      if (!ready) return "off";
      const host = target.sandbox ? "api.sandbox.push.apple.com" : "api.push.apple.com";
      const title = cleanPushText(meta?.title, 80) || "Feynest";
      const body = cleanPushText(meta?.body, 140) || PUSH_TEXT[alert];
      const threadId = cleanPushId(meta?.threadId, 64) || roomId.slice(0, 16);
      const collapseId = cleanPushId(meta?.collapseId, 64);
      const terminalId = cleanPushText(meta?.terminalId, 128);
      try {
        const headers: Record<string, string> = {
          authorization: `bearer ${await jwt(Date.now())}`,
          "apns-topic": env.APNS_TOPIC!,
          "apns-push-type": "alert",
          "apns-priority": "10",
          "content-type": "application/json",
        };
        if (collapseId) headers["apns-collapse-id"] = collapseId;
        const res = await fetcher(`https://${host}/3/device/${target.token}`, {
          method: "POST",
          headers,
          body: JSON.stringify({
            aps: {
              alert: { title, body },
              sound: "default",
              "thread-id": threadId,
              // A manager waiting on your yes or answer gets through Focus; a finished reply doesn't.
              "interruption-level": alert === "reply" ? "active" : "time-sensitive",
            },
            feynest: {
              kind: alert,
              roomId,
              ...(terminalId ? { terminalId } : {}),
            },
          }),
        });
        if (res.status === 200) return "sent";
        const reason = await res.text().catch(() => "");
        if (res.status === 410 || /BadDeviceToken|Unregistered|DeviceTokenNotForTopic/.test(reason)) return "gone";
        return "failed";
      } catch {
        return "failed";
      }
    },
  };
}

function cleanPushText(value: unknown, max: number): string {
  if (typeof value !== "string") return "";
  return value.replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim().slice(0, max);
}

function cleanPushId(value: unknown, max: number): string {
  if (typeof value !== "string") return "";
  return value.replace(/[^A-Za-z0-9._:-]/g, "").slice(0, max);
}

function pemBody(pem: string): Uint8Array {
  const b64 = pem.replace(/-----[^-]+-----/g, "").replace(/\s+/g, "");
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}
