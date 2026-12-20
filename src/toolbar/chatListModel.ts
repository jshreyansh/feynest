import type { ChatTranscript } from "../../shared/chat-transcript";
import type { CanvasTerminalItem } from "../components/sessionPanelModel";
import { filterChatHistory, typedText, type ChatHistoryEntry } from "./chatHistoryModel";
import { filterLiveTerminals } from "./liveSessionsModel";
import { settingsView } from "./chat/composerSettingsModel";

/**
 * The list beside the open chat: every chat on the workdesk, grouped by
 * folder. Live ones first (running, needing you, idle), then finished
 * sessions from the history index. Pure, so it's tested without a DOM.
 */

export interface ChatListSource {
  id: string;
  name: string;
  path: string;
  /** Every worktree's path: history records the directory a session ran in. */
  worktreePaths: readonly string[];
}

export interface ChatListFolder {
  key: string;
  name: string;
  /** For the folder's tooltip. */
  path: string;
  live: CanvasTerminalItem[];
  past: ChatHistoryEntry[];
}

function baseName(path: string): string {
  return path.split(/[\\/]/).filter(Boolean).pop() ?? path;
}

export function buildChatList(
  folders: readonly ChatListSource[],
  live: readonly CanvasTerminalItem[],
  past: readonly ChatHistoryEntry[],
  options: {
    /** Terminals not listed: the manager (pinned above), plain shells. */
    hidden?: ReadonlySet<string>;
    query?: string;
    /** Keep the workdesk's folders with nothing in them (the navigator lists every folder). */
    keepEmpty?: boolean;
  } = {},
): ChatListFolder[] {
  const query = options.query?.trim() ?? "";
  const shown = filterLiveTerminals(
    live.filter((item) => !options.hidden?.has(item.terminalId)),
    query,
  );
  // A session that is still running is listed once, as the live row.
  const running = new Set(live.map((item) => item.sessionId).filter(Boolean));
  const finished = filterChatHistory(
    past.filter((entry) => !running.has(entry.sessionId)),
    query,
  ).sort((a, b) => Date.parse(b.lastActivityAt) - Date.parse(a.lastActivityAt));

  const out: ChatListFolder[] = folders.map((folder) => ({
    key: folder.id,
    name: folder.name,
    path: folder.path,
    live: shown.filter((item) => item.projectId === folder.id),
    past: [],
  }));
  const byDir = new Map<string, ChatListFolder>();
  folders.forEach((folder, i) => {
    byDir.set(folder.path, out[i]);
    for (const dir of folder.worktreePaths) byDir.set(dir, out[i]);
  });
  // Some agents record a bare folder name instead of its path.
  const byName = new Map<string, ChatListFolder>();
  folders.forEach((folder, i) => {
    if (!byName.has(folder.name)) byName.set(folder.name, out[i]);
  });
  for (const entry of finished) {
    let folder = byDir.get(entry.projectDir) ?? (/[\\/]/.test(entry.projectDir) ? undefined : byName.get(entry.projectDir));
    if (!folder) {
      // History from a directory that's no longer a folder here.
      folder = { key: entry.projectDir, name: baseName(entry.projectDir), path: entry.projectDir, live: [], past: [] };
      byDir.set(entry.projectDir, folder);
      out.push(folder);
    }
    folder.past.push(entry);
  }
  const kept = new Set(options.keepEmpty && !query ? folders.map((f) => f.id) : []);
  return out.filter((folder) => kept.has(folder.key) || folder.live.length > 0 || folder.past.length > 0);
}

/** A folder's chats, the ones that need you first, then those running, then the rest. */
export function orderLive<T extends { state: CanvasTerminalItem["state"] }>(items: readonly T[]): T[] {
  const rank = (s: CanvasTerminalItem["state"]) => (s === "attention" ? 0 : s === "active" ? 1 : 2);
  return [...items].sort((a, b) => rank(a.state) - rank(b.state));
}

/**
 * Splits a folder's live chats into starred (pinned on top in their stable
 * order — never jumping when agent state changes) and unstarred (ordered with
 * `orderLive`, preserving today's ordering).
 */
export function partitionStarredLive<
  T extends { state: CanvasTerminalItem["state"]; starred?: boolean },
>(items: readonly T[]): { starred: T[]; rest: T[] } {
  const starred: T[] = [];
  const rest: T[] = [];
  for (const item of items) {
    if (item.starred) starred.push(item);
    else rest.push(item);
  }
  return { starred, rest: orderLive(rest) };
}

