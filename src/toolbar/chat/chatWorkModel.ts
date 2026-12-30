import { deriveAgentRowState, type AgentRowState, type PublishedActivity } from "../../../shared/agent-activity";
import { delegationRowFacts, type DelegationRecord, type DelegationState } from "../../../shared/delegation";
import { humanWakeSummary, isNoticeKind, type HeldWakeEntry, type RecentWakeOutcome, type SubscriberWakeVisibility, type WakeHoldReason, type WakeKind } from "../../../shared/wake-visibility";
import { wakeActionId } from "../../stores/wakeVisibilityStore";
import { chatTree, type TreeTerminal } from "./dockModel";

/**
 * The work around one chat, for the one Activity line above its message box:
 * each agent it handed work to, once, with what that agent is doing now, the
 * result it sent and whether the chat has it. Its state comes from its turn
 * (`PublishedActivity`), never from what its screen shows. Pure, so it's
 * tested without React.
 */

export type ResultState =
  /** On its way to the agent that asked. */
  | "telling"
  /** Waiting on something, named by `reason`. */
  | "held"
  /** The agent has it. */
  | "received"
  /** Timed out after 24h without delivery. */
  | "expired";

export interface DelegationResult {
  key: string;
  targetId: string | null;
  /** Its agent's name when this was said, for when the agent is gone. */
  title: string | null;
  /** What happened; null when it isn't known. */
  kind: WakeKind | null;
  /** What finished, in words for the person, on one line. */
  summary: string;
  state: ResultState;
  reason: WakeHoldReason | null;
  /** True when user clicked Send next while the subscriber was busy. */
  deliverQueued?: boolean;
  /** When it was held, was delivered or finished: what its age counts from. */
  since: number;
  finishedAt: number;
  promotedTaskId: string | null;
  /** The task on the board it belongs to: one made from it, or the one its agent was on. */
  taskId: string | null;
  /** Finished work that nothing on the board stands for yet, so it can become a task. */
  canPromote: boolean;
}

/** How long finished work stays among the agents, and in the thread for the shorter while. */
export const RECENT_MS = 10 * 60_000;
export const INLINE_RECENT_MS = 2 * 60_000;
/** A failure asks for attention this long, unless it's put away sooner. */
export const FAILED_MS = 24 * 60 * 60_000;
/** Agents listed before "Show N more". */
export const AGENTS_SHOWN = 5;

/** The reason said first when several results wait on different things: what the person can act on leads. */
const REASON_ORDER: readonly WakeHoldReason[] = ["stopped", "draft", "offline", "cap", "queued", "busy"];

const oneLine = (text: string): string =>
  text
    .replace(/\s*[\u2013\u2014]\s*/g, ", ")
    .replace(/\s+/g, " ")
    .trim();

/** What a result is about, the same whether it waits or has been told. */
function aboutOf(w: HeldWakeEntry | RecentWakeOutcome, promotedTaskId: string | null) {
  const taskId = promotedTaskId ?? w.taskId ?? null;
  return {
    key: w.key,
    targetId: w.targetId ?? null,
    title: w.targetTitle ?? null,
    kind: w.kind ?? null,
    summary: oneLine(humanWakeSummary(w.summary, w.targetId)),
    promotedTaskId,
    taskId,
    canPromote: w.source !== "task" && taskId === null && !isNoticeKind(w.kind),
  };
}

function heldResult(h: HeldWakeEntry, promotedTaskId: string | null): DelegationResult {
  // Just finished, being sent: not waiting on anything yet.
  const telling = h.heldReason === "queued" && h.tries === 0 && !h.lastError;
  return {
    ...aboutOf(h, promotedTaskId),
    state: telling ? "telling" : "held",
    reason: telling ? null : h.heldReason,
    ...(h.deliverQueued ? { deliverQueued: true } : {}),
    since: h.heldSince,
    finishedAt: h.enqueuedAt,
  };
}

function recentResult(r: RecentWakeOutcome): DelegationResult {
  const state: ResultState = r.deliveryState === "received" ? "received" : r.deliveryState === "expired" ? "expired" : "telling";
  return {
    ...aboutOf(r, r.promotedTaskId ?? null),
    state,
    reason: null,
    since: r.deliveredAt ?? r.expiredAt ?? r.finishedAt,
    finishedAt: r.finishedAt,
  };
}

