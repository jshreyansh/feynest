/**
 * Host-owned non-blocking node watches (T-108 Phase 2 & 3).
 *
 * Lets a manager (or any permitted agent) subscribe to a worker's completion
 * (`settled` or `turn_end`), `errored`, `closed`, or opt-in `waiting_for_human`
 * without blocking its own turn (fixing Antigravity `schedule` lockouts and
 * replacing long polling loops on `wait_for_nodes`).
 *
 * All wakes flow through the unified `WakeOutbox` (electron/wake-outbox.ts),
 * sharing `(subscriber, target, episode)` deduplication (`ask > task > watch`),
 * 4s coalescing, busy/draft/Stop holding, and hourly rate caps.
 */
import { randomUUID } from "node:crypto";
import {
  formatWatchOutputSnippet,
  isSettled,
  TURN_START_GRACE_MS,
  type ActivityJob,
  type AgentActivity,
  type NodeWatchView,
  type TurnOutcome,
  type WatchConfidence,
  type WatchUntil,
} from "../shared/agent-activity";
import type { NodeEventKind } from "./node-events";
import type { WakeKind } from "../shared/wake-visibility";
import type { WakeOutbox } from "./wake-outbox";

/** Wait after a background job exits in case the agent immediately starts a summary turn. */
export const WATCH_SETTLE_DELAY_MS = 2_500;
/** Max time a watch waits on `unknown`-class background jobs before sending an interim wake. */
export const UNKNOWN_JOB_HOLD_MS = 10 * 60_000;
/** Max time a `process_only` watch sits silent before sending one advisory note (never "done"). */
export const PROCESS_SILENCE_ADVISORY_MS = 10 * 60_000;
/** Grace period before a default watch (`includeWaiting: false`) wakes the subscriber about a stalled permission/input prompt. */
export const WAITING_HUMAN_GRACE_MS = 45_000;
/** Max concurrent active watches per subscriber agent. */
export const DEFAULT_MAX_WATCHES_PER_AGENT = 20;
/** Persisted watches older than this are dropped on restart. */
const WATCH_EXPIRE_MS = 24 * 60 * 60_000;
/** A prompt sent within this window before `watch_node` counts as the episode being watched. */
const RECENT_PROMPT_WINDOW_MS = 60_000;

export interface PersistedWatch {
  id: string;
  subscriberId: string;
  targetId: string;
  targetTitle: string;
  workdesk: string;
  launchId: string;
  until: WatchUntil;
  includeWaiting: boolean;
  oneShot: boolean;
  confidence: WatchConfidence;
  sinceEpisode: number;
  /**
   * The turn it was on when this was asked for (`TurnStamp.seq`): only a newer
   * one is the work being watched. Watches saved before turns had numbers lack it.
   */
  seqAtPrompt?: number;
  /** A prompt was sent to it: a turn has to follow. */
  awaitsStart?: boolean;
  createdAt: number;
  /** True if the target was running a turn or holding background jobs before restart. */
  hadActiveWork?: boolean;
}

interface ActiveWatch extends PersistedWatch {
  notifiedWaitingEpisode?: number;
  notifiedHoldTimeoutEpisode?: number;
  notifiedSilence?: boolean;
  settleTimer?: ReturnType<typeof setTimeout>;
  holdTimer?: ReturnType<typeof setTimeout>;
  silenceTimer?: ReturnType<typeof setTimeout>;
  waitingTimer?: ReturnType<typeof setTimeout>;
  startTimer?: ReturnType<typeof setTimeout>;
}

interface EpisodeState {
  episode: number;
  lastPromptEpisode: number;
  lastPromptAt: number;
  /** The turn it was on when that prompt was sent. */
  seqAtPrompt?: number;
  /** That prompt went to an agent that was open, so its turn should start soon. */
  startExpected?: boolean;
  lastEndedEpisode: number;
  lastSettledEpisode: number;
  lastOutcome?: TurnOutcome;
  lastError?: string;
  wasHolding: boolean;
  /** Subscriber ids whose wake directly caused this terminal's current/next turn. */
  wakeCausedBy?: Set<string>;
}

export interface RegisterWatchInput {
  subscriberId: string;
  targetId: string;
  targetTitle: string;
  workdesk: string;
  until?: WatchUntil;
  includeWaiting?: boolean;
  oneShot?: boolean;
  confidence: WatchConfidence;
  /** Optional explicit episode floor (e.g. from `spawn_terminal({ watch: true })`). */
  sinceEpisode?: number;
}

export interface RegisterWatchResult {
  watch_id: string;
  target: string;
  state: "watching" | "already_settled" | "already_closed";
  until: WatchUntil;
  include_waiting: boolean;
  confidence: WatchConfidence;
  note?: string;
}

export interface NodeWatchesDeps {
  launchId: string;
  outbox: WakeOutbox;
  /**
   * What became of a watched agent when the app restarted: it kept running, its
   * end has already been reported, or (the default) it was cut off.
   */
  afterRestart?: (watch: PersistedWatch) => "survived" | "reported" | "interrupted";
  /** Reads current activity for a terminal, or null if unknown. */
  activityOf: (terminalId: string) => AgentActivity | null;
  /** Its name on the workdesk, or empty when it has none of its own. */
  titleOf: (terminalId: string) => string;
  /** Optional reply snippet reader (for settled/turn_end wakes). */
  readReplySummary?: (terminalId: string) => string | null;
  /** Persists state changes (wired to WireStateFile). */
  changed?: () => void;
  /** Called when per-agent watch cap is hit so the user can be alerted. */
  onCapHit?: (subscriberId: string, detail: string) => void;
  settleDelayMs?: number;
  unknownJobHoldMs?: number;
  processSilenceMs?: number;
  waitingGraceMs?: number;
  startGraceMs?: number;
  maxWatchesPerAgent?: number;
  now?: () => number;
  log?: (line: string) => void;
}

