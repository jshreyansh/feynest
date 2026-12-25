import { applyDeclaredBackgroundJobs, hasRuntime, isLive, lifeOf, runningChatJobs, stampOfSnapshot, turnOfSnapshot, workOf, type ActivityJob, type StampedActivity, type ChatTurn, type DeclaredBackgroundJob } from "../shared/agent-activity";
import type { ChatJob } from "../shared/chat-jobs";
import { busyStateOf, type BusyState } from "./node-close";
import type { TelemetryService } from "./telemetry-service";

/**
 * The one place that says what an agent is doing, whether it runs in its
 * terminal or its chat: its life, its turn and the work it left running
 * (shared/agent-activity.ts). The chat's engine, the terminal's process and
 * the person's switches between the two report here; telemetry keeps the
 * result, and everything that follows an agent reads it from there.
 *
 * Moving from terminal to chat, back, or restarting stops one process and
 * starts another, with a moment of neither in between. Feynest knows when
 * it does that, so the agent is `moving` from before the first stops until
 * the second runs: nobody is told it closed, and what's on its way to it
 * waits. If nothing starts within the window, it did close.
 */

/** How long an agent may be without a process before it counts as closed. */
export const MOVE_WINDOW_MS = 15_000;

export interface AgentActivityDeps {
  telemetry: Pick<TelemetryService, "getTerminalSnapshot" | "recordChatRuntime" | "recordChatTurn" | "setMoving" | "backgroundJobs" | "refreshProcesses">;
  chat: {
    running(terminalId: string): boolean;
    jobs(terminalId: string): readonly ChatJob[];
  };
  windowMs?: number;
  log?: (line: string) => void;
}

export class AgentActivityTracker {
  /** When each moving agent counts as closed if nothing has started. */
  private readonly windows = new Map<string, ReturnType<typeof setTimeout>>();
  /** Chats being started: reading a long history may take longer than the window. */
  private readonly starting = new Set<string>();
  /** Tiles the person closed: their agent's exit is a closing at once. */
  private readonly closed = new Set<string>();
  /** Background jobs explicitly classified by an agent via `report_background`. */
  private readonly declaredJobs = new Map<string, DeclaredBackgroundJob[]>();
  private disposed = false;
  private readonly declaredTurn = new Map<string, string | undefined>();

  constructor(private readonly deps: AgentActivityDeps) {}

  /** Its process is about to be stopped so that another can take over. Nothing to expect for one that isn't there. */
  expectMove(terminalId: string): void {
    const snapshot = this.deps.telemetry.getTerminalSnapshot(terminalId);
    if (!snapshot || !isLive(snapshot)) return;
    this.deps.telemetry.setMoving(terminalId, true);
    this.arm(terminalId);
  }

  /** A chat's agent is being started: it's on its way until that worked or didn't. */
  chatStarting(terminalId: string): void {
    this.closed.delete(terminalId);
    if (this.deps.chat.running(terminalId)) return;
    this.starting.add(terminalId);
    this.disarm(terminalId);
    this.deps.telemetry.setMoving(terminalId, true);
  }

  /** The start is over. With no agent to show for it, its terminal may still take over. */
  chatStartSettled(terminalId: string): void {
    if (!this.starting.delete(terminalId) || this.deps.chat.running(terminalId)) return;
    if (this.deps.telemetry.getTerminalSnapshot(terminalId)?.moving) this.arm(terminalId);
  }

  chatRuntime(terminalId: string, live: boolean): void {
    if (!live) this.declaredJobs.delete(terminalId);
    this.disarm(terminalId);
    // One that died may be started again, by the person or by Feynest, as one that was stopped is.
    const moving = !live && !this.closed.has(terminalId);
    this.deps.telemetry.recordChatRuntime(terminalId, live, { moving });
    if (moving && !this.starting.has(terminalId)) this.arm(terminalId);
  }

  chatTurn(terminalId: string, turn: ChatTurn): void {
    const previous = this.deps.telemetry.getTerminalSnapshot(terminalId);
    if (turn.state === "active" && previous && turnOfSnapshot(previous).state === "ended") this.declaredJobs.delete(terminalId);
    this.deps.telemetry.recordChatTurn(terminalId, turn);
  }

  ptyCreated(terminalId: string): void {
    this.closed.delete(terminalId);
    this.landed(terminalId);
  }

  /** The person closed its tile. */
  closing(terminalId: string): void {
    this.closed.add(terminalId);
    this.declaredJobs.delete(terminalId);
    this.landed(terminalId);
  }