/** The dot on a folder's row: amber if anything in it needs you, else green while something runs. */
export function folderDot(live: readonly { state: CanvasTerminalItem["state"] }[]): "need" | "run" | null {
  if (live.some((i) => i.state === "attention")) return "need";
  if (live.some((i) => i.state === "active")) return "run";
  return null;
}

/** The dot on a live row: running, needs you, or nothing to say. */
export function liveDot(state: CanvasTerminalItem["state"]): "run" | "need" | null {
  if (state === "attention") return "need";
  if (state === "active") return "run";
  return null;
}

/** One search result: a chat on this workdesk, live or finished, with where it lives. */
export type ChatSearchHit =
  | { kind: "live"; item: CanvasTerminalItem; title: string; folder: string }
  | { kind: "past"; entry: ChatHistoryEntry; title: string; folder: string };

function queryWords(query: string): string[] {
  return query.toLowerCase().split(/\s+/).filter(Boolean);
}

/**
 * Searching the list: one flat list of chats, live ones first (needing
 * you, then running), then finished ones newest first. A chat matches on
 * what the row shows (its title) and the first message someone typed;
 * never its folder or agent name, nor a manager's briefing.
 */
export function searchChats(
  folders: readonly ChatListSource[],
  live: readonly CanvasTerminalItem[],
  past: readonly ChatHistoryEntry[],
  options: { query: string; hidden?: ReadonlySet<string>; pastTitle: (entry: ChatHistoryEntry) => string },
): ChatSearchHit[] {
  const words = queryWords(options.query);
  if (words.length === 0) return [];
  const matches = (...texts: string[]) => {
    const hay = texts.join(" ").toLowerCase();
    return words.every((w) => hay.includes(w));
  };
  const byDir = new Map<string, string>();
  for (const f of folders) {
    byDir.set(f.path, f.name);
    for (const dir of f.worktreePaths) byDir.set(dir, f.name);
  }
  const running = new Set(live.map((item) => item.sessionId).filter(Boolean));

  const liveHits: ChatSearchHit[] = orderLive(live.filter((item) => !options.hidden?.has(item.terminalId) && matches(item.title))).map((item) => ({
    kind: "live",
    item,
    title: item.title,
    folder: item.projectName,
  }));
  const pastHits: ChatSearchHit[] = past
    .filter((entry) => !running.has(entry.sessionId))
    .map((entry) => ({ entry, title: options.pastTitle(entry) }))
    .filter(({ entry, title }) => matches(title, typedText(entry.firstPrompt)))
    .sort((a, b) => Date.parse(b.entry.lastActivityAt) - Date.parse(a.entry.lastActivityAt))
    .map(({ entry, title }) => ({ kind: "past", entry, title, folder: byDir.get(entry.projectDir) ?? baseName(entry.projectDir) }));
  return [...liveHits, ...pastHits];
}

/** Where the query's words fall in a title, merged and in order, to highlight them. */
export function matchRanges(text: string, query: string): [number, number][] {
  const lower = text.toLowerCase();
  const ranges: [number, number][] = [];
  for (const word of queryWords(query)) {
    for (let i = lower.indexOf(word); i !== -1; i = lower.indexOf(word, i + word.length)) ranges.push([i, i + word.length]);
  }
  ranges.sort((a, b) => a[0] - b[0]);
  const merged: [number, number][] = [];
  for (const r of ranges) {
    const last = merged[merged.length - 1];
    if (last && r[0] <= last[1]) last[1] = Math.max(last[1], r[1]);
    else merged.push([...r]);
  }
  return merged;
}


/** Status stays meaningful after a completed chat has been read. */
export function liveStatus(
  item: Pick<CanvasTerminalItem, "state" | "activityAt">,
  openedAt?: number,
): "need" | "run" | "done" | "unread" | null {
  if (item.state === "attention") return "need";
  if (item.state === "active") return "run";
  const activity = Date.parse(item.activityAt ?? "");
  if (Number.isFinite(activity) && activity > (openedAt ?? 0)) return "unread";
  return item.state === "done" ? "done" : null;
}

const OPENED_KEY = "feynest.nav.chatOpened.v1";
export function loadChatOpened(): Record<string, number> {
  try {
    const value: unknown = JSON.parse(globalThis.localStorage?.getItem(OPENED_KEY) ?? "{}");
    if (!value || typeof value !== "object" || Array.isArray(value)) return {};
    return Object.fromEntries(Object.entries(value).filter(([, at]) => typeof at === "number" && Number.isFinite(at) && at >= 0));
  } catch { return {}; }
}
export function saveChatOpened(value: Record<string, number>): void {
  try { globalThis.localStorage?.setItem(OPENED_KEY, JSON.stringify(value)); } catch { /* Keep stamps for this run if storage is unavailable. */ }
}

