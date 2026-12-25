import type { LinkState } from "../link/macLink";
import type { MobileAsk, MobileThread, MobileWorkdesk } from "../../../../shared/mobile-protocol";

export const WATCH_SNAPSHOT_LIMIT = 16 * 1024;
export const WATCH_CAPS = { asks: 5, agents: 16, tasks: 8, questions: 3, options: 5, devices: 6, workdesks: 12 } as const;
export interface WatchQuestion { id: string; prompt: string; multiSelect: boolean; allowOther: boolean; options: { id: string; label: string; recommended?: boolean }[] }
export interface WatchAsk {
  kind: "question" | "approval"; terminalId: string; requestId: string; agentName: string; prompt: string;
  risky: boolean; onPhoneOnly: boolean; questions?: WatchQuestion[];
  options?: WatchQuestion["options"];
  /** The workdesk it's in: asks come from every workdesk on the active Mac. */
  workdeskId?: string; workdeskName?: string;
}
export type WatchBrand = "claude" | "codex" | "antigravity" | "opencode" | "shell" | "manager";
export type WatchAvatar = "her" | "her2" | "orb";
export interface WatchDevice {
  macId: string; name: string; online: boolean;
  workdesks: { workdeskId: string; name: string; working: number; needsYou: number }[];
}
export interface WatchSnapshotV1 {
  schemaVersion: 1; updatedAt: number; macId: string | null; macName: string; macOnline: boolean;
  workdeskId: string | null; workdeskName: string | null;
  counts: { working: number; needsYou: number; tasksNext: number };
  needsYou: WatchAsk[];
  agents: { terminalId: string; name: string; isManager: boolean; chat: boolean; running: boolean; status: "working" | "waiting" | "done" | "idle"; summary: string; brand?: WatchBrand; quiet?: boolean }[];
  tasks: { id: string; title: string; column: "needs" | "working" | "next" }[];
  companion: { name: string; live: boolean; muted: boolean; phase: string; caption: string; avatar?: WatchAvatar; notice?: string };
  /** Every paired Mac and its workdesks, the active Mac first. */
  devices?: WatchDevice[];
}
export type WatchVoice = { name?: string; avatar?: WatchAvatar; live: boolean; muted: boolean; phase: string; caption: { text: string } | null; notice?: string | null };
/** What a paired Mac needs to be listed: `macLink().getState().devices` fits. */
export interface WatchDeviceSource {
  macId: string; macName: string; displayName?: string; online: boolean;
  workdesks: readonly MobileWorkdesk[]; asks: readonly MobileAsk[];
}
/** Far more than fits on a wrist, so a very long reply costs nothing to clean. */
const SCRUB_LIMIT = 8000;
/** Code-point truncation avoids broken surrogate pairs. Route IDs are omitted, never truncated. */
function clipped(s: string, max: number): string {
  const chars = Array.from(s.replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim());
  return chars.length <= max ? chars.join("") : chars.slice(0, max - 1).join("") + "…";
}
/**
 * Markdown to plain words. The Mac sends replies cut short and often on one line, so a mark that never closes
 * goes too. Marks inside a word, a path or a glob (`snake_case`, `src/*.ts`) are not markdown and stay.
 */
