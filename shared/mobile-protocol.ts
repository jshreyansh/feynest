/**
 * What Feynest on the Mac and Feynest on the phone say to each other.
 *
 * Everything after pairing travels sealed (AES-256-GCM, a key only the Mac
 * and that one phone hold), through the Feynest relay (relay/ in this repo,
 * protocol in relay-protocol.ts). No account or sign-in is involved. The
 * relay never sees inside a message; it only knows which devices belong to
 * which Mac, keeps a short queue for whoever is away, and sends a push with
 * fixed text when the Mac needs an answer.
 *
 * The phone can do exactly what the commands below say and nothing else.
 * There is no command to change a chat's permission mode, model or settings,
 * no "always allow", and no way to answer a secret question: those stay on
 * the Mac.
 */

export const MOBILE_PROTOCOL_VERSION = 1;

/** Where the relay lives: an https base URL, e.g. https://feynest-relay.example.workers.dev. */
export interface RelayConfig {
  url: string;
}

/** What the pairing QR code holds, as a feynest://pair link the iPhone camera opens. */
export interface PairInvite {
  macId: string;
  macName: string;
  /** The pairing code the phone proves it saw, over the sealed channel. */
  code: string;
  /** The Mac's room on the relay: the SHA-256 of its relay key. */
  roomId: string;
  /** One-time token that lets this phone join the room once. */
  invite: string;
  relayUrl: string;
}

export function pairInviteLink(invite: PairInvite): string {
  const q = new URLSearchParams({
    v: String(MOBILE_PROTOCOL_VERSION),
    m: invite.macId,
    n: invite.macName,
    c: invite.code,
    r: invite.roomId,
    t: invite.invite,
    u: invite.relayUrl,
  });
  return `feynest://pair?${q.toString()}`;
}

export function parsePairInvite(link: string): PairInvite | null {
  let url: URL;
  try {
    url = new URL(link);
  } catch {
    return null;
  }
  if (url.protocol !== "feynest:" || (url.hostname || url.pathname.replace(/^\/+/, "")) !== "pair") return null;
  const get = (k: string) => url.searchParams.get(k) ?? "";
  const invite = { macId: get("m"), macName: get("n") || "Mac", code: get("c"), roomId: get("r"), invite: get("t"), relayUrl: get("u") };
  if (!invite.macId || !invite.code || !/^[A-Za-z0-9_-]{43}$/.test(invite.roomId)) return null;
  if (invite.invite.length < 16 || invite.invite.length > 128 || !/^https:\/\/[^\s/]+/.test(invite.relayUrl)) return null;
  return invite;
}

/** The word a person says, after the read-back, to allow a permission by voice. */
export const VOICE_CONFIRM_WORD = "confirm";

// ── What the phone sees ─────────────────────────────────────────────

export type MobileAgent = "claude" | "codex" | "opencode" | "antigravity" | "custom" | "terminal";

export interface MobileManager {
  terminalId: string;
  workdeskId: string;
  workdeskName: string;
  /** What Feynest calls the agent ("App Factory manager"). */
  name: string;
  agent: MobileAgent;
  /** A chat-mode manager: the phone can read and write it. A terminal one is shown, not driven. */
  chat: boolean;
  running: boolean;
  busy: boolean;
  /** Questions and permissions it is waiting on. */
  openAsks: number;
  /** The last thing it said, for the list row. */
  lastReply?: string;
  lastAt?: string;
}

/** Why a permission may need more than a spoken word. */
export type RiskKind = "delete" | "push_main" | "deploy" | "payment" | "message" | "secret";

export interface MobileApprovalAsk {
  kind: "approval";
  terminalId: string;
  requestId: string;
  at: string;
  toolName: string;
  /** Short, plain, what it wants to do; read out word for word before the confirm word. */
  readBack: string;
  /** The tool's input, trimmed, for the phone to show. */
  detail: string;
  risk: RiskKind | null;
  /** How the phone may allow it. A deny is always allowed, any way. */
  allowVia: Array<"voice" | "tap" | "face_id">;
}

export interface MobileQuestionAsk {
  kind: "question";
  terminalId: string;
  requestId: string;
  at: string;
  questions: Array<{
    id: string;
    header: string;
    question: string;
    options: { label: string; description?: string; recommended?: boolean }[] | null;
    multiSelect: boolean;
    allowOther: boolean;
  }>;
  /** A secret question is answered on the Mac only. */
  secret: boolean;
}

export type MobileAsk = MobileApprovalAsk | MobileQuestionAsk;

export interface MobileChatMessage {
  id: string;
  role: "user" | "assistant";
  text: string;
  at?: string;
}

// ── Commands (phone → Mac), inside the sealed box ───────────────────

export type Via = "typed" | "tap" | "voice";