function fail(status: number, code: string, message: string): never {
  throw Object.assign(new Error(message), { status, code });
}

function jobNames(jobs: readonly ActivityJob[]): string {
  return jobs.map((j) => j.name).slice(0, 5).join(", ");
}

export class NodeWatches {
  private readonly watches = new Map<string, ActiveWatch>();
  private readonly episodes = new Map<string, EpisodeState>();

  constructor(private readonly deps: NodeWatchesDeps) {}

  private now(): number {
    return this.deps.now?.() ?? Date.now();
  }

  private settleDelayMs(): number {
    return this.deps.settleDelayMs ?? WATCH_SETTLE_DELAY_MS;
  }

  private unknownJobHoldMs(): number {
    return this.deps.unknownJobHoldMs ?? UNKNOWN_JOB_HOLD_MS;
  }

  private processSilenceMs(): number {
    return this.deps.processSilenceMs ?? PROCESS_SILENCE_ADVISORY_MS;
  }

  private waitingGraceMs(): number {
    return this.deps.waitingGraceMs ?? WAITING_HUMAN_GRACE_MS;
  }

  private startGraceMs(): number {
    return this.deps.startGraceMs ?? TURN_START_GRACE_MS;
  }

  /**
   * Whether the turn that last ended is one this watch is about. By the turn's
   * number where there is one: compacting, or an old turn read again, ends
   * nothing new. Episodes are counted here only, so they start over with the app.
   */
  private reached(watch: ActiveWatch, episode: number, activity: AgentActivity | null): boolean {
    const seq = activity?.turn.seq;
    if (seq === undefined || watch.seqAtPrompt === undefined) return episode >= watch.sinceEpisode;
    return (activity!.turn.state === "active" ? seq - 1 : seq) > watch.seqAtPrompt;
  }

  private maxPerAgent(): number {
    return this.deps.maxWatchesPerAgent ?? DEFAULT_MAX_WATCHES_PER_AGENT;
  }

  private ensureEpisode(terminalId: string): EpisodeState {
    let state = this.episodes.get(terminalId);
    if (!state) {
      state = {
        episode: 0,
        lastPromptEpisode: 0,
        lastPromptAt: 0,
        lastEndedEpisode: 0,
        lastSettledEpisode: 0,
        wasHolding: false,
      };
      this.episodes.set(terminalId, state);
    }
    return state;
  }

  /** Current numeric episode for a terminal (0 if no turn/prompt observed yet). */
  episodeOf(terminalId: string): number {
    return this.episodes.get(terminalId)?.episode ?? 0;
  }

  /** Formatted episode key `<terminalId>:<episode>` for cross-source dedupe in WakeOutbox. */
  episodeKeyOf(terminalId: string): string {
    return `${terminalId}:${this.episodeOf(terminalId)}`;
  }

  /**
   * Called when an agent spawns a worker with an opening prompt or sends a prompt
   * (`spawn_terminal`, `send_prompt_to_node`, `send_to_connected`, `hand_over_task`).
   * Returns the episode number so a subsequent `watch_node` knows which work to await.
   * `seqAtPrompt` is the turn it was on before the prompt went, and `launching`
   * says the agent is only now opening, which can take longer than a turn's start.
   */
  notePromptSent(terminalId: string, queuedWhileBusy?: boolean, sent: { seqAtPrompt?: number; launching?: boolean } = {}): number {
    const state = this.ensureEpisode(terminalId);
    const activity = this.deps.activityOf(terminalId);
    const busy = queuedWhileBusy ?? (activity?.turn.state === "active" || activity?.turn.state === "waiting_human");
    // A follow-up accepted during an active turn belongs to a later episode.
    // Reserve its floor without relabelling the turn that is still running.
    const seqAtPrompt = sent.seqAtPrompt ?? activity?.turn.seq;
    // The turn it asked for can have come and gone before this is called.
    const alreadyRan = !busy && state.episode > 0 && seqAtPrompt !== undefined && (activity?.turn.seq ?? 0) > seqAtPrompt;
    const next = busy
      ? Math.max(state.episode, state.lastPromptEpisode) + 1
      : alreadyRan ? state.episode : state.episode === 0 || state.lastEndedEpisode >= state.episode
        ? Math.max(state.episode + 1, state.lastPromptEpisode)
        : state.episode;
    if (!busy) state.episode = next;
    state.lastPromptEpisode = next;
    state.lastPromptAt = this.now();
    state.seqAtPrompt = seqAtPrompt;
    state.startExpected = !sent.launching;
    // Explicit human/manager prompt is not an echo-wake turn.
    state.wakeCausedBy = undefined;
    return next;
  }

