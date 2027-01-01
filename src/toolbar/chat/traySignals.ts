import type { AgentWork, ChatWork, DelegationResult } from "./chatWorkModel";
import { needsYouView, type DockAsk, type NeedsYouView } from "./dockModel";
import type { SubagentRun } from "../../../shared/chat-subagents";
import { isLivePhase, NO_TRAY_SUBAGENTS, phaseOf, type TraySubagents } from "./subagentModel";
import type { BarView } from "./jobBarModel";
import type { TrayView } from "./taskTrayModel";

/**
 * Pure supervision signal model for the Unified Floating Tray above every chat
 * composer (Track A2 / Design Board v4).
 *
 * Computes:
 *  1. Which of the 6 canonical supervision cases is active:
 *     - `idle` (0px hidden)
 *     - `agents` (multiple agents/workers running)
 *     - `monitors_shells` (background monitors & long-running shells)
 *     - `tasks_parts` (board tasks & parts, checks, queued tasks)
 *     - `permissions_asks` (pending permissions & asks — folded vs open)
 *     - `full_busy` (combined supervision state)
 *  2. Color-restrained dot tone (neutral pulse for healthy working; amber only
 *     for Needs You / waiting asks / held news; red only for failed work/jobs).
 *  3. Real active provider icon types for the collapsed status strip.
 *  4. Read-only "Why this dot" truth explanation: winning signal kind, its age,
 *     and what lower-priority signals it overruled.
 *  5. Collapsed multi-finish summary for WorkerResultsInline (never says
 *     "Manager has it" or raw line counts).
 */

export type SupervisionCase =
  | "idle"
  | "agents"
  | "monitors_shells"
  | "tasks_parts"
  | "permissions_asks"
  | "full_busy";

export type TrayDotTone = "none" | "warn" | "err" | "neutral";

export type TraySignalKind =
  | "pending_approval"
  | "browser_ask"
  | "secret_ask"
  | "pending_question"
  | "task_ask"
  | "worker_needs_you"
  | "canvas_ask"
  | "bug_report_draft"
  | "subagent_needs_you"
  | "failed_agent"
  | "failed_subagent"
  | "failed_job"
  | "held_result"
  | "linked_asleep"
  | "waiting_job"
  | "working_agent"
  | "working_subagent"
  | "running_monitor"
  | "running_shell"
  | "active_task"
  | "finished_check"
  | "finished_subagent"
  | "finished_work"
  | "queued_message";

export interface TraySignal {
  kind: TraySignalKind;
  priority: number;
  tone: TrayDotTone;
  label: string;
  sinceMs: number | null;
  age: string | null;
  count: number;
}

export interface WhyThisDot {
  tone: TrayDotTone;
  winner: TraySignal;
  overruled: TraySignal[];
  /** Concise read-only truth sentence explaining why the dot has its current state. */
  sentence: string;
}

export interface TraySignalsInput {
  asks: readonly DockAsk[];
  work: ChatWork;
  jobs: BarView;
  tray: TrayView;
  /** This conversation's own subagents, as the tray shows them. */
  subagents?: TraySubagents;
  queuedCount: number;
  linkedCount?: number;
  linkedAsleep?: number;
  typing?: boolean;
  scrolledUp?: boolean;
  chosenAskView?: NeedsYouView;
  now: number;
}

export interface TraySignalsSummary {
  supervisionCase: SupervisionCase;
  /** True when the tray is completely calm and should take 0px height. */
  hidden: boolean;
  /** How pending asks present right now (folded while typing/scrolledUp, open otherwise). */
  askPresentation: "none" | NeedsYouView;
  /** Color-restrained dot tone for the collapsed status strip. */
  dotTone: TrayDotTone;
  /** Distinct provider types of currently active workers (for overlapping icon stacks). */
  activeWorkerTypes: string[];
  /** Total active counts across all 6 supervision dimensions. */
  counts: {
    asks: number;
    failed: number;
    workingAgents: number;
    startingAgents: number;
    shells: number;
    monitors: number;
    waitingJobs: number;
    tasks: number;
    subagents: number;
    toCheck: number;
    queuedTasks: number;
    finished: number;
    queuedMessages: number;
    linked: number;
  };
  /** Read-only truth explanation of the highest-priority active signal, or null when idle. */
  why: WhyThisDot | null;
}

