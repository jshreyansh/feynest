/**
 * Puts idle agents to sleep: their process stops, freeing its memory (an
 * agent CLI is 150–350 MB), and their terminal stays, with the same id, so
 * anything sent to it starts it again, resuming its session
 * (electron/pty-manager.ts sleepers).
 *
 * Only an agent with nothing going on: no input or output for the whole idle
 * time, not mid-turn or waiting on a person, nothing it started still running
 * in the background (a build, a server: both would die with it), nothing
 * queued for it, no question it owes an answer to, no task try under way. The window decides the rest
 * (terminalRuntimeStore sleepLaunchFor): that the person lets agents sleep,
 * that it has a session to resume, and that it isn't the manager or the tile
 * in focus. If anything arrives after it's judged idle, it isn't put to sleep.
 */

/** Turn states in which an agent is doing something, or waiting on someone. */
const BUSY_TURN_STATES = new Set(["thinking", "in_turn", "tool_running", "tool_pending", "awaiting_input"]);

export interface SleepCandidate {
  ptyId: number;
  terminalId: string;
  /** Latest input to or output from its terminal (ms since epoch); null when none since it started. */
  lastActivityAt: number | null;
  /** When its current process started (ms since epoch). */
  startedAt: number;
  /** Its telemetry snapshot (electron/telemetry-service.ts), or null. */
  snapshot: {
    turn_state?: string;
    active_tool_calls?: number;
    foreground_tool?: string | null;
  } | null;
  /** What it started and left running in the background. */
  runningJobs?: number;
  /** Messages queued for it in the wire mailbox. */
  mailWaiting: number;
  /** It owes someone an answer (electron/wire-asks.ts). */
  awaitsAnswer: boolean;
  /** It has a task try under way (electron/task-runner.ts). */
  activeTask: boolean;
}

/** Why not, or null when this agent may sleep now. */
export function whyAwake(candidate: SleepCandidate, now: number, afterMs: number): string | null {
  const last = Math.max(candidate.lastActivityAt ?? 0, candidate.startedAt);
  if (now - last < afterMs) return "active";
  const s = candidate.snapshot;
  if (s && (BUSY_TURN_STATES.has(s.turn_state ?? "") || (s.active_tool_calls ?? 0) > 0 || !!s.foreground_tool)) return "busy";
  if ((candidate.runningJobs ?? 0) > 0) return "jobs";
  if (candidate.mailWaiting > 0) return "mail";
  if (candidate.awaitsAnswer) return "owes-answer";
  if (candidate.activeTask) return "task";
  return null;
}

export interface AgentSleeperDeps {
  /** Every terminal with a process: the ones that could sleep. */
  candidates: () => SleepCandidate[];
  /** The person's idle time before an agent sleeps (ms), or null when agents always run. */
  afterMs: () => Promise<number | null>;
  /** The launch that resumes this agent's session, or null when it shouldn't sleep (the window's say). */
  launchFor: (terminalId: string) => Promise<Record<string, unknown> | null>;
  /** Stops its process unless it was active after `quietSince`; true when it's asleep. */
  sleep: (ptyId: number, launch: Record<string, unknown>, quietSince: number) => Promise<boolean>;
  now?: () => number;
  log?: (line: string) => void;
}

/** How often idle agents are looked for. */
export const SLEEP_CHECK_MS = 60_000;

export class AgentSleeper {
  private timer: ReturnType<typeof setInterval> | null = null;
  private running = false;

  constructor(private readonly deps: AgentSleeperDeps) {}

  start(intervalMs = SLEEP_CHECK_MS): void {
    if (this.timer) return;
    this.timer = setInterval(() => void this.check(), intervalMs);
    this.timer.unref?.();
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  /** One look: puts to sleep each agent idle long enough. Returns the terminals put to sleep. */
  async check(): Promise<string[]> {
    if (this.running) return [];
    this.running = true;
    const slept: string[] = [];
    try {
      const afterMs = await this.deps.afterMs().catch(() => null);
      if (afterMs === null || !(afterMs > 0)) return slept;
      const now = this.deps.now?.() ?? Date.now();
      for (const candidate of this.deps.candidates()) {
        if (whyAwake(candidate, now, afterMs) !== null) continue;
        const launch = await this.deps.launchFor(candidate.terminalId).catch(() => null);
        if (!launch) continue;
        // Judged idle as of `now`: anything sent to it since keeps it awake.
        if (await this.deps.sleep(candidate.ptyId, launch, now)) {
          slept.push(candidate.terminalId);
          this.deps.log?.(`agent-sleep slept terminalId=${candidate.terminalId} ptyId=${candidate.ptyId} idleMs=${now - Math.max(candidate.lastActivityAt ?? 0, candidate.startedAt)}`);
        }
      }
    } finally {
      this.running = false;
    }
    return slept;
  }
}