function scrubMarkdown(raw: string): string {
  const text = raw.slice(0, SCRUB_LIMIT).replace(/[\ud800-\udbff]$/, "").replace(/\r\n?/g, "\n").replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, " ");
  const prose = text.replace(/```[\s\S]*?(?:```|$)/g, " ").replace(/^[ \t]*~~~[\s\S]*?(?:\n[ \t]*~~~|$(?![\s\S]))/gm, " ");
  // A message that's only code still says something.
  const source = prose.trim() ? prose : text.replace(/```[\w+-]*/g, " ");
  // Code keeps its own characters: set aside while the marks go, then put back.
  const code: string[] = [];
  const out = source
    .replace(/(`+)([^`]+)\1/g, (_, _ticks: string, inner: string) => `\u0000${code.push(inner) - 1}\u0000`)
    .replace(/^[ \t]*(?:[-*_][ \t]*){3,}$/gm, " ")
    .replace(/^[ \t]*\|?[ \t]*:?-{3,}[-:| \t]*$/gm, " ")
    .replace(/^[ \t]*(?:>[ \t]?)+/gm, "")
    .replace(/^[ \t]*[-*+•][ \t]+(?:\[[ xX]\][ \t]+)?/gm, "")
    .replace(/^[ \t]*#{1,6}[ \t]+/gm, "")
    .replace(/([ \t])#{2,6}[ \t]+/g, "$1")
    .replace(/!?\[([^\[\]\n]*)\]\((?:[^()\n]|\([^()\n]*\))*(?:\)|$)/gm, "$1")
    .replace(/(?<![\w/*.])(\*{1,3})(?=[^\s*/.])([^*\n]*[^\s*])\1(?![\w/*]|\.\w)/g, "$2")
    .replace(/(?<![\w/*.])(\*{2,3})(?=[^\s*/.])((?:[^\n](?!\*\*))*[^\n])\1(?![\w/*]|\.\w)/g, "$2")
    .replace(/(?<![\w/*.])(\*{1,3})(?=[^\s*/.])([^*\n]*[^\s*])\1(?![\w/*]|\.\w)/g, "$2")
    .replace(/(?<![\w/.])(_{1,3})(?=[^\s_])([^\n]*?[^\s_])\1(?![\w(]|\.\w)/g, "$2")
    .replace(/~~(?=\S)([^~\n]*)~~/g, "$1")
    .replace(/(^|[\s("'])\*{2,3}(?=[^\s*/.])/g, "$1");
  return out.replace(/\u0000(\d+)\u0000/g, (_, i: string) => code[Number(i)] ?? "").replace(/`/g, "");
}
/** Words for the wrist: no markdown, one line, at most `max` characters. */
export function watchText(s: string | undefined | null, max: number): string {
  return clipped(scrubMarkdown(s ?? ""), max);
}
/**
 * What an approval would do, as it is. It holds a real command or path, where `*`, `_` and `#` change the meaning,
 * so only backticks go, as quotes: the wrist must never show a different command from the one being allowed.
 */
