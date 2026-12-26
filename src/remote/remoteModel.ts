import type { HostGrant, RemoteEvent, RemoteHost, RemoteRef } from "../../shared/host-protocol";
import { remoteKey } from "../../shared/host-protocol";
import type { MobileActivity, MobileArtifactSummary, MobileAsk, MobileTaskDetail, MobileTaskSummary, MobileThread, MobileThreadMessage, MobileWorkdesk } from "../../shared/mobile-protocol";
import { parseTaskAskId } from "../../shared/mobile-protocol";

/**
 * What the window knows about other hosts' workdesks (multi-machine Phase 2b).
 *
 * Their host owns them. Here is only what it last said, held while it shows:
 * nothing is saved, and nothing goes into this Mac's own workdesk, task or
 * chat stores. Everything is found by (hostId, workdeskId, entityId), since an
 * id only means something on its own host.
 */

export type RemoteTab = "chat" | "agents" | "tasks" | "artifacts";

export interface RemoteChat {
  ref: RemoteRef & { entityId: string };
  messages: MobileThreadMessage[];
  running: boolean;
  activity: MobileActivity | null;
  /** The host has sent the conversation at least once. */
  loaded: boolean;
}

export type RemotePreview = { state: "loading" } | { state: "missing" } | { state: "ready"; markdown?: string; image?: string };

/** The one remote workdesk on screen. */
export interface RemoteOpen {
  ref: RemoteRef;
  tab: RemoteTab;
  chat: RemoteChat | null;
  tasks: MobileTaskSummary[] | null;
  task: { ref: RemoteRef & { entityId: string }; detail: MobileTaskDetail | null } | null;
  artifacts: MobileArtifactSummary[] | null;
  artifact: { ref: RemoteRef & { entityId: string }; preview: RemotePreview } | null;
}

export function openRemote(ref: RemoteRef, tab: RemoteTab = "chat"): RemoteOpen {
  return { ref: { hostId: ref.hostId, workdeskId: ref.workdeskId }, tab, chat: null, tasks: null, task: null, artifacts: null, artifact: null };
}

export function openRemoteChat(open: RemoteOpen, terminalId: string): RemoteOpen {
  const ref = { ...open.ref, entityId: terminalId };
  if (open.chat && remoteKey(open.chat.ref) === remoteKey(ref)) return { ...open, tab: "chat" };
  return { ...open, tab: "chat", chat: { ref, messages: [], running: false, activity: null, loaded: false } };
}

export function findWorkdesk(hosts: readonly RemoteHost[], ref: RemoteRef): { host: RemoteHost; workdesk: MobileWorkdesk } | null {
  const host = hosts.find((h) => h.hostId === ref.hostId);
  const workdesk = host?.workdesks.find((w) => w.workdeskId === ref.workdeskId);
  return host && workdesk ? { host, workdesk } : null;
}

/** The chat a workdesk opens on: its manager's, else the first that can be read. */
export function firstChat(workdesk: MobileWorkdesk): MobileThread | null {
  const chats = workdesk.threads.filter((t) => t.chat);
  return chats.find((t) => t.terminalId === workdesk.managerId) ?? chats.find((t) => t.isManager) ?? chats[0] ?? null;
}

/** What a host's agents ask in one workdesk, or in one of its chats. */
export function asksIn(host: RemoteHost, workdesk: MobileWorkdesk, terminalId?: string): MobileAsk[] {
  const here = new Set(workdesk.threads.map((t) => t.terminalId));
  return host.asks.filter((ask) => {
    if (terminalId !== undefined) return ask.terminalId === terminalId;
    const task = parseTaskAskId(ask.requestId);
    return task ? task.workdeskId === workdesk.workdeskId : here.has(ask.terminalId);
  });
}

/** Whether something may be done there now: the host is awake, and lets this Mac. The host checks again. */
export function canThere(host: Pick<RemoteHost, "state" | "grants">, grant: HostGrant): boolean {
  return host.state === "online" && host.grants.includes(grant);
}

/** The message being written replaces its earlier version; a new one goes last. */
export function withLive(messages: readonly MobileThreadMessage[], next: MobileThreadMessage): MobileThreadMessage[] {
  const at = messages.findIndex((m) => m.id === next.id);
  return at < 0 ? [...messages, next] : messages.map((m, i) => (i === at ? next : m));
}

/** What a host said, applied to what's open. Anything about another host, workdesk or chat leaves it alone. */
export function applyRemoteEvent(open: RemoteOpen | null, hostId: string, event: RemoteEvent): RemoteOpen | null {
  if (!open || open.ref.hostId !== hostId) return open;
  if ("terminalId" in event) {
    const chat = open.chat;
    if (!chat || chat.ref.entityId !== event.terminalId) return open;
    switch (event.type) {
      case "thread":
        return { ...open, chat: { ...chat, messages: event.messages, running: event.running, activity: event.activity, loaded: true } };
      case "thread_live":
        // Before the conversation itself has come, one message would pass for all of it.
        return chat.loaded ? { ...open, chat: { ...chat, messages: withLive(chat.messages, event.message), running: event.running } } : open;
      case "activity":
        return { ...open, chat: { ...chat, activity: event.activity } };
      case "turn_ended":
        return { ...open, chat: { ...chat, running: false } };
      default:
        return open;
    }
  }
  if (event.type === "usage_snapshot") return open;
  if (event.workdeskId !== open.ref.workdeskId) return open;
  switch (event.type) {
    case "tasks":
      return { ...open, tasks: event.tasks };
    case "task":
      return {
        ...open,
        tasks: open.tasks?.map((t) => (t.id === event.task.id ? event.task : t)) ?? null,
        task: open.task?.ref.entityId === event.task.id ? { ...open.task, detail: event.task } : open.task,
      };
    case "artifacts":
      return { ...open, artifacts: event.artifacts };
    case "artifact_preview": {
      if (open.artifact?.ref.entityId !== event.key) return open;
      const image = event.data && event.mime && /^image\/(jpeg|png|webp)$/.test(event.mime) ? `data:${event.mime};base64,${event.data}` : undefined;
      const preview: RemotePreview = event.missing || (!image && !event.markdown) ? { state: "missing" } : { state: "ready", ...(event.markdown ? { markdown: event.markdown } : {}), ...(image ? { image } : {}) };
      return { ...open, artifact: { ...open.artifact, preview } };
    }
    default:
      return open;
  }
}

/** After the hosts changed: a workdesk whose host is gone, or that it no longer shares, isn't kept open. */
export function keepOpen(open: RemoteOpen | null, hosts: readonly RemoteHost[]): RemoteOpen | null {
  if (!open) return null;
  const host = hosts.find((h) => h.hostId === open.ref.hostId);
  if (!host) return null;
  // Until it has said what it shares, there is nothing to go by.
  if (host.state !== "online") return open;
  if (!host.grants.includes("view")) return null;
  return host.workdesks.length === 0 || findWorkdesk(hosts, open.ref) ? open : null;
}