export type MobileCommand =
  | { type: "hello" }
  | { type: "list_managers" }
  | { type: "open_chat"; terminalId: string }
  | { type: "list_asks" }
  | { type: "send"; terminalId: string; text: string; via: Via }
  | { type: "interrupt"; terminalId: string }
  /** Ask the Mac for the words to read out, and a one-time token to answer with. */
  | { type: "prepare_voice_approval"; terminalId: string; requestId: string }
  | {
      type: "answer_approval";
      terminalId: string;
      requestId: string;
      decision: "allow_once" | "deny";
      via: Via;
      /** For a voice allow: the token from prepare_voice_approval. */
      voiceToken?: string;
      /** For a voice allow: the speech recogniser's transcript of what the person said. Never the model's words. */
      transcript?: string;
      /**
       * For a risky allow: a signature over approvalChallenge(...) by the
       * phone's Face ID key (Secure Enclave, biometry required to use).
       */
      faceIdSignature?: string;
    }
  | {
      type: "answer_question";
      terminalId: string;
      requestId: string;
      answers: Record<string, string[]> | null;
      via: Via;
    };

/** Every command is numbered, so a replayed one is dropped. */
export interface MobileCommandEnvelope {
  v: number;
  seq: number;
  at: string;
  cmd: MobileCommand;
}

// ── Events (Mac → phone), inside the sealed box ─────────────────────

export type MobileRefusal =
  | "unknown_manager"
  | "not_a_chat"
  | "not_running"
  | "ask_gone"
  | "always_allow_not_from_phone"
  | "secret_answer_on_mac"
  | "voice_token_missing"
  | "voice_token_stale"
  | "voice_confirm_word_missing"
  | "risky_needs_face_id"
  | "face_id_signature_bad"
  | "too_long"
  | "malformed"
  | "failed";

export type MobileEvent =
  | { type: "hello"; macName: string; version: number }
  | { type: "managers"; managers: MobileManager[] }
  | { type: "chat"; terminalId: string; messages: MobileChatMessage[]; running: boolean; asks: MobileAsk[] }
  | { type: "delta"; terminalId: string; text: string }
  | { type: "reply_done"; terminalId: string; text: string }
  | { type: "turn_ended"; terminalId: string; outcome: "success" | "error" | "interrupted"; error?: string }
  | { type: "ask"; ask: MobileAsk }
  | { type: "ask_settled"; terminalId: string; requestId: string }
  | { type: "asks"; asks: MobileAsk[] }
  | { type: "voice_approval"; terminalId: string; requestId: string; readBack: string; voiceToken: string; expiresAt: string }
  | { type: "result"; seq: number; ok: true }
  | { type: "result"; seq: number; ok: false; refusal: MobileRefusal; detail?: string };

// ── Wire (what the relay carries) ───────────────────────────────────

export interface SealedBox {
  /** base64 12-byte nonce */
  iv: string;
  /** base64 ciphertext with the 16-byte tag appended */
  ct: string;
}

export type MobileWire =
  | { kind: "cmd"; from: string; box: SealedBox }
  | { kind: "evt"; to: string; box: SealedBox }
  /** Pairing: the phone proves it saw the code on the Mac's screen. */
  | {
      kind: "pair_request";
      deviceId: string;
      deviceName: string;
      /** base64 X9.63 P-256 key-agreement public key (Secure Enclave). */
      agreeKey: string;
      /** base64 X9.63 P-256 signing key that needs Face ID to use. */
      faceIdKey: string;
      /** base64 HMAC-SHA256(code, pairingTranscript(...)). */
      proof: string;
    }
  | { kind: "pair_result"; deviceId: string; ok: true; macAgreeKey: string; proof: string }
  | { kind: "pair_result"; deviceId: string; ok: false; reason: "expired" | "bad_code" | "too_many_tries" | "malformed" };

/** What the pairing HMAC covers, in this order, so neither side can be swapped. */
export function pairingTranscript(parts: { macId: string; deviceId: string; agreeKey: string; faceIdKey: string }): string {
  return ["feynest-pair-v1", parts.macId, parts.deviceId, parts.agreeKey, parts.faceIdKey].join("\n");
}

/** What the Mac's reply HMAC covers: its own key, so the phone knows it's the Mac it saw. */
export function pairingReplyTranscript(parts: { macId: string; deviceId: string; macAgreeKey: string }): string {
  return ["feynest-pair-reply-v1", parts.macId, parts.deviceId, parts.macAgreeKey].join("\n");
}

/** What the Face ID key signs to allow one risky permission, once. */
export function approvalChallenge(parts: { macId: string; deviceId: string; terminalId: string; requestId: string; seq: number }): string {
  return ["feynest-allow-once-v1", parts.macId, parts.deviceId, parts.terminalId, parts.requestId, String(parts.seq)].join("\n");
}

export const MOBILE_LIMITS = {
  maxTextChars: 20_000,
  maxIdChars: 256,
  maxRequestIdChars: 256,
  maxTranscriptChars: 400,
  /** How far a command's clock may be off. */
  clockSkewMs: 2 * 60_000,
  voiceTokenMs: 90_000,
  pairingCodeMs: 5 * 60_000,
  pairingTries: 5,
  /** Text deltas are sent in batches, not per token. */
  deltaFlushMs: 250,
  readBackChars: 240,
  detailChars: 2_000,
} as const;

// ── The Mac's own Settings screen ───────────────────────────────────

export type RelayState = "off" | "not_configured" | "connecting" | "live" | "error";

export interface MobileStatus {
  enabled: boolean;
  relay: RelayState;
  macName: string;
  devices: Array<{ deviceId: string; name: string; pairedAt: string; lastSeenAt?: string; online?: boolean }>;
  /** The code, and the feynest://pair link the QR code shows. */
  pairing: { code: string; expiresAt: string; link: string } | null;
}