  /**
   * Called by `WakeOutbox.onWakeDelivered` when a wake about `targetIds` is
   * delivered into `subscriberId`. Marks `subscriberId`'s next turn as caused by
   * those targets so an echo turn never satisfies a reverse watch.
   */
  markWakeCaused(subscriberId: string, targetIds: readonly string[]): void {
    if (targetIds.length === 0) return;
    const state = this.ensureEpisode(subscriberId);
    state.wakeCausedBy ??= new Set();
    for (const id of targetIds) state.wakeCausedBy.add(id);
  }

  /**
   * Called when an explicit non-wake user turn begins on `terminalId`, clearing
   * any wake-caused echo tag.
   */
  noteUserTurn(terminalId: string): void {
    const state = this.episodes.get(terminalId);
    if (state) state.wakeCausedBy = undefined;
  }

  /** Called when a `process_only` terminal produces output, resetting its silence advisory timer. */
  noteProcessOutput(terminalId: string): void {
    for (const w of this.watches.values()) {
      if (w.targetId !== terminalId || w.confidence !== "process_only" || w.notifiedSilence) continue;
      this.armSilenceTimer(w);
    }
  }

  /** Whether any active watch is currently watching `targetId` (used for smart notification suppression). */
  isWatchedBy(targetId: string, predicate?: (subscriberId: string) => boolean): boolean {
    for (const w of this.watches.values()) {
      if (w.targetId !== targetId) continue;
      if (!predicate || predicate(w.subscriberId)) return true;
    }
    return false;
  }

  /** Active watches owned by `subscriberId` (optionally filtered to one `targetId`). */
  watchesFor(subscriberId: string, targetId?: string): NodeWatchView[] {
    const out: NodeWatchView[] = [];
    for (const w of this.watches.values()) {
      if (w.subscriberId !== subscriberId) continue;
      if (targetId && w.targetId !== targetId) continue;
      out.push({
        watch_id: w.id,
        target: w.targetId,
        until: w.until,
        include_waiting: w.includeWaiting,
        confidence: w.confidence,
      });
    }
    return out;
  }

  /** Checks if adding `subscriberId -> targetId` would create a cycle in active watches. */
  private wouldCreateCycle(subscriberId: string, targetId: string): boolean {
    const visited = new Set<string>();
    const queue = [targetId];
    while (queue.length > 0) {
      const current = queue.shift()!;
      if (current === subscriberId) return true;
      if (visited.has(current)) continue;
      visited.add(current);
      for (const w of this.watches.values()) {
        if (w.subscriberId === current && !visited.has(w.targetId)) {
          queue.push(w.targetId);
        }
      }
    }
    return false;
  }