const parseMs = (iso: string | undefined | null): number | null => {
  if (!iso) return null;
  const t = Date.parse(iso);
  return Number.isFinite(t) ? t : null;
};

/** Formats a signal age with second precision under 1m ("42s", "4m", "2h", "3d"). */
export function formatSignalAge(durationMs: number): string | null {
  if (!Number.isFinite(durationMs) || durationMs < 1000) return null;
  const seconds = Math.floor(durationMs / 1000);
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h`;
  return `${Math.floor(hours / 24)}d`;
}

function oldestMs(values: readonly (number | null | undefined)[]): number | null {
  let min: number | null = null;
  for (const v of values) {
    if (typeof v === "number" && Number.isFinite(v) && v > 0) {
      if (min === null || v < min) min = v;
    }
  }
  return min;
}

const plural = (n: number, one: string, many: string) => (n === 1 ? one : `${n} ${many}`);

function buildWhySentence(winner: TraySignal, overruled: readonly TraySignal[]): string {
  const head = winner.age ? `${winner.label} (${winner.age})` : winner.label;
  if (overruled.length === 0) return `${head} is the active signal.`;
  if (overruled.length === 1) return `${head} overruled ${overruled[0].label.toLowerCase()}.`;
  if (overruled.length === 2) {
    return `${head} overruled ${overruled[0].label.toLowerCase()} and ${overruled[1].label.toLowerCase()}.`;
  }
  return `${head} overruled ${overruled[0].label.toLowerCase()}, ${overruled[1].label.toLowerCase()}, and ${overruled.length - 2} more.`;
}

function activeProviders(work: ChatWork, jobs: BarView, tray: TrayView, subagents: TraySubagents): string[] {
  const out: string[] = [];
  const add = (ty: string | null | undefined) => {
    if (!ty || ty === "shell" || out.includes(ty)) return;
    out.push(ty);
  };
  const isLiveAgent = (w: AgentWork) =>
    w.state === "working" ||
    w.state === "starting" ||
    w.state === "restarting" ||
    w.state === "queued" ||
    w.state === "needs_you";
  for (const w of work.all) {
    if (isLiveAgent(w)) add(w.type);
  }
  for (const row of tray.rows) {
    for (const part of row.parts) {
      if (part.agent && (part.agent.tone === "working" || part.agent.tone === "waiting" || part.agent.tone === "quiet")) {
        add(part.agent.type);
      }
    }
    for (const a of row.agents) {
      if (a.tone === "working" || a.tone === "waiting" || a.tone === "quiet") {
        add(a.type);
      }
    }
  }
  for (const ty of jobs.counts.workerTypes) add(ty);
  for (const run of subagents.rows) if (isLivePhase(phaseOf(run))) add(run.provider);
  return out.slice(0, 4);
}

/** Subagents that need you and have no ask card here to say so: counting both would count one ask twice. */
export function subagentsAskingAlone(subagents: TraySubagents, asks: readonly DockAsk[]): SubagentRun[] {
  return subagents.rows.filter((r) => {
    const key = r.attention?.askKey;
    return phaseOf(r) === "needs_you" && !asks.some((a) => key !== undefined && (a.key === key || a.key.endsWith(`:${key}`)));
  });
}

/**
 * Pure computation of the 6 supervision cases, dot color restraint, provider
 * stack, and read-only "Why this dot" explanation.
 */
export function computeTraySignals(input: TraySignalsInput): TraySignalsSummary {
  const {
    asks,
    work,
    jobs,
    tray,
    subagents = NO_TRAY_SUBAGENTS,
    queuedCount,
    linkedCount = 0,
    linkedAsleep = 0,
    typing = false,
    scrolledUp = false,
    chosenAskView,
    now,
  } = input;

  const askingTerminals = new Set(asks.map((a) => a.terminal).filter(Boolean));
  const extraWorkerNeeds = work.all.filter((w) => w.state === "needs_you" && !askingTerminals.has(w.terminalId ?? ""));
  const subagentNeeds = subagentsAskingAlone(subagents, asks);
  const asksTotal = asks.length + extraWorkerNeeds.length + subagentNeeds.length;
  const failedTotal = work.counts.failed + jobs.counts.failed + subagents.tally.failed;
  const workingAgents = work.counts.working + work.counts.under;
  const startingAgents = work.counts.starting;
  const shells = jobs.counts.shells + jobs.counts.other;
  const monitors = jobs.counts.monitors;
  const waitingJobs = jobs.counts.waiting;
  const tasksTotal = tray.rows.length;
  const toCheck = tray.rows.filter((r) => r.tone === "check").length;
  const queuedTasks = tray.rows.filter((r) => r.tone === "queued").length;
  const finishedTotal = work.counts.finished + (jobs.hidden ? 0 : jobs.counts.done);

  const signals: TraySignal[] = [];
  const push = (
    kind: TraySignalKind,
    priority: number,
    tone: TrayDotTone,
    label: string,
    sinceMs: number | null,
    count: number,
  ) => {
    if (count <= 0) return;
    const age = sinceMs !== null ? formatSignalAge(Math.max(0, now - sinceMs)) : null;
    signals.push({ kind, priority, tone, label, sinceMs, age, count });
  };

  // 1. Pending asks (highest priority — amber)
  const approvals = asks.filter((a) => a.kind === "chat" && a.ask.kind === "approval");
  push(
    "pending_approval",
    10,
    "warn",
    plural(approvals.length, "Pending command approval", "pending command approvals"),
    oldestMs(approvals.map((a) => parseMs(a.at))),
    approvals.length,
  );

  const browserAsks = asks.filter((a) => a.kind === "browser");
  push(
    "browser_ask",
    15,
    "warn",
    plural(browserAsks.length, "Browser permission ask", "browser permission asks"),
    oldestMs(browserAsks.map((a) => parseMs(a.at))),
    browserAsks.length,
  );

  const secretAsks = asks.filter((a) => a.kind === "secret");
  push(
    "secret_ask",
    17,
    "warn",
    plural(secretAsks.length, "Secret found before a commit or push", "secrets found before a commit or push"),
    oldestMs(secretAsks.map((a) => parseMs(a.at))),
    secretAsks.length,
  );

  const questions = asks.filter((a) => a.kind === "chat" && a.ask.kind === "question");
  push(
    "pending_question",
    20,
    "warn",
    plural(questions.length, "Pending question", "pending questions"),
    oldestMs(questions.map((a) => parseMs(a.at))),
    questions.length,
  );

  const taskAsks = asks.filter((a) => a.kind === "task");
  push(
    "task_ask",
    25,
    "warn",
    plural(taskAsks.length, "Task request waiting", "task requests waiting"),
    oldestMs(taskAsks.map((a) => parseMs(a.at))),
    taskAsks.length,
  );

  push(
    "worker_needs_you",
    30,
    "warn",
    plural(extraWorkerNeeds.length, "Worker waiting on you", "workers waiting on you"),
    oldestMs(extraWorkerNeeds.map((w) => w.since)),
    extraWorkerNeeds.length,
  );

  push(
    "subagent_needs_you",
    32,
    "warn",
    plural(subagentNeeds.length, "Subagent waiting on you", "subagents waiting on you"),
    oldestMs(subagentNeeds.map((r) => parseMs(r.observedAt))),
    subagentNeeds.length,
  );

  const canvasAsks = asks.filter((a) => a.kind === "canvas");
  push(
    "canvas_ask",
    35,
    "warn",
    plural(canvasAsks.length, "Canvas change request", "canvas change requests"),
    oldestMs(canvasAsks.map((a) => parseMs(a.at))),
    canvasAsks.length,
  );

  const reportAsks = asks.filter((a) => a.kind === "report");
  push(
    "bug_report_draft",
    38,
    "warn",
    plural(reportAsks.length, "Bug report draft to review", "bug report drafts to review"),
    oldestMs(reportAsks.map((a) => parseMs(a.at))),
    reportAsks.length,
  );

  // 2. Failures (red)
  const failedAgents = work.all.filter((w) => w.failure !== null);
  push(
    "failed_agent",
    40,
    "err",
    plural(failedAgents.length, "Failed agent", "failed agents"),
    oldestMs(failedAgents.map((w) => w.since)),
    failedAgents.length,
  );

  const failedRuns = subagents.rows.filter((r) => phaseOf(r) === "failed");
  push(
    "failed_subagent",
    42,
    "err",
    plural(failedRuns.length, "Failed subagent", "failed subagents"),
    oldestMs(failedRuns.map((r) => parseMs(r.endedAt ?? r.observedAt))),
    failedRuns.length,
  );

  const allJobs = jobs.groups.flatMap((g) => g.items);
  const failedJobs = allJobs.filter((j) => j.failed);
  push(
    "failed_job",
    45,
    "err",
    plural(failedJobs.length, "Failed background job", "failed background jobs"),
    oldestMs(failedJobs.map((j) => parseMs(j.endedAt ?? j.startedAt))),
    failedJobs.length,
  );

  // 3. Held results / asleep links (amber)
  if (work.held) {
    push(
      "held_result",
      50,
      "warn",
      plural(work.held.results, "Held worker result", "held worker results"),
      now - work.held.waitedMs,
      work.held.results,
    );
  }
  push(
    "linked_asleep",
    55,
    "warn",
    plural(linkedAsleep, "Asleep linked workdesk", "asleep linked workdesks"),
    null,
    linkedAsleep,
  );

  // 4. Healthy active work (neutral pulse — NEVER green!)
  const waitingItems = allJobs.filter((j) => j.awaited && j.state === "running");
  push(
    "waiting_job",
    60,
    "neutral",
    plural(waitingJobs, "Awaited background job", "awaited background jobs"),
    oldestMs(waitingItems.map((j) => parseMs(j.startedAt))),
    waitingJobs,
  );

  const workingRows = work.all.filter(
    (w) => w.state === "working" || w.state === "starting" || w.state === "restarting" || w.state === "queued",
  );
  const totalLiveAgents = workingAgents + startingAgents;
  push(
    "working_agent",
    70,
    "neutral",
    plural(totalLiveAgents, "Working agent", "working agents"),
    oldestMs(workingRows.map((w) => w.since)),
    totalLiveAgents,
  );

  const liveRuns = subagents.rows.filter((r) => isLivePhase(phaseOf(r)) && phaseOf(r) !== "needs_you");
  push(
    "working_subagent",
    72,
    "neutral",
    plural(liveRuns.length, "Working subagent", "working subagents"),
    oldestMs(liveRuns.map((r) => parseMs(r.startedAt))),
    liveRuns.length,
  );

  const monitorItems = allJobs.filter((j) => j.state === "running" && j.kind === "monitor");
  push(
    "running_monitor",
    75,
    "neutral",
    plural(monitors, "Running monitor", "running monitors"),
    oldestMs(monitorItems.map((j) => parseMs(j.startedAt))),
    monitors,
  );

  const shellItems = allJobs.filter((j) => j.state === "running" && (j.kind === "shell" || j.kind === "other"));
  const bgShellCount = shells > 0 ? shells : work.counts.background;
  push(
    "running_shell",
    80,
    "neutral",
    plural(bgShellCount, "Running shell", "running shells"),
    oldestMs(shellItems.map((j) => parseMs(j.startedAt))),
    bgShellCount,
  );

  const activeTaskRows = tray.rows.filter((r) => r.tone !== "check");
  push(
    "active_task",
    85,
    "neutral",
    plural(activeTaskRows.length, "Active board task", "active board tasks"),
    oldestMs(activeTaskRows.map((r) => parseMs(r.task.updated))),
    activeTaskRows.length,
  );

  const checkRows = tray.rows.filter((r) => r.tone === "check");
  push(
    "finished_check",
    90,
    "neutral",
    plural(toCheck, "Finished task to check", "finished tasks to check"),
    oldestMs(checkRows.map((r) => parseMs(r.first?.at ?? r.task.updated))),
    toCheck,
  );

  if (subagents.settled) {
    push(
      "finished_subagent",
      92,
      "neutral",
      plural(subagents.tally.finished, "Finished subagent", "finished subagents"),
      oldestMs(subagents.rows.map((r) => parseMs(r.endedAt))),
      subagents.tally.finished,
    );
  }

  const finishedRows = work.all.filter((w) => w.news && w.failure === null);
  push(
    "finished_work",
    95,
    "neutral",
    plural(finishedTotal, "Finished agent", "finished agents"),
    oldestMs(finishedRows.map((w) => w.result?.finishedAt ?? w.since)),
    finishedTotal,
  );

  push(
    "queued_message",
    100,
    "neutral",
    plural(queuedCount, "Queued message", "queued messages"),
    null,
    queuedCount,
  );

  signals.sort((a, b) => a.priority - b.priority);

  // Classify supervision case across the 4 primary dimensions.
  const hasAsks = asksTotal > 0;
  const hasAgents =
    workingAgents > 0 ||
    startingAgents > 0 ||
    work.counts.failed > 0 ||
    work.counts.finished > 0 ||
    work.counts.updates > 0 ||
    work.counts.ended > 0 ||
    subagents.rows.length > 0 ||
    linkedCount > 0;
  const hasMonitorsOrShells =
    (!jobs.hidden && (jobs.counts.running > 0 || jobs.counts.failed > 0 || jobs.counts.done > 0)) ||
    work.counts.background > 0;
  const hasTasks = tasksTotal > 0;

  const activeDimensions = [hasAsks, hasAgents, hasMonitorsOrShells, hasTasks].filter(Boolean).length;
  let supervisionCase: SupervisionCase;
  if (activeDimensions === 0 && queuedCount === 0) {
    supervisionCase = "idle";
  } else if (activeDimensions >= 2) {
    supervisionCase = "full_busy";
  } else if (hasAsks) {
    supervisionCase = "permissions_asks";
  } else if (hasTasks) {
    supervisionCase = "tasks_parts";
  } else if (hasMonitorsOrShells) {
    supervisionCase = "monitors_shells";
  } else {
    supervisionCase = "agents";
  }

  const winner = signals[0] ?? null;
  const overruled = signals.slice(1);
  const why: WhyThisDot | null = winner
    ? {
        tone: winner.tone,
        winner,
        overruled,
        sentence: buildWhySentence(winner, overruled),
      }
    : null;

  const askPresentation: "none" | NeedsYouView =
    asks.length === 0 ? "none" : needsYouView(chosenAskView, { typing, scrolledUp });

  return {
    supervisionCase,
    hidden: supervisionCase === "idle",
    askPresentation,
    dotTone: winner?.tone ?? "none",
    activeWorkerTypes: activeProviders(work, jobs, tray, subagents),
    counts: {
      asks: asksTotal,
      failed: failedTotal,
      workingAgents,
      startingAgents,
      shells,
      monitors,
      waitingJobs,
      tasks: tasksTotal,
      subagents: subagents.tally.total,
      toCheck,
      queuedTasks,
      finished: finishedTotal,
      queuedMessages: queuedCount,
      linked: linkedCount,
    },
    why,
  };
}

// ── Collapsed Multi-Finish Grouping (WorkerResultsInline) ───────────────────

const RAW_LINE_COUNT_RE = /(?:\s*[·•,(-]?\s*\b\d+\s+lines?(?:\s+of\s+output)?\b\)?)/gi;
const MANAGER_HAS_IT_RE = /\b(?:manager|agent)\s+has\s+it\b/gi;

/** Scrubs raw line counts and internal handoff jargon ("Manager has it") from worker outcomes. */
export function cleanWorkerOutcome(text: string): string {
  return text
    .replace(RAW_LINE_COUNT_RE, "")
    .replace(MANAGER_HAS_IT_RE, "")
    .replace(/\s*[·•]\s*$/g, "")
    .replace(/\s{2,}/g, " ")
    .trim();
}

export interface CollapsedFinishItem {
  key: string;
  targetId: string | null;
  name: string;
  type: string | null;
  outcome: string;
  result: DelegationResult;
}

export interface CollapsedFinishGroup {
  /** True when 2+ agents finished in this turn and should collapse to one expandable summary line. */
  collapsed: boolean;
  /** Quiet summary lead, e.g. "3 agents finished". */
  headline: string;
  /** Compact comma-separated preview of agent names/topics, e.g. "Auth tests, Dark tokens, Mobile relay". */
  preview: string;
  items: CollapsedFinishItem[];
}

export function groupFinishedResults(
  results: readonly DelegationResult[],
  resolve: (result: DelegationResult) => { name: string; type: string | null; text: string },
): CollapsedFinishGroup {
  const items: CollapsedFinishItem[] = results.map((result) => {
    const info = resolve(result);
    const cleaned = cleanWorkerOutcome(info.text);
    return {
      key: result.key,
      targetId: result.targetId,
      name: info.name,
      type: info.type,
      outcome: cleaned || info.text.trim(),
      result,
    };
  });

  const names = items.map((i) => i.name).filter(Boolean);
  const shownNames = names.slice(0, 3);
  const overflow = names.length - shownNames.length;
  const preview = overflow > 0 ? `${shownNames.join(", ")}, +${overflow}` : shownNames.join(", ");

  return {
    collapsed: items.length > 1,
    headline: items.length === 1 ? "1 agent finished" : `${items.length} agents finished`,
    preview,
    items,
  };
}