/** Whether a wake that no longer waits was handed over or ran out, rather than put away. */
const wasSaid = (r: RecentWakeOutcome) => r.deliveryState === "handed_over" || r.deliveryState === "received" || r.deliveryState === "expired";

/**
 * A chat's results, waiting ones first, then the newest. A result is in both
 * lists while it waits: the held one says why. One that was never handed over
 * and no longer waits was dismissed, or said by a better notice: it's gone.
 */
export function delegationResults(wakes: SubscriberWakeVisibility, hidden: Readonly<Record<string, true>>, now: number, recentMs = RECENT_MS): DelegationResult[] {
  const promoted = new Map(wakes.recent.map((r) => [r.key, r.promotedTaskId ?? null]));
  const waiting = wakes.held.map((h) => heldResult(h, promoted.get(h.key) ?? null)).sort((a, b) => a.since - b.since);
  const heldKeys = new Set(waiting.map((w) => w.key));
  const told = wakes.recent
    .filter((r) => !heldKeys.has(r.key) && wasSaid(r) && !hidden[wakeActionId(r.subscriberId, r.key)])
    .map(recentResult)
    .filter((r) => now - r.since < recentMs)
    .sort((a, b) => b.since - a.since);
  return [...waiting, ...told];
}

/** 4m, 2h, 3d; null under a minute. */
export function shortAge(ms: number): string | null {
  const minutes = Math.floor(ms / 60_000);
  if (minutes < 1) return null;
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  return hours < 24 ? `${hours}h` : `${Math.floor(hours / 24)}d`;
}

/** What an agent's row says: its turn's state, or that its work hasn't been sent to it yet. */
export type WorkState = AgentRowState | "queued";

export type WorkSection = "attention" | "agents" | "finished";

/** A terminal on any workdesk, as far as this goes. */
export interface WorkTerminal extends TreeTerminal {
  name: string;
  type: string;
}

export interface AgentWork {
  /** `agent:<terminalId>`; a result that names no agent has `result:<key>`. */
  key: string;
  terminalId: string | null;
  /** Its name, or what it was called when it was opened; null when neither is known. */
  name: string | null;
  type: string | null;
  /** Its terminal is still there to go to. */
  here: boolean;
  state: WorkState;
  /** When it started what it's on, or ended. */
  since: number | null;
  /** Its newest result, with one that waits before one that's been told. */
  result: DelegationResult | null;
  /** Its other results that aren't with the chat yet. */
  more: DelegationResult[];
  /** What went wrong, or what it came to, when no result says so. */
  detail: string | null;
  /** The open delegation that Cancel stops. */
  open: DelegationRecord | null;
  /** The delegation the row is about: the open one, else the newest. */
  record: DelegationRecord | null;
  /** Agents it started, at any depth, that are working now. */
  under: number;
  section: WorkSection;
  /** Finished, and the chat hasn't got the news yet. */
  news: boolean;
  /** The task on the board its work is on. */
  taskId: string | null;
  /** An agent closed it on purpose: nothing went wrong. */
  closedOnPurpose: boolean;
  /** Names this failure, so that putting it away holds until the next one. Null when nothing failed. */
  failure: string | null;
}

export interface HeldNews {
  reason: WakeHoldReason | null;
  /** How long the longest of them has waited. */
  waitedMs: number;
  results: number;
  /** Every one waits only for the chat's own turn to end. */
  allBusy: boolean;
  /** Every one is already set to go next. */
  allQueued: boolean;
}

export interface WorkCounts {
  needsYou: number;
  failed: number;
  /** Turns that are on now, and nothing else. */
  working: number;
  /** Starting, coming back, or waiting to be sent. */
  starting: number;
  /** The turn is over and something it started still runs. */
  background: number;
  finished: number;
  /** News of an agent with no finished work in it: it closed, it waits, it still runs. */
  updates: number;
  /** Stopped or cancelled a short while ago, or closed with its work still open: that can be cancelled. */
  ended: number;
  /** Working for an agent of this chat, not for the chat itself. */
  under: number;
}

export interface ChatWork {
  /** Every agent once, those on a task too, by key. */
  all: AgentWork[];
  attention: AgentWork[];
  agents: AgentWork[];
  finished: AgentWork[];
  /** The agents the task rows already list, by terminal: their rows aren't drawn again. */
  onTasks: ReadonlyMap<string, AgentWork>;
  counts: WorkCounts;
  held: HeldNews | null;
}

