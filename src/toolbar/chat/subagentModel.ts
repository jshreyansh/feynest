import { isSubagentActive, type SubagentRun } from "../../../shared/chat-subagents";
import type { ChatJob } from "../../../shared/chat-jobs";
import type { ChatTranscript } from "../../../shared/chat-transcript";

/**
 * What the chat, the tray and the inspector say about subagents, worked out
 * once so the three can't disagree.
 *
 * Subagents work inside the conversation that started them. Workers have
 * their own tile and chat, and live in chatWorkModel.
 */

export type SubagentRuns = Readonly<Record<string, SubagentRun>>;

/** One word for where a run is. `needs_you` only when there's an ask of its own to answer. */
export type SubagentPhase = "queued" | "working" | "waiting" | "needs_you" | "done" | "failed" | "stopped" | "lost";

export function phaseOf(run: SubagentRun): SubagentPhase {
  if (run.attention && isSubagentActive(run.state)) return "needs_you";
  switch (run.state) {
    case "queued": return "queued";
    case "running": return "working";
    case "waiting":
    case "blocked": return "waiting";
    case "completed": return "done";
    case "failed": return "failed";
    case "cancelled": return "stopped";
    default: return "lost";
  }
}

export const isLivePhase = (p: SubagentPhase): boolean => p === "queued" || p === "working" || p === "waiting" || p === "needs_you";
/** What stays in sight however a group is folded. */
export const staysInSight = (run: SubagentRun): boolean => {
  const phase = phaseOf(run);
  return phase === "failed" || phase === "needs_you";
};

export interface SubagentTally {
  total: number;
  /** At it, or queued to be: everything live that isn't asking you something. */
  running: number;
  needsYou: number;
  finished: number;
  failed: number;
  stopped: number;
  lost: number;
}

export function tallyOf(runs: readonly SubagentRun[]): SubagentTally {
  const tally: SubagentTally = { total: runs.length, running: 0, needsYou: 0, finished: 0, failed: 0, stopped: 0, lost: 0 };
  for (const run of runs) {
    const phase = phaseOf(run);
    if (phase === "needs_you") tally.needsYou++;
    else if (phase === "done") tally.finished++;
    else if (phase === "failed") tally.failed++;
    else if (phase === "stopped") tally.stopped++;
    else if (phase === "lost") tally.lost++;
    else tally.running++;
  }
  return tally;
}

const at = (iso: string | undefined): number | null => {
  const ms = iso ? Date.parse(iso) : NaN;
  return Number.isFinite(ms) ? ms : null;
};

/** How long it has run, or ran. Null when nobody said. A lost run stops counting when it was last seen. */
export function elapsedOf(run: SubagentRun, now: number): number | null {
  const from = at(run.startedAt);
  const live = isSubagentActive(run.state);
  const to = live ? now : (at(run.endedAt) ?? (run.state === "unknown" ? at(run.observedAt) : null));
  if (from !== null && to !== null) return Math.max(0, to - from);
  return !live && run.usage?.scope === "run" ? (run.usage.durationMs ?? null) : null;
}

/** A group took as long as its first start to its last end. */
export function elapsedOfGroup(runs: readonly SubagentRun[], now: number): number | null {
  if (runs.length === 1) return elapsedOf(runs[0], now);
  let from: number | null = null;
  let to: number | null = null;
  for (const run of runs) {
    const start = at(run.startedAt);
    const ran = elapsedOf(run, now);
    if (start === null || ran === null) continue;
    from = from === null ? start : Math.min(from, start);
    to = to === null ? start + ran : Math.max(to, start + ran);
  }
  return from !== null && to !== null ? to - from : null;
}

/** "0:18", "12:04", "1:02:09". */
export function clock(ms: number): string {
  const s = Math.floor(Math.max(0, ms) / 1000);
  const two = (n: number) => String(n).padStart(2, "0");
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  return h > 0 ? `${h}:${two(m)}:${two(s % 60)}` : `${m}:${two(s % 60)}`;
}

