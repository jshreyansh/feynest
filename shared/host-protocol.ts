/**
 * What one Feynest host lets another client do, and how a phone introduces
 * two hosts to each other. See docs/architecture/multi-machine.md, Phase 2b.
 *
 * - Every paired client holds explicit grants. A command, and a broadcast,
 *   reaches a client only when its grant covers it.
 * - Two hosts meet only through a phone paired with both: it signs one
 *   introduction with its Face ID key, and gives it to each host over the
 *   sealed channel it already has. No account, and no trust in the relay.
 * - A host owns its workdesks. Another host sees and steers them; nothing is
 *   copied, so everything remote is addressed by (hostId, workdeskId, entityId).
 *
 * Shared by main, the renderer and the phone: no Electron or Node imports.
 */

import type { MobileAsk, MobileCommand, MobileEvent, MobileRefusal, MobileWorkdesk } from "./mobile-protocol";

// ── Grants ──────────────────────────────────────────────────────────

/**
 * view: read workdesks, chats, tasks and artifacts.
 * answer: see what agents ask, and answer it.
 * drive: send work: messages, tasks, new agents.
 * manage: change the setup: manager seat, links, schedules, other hosts.
 */
export type HostGrant = "view" | "answer" | "drive" | "manage";

export const HOST_GRANTS: readonly HostGrant[] = ["view", "answer", "drive", "manage"];

/** What an introduction gives each host on the other. Changing a host's setup stays with its own person. */
export const PEER_STEER_GRANTS: readonly HostGrant[] = ["view", "answer", "drive"];
export const PEER_LOOK_GRANTS: readonly HostGrant[] = ["view"];

/** Known grants, once each, in their fixed order. Anything else grants nothing. */
export function cleanGrants(raw: unknown): HostGrant[] {
  if (!Array.isArray(raw)) return [];
  return HOST_GRANTS.filter((g) => raw.includes(g));
}

/** The grant each command needs; null is always allowed. Exhaustive, so a new command can't ship without one. */
const COMMAND_GRANT: Record<MobileCommand["type"], HostGrant | null> = {
  // Leaving is every client's right, whatever it may do.
  unpair: null,
  // Who the host is and what it allows. The lists sent with it are checked one by one.
  hello: null,
  list_managers: "view",
  list_workdesks: "view",
  list_pull_intents: "view",
  get_away_summary: "view",
  get_usage: "view",
  list_tasks: "view",
  get_task: "view",
  list_workdesk_links: "view",
  list_schedules: "view",
  get_schedule: "view",
  get_schedule_log: "view",
  list_artifacts: "view",
  get_artifact_preview: "view",
  list_notes: "view",
  open_chat: "view",
  list_past_sessions: "view",
  open_past_session: "view",
  load_older_messages: "view",
  continue_past_session: "drive",
  get_image: "view",
  list_asks: "answer",
  prepare_voice_approval: "answer",
  answer_approval: "answer",
  answer_question: "answer",
  answer_task_request: "answer",
  send: "drive",
  queue_change: "drive",
  react: "drive",
  interrupt: "drive",
  start_chat: "drive",
  configure_chat: "drive",
  spawn_agent: "drive",
  spawn_cloud_agent: "drive",
  create_task: "drive",
  start_task: "drive",
  reply_task: "drive",
  complete_task: "drive",
  resolve_then_clause: "drive",
  send_to_linked_workdesk: "drive",
  resolve_asleep_link_message: "drive",
  run_schedule_now: "drive",
  request_pull_on_wake: "drive",
  cancel_pull_on_wake: "drive",
  confirm_pull_on_wake: "drive",
  assign_manager: "manage",
  remove_manager: "manage",
  create_workdesk_link: "manage",
  update_workdesk_link: "manage",
  remove_workdesk_link: "manage",
  toggle_schedule: "manage",
  get_host_card: "manage",
  introduce_peer: "manage",
  list_peers: "manage",
  revoke_peer: "manage",
};