  /** Registers a new non-blocking watch. */
  register(input: RegisterWatchInput): RegisterWatchResult {
    const { subscriberId, targetId, workdesk, confidence } = input;
    const until: WatchUntil = input.until ?? "settled";
    const includeWaiting = input.includeWaiting === true;
    const oneShot = input.oneShot !== false;

    if (subscriberId === targetId) {
      fail(400, "self_watch", "An agent cannot watch itself.");
    }
    if (this.wouldCreateCycle(subscriberId, targetId)) {
      fail(400, "watch_cycle", `Watching "${targetId}" would create a watch cycle back to you.`);
    }

    // One it closed and is watching again is there again.
    this.deps.outbox.reopened(subscriberId, targetId);

    const now = this.now();
    const ep = this.ensureEpisode(targetId);
    const activity = this.deps.activityOf(targetId);

    // Determine which episode this watch expects:
    // - Explicit `sinceEpisode` (e.g. from spawn_terminal or send_prompt_to_node) wins.
    // - Active turn or holding jobs -> max of current episode and any recently queued prompt floor.
    // - Recent prompt sent to this target -> that prompt's episode (closes finished-before-registration race!).
    // - Otherwise idle with no recent prompt -> next episode (`ep.episode + 1`), so stale pre-prompt idle never fires.
    const recentPrompt =
      ep.lastPromptEpisode > 0 && now - ep.lastPromptAt <= RECENT_PROMPT_WINDOW_MS
        ? ep.lastPromptEpisode
        : 0;
    let sinceEpisode: number;
    if (typeof input.sinceEpisode === "number" && input.sinceEpisode > 0) {
      sinceEpisode = input.sinceEpisode;
    } else if (
      activity &&
      (activity.turn.state === "active" || activity.turn.state === "waiting_human" || activity.work.state === "holding")
    ) {
      sinceEpisode = Math.max(1, ep.episode, recentPrompt);
    } else if (recentPrompt > 0) {
      sinceEpisode = recentPrompt;
    } else {
      sinceEpisode = ep.episode + 1;
    }

    // The same choice in turn numbers.
    const seq = activity?.turn.seq;
    const forPrompt = recentPrompt > 0 && sinceEpisode === recentPrompt;
    const seqAtPrompt = forPrompt && ep.seqAtPrompt !== undefined
      ? ep.seqAtPrompt
      : seq === undefined
        ? undefined
        : activity!.turn.state === "active" || activity!.turn.state === "waiting_human" || activity!.work.state === "holding"
          ? seq - 1
          : seq;
    const awaitsStart = forPrompt && ep.startExpected === true && seqAtPrompt !== undefined;

    // Reuse existing identical active watch instead of duplicating, advancing its
    // episode floor when a follow-up prompt targets a newer episode.
    for (const existing of this.watches.values()) {
      if (
        existing.subscriberId === subscriberId &&
        existing.targetId === targetId &&
        existing.until === until &&
        existing.includeWaiting === includeWaiting
      ) {
        if (sinceEpisode > existing.sinceEpisode || (seqAtPrompt !== undefined && seqAtPrompt > (existing.seqAtPrompt ?? -1))) {
          existing.sinceEpisode = Math.max(sinceEpisode, existing.sinceEpisode);
          existing.seqAtPrompt = seqAtPrompt;
          existing.awaitsStart = awaitsStart || undefined;
          this.clearTimers(existing);
          this.deps.changed?.();
        }
        if (awaitsStart) {
          existing.awaitsStart = true;
          this.armStartTimer(existing);
        }
        return {
          watch_id: existing.id,
          target: targetId,
          state: "watching",
          until,
          include_waiting: includeWaiting,
          confidence: existing.confidence,
          ...(existing.confidence === "process_only" ? { note: processOnlyNote(input.targetTitle) } : {}),
        };
      }
    }

    const activeForSubscriber = [...this.watches.values()].filter((w) => w.subscriberId === subscriberId).length;
    if (activeForSubscriber >= this.maxPerAgent()) {
      const detail = `Agent ${this.deps.titleOf(subscriberId) || subscriberId} hit the limit of ${this.maxPerAgent()} active node watches.`;
      this.deps.onCapHit?.(subscriberId, detail);
      fail(429, "watch_limit", `${detail} Unwatch finished or unneeded nodes first.`);
    }

    const watch: ActiveWatch = {
      id: `watch-${randomUUID().slice(0, 12)}`,
      subscriberId,
      targetId,
      targetTitle: input.targetTitle,
      workdesk,
      launchId: this.deps.launchId,
      until,
      includeWaiting,
      oneShot,
      confidence,
      sinceEpisode,
      ...(seqAtPrompt !== undefined ? { seqAtPrompt } : {}),
      ...(awaitsStart ? { awaitsStart } : {}),
      createdAt: now,
      hadActiveWork: Boolean(
        activity && (activity.turn.state === "active" || activity.turn.state === "waiting_human" || activity.work.state === "holding"),
      ),
    };

    // Immediate check: already closed?
    if (activity && activity.life === "closed") {
      this.fireWatch(watch, "closed", ep.episode, activity);
      return {
        watch_id: watch.id,
        target: targetId,
        state: "already_closed",
        until,
        include_waiting: includeWaiting,
        confidence,
      };
    }

    // Immediate check: already finished the episode we are watching (finished-before-registration race)?
    if (confidence !== "process_only" && activity && activity.turn.state === "ended") {
      if (until === "turn_end" && this.reached(watch, ep.lastEndedEpisode, activity)) {
        const reason = activity.turn.outcome === "error" ? "errored" : "turn_end";
        this.fireWatch(watch, reason, ep.lastEndedEpisode, activity, activity.turn.error);
        return {
          watch_id: watch.id,
          target: targetId,
          state: "already_settled",
          until,
          include_waiting: includeWaiting,
          confidence,
        };
      }
      if (until === "settled" && this.reached(watch, ep.lastSettledEpisode, activity) && isSettled(activity)) {
        const reason = activity.turn.outcome === "error" ? "errored" : "settled";
        this.fireWatch(watch, reason, ep.lastSettledEpisode, activity, activity.turn.error);
        return {
          watch_id: watch.id,
          target: targetId,
          state: "already_settled",
          until,
          include_waiting: includeWaiting,
          confidence,
        };
      }
    }

    this.watches.set(watch.id, watch);

    // If waiting_for_human is already active right now:
    // - includeWaiting: notify once immediately.
    // - default watch: arm the stall grace timer so prolonged permission waits surface without quick-approval spam.
    if (activity?.turn.state === "waiting_human" && this.reached(watch, ep.episode, activity)) {
      if (includeWaiting) {
        watch.notifiedWaitingEpisode = ep.episode;
        this.enqueueWatchWake(watch, "waiting_for_human", ep.episode, activity);
      } else {
        this.armWaitingGraceTimer(watch, ep.episode);
      }
    }

    // If target already ended its turn and is currently holding on unknown jobs, arm bounded hold timer.
    if (
      until === "settled" &&
      confidence !== "process_only" &&
      activity?.turn.state === "ended" &&
      activity.work.state === "holding" &&
      this.reached(watch, ep.lastEndedEpisode, activity)
    ) {
      ep.wasHolding = true;
      this.maybeArmUnknownHoldTimer(watch, ep.lastEndedEpisode, activity);
    }

    if (confidence === "process_only") {
      this.armSilenceTimer(watch);
    }
    this.armStartTimer(watch);

    this.deps.changed?.();
    return {
      watch_id: watch.id,
      target: targetId,
      state: "watching",
      until,
      include_waiting: includeWaiting,
      confidence,
      ...(confidence === "process_only" ? { note: processOnlyNote(input.targetTitle) } : {}),
    };
  }

  /** Cancels a watch owned by `subscriberId`. Returns true if found and cancelled. */
  unwatch(subscriberId: string, watchId: string): boolean {
    const watch = this.watches.get(watchId);
    if (!watch || watch.subscriberId !== subscriberId) return false;
    this.removeWatch(watch);
    this.deps.changed?.();
    return true;
  }