/** The first line with words in it, without markdown marks. */
export function firstLine(text: string | undefined, max = 160): string {
  const line = (text ?? "")
    .split("\n")
    .map((l) => l.replace(/^[\s#>*-]+|[*`_]{1,3}/g, "").trim())
    .find(Boolean);
  if (!line) return "";
  return line.length > max ? `${line.slice(0, max - 1).trimEnd()}…` : line;
}

export interface SubagentWords {
  queued: string;
  thinking: string;
  waiting: string;
  asks: { question: string; approval: string };
  done: string;
  failed: string;
  stopped: string;
  lost: string;
}

/**
 * What a run is doing, or came to, in a few words. Only what was seen: with
 * no action reported, it says it's thinking rather than guess.
 */
export function activityOf(run: SubagentRun, words: SubagentWords): string {
  switch (phaseOf(run)) {
    case "needs_you": return words.asks[run.attention?.kind ?? "question"];
    case "queued": return words.queued;
    case "working": return run.headline?.trim() || words.thinking;
    case "waiting": return run.headline?.trim() || words.waiting;
    case "failed": return firstLine(run.error) || words.failed;
    case "done": return firstLine(run.result?.text) || words.done;
    case "stopped": return words.stopped;
    default: return words.lost;
  }
}

// ── Where a run shows in the conversation ───────────────────────────────────

export interface PartLike {
  type: string;
  toolName?: string;
  toolCallId?: string;
  args?: Record<string, unknown>;
  result?: unknown;
  isError?: boolean;
  artifact?: { status?: string; subagentSteps?: number };
}

/** Which tool call started which runs. The same object until a run starts, so a run's progress redraws only its own row. */
export interface SubagentIndex {
  byCall: ReadonlyMap<string, readonly string[]>;
  groupOf: ReadonlyMap<string, string>;
}

export const NO_SUBAGENTS: SubagentIndex = { byCall: new Map(), groupOf: new Map() };

/** A run started by the conversation itself. One a subagent started shows in that subagent's inspector. */
export const isTopLevel = (run: SubagentRun): boolean => !run.parent?.subagentRunId;

/** In the order they were started. */
export function inSpawnOrder(runs: SubagentRuns | undefined): SubagentRun[] {
  return Object.values(runs ?? {})
    .map((run, n) => ({ run, n, from: at(run.startedAt) }))
    .sort((a, b) => (a.from !== null && b.from !== null && a.from !== b.from ? a.from - b.from : a.n - b.n))
    .map(({ run }) => run);
}

export function indexSubagents(runs: SubagentRuns | undefined): SubagentIndex {
  const byCall = new Map<string, string[]>();
  const groupOf = new Map<string, string>();
  for (const run of inSpawnOrder(runs)) {
    if (!isTopLevel(run)) continue;
    if (run.groupId) groupOf.set(run.id, run.groupId);
    const call = run.parent.toolCallId ?? run.native?.spawnCallId;
    if (call) byCall.set(call, [...(byCall.get(call) ?? []), run.id]);
  }
  return byCall.size === 0 && groupOf.size === 0 ? NO_SUBAGENTS : { byCall, groupOf };
}

/** Changes only when the index would. */
export function indexKey(runs: SubagentRuns | undefined): string {
  let key = "";
  for (const run of inSpawnOrder(runs)) if (isTopLevel(run)) key += `${run.id}|${run.parent?.toolCallId ?? run.native?.spawnCallId ?? ""}|${run.groupId ?? ""}\n`;
  return key;
}

const SPAWN_TOOLS = new Set(["agent", "task", "spawnagent", "invokesubagent", "startsubagent"]);

/** A call to the provider's own "start a subagent" tool. Feynest's tools start workers, so they never count. */
export function isSpawnTool(part: PartLike): boolean {
  if (part.type !== "tool-call" || !part.toolName || part.toolName.startsWith("mcp__")) return false;
  if (!SPAWN_TOOLS.has(part.toolName.toLowerCase().replace(/[^a-z]/g, ""))) return false;
  return spawnBrief(part.args) !== "" || spawnTitle(part.args) !== "";
}

const word = (args: Record<string, unknown> | undefined, keys: readonly string[]): string => {
  for (const key of keys) {
    const value = args?.[key];
    if (typeof value === "string" && value.trim()) return value.trim();
  }
  return "";
};
const spawnBrief = (args: Record<string, unknown> | undefined) => word(args, ["prompt", "message", "Prompt", "instructions"]);
const spawnTitle = (args: Record<string, unknown> | undefined) => word(args, ["description", "title", "name", "Role"]);

const resultText = (result: unknown): string => (typeof result === "string" ? result : result === undefined || result === null ? "" : JSON.stringify(result, null, 2));

/**
 * A subagent we only know from the call that started it (an older chat, or a
 * provider that reports nothing more). A background one's call returns as soon
 * as it's off, so what became of it is unknown and says so.
 */
export function runFromCall(part: PartLike, chatId: string | null): SubagentRun {
  const id = `call:${part.toolCallId ?? ""}`;
  const status = part.artifact?.status ?? (part.isError ? "error" : part.result !== undefined ? "done" : "running");
  const text = resultText(part.result);
  const background = part.args?.run_in_background === true || /^async agent launched/i.test(text.trim());
  const brief = spawnBrief(part.args);
  const state = status === "error" ? "failed" : status === "running" ? "running" : background ? "unknown" : "completed";
  return {
    id,
    subagentId: id,
    chatId: chatId ?? "",
    provider: "claude",
    parent: { toolCallId: part.toolCallId },
    title: spawnTitle(part.args) || firstLine(brief, 60),
    role: word(part.args, ["subagent_type", "agent_type"]) || undefined,
    model: word(part.args, ["model"]) || undefined,
    brief: brief || undefined,
    background: background ? true : null,
    state,
    observedAt: "",
    result: state === "completed" && text ? { text, complete: true } : undefined,
    error: state === "failed" ? text || undefined : undefined,
    usage: part.artifact?.subagentSteps ? { toolCalls: part.artifact.subagentSteps, scope: "run" } : undefined,
    observation: { source: "stream", live: status === "running", trace: "unavailable" },
    capabilities: { stop: false, message: false, fullTrace: false },
  };
}

export const isSubagentPart = (part: PartLike, index: SubagentIndex): boolean =>
  part.type === "tool-call" && ((part.toolCallId !== undefined && index.byCall.has(part.toolCallId)) || isSpawnTool(part));

/** The parts one place in the thread stands for: the first draws them all, the rest draw nothing. */
export interface SubagentPlace {
  leads: boolean;
  /** The parts' indices, in order; only on the one that leads. */
  parts: readonly number[];
}

/**
 * One place per batch of a message's subagents: those the provider grouped,
 * else those started by calls right next to each other. Never by how close in
 * time they started.
 */
export function placeSubagents(parts: readonly PartLike[], index: SubagentIndex): ReadonlyMap<number, SubagentPlace> {
  const batches: { key: string; parts: number[] }[] = [];
  let last: { key: string; parts: number[] } | null = null;
  parts.forEach((part, n) => {
    if (!isSubagentPart(part, index)) {
      last = null;
      return;
    }
    const ids = (part.toolCallId && index.byCall.get(part.toolCallId)) || [];
    const group = ids.map((id) => index.groupOf.get(id)).find(Boolean);
    let batch = group ? batches.find((b) => b.key === group) : last?.key === "" ? last : undefined;
    if (!batch) batches.push((batch = { key: group ?? "", parts: [] }));
    batch.parts.push(n);
    last = batch;
  });
  const places = new Map<number, SubagentPlace>();
  for (const batch of batches) batch.parts.forEach((n, i) => places.set(n, i === 0 ? { leads: true, parts: batch.parts } : { leads: false, parts: [] }));
  return places;
}

/** The runs of some parts, live where there's a run, else as far as the call tells. */
export function runsOfParts(parts: readonly PartLike[], index: SubagentIndex, runs: SubagentRuns | undefined, chatId: string | null): SubagentRun[] {
  return parts.flatMap((part) => {
    const known = ((part.toolCallId && index.byCall.get(part.toolCallId)) || []).flatMap((id) => (runs?.[id] ? [runs[id]] : []));
    return known.length > 0 ? known : isSpawnTool(part) ? [runFromCall(part, chatId)] : [];
  });
}

/**
 * Runs no call in the conversation accounts for, so they'd show nowhere: they
 * go at the end while they matter, meaning live, failed, asking, or started
 * since you last wrote.
 */
export function unplacedRuns(transcript: Pick<ChatTranscript, "messages"> & { subagentRuns?: SubagentRuns }): SubagentRun[] {
  const top = inSpawnOrder(transcript.subagentRuns).filter(isTopLevel);
  if (top.length === 0) return [];
  const calls = new Set<string>();
  let wrote: number | null = null;
  for (const m of transcript.messages) {
    if (m.role === "user") wrote = at(m.at) ?? wrote;
    else if (m.role === "assistant") for (const part of m.parts) if (part.type === "tool") calls.add(part.callId);
  }
  return top.filter((run) => {
    const call = run.parent.toolCallId ?? run.native?.spawnCallId;
    if (call && calls.has(call)) return false;
    const started = at(run.startedAt);
    return isSubagentActive(run.state) || run.state === "failed" || wrote === null || (started !== null && started >= wrote);
  });
}

// ── The tray ────────────────────────────────────────────────────────────────

/** How long finished subagents stay in the tray to be seen. Their results stay in the chat. */
export const SETTLED_MS = 5_000;
/** An unhandled failure leaves the tray by itself after a day, as a worker's does. */
export const FAILED_SHOWN_MS = 24 * 60 * 60_000;

export interface TraySubagents {
  /** Every row, what needs you first, then failures, then the rest as started. */
  rows: readonly SubagentRun[];
  tally: SubagentTally;
  /** All of them ended well a moment ago: the tray says so, then lets go. */
  settled: boolean;
  /** When the tray changes by itself with nothing new happening. */
  nextAt: number | null;
}

export const NO_TRAY_SUBAGENTS: TraySubagents = { rows: [], tally: tallyOf([]), settled: false, nextAt: null };

const endOf = (run: SubagentRun): number | null => at(run.endedAt) ?? at(run.observedAt);
const batchOf = (run: SubagentRun): string => run.groupId ?? run.parent.turnId ?? run.parent.messageId ?? run.parent.toolCallId ?? run.id;

export function traySubagents(runs: SubagentRuns | undefined, now: number, handled: ReadonlySet<string> = new Set()): TraySubagents {
  const top = inSpawnOrder(runs).filter(isTopLevel);
  if (top.length === 0) return NO_TRAY_SUBAGENTS;
  // Finished ones stay while the batch they belong to is still going, so its count doesn't shrink under you.
  const busy = new Set(top.filter((r) => isSubagentActive(r.state)).map(batchOf));
  const lastEnd = new Map<string, number>();
  for (const run of top) {
    const end = endOf(run);
    if (end !== null) lastEnd.set(batchOf(run), Math.max(lastEnd.get(batchOf(run)) ?? 0, end));
  }
  let nextAt: number | null = null;
  const soon = (ms: number) => (nextAt = nextAt === null ? ms : Math.min(nextAt, ms));
  const kept = top.filter((run) => {
    const phase = phaseOf(run);
    if (isLivePhase(phase)) return true;
    if (phase === "failed") {
      if (handled.has(run.id)) return false;
      const end = endOf(run);
      return end === null || now - end < FAILED_SHOWN_MS;
    }
    // Lost: the row in the chat says so. The tray only counts what it can stand behind.
    if (phase === "lost") return false;
    if (busy.has(batchOf(run))) return true;
    const end = lastEnd.get(batchOf(run));
    if (end === undefined || now - end >= SETTLED_MS) return false;
    soon(end + SETTLED_MS);
    return true;
  });
  if (kept.length === 0) return NO_TRAY_SUBAGENTS;
  const rank = (run: SubagentRun) => (phaseOf(run) === "needs_you" ? 0 : phaseOf(run) === "failed" ? 1 : isSubagentActive(run.state) ? 2 : 3);
  const rows = kept.map((run, n) => ({ run, n })).sort((a, b) => rank(a.run) - rank(b.run) || a.n - b.n).map(({ run }) => run);
  const tally = tallyOf(kept);
  return { rows, tally, settled: tally.finished === tally.total, nextAt };
}

/** The same work seen twice: a background job the provider reports that is one of these runs. */
export function isSubagentJob(job: Pick<ChatJob, "id" | "kind" | "toolCallId">, runs: SubagentRuns | undefined): boolean {
  if (job.kind === "shell" || job.kind === "monitor") return false;
  for (const run of Object.values(runs ?? {})) {
    const { taskId, agentId, runId, spawnCallId, childSessionId, childThreadId } = run.native ?? {};
    if (job.id === run.id || job.id === taskId || job.id === agentId || job.id === runId || job.id === childSessionId || job.id === childThreadId) return true;
    if (job.toolCallId && (job.toolCallId === run.parent.toolCallId || job.toolCallId === spawnCallId)) return true;
  }
  return false;
}

const NO_JOBS: readonly ChatJob[] = [];
/** A chat's jobs without the ones that are its subagents. The same array when there's nothing to take out. */
export function jobsWithoutSubagents(jobs: readonly ChatJob[] | undefined, runs: SubagentRuns | undefined): readonly ChatJob[] {
  if (!jobs) return NO_JOBS;
  return runs && jobs.some((j) => isSubagentJob(j, runs)) ? jobs.filter((j) => !isSubagentJob(j, runs)) : jobs;
}

/** The subagent behind an ask, when one is. `askKey` is the ask's own key, or just its request id. */
export function subagentAsking(runs: SubagentRuns | undefined, askKey: string): SubagentRun | null {
  for (const run of Object.values(runs ?? {})) {
    const key = run.attention?.askKey;
    if (key && isSubagentActive(run.state) && (key === askKey || askKey.endsWith(`:${key}`))) return run;
  }
  return null;
}
