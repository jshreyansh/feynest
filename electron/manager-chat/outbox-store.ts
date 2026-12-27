import type { ChatAttachment } from "../../shared/chat-events";
import type { ChatQueuedMessage } from "../../shared/chat-outbox";
import { chatStateFile } from "./chat-state-file";

/** A message in the outbox. `host`: Feynest's own (a wake, a wire), not the person's, so it isn't listed as theirs. */
export interface OutboxItem extends ChatQueuedMessage {
  host?: true;
  /** How often its words had been said here before it was handed over (see ChatOutbox.settle). */
  before?: number;
}

export interface OutboxState {
  /** Waiting, next first. */
  items: OutboxItem[];
  /** With the agent's process, but nothing shows yet that it was read. */
  handed: OutboxItem[];
  paused?: "stopped" | "failed";
  waitUntil?: string;
  /** Ids accepted lately, so a phone sending one again doesn't say it twice. */
  recent: string[];
}

export interface ChatOutboxStore {
  get(terminalId: string): OutboxState | null;
  /** Throws when it can't be saved. */
  set(terminalId: string, state: OutboxState): void;
  delete(terminalId: string): void;
}

const MAX_SAVED_PREVIEW = 60_000;

export function chatOutboxStore(file: string, log: (line: string) => void): ChatOutboxStore {
  const store = chatStateFile<OutboxState>({
    file,
    what: "chat outbox",
    log,
    parse,
    spare: (s) => s.items.length === 0 && s.handed.length === 0,
  });
  const saved = (item: OutboxItem): OutboxItem => ({
    ...item,
    // A big picture's preview is made again from the file.
    ...(item.attachments ? { attachments: item.attachments.map(({ preview, ...a }) => ({ ...a, ...(preview && preview.length <= MAX_SAVED_PREVIEW ? { preview } : {}) })) } : {}),
  });
  return {
    get: store.get,
    set: (id, state) => store.set(id, { ...state, items: state.items.map(saved), handed: state.handed.map(saved), recent: [...state.recent] }),
    delete: store.delete,
  };
}

function parse(value: unknown): OutboxState | null {
  if (!value || typeof value !== "object") return null;
  const v = value as Record<string, unknown>;
  const items = (list: unknown) => (Array.isArray(list) ? list.filter(isItem) : []);
  return {
    items: items(v.items),
    handed: items(v.handed),
    ...(v.paused === "stopped" || v.paused === "failed" ? { paused: v.paused } : {}),
    ...(typeof v.waitUntil === "string" && Number.isFinite(Date.parse(v.waitUntil)) ? { waitUntil: v.waitUntil } : {}),
    recent: Array.isArray(v.recent) ? v.recent.filter((id): id is string => typeof id === "string") : [],
  };
}

function isItem(value: unknown): value is OutboxItem {
  if (!value || typeof value !== "object") return false;
  const m = value as OutboxItem;
  return typeof m.id === "string" && typeof m.text === "string" && typeof m.at === "string" && (m.when === "next" || m.when === "after") &&
    (m.attachments === undefined || (Array.isArray(m.attachments) && m.attachments.every(isAttachment)));
}

function isAttachment(value: unknown): value is ChatAttachment {
  const a = value as ChatAttachment | null;
  return !!a && typeof a === "object" && typeof a.name === "string" && typeof a.path === "string" && (a.kind === "image" || a.kind === "file");
}