  /** `subscriberId` closed `targetId` itself: it isn't told of that. Anyone else watching still is. */
  dropFor(subscriberId: string, targetId: string): number {
    const own = [...this.watches.values()].filter((w) => w.subscriberId === subscriberId && w.targetId === targetId);
    for (const w of own) this.removeWatch(w);
    if (own.length > 0) this.deps.changed?.();
    return own.length;
  }

  /**
   * Feeds a terminal's live `AgentActivity` and optional transition events into
   * the watch manager.
   */
  observeActivity(
    terminalId: string,
    activity: AgentActivity,
    events: ReadonlyArray<{ kind: NodeEventKind; detail?: string }> = [],
  ): void {
    const ep = this.ensureEpisode(terminalId);
    const hasEvent = (kind: NodeEventKind) => events.some((e) => e.kind === kind);

    if (hasEvent("turn_started") || (activity.turn.state === "active" && ep.lastEndedEpisode >= ep.episode)) {
      if (ep.episode === 0 || ep.lastEndedEpisode >= ep.episode) {
        ep.episode += 1;
      }
      ep.wasHolding = false;
      // Cancel any pending settle/hold timers: the agent started a new (e.g. summary) turn!
      for (const w of this.watches.values()) {
        if (w.targetId !== terminalId) continue;
        this.clearTimers(w);
        w.hadActiveWork = true;
      }
    }

    if (activity.life === "closed" || hasEvent("closed")) {
      // Fire all watches targeting this terminal.
      for (const w of [...this.watches.values()]) {
        if (w.targetId === terminalId) {
          this.fireWatch(w, "closed", ep.episode, activity);
        } else if (w.subscriberId === terminalId) {
          // Subscriber itself closed: drop its watches.
          this.removeWatch(w);
        }
      }
      this.deps.changed?.();
      return;
    }

    for (const w of this.watches.values()) if (w.targetId === terminalId) this.armStartTimer(w);

    // A prompt was sent and no turn has begun: how the last one ended isn't news.
    if (
      activity.turn.state === "ended" &&
      activity.turn.seq !== undefined &&
      ep.seqAtPrompt !== undefined &&
      activity.turn.seq <= ep.seqAtPrompt &&
      ep.episode === ep.lastPromptEpisode &&
      ep.lastEndedEpisode < ep.episode
    ) return;

    const erroredEvent = events.find((e) => e.kind === "errored");
    const turnCompletedEvent = events.find((e) => e.kind === "turn_completed");
    const waitingEvent = events.find((e) => e.kind === "waiting_for_human");

    // Update ended/settled tracking.
    if (erroredEvent || (activity.turn.state === "ended" && activity.turn.outcome === "error" && ep.lastEndedEpisode < ep.episode)) {
      const episode = Math.max(1, ep.episode);
      ep.episode = episode;
      ep.lastEndedEpisode = episode;
      ep.lastSettledEpisode = episode;
      ep.lastOutcome = "error";
      ep.lastError = erroredEvent?.detail ?? (activity.turn.state === "ended" ? activity.turn.error : undefined);
      ep.wasHolding = false;
      const causedBy = ep.wakeCausedBy;
      ep.wakeCausedBy = undefined;

      for (const w of [...this.watches.values()]) {
        if (w.targetId !== terminalId || !this.reached(w, episode, activity)) continue;
        if (causedBy?.has(w.subscriberId)) continue;
        this.fireWatch(w, "errored", episode, activity, ep.lastError);
      }
      this.deps.changed?.();
      return;
    }

    if (waitingEvent || activity.turn.state === "waiting_human") {
      const episode = Math.max(1, ep.episode);
      ep.episode = episode;
      for (const w of this.watches.values()) {
        if (w.targetId !== terminalId || !this.reached(w, episode, activity)) continue;
        if (w.notifiedWaitingEpisode === episode) continue;
        if (w.includeWaiting) {
          w.notifiedWaitingEpisode = episode;
          this.enqueueWatchWake(w, "waiting_for_human", episode, activity);
        } else {
          this.armWaitingGraceTimer(w, episode);
        }
      }
    } else {
      for (const w of this.watches.values()) {
        if (w.targetId !== terminalId || !w.waitingTimer) continue;
        clearTimeout(w.waitingTimer);
        w.waitingTimer = undefined;
      }
    }

    const turnJustEnded =
      Boolean(turnCompletedEvent) ||
      (activity.turn.state === "ended" && activity.turn.outcome !== "error" && ep.episode > 0 && ep.lastEndedEpisode < ep.episode);

    if (turnJustEnded) {
      if (turnCompletedEvent && ep.episode > 0 && ep.lastEndedEpisode >= ep.episode && ep.lastPromptEpisode > ep.episode) {
        ep.episode += 1;
      }
      const episode = Math.max(1, ep.episode);
      ep.episode = episode;
      ep.lastEndedEpisode = episode;
      ep.lastOutcome = activity.turn.state === "ended" ? activity.turn.outcome : turnCompletedEvent?.detail === "aborted" ? "aborted" : "ok";
      ep.lastError = undefined;
      const causedBy = ep.wakeCausedBy;
      ep.wakeCausedBy = undefined;

      // Fire `turn_end` watches right away.
      for (const w of [...this.watches.values()]) {
        if (w.targetId !== terminalId || w.confidence === "process_only" || w.until !== "turn_end" || !this.reached(w, episode, activity)) continue;
        if (causedBy?.has(w.subscriberId)) continue;
        this.fireWatch(w, "turn_end", episode, activity);
      }

      if (activity.work.state === "holding") {
        ep.wasHolding = true;
        for (const w of this.watches.values()) {
          if (w.targetId !== terminalId || w.confidence === "process_only" || w.until !== "settled" || !this.reached(w, episode, activity)) continue;
          if (causedBy?.has(w.subscriberId)) continue;
          w.hadActiveWork = true;
          this.maybeArmUnknownHoldTimer(w, episode, activity);
        }
      } else {
        ep.lastSettledEpisode = episode;
        ep.wasHolding = false;
        for (const w of [...this.watches.values()]) {
          if (w.targetId !== terminalId || w.confidence === "process_only" || w.until !== "settled" || !this.reached(w, episode, activity)) continue;
          if (causedBy?.has(w.subscriberId)) continue;
          this.fireWatch(w, "settled", episode, activity);
        }
      }
      this.deps.changed?.();
      return;
    }

    // A second job can start while the previous job's settle timer is pending.
    if (activity.turn.state === "ended" && activity.work.state === "holding") {
      ep.wasHolding = true;
      for (const w of this.watches.values()) {
        if (w.targetId !== terminalId) continue;
        if (w.settleTimer) clearTimeout(w.settleTimer);
        w.settleTimer = undefined;
      }
    }

    // Background jobs transitioned out of `holding` after the turn already ended!
    if (ep.wasHolding && activity.turn.state === "ended" && activity.work.state !== "holding") {
      ep.wasHolding = false;
      const episode = ep.lastEndedEpisode;
      ep.lastSettledEpisode = episode;
      for (const w of this.watches.values()) {
        if (w.targetId !== terminalId || w.confidence === "process_only" || w.until !== "settled" || !this.reached(w, episode, activity)) continue;
        // Wait settleDelayMs in case the agent immediately starts a summary turn after its job exits.
        this.armSettleTimer(w, episode);
      }
      this.deps.changed?.();
    }
  }