/** Compact relative time for thread tiles: "now", "2m", "3h", "Fri", or "Dec 12". */
export function threadAge(iso: string | undefined, nowMs = Date.now()): string {
  if (!iso) return "";
  const at = Date.parse(iso);
  if (!Number.isFinite(at)) return "";
  const diffMs = Math.max(0, nowMs - at);
  const mins = Math.floor(diffMs / 60_000);
  if (mins < 1) return "now";
  if (mins < 60) return `${mins}m`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return `${hours}h`;
  const d = new Date(at);
  if (diffMs < 7 * 86_400_000) return d.toLocaleDateString([], { weekday: "short" });
  return d.toLocaleDateString([], { month: "short", day: "numeric" });
}

/** Formats a raw model id into a concise display label for a thread tile. */
export function formatShortModel(raw: string | null | undefined): string | null {
  if (!raw) return null;
  let s = raw.trim();
  if (!s) return null;
  // Strip provider prefixes like "anthropic/", "openai/", "google/"
  const slash = s.lastIndexOf("/");
  if (slash >= 0 && slash < s.length - 1) s = s.slice(slash + 1);
  // Strip trailing date stamps like -20250929 or @20250929
  s = s.replace(/[-@]\d{8}$/, "");
  const claude = s.match(/^claude-(opus|sonnet|haiku)-(\d+)(?:[-.](\d+))?/i);
  if (claude) {
    const family = claude[1][0].toUpperCase() + claude[1].slice(1).toLowerCase();
    const ver = claude[3] ? `${claude[2]}.${claude[3]}` : claude[2];
    return `${family} ${ver}`;
  }
  const gpt = s.match(/^gpt-([\d.]+)(?:-(.+))?$/i);
  if (gpt) {
    const tail = gpt[2]
      ? ` ${gpt[2].split("-").map((w) => w[0].toUpperCase() + w.slice(1)).join(" ")}`
      : "";
    return `GPT-${gpt[1]}${tail}`;
  }
  const gemini = s.match(/^gemini-([\d.]+)-([a-z]+)(?:-([a-z]+))?/i);
  if (gemini) {
    const tier = gemini[2][0].toUpperCase() + gemini[2].slice(1).toLowerCase();
    const extra = gemini[3] && gemini[3].toLowerCase() !== "preview" ? ` ${gemini[3][0].toUpperCase() + gemini[3].slice(1).toLowerCase()}` : "";
    return `Gemini ${gemini[1]} ${tier}${extra}`;
  }
  return s;
}

/** Resolves the concise model (or fallback agent) label shown on a thread tile's second line. */
export function threadModelLabel(input: {
  transcript?: Pick<ChatTranscript, "capabilities" | "settings" | "model"> | null;
  fallbackAgent?: string | null;
}): string {
  const { transcript, fallbackAgent } = input;
  if (transcript) {
    const view = settingsView(transcript);
    const activeId = transcript.model ?? transcript.settings.model ?? null;
    if (activeId) {
      const matched = view?.models.find((m) => m.id === activeId);
      if (matched) return matched.short || matched.label;
      const formatted = formatShortModel(activeId);
      if (formatted) return formatted;
    }
    if (view?.model) return view.model.short || view.model.label;
  }
  return fallbackAgent?.trim() || "";
}

/** Last meaningful assistant (or user) text line from a live transcript, for thread tile previews. */
export function threadLastSnippet(transcript?: Pick<ChatTranscript, "messages"> | null, max = 96): string | null {
  if (!transcript?.messages?.length) return null;
  for (let i = transcript.messages.length - 1; i >= 0; i--) {
    const m = transcript.messages[i];
    let raw = "";
    if (m.role === "assistant") {
      raw = m.parts
        .filter((p): p is Extract<(typeof m.parts)[number], { type: "text" }> => p.type === "text" && typeof p.text === "string")
        .map((p) => p.text)
        .join(" ");
    } else if (m.role === "user") {
      raw = m.text;
    }
    const clean = raw.replace(/\s+/g, " ").trim();
    if (clean) return clean.length <= max ? clean : `${clean.slice(0, max - 1)}…`;
  }
  return null;
}

/** Resolves the best last-activity ISO timestamp for a live thread. */
export function threadLastActivityAt(
  activityAt: string | undefined,
  transcript?: Pick<ChatTranscript, "messages"> | null,
): string | undefined {
  if (activityAt) return activityAt;
  if (!transcript?.messages?.length) return undefined;
  for (let i = transcript.messages.length - 1; i >= 0; i--) {
    const m = transcript.messages[i];
    if ("at" in m && typeof m.at === "string" && m.at) return m.at;
  }
  return undefined;
}