  /**
   * Records an agent's explicit classification of its background work
   * (`report_background` MCP tool, T-108 Phase 3): `finite` holds `"settled"`,
   * `service` settles immediately as `"left running"`.
   */
  declareBackgroundJob(
    terminalId: string,
    input: { job?: string; kind: "finite" | "service"; label: string },
  ): { ok: boolean; declared: { name: string; class: "finite" | "service" } } {
    const list = this.declaredJobs.get(terminalId) ?? [];
    const entry: DeclaredBackgroundJob = {
      ...(input.job ? { job: input.job } : {}),
      class: input.kind,
      label: input.label,
    };
    // Update existing declaration for the same job/label instead of duplicating.
    const idx = list.findIndex((existing) =>
      input.job ? existing.job === input.job : !existing.job && existing.label === input.label,
    );
    if (idx >= 0) list[idx] = entry;
    else list.push(entry);
    this.declaredJobs.set(terminalId, list);
    this.declaredTurn.set(terminalId, this.deps.telemetry.getTerminalSnapshot(terminalId)?.turn_started_at);
    return { ok: true, declared: { name: input.label, class: input.kind } };
  }

  private landed(terminalId: string): void {
    this.disarm(terminalId);
    this.deps.telemetry.setMoving(terminalId, false);
  }

  private arm(terminalId: string): void {
    if (this.disposed) return;
    this.disarm(terminalId);
    const timer = setTimeout(() => {
      this.windows.delete(terminalId);
      const snapshot = this.deps.telemetry.getTerminalSnapshot(terminalId);
      this.deps.log?.(`[activity] ${terminalId} ${snapshot && hasRuntime(snapshot) ? "didn't move after all" : "didn't start again; it's closed"}`);
      this.deps.telemetry.setMoving(terminalId, false);
    }, this.deps.windowMs ?? MOVE_WINDOW_MS);
    timer.unref?.();
    this.windows.set(terminalId, timer);
  }

  private disarm(terminalId: string): void {
    clearTimeout(this.windows.get(terminalId));
    this.windows.delete(terminalId);
  }

  /** What it runs in the background: the chat's own jobs, or what runs under its terminal, with explicit declarations applied. */
  runningJobs(terminalId: string): ActivityJob[] {
    const base = this.deps.chat.running(terminalId)
      ? runningChatJobs(this.deps.chat.jobs(terminalId))
      : this.deps.telemetry.backgroundJobs(terminalId);
    const snapshot = this.deps.telemetry.getTerminalSnapshot(terminalId);
    const declaredAtTurn = this.declaredTurn.get(terminalId);
    if (snapshot?.turn_started_at && snapshot.turn_started_at !== declaredAtTurn) this.declaredJobs.delete(terminalId);
    if (snapshot && !hasRuntime(snapshot)) this.declaredJobs.delete(terminalId);
    const declarations = this.declaredJobs.get(terminalId);
    const jobs = applyDeclaredBackgroundJobs(base, declarations);
    if (declarations) this.declaredJobs.set(terminalId, declarations.filter((decl) =>
      decl.class !== "finite" || !decl.observed || jobs.some((job) => job.class === "finite" && (decl.job ? job.name.toLowerCase().includes(decl.job.toLowerCase()) : job.name === decl.label)),
    ));
    return jobs;
  }

  /** Looks at a terminal's processes now; a chat's jobs are always current. */
  refresh(terminalId: string): Promise<void> {
    return this.deps.telemetry.refreshProcesses(terminalId);
  }

  /** Whether closing it would lose something. A shell's work is what runs in it now. */
  busyState(terminalType: string | null | undefined, terminalId: string): BusyState {
    const jobs = terminalType === "shell" ? [] : this.runningJobs(terminalId);
    return busyStateOf(terminalType, this.deps.telemetry.getTerminalSnapshot(terminalId), jobs);
  }

  /** Null for a terminal Feynest doesn't follow. */
  activity(terminalId: string): StampedActivity | null {
    const snapshot = this.deps.telemetry.getTerminalSnapshot(terminalId);
    return snapshot && { life: lifeOf(snapshot), turn: { ...turnOfSnapshot(snapshot), ...stampOfSnapshot(snapshot) }, work: workOf(this.runningJobs(terminalId)) };
  }

  /** The app is quitting: exits from here on mean nothing. */
  dispose(): void {
    this.disposed = true;
    for (const timer of this.windows.values()) clearTimeout(timer);
    this.windows.clear();
    this.declaredJobs.clear();
  }
}