  /**
   * Called when an agent explicitly reports completion (`emit_event` / `finish_task`)
   * on a `process_only` target so watches don't hang silently.
   */
  noteExplicitReport(targetId: string, summary: string): void {
    const ep = this.ensureEpisode(targetId);
    const activity = this.deps.activityOf(targetId);
    for (const w of [...this.watches.values()]) {
      if (w.targetId !== targetId || w.confidence !== "process_only") continue;
      this.fireWatch(w, "explicit_report", ep.episode, activity, summary);
    }
    this.deps.changed?.();
  }

  private armSettleTimer(watch: ActiveWatch, episode: number): void {
    if (watch.settleTimer) clearTimeout(watch.settleTimer);
    if (watch.holdTimer) {
      clearTimeout(watch.holdTimer);
      watch.holdTimer = undefined;
    }
    const delay = this.settleDelayMs();
    if (delay <= 0) {
      const latest = this.deps.activityOf(watch.targetId);
      if (latest && latest.turn.state === "ended" && latest.work.state !== "holding" && this.reached(watch, episode, latest)) {
        this.fireWatch(watch, "settled", episode, latest);
        this.deps.changed?.();
      }
      return;
    }
    watch.settleTimer = setTimeout(() => {
      watch.settleTimer = undefined;
      if (!this.watches.has(watch.id)) return;
      const latest = this.deps.activityOf(watch.targetId);
      // If a summary turn started during the settle window, keep waiting!
      if (!latest || latest.turn.state === "active" || latest.turn.state === "waiting_human" || latest.work.state === "holding") {
        return;
      }
      if (!this.reached(watch, episode, latest)) return;
      this.fireWatch(watch, "settled", episode, latest);
      this.deps.changed?.();
    }, delay);
    watch.settleTimer.unref?.();
  }

  private maybeArmUnknownHoldTimer(watch: ActiveWatch, episode: number, activity: AgentActivity): void {
    if (activity.work.state !== "holding") return;
    // Bounded 10-min hold applies when only `unknown`-class jobs are holding (not explicit `finite` subagents/builds).
    const hasFinite = activity.work.jobs.some((j) => j.class === "finite");
    if (hasFinite || watch.holdTimer || watch.notifiedHoldTimeoutEpisode === episode) return;
    watch.holdTimer = setTimeout(() => {
      watch.holdTimer = undefined;
      if (!this.watches.has(watch.id)) return;
      const latest = this.deps.activityOf(watch.targetId);
      if (!latest || latest.turn.state !== "ended" || latest.work.state !== "holding") return;
      watch.notifiedHoldTimeoutEpisode = episode;
      this.enqueueWatchWake(watch, "still_running", episode, latest);
    }, this.unknownJobHoldMs());
    watch.holdTimer.unref?.();
  }