/** The grant a command needs: null for none, undefined for a command there isn't. */
export function commandGrant(type: unknown): HostGrant | null | undefined {
  if (typeof type !== "string" || !Object.prototype.hasOwnProperty.call(COMMAND_GRANT, type)) return undefined;
  return COMMAND_GRANT[type as MobileCommand["type"]];
}

/** Whether these grants cover a command. An unknown command is never covered. */
export function mayCommand(grants: readonly HostGrant[], type: unknown): boolean {
  const needed = commandGrant(type);
  return needed !== undefined && (needed === null || grants.includes(needed));
}

/** The grant an event needs before it is sent to a client; null always goes (its own results, who the host is). */
export function eventGrant(type: MobileEvent["type"]): HostGrant | null {
  switch (type) {
    case "result":
    case "hello":
      return null;
    case "ask":
    case "ask_settled":
    case "asks":
    case "voice_approval":
      return "answer";
    case "peers":
    case "host_card":
      return "manage";
    default:
      return "view";
  }
}

/** The event as this client may see it, or null when it may not. A chat snapshot goes without its asks. */
export function eventFor(grants: readonly HostGrant[], event: MobileEvent): MobileEvent | null {
  const needed = eventGrant(event.type);
  if (needed && !grants.includes(needed)) return null;
  if ((event.type === "thread" || event.type === "chat") && event.asks.length && !grants.includes("answer")) return { ...event, asks: [] };
  return event;
}

// ── Introductions ───────────────────────────────────────────────────

/** Who a host is, as it tells a paired phone. */
export interface HostCard {
  macId: string;
  macName: string;
  /** Its room on the relay, which is also its id there when it joins another host's room. */
  roomId: string;
  /** base64 X9.63 P-256 key-agreement public key. */
  agreeKey: string;
  relayUrl: string;
  channel?: "dev";
  /** A one-time relay invite the other host joins this host's room with. */
  invite: string;
  inviteExpiresAt: number;
}

/** Another host this one has been introduced to, for the phone and for Settings. */
export interface HostPeer {
  hostId: string;
  name: string;
  /** What that host may do here. */
  grants: HostGrant[];
  introducedAt: string;
  lastSeenAt?: string;
  online?: boolean;
}

export const INTRODUCTION_LIMITS = {
  /** How long a signed introduction, and the relay invites with it, are good for. */
  maxMs: 10 * 60_000,
  nameChars: 64,
  maxPeers: 12,
} as const;

/**
 * What the phone's Face ID key signs to introduce two hosts. Both cards are
 * in it, in a fixed order, so one signature serves both hosts and neither
 * can be swapped; each host puts its own identity in from its own records.
 */
export function introductionChallenge(parts: {
  deviceId: string;
  introductionId: string;
  hosts: readonly [IntroducedHost, IntroducedHost];
  grants: readonly HostGrant[];
  expiresAt: number;
}): string {
  const [a, b] = [...parts.hosts].sort((x, y) => (x.macId < y.macId ? -1 : x.macId > y.macId ? 1 : 0)) as [IntroducedHost, IntroducedHost];
  return [
    "feynest-introduce-peer-v1",
    parts.deviceId,
    parts.introductionId,
    ...[a, b].flatMap((h) => [h.macId, h.roomId, h.agreeKey, h.relayUrl]),
    cleanGrants(parts.grants).join(","),
    String(parts.expiresAt),
  ].join("\n");
}

export type IntroducedHost = Pick<HostCard, "macId" | "roomId" | "agreeKey" | "relayUrl">;

const ID = /^[A-Za-z0-9_-]{1,128}$/;
const RELAY_ID = /^[A-Za-z0-9_-]{43}$/;

export function isIntroductionId(raw: unknown): raw is string {
  return typeof raw === "string" && raw.length >= 16 && ID.test(raw);
}

/** One line, no control characters, and short: a name another machine chose. */
export function cleanHostName(raw: unknown): string {
  const name = typeof raw === "string" ? raw.replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim() : "";
  return name.slice(0, INTRODUCTION_LIMITS.nameChars) || "Mac";
}

