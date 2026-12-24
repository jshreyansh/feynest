/**
 * Apple push from the relay. Uses token auth: a .p8 key from the Apple
 * developer account, held as Worker secrets. Without those secrets the relay
 * runs fine and simply sends no pushes.
 *
 * The push only ever says one of the fixed lines in PUSH_TEXT. The phone
 * opens the app and fetches the real message, sealed, from the relay.
 *
 * A VoIP push (PushKit) rings the phone as an incoming CallKit call. It goes
 * with the same .p8 key to the `<topic>.voip` topic, carries only who is
 * calling and where to route, and expires at once so a late ring never lands.
 */

import { PUSH_TEXT, type PushAlert, type PushMeta } from "../../shared/relay-protocol";
import { b64urlEncode } from "./crypto";

export type PushResult = "sent" | "gone" | "failed" | "off";

export type PushTarget = { token: string; sandbox: boolean };

/** The alerts that may ring as a call: something waits on you. A finished reply never rings. */
export type RingAlert = Extract<PushAlert, "approval" | "question">;

export function ringsAsCall(alert: PushAlert): alert is RingAlert {
  return alert === "approval" || alert === "question";
}

export interface PushSender {
  send(target: PushTarget, alert: PushAlert, roomId: string, meta?: PushMeta): Promise<PushResult>;
  /** Rings the phone as an incoming call (PushKit VoIP). Only for approvals and questions. */
  sendVoip?(target: PushTarget, alert: PushAlert, roomId: string, meta?: PushMeta): Promise<PushResult>;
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

  async function post(target: PushTarget, headers: Record<string, string>, body: unknown): Promise<PushResult> {
    const host = target.sandbox ? "api.sandbox.push.apple.com" : "api.push.apple.com";
    try {
      const res = await fetcher(`https://${host}/3/device/${target.token}`, {
        method: "POST",
        headers: { authorization: `bearer ${await jwt(Date.now())}`, "content-type": "application/json", ...headers },
        body: JSON.stringify(body),
      });
      if (res.status === 200) return "sent";
      const reason = await res.text().catch(() => "");
      if (res.status === 410 || /BadDeviceToken|Unregistered|DeviceTokenNotForTopic/.test(reason)) return "gone";
      return "failed";
    } catch {
      return "failed";
    }
  }

  return {
    async send(target, alert, roomId, meta) {
      if (!ready) return "off";
      const title = cleanPushText(meta?.title, 80) || "Feynest";
      const body = cleanPushText(meta?.body, 140) || PUSH_TEXT[alert];
      const threadId = cleanPushId(meta?.threadId, 64) || roomId.slice(0, 16);
      const collapseId = cleanPushId(meta?.collapseId, 64);
      const terminalId = cleanPushText(meta?.terminalId, 128);
      const headers: Record<string, string> = {
        "apns-topic": env.APNS_TOPIC!,
        "apns-push-type": "alert",
        "apns-priority": "10",
      };
      if (collapseId) headers["apns-collapse-id"] = collapseId;
      return post(target, headers, {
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
      });
    },

    async sendVoip(target, alert, roomId, meta) {
      // A reply never rings; refuse here too, not only in the room.
      if (!ringsAsCall(alert)) return "failed";
      if (!ready) return "off";
      const callerName = cleanPushText(meta?.callerName, 60) || cleanPushText(meta?.title, 60) || "Feynest Agent";
      const terminalId = cleanPushText(meta?.terminalId, 128);
      return post(
        target,
        {
          "apns-topic": `${env.APNS_TOPIC!}.voip`,
          "apns-push-type": "voip",
          "apns-priority": "10",
          // A call is now or never: Apple must not hold it and ring later.
          "apns-expiration": "0",
        },
        {
          feynest: {
            kind: alert,
            roomId,
            callerName,
            ...(terminalId ? { terminalId } : {}),
          },
        },
      );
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