  /**
   * A prompt was accepted: if no turn follows, that is the news. While an
   * earlier turn is still on, its time hasn't begun; the next change after
   * that turn ends starts it.
   */
  private armStartTimer(watch: ActiveWatch): void {
    const waits = () => {
      const activity = this.deps.activityOf(watch.targetId);
      return watch.awaitsStart && watch.confidence !== "process_only" && activity?.life !== "closed" &&
        activity?.turn.seq !== undefined && watch.seqAtPrompt !== undefined && activity.turn.seq <= watch.seqAtPrompt &&
        activity.turn.state !== "active" && activity.turn.state !== "waiting_human";
    };
    if (!waits()) {
      clearTimeout(watch.startTimer);
      watch.startTimer = undefined;
      return;
    }
    if (watch.startTimer) return;
    watch.startTimer = setTimeout(() => {
      watch.startTimer = undefined;
      if (!this.watches.has(watch.id) || !waits()) return;
      const activity = this.deps.activityOf(watch.targetId);
      // Changing between its terminal and its chat: it can't start one yet.
      if (activity?.life === "moving") {
        this.armStartTimer(watch);
        return;
      }
      this.fireWatch(watch, "didnt_start", this.ensureEpisode(watch.targetId).episode, activity);
      this.deps.changed?.();
    }, this.startGraceMs());
    watch.startTimer.unref?.();
  }

  private armSilenceTimer(watch: ActiveWatch): void {
    if (watch.silenceTimer) clearTimeout(watch.silenceTimer);
    watch.silenceTimer = setTimeout(() => {
      watch.silenceTimer = undefined;
      if (!this.watches.has(watch.id) || watch.notifiedSilence) return;
      const latest = this.deps.activityOf(watch.targetId);
      if (!latest || latest.life === "closed") return;
      watch.notifiedSilence = true;
      const title = this.deps.titleOf(watch.targetId) || watch.targetTitle;
      this.deps.outbox.enqueue({
        key: `watch:${watch.id}:silence`,
        subscriberId: watch.subscriberId,
        workdesk: watch.workdesk,
        source: "watch",
        group: "watch",
        targetId: watch.targetId,
        text: `${title} (terminal ${watch.targetId}) has produced no output for 10 minutes — still running, not confirmed done (process_only).`,
        meta: { kind: "silence" satisfies WakeKind, targetTitle: title },
      });
    }, this.processSilenceMs());
    watch.silenceTimer.unref?.();
  }

  private armWaitingGraceTimer(watch: ActiveWatch, episode: number): void {
    if (watch.waitingTimer || watch.notifiedWaitingEpisode === episode) return;
    const delay = this.waitingGraceMs();
    if (delay <= 0) return;
    watch.waitingTimer = setTimeout(() => {
      watch.waitingTimer = undefined;
      if (!this.watches.has(watch.id) || watch.notifiedWaitingEpisode === episode) return;
      const latest = this.deps.activityOf(watch.targetId);
      if (!latest || latest.life === "closed" || latest.turn.state !== "waiting_human") return;
      watch.notifiedWaitingEpisode = episode;
      this.enqueueWatchWake(watch, "waiting_for_human", episode, latest);
    }, delay);
    watch.waitingTimer.unref?.();
  }

  private fireWatch(
    watch: ActiveWatch,
    reason: "settled" | "turn_end" | "errored" | "closed" | "explicit_report" | "didnt_start",
    episode: number,
    activity: AgentActivity | null,
    detail?: string,
  ): void {
    if (watch.oneShot) {
      this.removeWatch(watch);
    } else {
      this.clearTimers(watch);
      watch.sinceEpisode = episode + 1;
      watch.awaitsStart = undefined;
      if (activity?.turn.seq !== undefined) watch.seqAtPrompt = activity.turn.seq;
    }
    this.enqueueWatchWake(watch, reason, episode, activity, detail);
  }

  private enqueueWatchWake(
    watch: ActiveWatch,
    reason: Extract<WakeKind, "settled" | "turn_end" | "errored" | "closed" | "waiting_for_human" | "still_running" | "explicit_report" | "didnt_start">,
    episode: number,
    activity: AgentActivity | null,
    detail?: string,
  ): void {
    const title = this.deps.titleOf(watch.targetId) || watch.targetTitle;
    const ref = `${title} (terminal ${watch.targetId})`;
    const leftRunning =
      activity?.work.state === "left_running" && activity.work.jobs.length > 0
        ? ` (left running: ${jobNames(activity.work.jobs)})`
        : "";
    const holding =
      activity?.work.state === "holding" && activity.work.jobs.length > 0
        ? ` (${jobNames(activity.work.jobs)})`
        : "";

    let line: string;
    switch (reason) {
      case "settled":
        line = `${ref} finished${leftRunning}.`;
        break;
      case "turn_end":
        line = `${ref} ended its turn${holding || leftRunning}.`;
        break;
      case "errored":
        line = `${ref} failed${detail ? `: ${detail.slice(0, 200)}` : ""}.`;
        break;
      case "closed":
        line = `${ref} closed.`;
        break;
      case "waiting_for_human":
        line = `${ref} is waiting for the user's input or approval.`;
        break;
      case "still_running":
        line = `${ref} ended its turn, still running: ${activity?.work.state === "holding" ? jobNames(activity.work.jobs) : "background work"}. You'll be notified again when it exits.`;
        break;
      case "didnt_start":
        line = `${ref} didn't start a turn on your prompt within ${Math.round(this.startGraceMs() / 1000)} seconds. It did no work on it that Feynest can see. Check the agent before you send the prompt again.`;
        break;
      case "explicit_report":
        line = `${ref} reported: ${detail ? detail.slice(0, 200) : "done"}.`;
        break;
    }

    if ((reason === "settled" || reason === "turn_end") && this.deps.readReplySummary) {
      const rawReply = this.deps.readReplySummary(watch.targetId);
      if (rawReply) {
        const snippet = formatWatchOutputSnippet(title, rawReply);
        if (snippet) line = `${line}\n${snippet}`;
      }
    }

    // Only terminal-completion reasons participate in `(target, episode)` dedupe with ask & task.
    const episodeKey =
      reason === "settled" || reason === "turn_end" || reason === "errored"
        ? `${watch.targetId}:${episode}`
        : undefined;

    this.deps.outbox.enqueue({
      key: `watch:${watch.id}:${reason}:${episode}`,
      subscriberId: watch.subscriberId,
      workdesk: watch.workdesk,
      source: "watch",
      group: "watch",
      ...(episodeKey ? { episodeKey } : {}),
      targetId: watch.targetId,
      text: line,
      meta: { kind: reason, targetTitle: title },
    });
  }

