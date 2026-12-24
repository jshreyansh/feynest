/**
 * What the Mac, its phones and the Feynest relay say to each other.
 *
 * The relay is a small Cloudflare service (relay/ in this repo). Each Mac has
 * a room. The Mac and every paired device hold a WebSocket to that room. The
 * relay routes MobileWire messages between them, keeps a short queue for
 * whoever is away, and sends an Apple push when the Mac asks for one.
 *
 * Who is who:
 * - Every Mac and device has its own P-256 signing key just for the relay.
 * - Its id is the SHA-256 of that key's SPKI bytes, base64url. A Mac's id is
 *   also its room id, so nobody else can claim a Mac's room.
 * - The first frame on a socket is a signed hello. A device the room doesn't
 *   know yet must also present a one-time invite token from the pairing QR
 *   code; the Mac registered only that token's hash.
 *
 * What the relay can't do: read a message (they're sealed end to end, see
 * mobile-protocol.ts), forge one, or allow anything. It only moves boxes.
 */

export const RELAY_PROTOCOL_VERSION = 1;

/** Path a client connects to, with the room id in place of :room. */
export const RELAY_CONNECT_PATH = "/v1/rooms/:room/connect";

export function relayConnectUrl(relayUrl: string, roomId: string): string {
  const base = relayUrl.replace(/\/+$/, "").replace(/^http/, "ws");
  return `${base}${RELAY_CONNECT_PATH.replace(":room", roomId)}`;
}

export type RelayRole = "mac" | "device";
export type DeviceKind = "phone" | "watch" | "tv" | "glasses" | "other";

/** What a hello's signature covers, in this order. */
export function helloSigningString(parts: { roomId: string; role: RelayRole; ts: number }): string {
  return ["feynest-relay-hello-v1", parts.roomId, parts.role, String(parts.ts)].join("\n");
}

/** The words an Apple push may show. Fixed here so no message text ever reaches Apple. */
export type PushAlert = "approval" | "question" | "reply";

export const PUSH_TEXT: Record<PushAlert, string> = {
  approval: "A manager needs your yes",
  question: "A manager has a question for you",
  reply: "A manager replied",
};

/** Optional non-secret routing & context metadata for an Apple push (never message prose). */
export interface PushMeta {
  /** Short context title (e.g. "Personal MacBook · Feynest App"). */
  title?: string;
  /** Short action summary (e.g. "Claude needs approval · Bash"). */
  body?: string;
  /** APNs collapse id so repeated notifications for the same thread replace in place. */
  collapseId?: string;
  /** APNs thread-id grouping key. */
  threadId?: string;
  /** Target terminalId so tapping the alert routes directly to that chat. */
  terminalId?: string;
  /**
   * Who an incoming call shows as on a VoIP ring (e.g. "Claude · Tacit").
   * A short non-secret label, at most 60 characters, never message prose.
   */
  callerName?: string;
}

/** A device as the room knows it. */
export interface RelayDevice {
  id: string;
  name: string;
  kind: DeviceKind;
  addedAt: number;
  lastSeenAt?: number;
  online: boolean;
  push: boolean;
}

// ── Client → relay ──────────────────────────────────────────────────

export type RelayClientFrame =
  | {
      t: "hello";
      v: number;
      role: RelayRole;
      /** base64url SPKI DER of the P-256 relay signing key. */
      key: string;
      /** Unix milliseconds. */
      ts: number;
      /** base64url raw r||s ECDSA P-256 SHA-256 signature over helloSigningString. */
      sig: string;
      /** A new device: the one-time token from the pairing QR code. */
      invite?: string;
      name?: string;
      kind?: DeviceKind;
    }
  /**
   * Pass a message on. A device may only send to "mac". The Mac sends to a
   * device id, or "*" for every paired device. queue false: drop it if the
   * other side is away (live text, typing).
   */
  | { t: "send"; to: string; wire: unknown; queue?: boolean }
  /** Mac only: allow one new device to join with this token, until expiresAt. */
  | { t: "invite"; tokenHash: string; expiresAt: number }
  /** Mac only: forget a device and close its connection. */
  | { t: "remove_device"; deviceId: string }
  /** Mac only: wake a device (or "*") with an Apple push. */
  | ({ t: "push"; to: string; alert: PushAlert } & PushMeta)
  /** Device only: where Apple push reaches it (token null clears push alerts for this device). */
  | { t: "apns"; token: string | null; sandbox: boolean }
  /** Device only: PushKit VoIP token for incoming CallKit calls (token null clears VoIP ringing for this device). */
  | { t: "apns_voip"; token: string | null; sandbox: boolean }
  /** Device only: two-sided disconnect — remove this device from the room and clear its queue & push token. */
  | { t: "leave" };

// ── Relay → client ──────────────────────────────────────────────────

export type RelayErrorCode =
  | "bad_frame"
  | "too_big"
  | "bad_hello"
  | "stale_hello"
  | "bad_signature"
  | "wrong_room"
  | "not_paired"
  | "not_allowed"
  | "unknown_device";

export type RelayServerFrame =
  | {
      t: "welcome";
      v: number;
      role: RelayRole;
      /** Your id: "mac", or your device id. */
      id: string;
      /** To the Mac: its devices. */
      devices?: RelayDevice[];
      /** To a device: is the Mac connected, and when it was last seen. */
      macOnline?: boolean;
      macSeenAt?: number;
    }
  | { t: "recv"; from: string; wire: unknown; at: number }
  | { t: "presence"; id: string; online: boolean; at: number }
  | { t: "device_added"; device: RelayDevice }
  | { t: "device_removed"; id: string }
  | { t: "removed" }
  | { t: "error"; code: RelayErrorCode; detail?: string };

export const RELAY_LIMITS = {
  /** Biggest frame the relay takes. */
  maxFrameBytes: 900_000,
  /** Bigger frames are passed on live but not kept for someone who is away. */
  maxQueuedFrameBytes: 64_000,
  maxQueuedPerRecipient: 500,
  queueTtlMs: 7 * 24 * 3600_000,
  helloSkewMs: 2 * 60_000,
  maxInviteMs: 10 * 60_000,
  maxOpenInvites: 5,
  maxDevices: 20,
  maxNameChars: 64,
  pushesPerMinute: 30,
} as const;

/** WebSocket close codes the relay uses. */
export const RELAY_CLOSE = {
  replaced: 4001,
  badHello: 4002,
  notPaired: 4003,
  removed: 4004,
} as const;