export interface ChatWorkInput {
  chat: string;
  terminals: readonly WorkTerminal[];
  activity: (terminalId: string) => PublishedActivity | undefined;
  /** A question or approval of its own is open in its chat. */
  openAsk: (terminalId: string) => boolean;
  /** What the chat handed out (it's their subscriber). */
  records: readonly DelegationRecord[];
  wakes: SubscriberWakeVisibility;
  hidden: Readonly<Record<string, true>>;
  /** Terminals the task rows list. */
  onTasks: ReadonlySet<string>;
  /** The board's task an agent's work is on, if any. */
  taskOf?: (terminalId: string) => string | null;
  /** Failures put away, by `failure`. */
  dismissed: ReadonlySet<string>;
  now: number;
}

const OPEN_STATES: ReadonlySet<DelegationState> = new Set<DelegationState>(["queued", "running", "waiting_human"]);
const RUNNING_ON: ReadonlySet<WorkState> = new Set<WorkState>(["needs_you", "working", "restarting", "starting", "queued", "background", "idle", "unknown"]);
const RANK: readonly WorkState[] = ["needs_you", "failed", "didnt_start", "working", "restarting", "starting", "queued", "background", "finished", "stopped", "cancelled", "idle", "unknown", "closed"];

const isFailure = (state: WorkState) => state === "failed" || state === "didnt_start";
const untold = (w: Pick<AgentWork, "result" | "more">) => [...(w.result && w.result.state !== "received" ? [w.result] : []), ...w.more];
/** Everything it has to tell is about the agent, not work it finished. */
const onlyUpdates = (w: AgentWork) => untold(w).length > 0 && untold(w).every((r) => isNoticeKind(r.kind));
const waits = (r: DelegationResult) => r.state === "held" || r.state === "expired";

/** What became of an agent that only its last news tells of. */
const TOLD_STATE: Partial<Record<WakeKind, WorkState>> = { closed: "closed", errored: "failed", guardrail: "stopped", interrupted: "stopped", didnt_start: "didnt_start" };

/** What one agent is doing: its turn first, and what's on record only where the turn has nothing to say. */
function stateOf(
  activity: PublishedActivity | undefined,
  here: boolean,
  openAsk: boolean,
  record: DelegationRecord | null,
  result: DelegationResult | null,
  now: number,
  closedBy = false,
): WorkState {
  if (!here && (closedBy || record?.closedBy)) return "closed";
  const facts = record ? delegationRowFacts(record) : { outcome: null, prompt: null, handOff: null };
  const state = deriveAgentRowState({ activity: here ? (activity ?? null) : null, openAsk: here && openAsk, ...facts, now });
  const { outcome } = facts;
  const started = here ? (activity?.turn.startedAt ?? null) : null;
  const vague = state === "idle" || state === "unknown";
  const endedAt = record?.completedAt ?? record?.updatedAt ?? 0;
  if (outcome && (started === null || started <= endedAt)) {
    if (outcome === "cancelled" && (vague || state === "stopped" || state === "failed" || state === "finished")) return "cancelled";
    if (vague) return outcome;
  }
  if (!vague) return state;
  if (record?.state === "queued") return "queued";
  // Told by a watch, with no delegation on record (or after a newer turn superseded the old one).
  if (result && (started === null || started <= result.finishedAt)) {
    // Still open, and only waiting or running: its news says what it's doing.
    if (here && isNoticeKind(result.kind)) return state;
    return (result.kind && TOLD_STATE[result.kind]) || "finished";
  }
  return here ? state : "closed";
}

function sinceOf(
  state: WorkState,
  activity: PublishedActivity | undefined,
  record: DelegationRecord | null,
  result: DelegationResult | null,
  latestFinishedAt: number | null = null,
): number | null {
  if (state === "working" || state === "needs_you") return activity?.turn.startedAt ?? null;
  if (state === "starting" || state === "queued" || state === "didnt_start") return record?.promptedAt ?? record?.createdAt ?? null;
  if (state === "cancelled") return record?.completedAt ?? record?.updatedAt ?? null;
  return activity?.turn.endedAt ?? record?.completedAt ?? result?.finishedAt ?? latestFinishedAt ?? null;
}