  private clearTimers(watch: ActiveWatch): void {
    clearTimeout(watch.startTimer);
    watch.startTimer = undefined;
    if (watch.settleTimer) {
      clearTimeout(watch.settleTimer);
      watch.settleTimer = undefined;
    }
    if (watch.holdTimer) {
      clearTimeout(watch.holdTimer);
      watch.holdTimer = undefined;
    }
    if (watch.silenceTimer) {
      clearTimeout(watch.silenceTimer);
      watch.silenceTimer = undefined;
    }
    if (watch.waitingTimer) {
      clearTimeout(watch.waitingTimer);
      watch.waitingTimer = undefined;
    }
  }

  private removeWatch(watch: ActiveWatch): void {
    this.clearTimers(watch);
    this.watches.delete(watch.id);
  }

  /** Serializable snapshot for `wire-state.ts`. */
  snapshot(): PersistedWatch[] {
    return [...this.watches.values()].map(
      ({ id, subscriberId, targetId, targetTitle, workdesk, launchId, until, includeWaiting, oneShot, confidence, sinceEpisode, seqAtPrompt, awaitsStart, createdAt, hadActiveWork }) => ({
        id,
        subscriberId,
        targetId,
        targetTitle,
        workdesk,
        launchId,
        until,
        includeWaiting,
        oneShot,
        confidence,
        sinceEpisode,
        ...(seqAtPrompt !== undefined ? { seqAtPrompt } : {}),
        ...(awaitsStart ? { awaitsStart } : {}),
        createdAt,
        ...(hadActiveWork ? { hadActiveWork: true } : {}),
      }),
    );
  }

  /**
   * Restores persisted watches after an app restart or reload.
   * - Watches for another workdesk or older than 24h are expired silently.
   * - Watches from a previous launch (`launchId !== this.deps.launchId`) report
   *   `"interrupted"` (never `"done"`) and are cleared so stale runs aren't
   *   confused with completed work.
   */
  restart(saved: readonly PersistedWatch[] | undefined, activeWorkdesk?: string | null): PersistedWatch[] {
    for (const w of this.watches.values()) this.clearTimers(w);
    this.watches.clear();
    const interrupted: PersistedWatch[] = [];
    const now = this.now();
    for (const w of saved ?? []) {
      if (now - w.createdAt > WATCH_EXPIRE_MS) continue;
      if (activeWorkdesk && w.workdesk !== activeWorkdesk) continue;
      const fate = w.launchId === this.deps.launchId ? "same_launch" : this.deps.afterRestart?.(w) ?? "interrupted";
      if (fate === "survived") {
        this.rearm(w);
        continue;
      }
      if (fate !== "same_launch") {
        interrupted.push(w);
        if (fate === "reported") continue;
        const ref = `${w.targetTitle} (terminal ${w.targetId})`;
        this.deps.outbox.enqueue({
          key: `watch:${w.id}:interrupted:${this.deps.launchId}`,
          subscriberId: w.subscriberId,
          workdesk: w.workdesk,
          source: "watch",
          group: "watch",
          targetId: w.targetId,
          text: `${ref} was interrupted when Feynest restarted before its watched work finished (status: interrupted, not confirmed done).`,
          meta: { kind: "interrupted" satisfies WakeKind, targetTitle: w.targetTitle },
        });
        continue;
      }
      this.rearm(w);
    }
    this.deps.changed?.();
    return interrupted;
  }

  /**
   * Takes a saved watch up again. One saved without a turn number waits for
   * the next turn, or for the one that's on; a number from the future means
   * the saved turns were lost, and waiting for it would never end.
   */
  private rearm(saved: PersistedWatch): void {
    const watch: ActiveWatch = { ...saved, launchId: this.deps.launchId };
    const turn = this.deps.activityOf(saved.targetId)?.turn;
    if (turn?.seq !== undefined) {
      const current = turn.state === "active" || turn.state === "waiting_human" ? turn.seq - 1 : turn.seq;
      watch.seqAtPrompt = Math.min(saved.seqAtPrompt ?? current, turn.seq);
    }
    this.watches.set(watch.id, watch);
    this.armStartTimer(watch);
  }

  dispose(): void {
    for (const w of this.watches.values()) this.clearTimers(w);
    this.watches.clear();
  }
}

function processOnlyNote(targetTitle: string): string {
  return `${targetTitle} is a process-only terminal: Feynest cannot observe its turns and will never guess "done" from silence. You'll be woken if it closes, explicitly reports via emit_event/finish_task, or stays silent for 10 minutes.`;
}