/** A card checked field by field. Null if any part isn't what a host would send. */
export function cleanHostCard(raw: unknown): HostCard | null {
  if (!raw || typeof raw !== "object") return null;
  const c = raw as Record<string, unknown>;
  if (typeof c.macId !== "string" || !ID.test(c.macId)) return null;
  if (typeof c.roomId !== "string" || !RELAY_ID.test(c.roomId)) return null;
  if (typeof c.agreeKey !== "string" || !/^[A-Za-z0-9+/]{87}=$/.test(c.agreeKey)) return null;
  if (typeof c.relayUrl !== "string" || c.relayUrl.length > 300 || !/^https:\/\/[^\s/@]+(\/[^\s]*)?$/.test(c.relayUrl)) return null;
  if (typeof c.invite !== "string" || !/^[A-Za-z0-9_-]{16,128}$/.test(c.invite)) return null;
  if (typeof c.inviteExpiresAt !== "number" || !Number.isSafeInteger(c.inviteExpiresAt)) return null;
  return {
    macId: c.macId,
    macName: cleanHostName(c.macName),
    roomId: c.roomId,
    agreeKey: c.agreeKey,
    relayUrl: c.relayUrl,
    ...(c.channel === "dev" ? { channel: "dev" as const } : {}),
    invite: c.invite,
    inviteExpiresAt: c.inviteExpiresAt,
  };
}

// ── Remote hosts, as Desktop shows them ─────────────────────────────

/** Where something remote lives. Ids are only unique on their own host. */
export interface RemoteRef {
  hostId: string;
  workdeskId: string;
  /** A terminal, task or artifact there. */
  entityId?: string;
}

/** One string for a RemoteRef, for keys. Encoded, so no id can pose as another host's. */
export function remoteKey(ref: RemoteRef): string {
  return [ref.hostId, ref.workdeskId, ...(ref.entityId === undefined ? [] : [ref.entityId])].map(encodeURIComponent).join("/");
}

/**
 * connecting: reaching the relay. online: that host answers. asleep: the
 * relay answers but that host isn't there. offline: no way to the relay now.
 */
export type RemoteHostState = "connecting" | "online" | "asleep" | "offline";

export interface RemoteHost {
  hostId: string;
  name: string;
  channel?: "dev";
  state: RemoteHostState;
  lastSeenAt?: string;
  /** What this Desktop may do there, as that host says. Its own check is what counts. */
  grants: HostGrant[];
  /** As last heard. Kept while the host is away, never saved. */
  workdesks: MobileWorkdesk[];
  asks: MobileAsk[];
}

/** The commands Desktop may send to another host. Setup changes and Face ID actions aren't among them. */
export const REMOTE_COMMANDS = [
  "open_chat",
  "send",
  "interrupt",
  "start_chat",
  "spawn_agent",
  "answer_approval",
  "answer_question",
  "answer_task_request",
  "list_tasks",
  "get_task",
  "create_task",
  "start_task",
  "reply_task",
  "complete_task",
  "list_artifacts",
  "get_artifact_preview",
  "get_image",
  "get_usage",
] as const satisfies readonly MobileCommand["type"][];

export type RemoteCommand = Extract<MobileCommand, { type: (typeof REMOTE_COMMANDS)[number] }>;

/** The host's events passed on to the window as they come. Workdesks and asks travel in RemoteHost. */
export const REMOTE_EVENTS = [
  "thread",
  "thread_live",
  "activity",
  "turn_ended",
  "tasks",
  "task",
  "artifacts",
  "artifact_preview",
  "image",
  "image_missing",
  "usage_snapshot",
] as const satisfies readonly MobileEvent["type"][];

export type RemoteEvent = Extract<MobileEvent, { type: (typeof REMOTE_EVENTS)[number] }>;

export type RemoteResult = { ok: true } | { ok: false; refusal: MobileRefusal | "unknown_host" | "unreachable"; detail?: string };