export function watchCommandText(s: string | undefined | null, max: number): string {
  return clipped((s ?? "").replace(/`+/g, "'"), max);
}
const ordinal=(a:string,b:string)=>a<b?-1:a>b?1:0;
export const validWatchID = (s: unknown): s is string => typeof s === "string" && s.length > 0 && s.length <= 128 && !/[\u0000-\u001f\u007f]/.test(s);
/** UTF-8 JSON size, including escaped controls, without Node or platform imports. */
export function watchBytes(value: unknown): number { return unescape(encodeURIComponent(JSON.stringify(value))).length; }
export function watchThreads(link: LinkState, workdeskId = link.activeWorkdeskId): MobileThread[] {
  const wd = link.workdesks.find(w => w.workdeskId === workdeskId);
  const threads = [...(wd?.threads ?? [])];
  for (const m of link.managers.filter(m => m.workdeskId === workdeskId)) if (!threads.some(t => t.terminalId === m.terminalId)) threads.push({ ...m, isManager: true });
  return threads;
}
/** An open ask with the thread and the workdesk it's in. */
export interface PlacedAsk { ask: MobileAsk; thread: MobileThread; workdeskId: string; workdeskName: string }
/** Asks from every workdesk on this Mac, the active workdesk's first. One whose thread isn't known is left out. */
export function watchAsks(link: LinkState): PlacedAsk[] {
  const home = new Map<string, Omit<PlacedAsk, "ask">>();
  const desks = new Map<string, string>();
  for (const m of link.managers) desks.set(m.workdeskId, m.workdeskName);
  for (const w of link.workdesks) desks.set(w.workdeskId, w.name);
  for (const [workdeskId, workdeskName] of desks) for (const thread of watchThreads(link, workdeskId)) home.set(thread.terminalId, { thread, workdeskId, workdeskName });
  const placed = link.asks.flatMap(ask => { const at = home.get(ask.terminalId); return at ? [{ ask, ...at }] : []; });
  const here = (p: PlacedAsk) => p.workdeskId === link.activeWorkdeskId;
  return [...placed.filter(here), ...placed.filter(p => !here(p))];
}
/** Honest turn state matching mobile threadInboxModel: `running` is only whether the tab/process is open, `busy` is an active turn. */
export const isThreadWorking = (t: Pick<MobileThread, "chat" | "busy" | "terminalActivity">): boolean =>
  t.chat === false ? t.terminalActivity === "working" : t.busy;
const isThreadWaiting = (t: Pick<MobileThread, "chat" | "terminalActivity">): boolean =>
  t.chat === false && t.terminalActivity === "waiting";
const isWorking = isThreadWorking;
function brandOf(t: MobileThread): WatchBrand {
  if (t.isManager) return "manager";
  return t.agent === "claude" || t.agent === "codex" || t.agent === "antigravity" || t.agent === "opencode" ? t.agent : "shell";
}
/** The first `max`, always with the one that's open. */
function capKeeping<T>(items: T[], max: number, open: (item: T) => boolean): T[] {
  if (items.length <= max) return items;
  const head = items.slice(0, max), current = items.find(open);
  return !current || head.includes(current) ? head : [...head.slice(0, max - 1), current];
}
function watchDevices(devices: readonly WatchDeviceSource[], macId: string | null, workdeskId: string | null): WatchDevice[] {
  const known = devices.filter(d => validWatchID(d.macId));
  return [...known.filter(d => d.macId === macId), ...known.filter(d => d.macId !== macId)].slice(0, WATCH_CAPS.devices).map(d => ({
    macId: d.macId, name: watchText(d.displayName ?? d.macName, 32), online: d.online,
    workdesks: capKeeping(d.workdesks.filter(w => validWatchID(w.workdeskId)), WATCH_CAPS.workdesks, w => d.macId === macId && w.workdeskId === workdeskId).map(w => {
      const ids = new Set(w.threads.map(t => t.terminalId));
      return { workdeskId: w.workdeskId, name: watchText(w.name, 32), working: w.threads.filter(isWorking).length, needsYou: d.asks.filter(a => ids.has(a.terminalId)).length };
    })
  }));
}
/** Takes one workdesk off the list, from the last Mac up, never the open one. False when there's none to take. */
function dropWorkdesk(s: WatchSnapshotV1): boolean {
  for (const d of [...(s.devices ?? [])].reverse()) for (let i = d.workdesks.length - 1; i >= 0; i--)
    if (d.macId !== s.macId || d.workdesks[i].workdeskId !== s.workdeskId) { d.workdesks.splice(i, 1); return true; }
  return false;
}
/** `devices` is every paired Mac. Left out, it's read from the state itself, which has it when it covers all Macs. */
export function buildWatchSnapshot(link: LinkState | null, voice: WatchVoice | null, updatedAt: number, devices: readonly WatchDeviceSource[] = (link as { devices?: readonly WatchDeviceSource[] } | null)?.devices ?? []): WatchSnapshotV1 {
  const threads = link ? watchThreads(link) : [], asks = link ? watchAsks(link) : [];
  const waiting = new Set(asks.map(a => a.ask.terminalId));
  const waits = (t: MobileThread) => t.openAsks > 0 || waiting.has(t.terminalId) || isThreadWaiting(t);
  const macId = validWatchID(link?.paired?.macId) ? link!.paired!.macId : null;
  const paired = watchDevices(devices, macId, link?.activeWorkdeskId ?? null);
  const wd = link?.workdesks.find(w => w.workdeskId === link.activeWorkdeskId);
  const tasks = link?.tasksByWorkdesk[link.activeWorkdeskId ?? ""]?.items ?? [];
  const rank = (t: MobileThread) => t.isManager ? 0 : waits(t) ? 1 : isWorking(t) ? 2 : 3;
  const s: WatchSnapshotV1 = {
    schemaVersion: 1, updatedAt: Number.isFinite(updatedAt) ? updatedAt : 0,
    macId,
    macName: watchText(devices.find(d => d.macId === macId)?.displayName ?? link?.paired?.macName ?? "iPhone", 40), macOnline: !!link?.macOnline && link.connection.kind === "live",
    workdeskId: validWatchID(link?.activeWorkdeskId) ? link!.activeWorkdeskId : null, workdeskName: wd ? watchText(wd.name, 40) : null,
    counts: { working: threads.filter(isWorking).length, needsYou: asks.length, tasksNext: link?.tasksByWorkdesk[link.activeWorkdeskId ?? ""]?.loaded ? tasks.filter(t => t.column === "next").length : wd?.taskCounts.next ?? 0 },
    needsYou: asks.filter(p => validWatchID(p.ask.terminalId) && validWatchID(p.ask.requestId)).slice(0, WATCH_CAPS.asks).map(({ ask: a, thread, workdeskId, workdeskName }) => {
      const questions = a.kind === "question" && !a.secret ? a.questions.slice(0, WATCH_CAPS.questions).map(q => ({
        id: q.id, prompt: watchText(q.question, 120), multiSelect: q.multiSelect, allowOther: q.allowOther,
        options: (q.options ?? []).slice(0, WATCH_CAPS.options).map((o,i) => ({ id: `o${i}`, label: watchText(o.label, 60), recommended: !!o.recommended }))
      })) : undefined;
      const onPhoneOnly = a.kind === "question" && (a.secret || a.questions.length > WATCH_CAPS.questions || a.questions.some(q => !validWatchID(q.id) || (q.options?.length ?? 0) > WATCH_CAPS.options));
      return { kind: a.kind, terminalId: a.terminalId, requestId: a.requestId, agentName: watchText(thread.name || "Agent", 32),
        prompt: a.kind === "approval" ? watchCommandText(a.readBack, 120) : a.secret ? "Private question · answer on Mac" : watchText(a.questions[0]?.question, 120),
        risky: a.kind === "approval" && (a.risk !== null || !a.allowVia.includes("tap")), onPhoneOnly,
        ...(validWatchID(workdeskId) ? { workdeskId, workdeskName: watchText(workdeskName, 32) } : {}),
        ...(onPhoneOnly ? {} : questions ? { questions, options: questions[0]?.options ?? [] } : {}) };
    }),
    agents: threads.filter(t => validWatchID(t.terminalId)).sort((a,b) => rank(a)-rank(b) || ordinal(a.terminalId,b.terminalId)).slice(0,WATCH_CAPS.agents).map(t => ({
      terminalId:t.terminalId, name:watchText(t.name,32),isManager:t.isManager,chat:t.chat,running:isWorking(t),
      status:waits(t) ? "waiting" : isWorking(t) ? "working" : t.lastReply ? "done" : "idle",
      summary:watchText(t.terminalTool ?? t.lastReply,90),
      brand:brandOf(t),quiet:!t.isManager && !waits(t) && !isWorking(t)
    })),
    tasks: tasks.filter(t => validWatchID(t.id) && ["needs","working","next"].includes(t.column)).sort((a,b) => ["needs","working","next"].indexOf(a.column)-["needs","working","next"].indexOf(b.column) || ordinal(a.id,b.id)).slice(0,WATCH_CAPS.tasks).map(t => ({id:t.id,title:watchText(t.title,80),column:t.column as "needs"|"working"|"next"})),
    companion:{name:watchText(voice?.name ?? "Companion",32),live:!!voice?.live,muted:!!voice?.muted,phase:watchText(voice?.phase ?? "off",24),caption:watchText(voice?.caption?.text,160),...(voice?.avatar ? {avatar:voice.avatar} : {}),...(voice?.notice ? {notice:watchText(voice.notice,100)} : {})},
    ...(paired.length ? {devices:paired} : {})
  };
  // Reserve Needs You; discard lower-priority content deterministically if Unicode/IDs inflate JSON.
  while (watchBytes(s) >= WATCH_SNAPSHOT_LIMIT) {
    // The last agents are the quiet ones.
    if(s.agents.length > 8) s.agents.pop(); else if(s.tasks.length) s.tasks.pop(); else if(dropWorkdesk(s)) continue; else if(s.agents.length) s.agents.pop(); else if(s.needsYou.length) s.needsYou.pop(); else throw new Error("Watch snapshot envelope exceeds budget");
  }
  return s;
}