export function buildChatWork(input: ChatWorkInput): ChatWork {
  const { chat, terminals, records, wakes, hidden, onTasks, dismissed, now } = input;
  const byId = new Map(terminals.map((t) => [t.id, t]));
  const isWorking = (id: string) => byId.has(id) && !input.openAsk(id) && deriveAgentRowState({ activity: input.activity(id) ?? null, openAsk: false, outcome: null, prompt: null, handOff: null, now }) === "working";

  const boardTask = (id: string | null) => (id ? (input.taskOf?.(id) ?? null) : null);
  const results = delegationResults(wakes, hidden, now).map((r) => {
    const taskId = r.taskId ?? boardTask(r.targetId);
    return taskId === r.taskId ? r : { ...r, taskId, canPromote: false };
  });
  const said = new Set(results.map((r) => r.key));
  const resultsOf = new Map<string, DelegationResult[]>();
  for (const r of results) if (r.targetId) resultsOf.set(r.targetId, [...(resultsOf.get(r.targetId) ?? []), r]);

  const recordOf = new Map<string, DelegationRecord>();
  const openOf = new Map<string, DelegationRecord>();
  for (const r of [...records].sort((a, b) => b.updatedAt - a.updatedAt)) {
    if (!recordOf.has(r.targetId)) recordOf.set(r.targetId, r);
    if (OPEN_STATES.has(r.state) && !openOf.has(r.targetId)) openOf.set(r.targetId, r);
  }

  // Its own agents (a plain shell only when work was handed to it), then others it
  // handed work to, and those its tasks list. The ones its agents started are theirs.
  const ids = new Set<string>();
  for (const t of terminals) if (t.parentTerminalId === chat && t.origin === "agent" && !t.stashed && t.type !== "shell") ids.add(t.id);
  for (const r of recordOf.values()) if (OPEN_STATES.has(r.state) || now - (r.completedAt ?? r.updatedAt) < RECENT_MS) ids.add(r.targetId);
  for (const id of openOf.keys()) ids.add(id);
  for (const id of resultsOf.keys()) ids.add(id);
  for (const id of onTasks) ids.add(id);
  ids.delete(chat);

  const rowOf = (key: string, id: string | null, own: DelegationResult[]): AgentWork => {
    const terminal = id ? byId.get(id) : undefined;
    const open = (id && openOf.get(id)) || null;
    const record = open ?? ((id && recordOf.get(id)) || null);
    const activity = id && terminal ? input.activity(id) : undefined;
    const result = own[0] ?? null;
    const recordOutcome = record ? delegationRowFacts(record).outcome : null;
    const recordEndedAt = record?.completedAt ?? record?.updatedAt ?? 0;
    // A newer non-notice outcome (e.g. a recovery turn that finished ok after an earlier failed turn)
    // or a newer live turn supersedes the older terminal record so a closed/recovered worker never
    // reverts to a stale Failed card.
    const latestOutcome = id && !open && recordOutcome
      ? [
          ...own.map((r) => ({ kind: r.kind, finishedAt: r.finishedAt })),
          ...wakes.recent.filter((r) => r.targetId === id).map((r) => ({ kind: r.kind ?? null, finishedAt: r.finishedAt })),
        ]
          .filter((r) => !isNoticeKind(r.kind) && r.finishedAt > recordEndedAt)
          .sort((a, b) => b.finishedAt - a.finishedAt)[0] ?? null
      : null;
    const latestWakeState = latestOutcome ? ((latestOutcome.kind && TOLD_STATE[latestOutcome.kind]) || "finished") : null;
    const turnNewer = !open && recordOutcome !== null && !!activity && (activity.turn.startedAt ?? 0) > recordEndedAt;
    const superseded = turnNewer || (latestWakeState !== null && latestWakeState !== recordOutcome);
    const effectiveRecord = superseded ? null : record;
    const state = stateOf(activity, !!terminal, !!id && input.openAsk(id), effectiveRecord, result, now, !!record?.closedBy);
    const since = sinceOf(state, activity, effectiveRecord, result, latestOutcome?.finishedAt ?? null);
    // News of this turn or later that isn't listed any more: the chat has it, or it was put away.
    const gone = id ? wakes.recent.filter((r) => r.targetId === id && !said.has(r.key) && r.finishedAt >= (activity?.turn.startedAt ?? 0)) : [];
    const putAway = !result && gone.some((r) => !wasSaid(r) || !!hidden[wakeActionId(r.subscriberId, r.key)]);
    const heard = result ? result.state === "received" : gone.length > 0 || effectiveRecord?.state === "acknowledged";
    const recent = since === null || now - since < RECENT_MS;
    const failure = isFailure(state) ? `${key}:${activity?.turn.seq ?? 0}:${effectiveRecord?.attemptId ?? ""}:${state}` : null;
    const failing = failure !== null && !putAway && !dismissed.has(failure) && (since === null || now - since < FAILED_MS);
    const section: WorkSection = own.some(waits) || failing ? "attention" : open || RUNNING_ON.has(state) || (recent && !failure && !putAway && state !== "closed") ? "agents" : "finished";
    return {
      key,
      terminalId: id,
      name: terminal?.name ?? (record?.targetTitle || own.find((r) => r.title)?.title || null),
      type: terminal?.type ?? null,
      here: !!terminal,
      state,
      since,
      result,
      more: own.slice(1).filter((r) => r.state !== "received"),
      taskId: result?.taskId ?? boardTask(id),
      closedOnPurpose: state === "closed" && !!record?.closedBy,
      detail: effectiveRecord && !effectiveRecord.closedBy ? oneLine(effectiveRecord.error ?? effectiveRecord.outcomeSummary ?? "") || null : null,
      open,
      record,
      under: id ? [...chatTree(id, terminals)].filter((x) => x !== chat && isWorking(x)).length : 0,
      section,
      news: own.some((r) => r.state !== "received") || (state === "finished" && recent && !heard && !putAway),
      failure: failing ? failure : null,
    };
  };

  const rank = (w: AgentWork) => RANK.indexOf(w.state);
  const all = [
    ...[...ids].map((id) => rowOf(`agent:${id}`, id, resultsOf.get(id) ?? [])),
    ...results.filter((r) => !r.targetId).map((r) => rowOf(`result:${r.key}`, null, [r])),
  ].sort((a, b) => rank(a) - rank(b));

  const listed = all.filter((w) => !w.terminalId || !onTasks.has(w.terminalId));
  const count = (test: (w: AgentWork) => boolean) => all.filter(test).length;
  // One that is a row of its own is counted there.
  const nested = new Set(all.flatMap((w) => (w.terminalId ? [...chatTree(w.terminalId, terminals)] : [])).filter((id) => id !== chat && !ids.has(id) && isWorking(id)));

  const held = results.filter((r) => r.state === "held");
  return {
    all,
    attention: listed.filter((w) => w.section === "attention"),
    agents: listed.filter((w) => w.section === "agents"),
    finished: listed.filter((w) => w.section === "finished"),
    onTasks: new Map(all.flatMap((w) => (w.terminalId && onTasks.has(w.terminalId) ? [[w.terminalId, w] as const] : []))),
    counts: {
      needsYou: count((w) => w.state === "needs_you"),
      failed: count((w) => w.failure !== null),
      working: count((w) => w.state === "working"),
      starting: count((w) => w.state === "starting" || w.state === "restarting" || w.state === "queued"),
      background: count((w) => w.state === "background"),
      finished: count((w) => w.news && w.failure === null && !onlyUpdates(w)),
      updates: count((w) => w.news && w.failure === null && onlyUpdates(w)),
      ended: count((w) => (((w.state === "stopped" || w.state === "cancelled") && w.section === "agents" && w.record !== null) || (w.state === "closed" && w.open !== null))),
      under: nested.size,
    },
    held:
      held.length === 0
        ? null
        : {
            reason: REASON_ORDER.find((x) => held.some((r) => r.reason === x)) ?? null,
            waitedMs: Math.max(0, now - Math.min(...held.map((r) => r.since))),
            results: held.length,
            allBusy: held.every((r) => r.reason === "busy"),
            allQueued: held.every((r) => !!r.deliverQueued),
          },
  };
}

/** Whether there's anything to say. Idle agents and old finished work aren't. */
export const hasWork = ({ counts }: ChatWork): boolean => Object.values(counts).some((n) => n > 0);

/** The rows before "Show N more". One that needs you or failed is never left out. */
export function firstRows(rows: readonly AgentWork[], all: boolean): AgentWork[] {
  return all ? [...rows] : rows.filter((w, i) => i < AGENTS_SHOWN || w.state === "needs_you" || isFailure(w.state));
}
