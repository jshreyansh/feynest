/**
 * Durable Delegation Store & Acknowledged Attempt Protocol (Phase 2).
 *
 * Persists every delegated worker, watch, ask, tracked hand-off, and cross-desk
 * link under a crash-atomic JSON ledger (`tmp -> fsync -> rename`, mode 0600).
 * Guarantees:
 * 1. Write-before-send: records exist on disk before workers or wakes execute.
 * 2. Attempt isolation: each retry advances `attemptId`; late completions from
 *    superseded or cancelled attempts are deterministically rejected.
 * 3. Idempotent acknowledgement: recipient delivery carries a unique `deliveryId`.
 * 4. Restart reconciliation: live daemonized workers resume as `running`;
 *    workers that exited while Feynest was closed resolve with their exit code;
 *    lost processes fail cleanly instead of hanging forever.
 * 5. Turn & duration circuit breakers: trips once per attempt. Stopping the
 *    worker is up to whoever listens (electron/delegation-lifecycle.ts).
 * 6. An outcome is final: nothing overwrites a completed, failed or cancelled
 *    attempt. More work on the same worker is a new attempt.
 */

import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import type {
  CompleteAttemptResult,
  DelegationKind,
  DelegationRecord,
  GuardrailTrip,
  IsolationMode,
  RestartReconcileSummary,
} from "../shared/delegation";
import { packCanWrite, type ToolPackId } from "../shared/mcp-tool-packs";

export interface BeginAttemptInput {
  delegationId?: string;
  kind: DelegationKind;
  workdeskId: string;
  subscriberId: string;
  targetId: string;
  targetTitle: string;
  cwd?: string;
  repoPath?: string;
  worktreePath?: string;
  branch?: string;
  baseBranch?: string;
  isolationMode?: IsolationMode;
  toolPack?: ToolPackId;
  daemonized?: boolean;
  maxDurationMs?: number;
  maxTurns?: number;
  initialState?: "queued" | "running";
  /** The first turn of the worker that belongs to this attempt. */
  turnSeq?: number;
  /** When its prompt was handed over. */
  promptedAt?: number;
}

export interface DelegationStoreDeps {
  file?: string;
  now?: () => number;
  newId?: () => string;
  onChange?: (records: readonly DelegationRecord[]) => void;
  onGuardrailTrip?: (trip: GuardrailTrip) => void;
  log?: (line: string) => void;
}

const MAX_RECORDS = 500;
const ACTIVE_STATES = new Set(["queued", "running", "waiting_human"]);

/** How long a delegation has worked, all its attempts together. */
function usedMs(g: NonNullable<DelegationRecord["guardrails"]>, until: number): number {
  return (g.activeMs ?? 0) + Math.max(0, until - g.startedAt);
}

export class DelegationStore {
  private readonly records = new Map<string, DelegationRecord>();
  private readonly now: () => number;
  private readonly newId: () => string;

  constructor(private readonly deps: DelegationStoreDeps = {}) {
    this.now = deps.now ?? Date.now;
    this.newId = deps.newId ?? randomUUID;
    this.load();
  }

  /** Creates a new delegation or advances `attemptNumber`/`attemptId` on retry (write-before-send). */
  beginAttempt(input: BeginAttemptInput): DelegationRecord {
    const now = this.now();
    const delegationId = input.delegationId?.trim() || `del-${this.newId().slice(0, 12)}`;
    const existing = this.records.get(delegationId);
    const attemptNumber = (existing?.attemptNumber ?? 0) + 1;
    const attemptId = `${delegationId}:a${attemptNumber}`;
    const deliveryId = `dlv-${this.newId().slice(0, 12)}`;

    const hasGuardrails =
      (typeof input.maxDurationMs === "number" && input.maxDurationMs > 0) ||
      (typeof input.maxTurns === "number" && input.maxTurns > 0);

    const record: DelegationRecord = {
      delegationId,
      attemptId,
      attemptNumber,
      deliveryId,
      kind: input.kind,
      workdeskId: input.workdeskId,
      subscriberId: input.subscriberId,
      targetId: input.targetId,
      targetTitle: input.targetTitle,
      state: input.initialState ?? "running",
      createdAt: existing?.createdAt ?? now,
      updatedAt: now,
      ...(input.turnSeq !== undefined ? { turnSeq: input.turnSeq } : {}),
      ...(input.promptedAt !== undefined ? { promptedAt: input.promptedAt } : {}),
      ...(input.cwd ? { cwd: input.cwd } : existing?.cwd ? { cwd: existing.cwd } : {}),
      ...(input.repoPath ? { repoPath: input.repoPath } : existing?.repoPath ? { repoPath: existing.repoPath } : {}),
      ...(input.worktreePath ? { worktreePath: input.worktreePath } : existing?.worktreePath ? { worktreePath: existing.worktreePath } : {}),
      ...(input.branch ? { branch: input.branch } : existing?.branch ? { branch: existing.branch } : {}),
      ...(input.baseBranch ? { baseBranch: input.baseBranch } : existing?.baseBranch ? { baseBranch: existing.baseBranch } : {}),
      ...(input.isolationMode ? { isolationMode: input.isolationMode } : existing?.isolationMode ? { isolationMode: existing.isolationMode } : {}),
      ...(input.toolPack ? { toolPack: input.toolPack } : existing?.toolPack ? { toolPack: existing.toolPack } : {}),
      ...(input.daemonized !== undefined ? { daemonized: input.daemonized } : existing?.daemonized !== undefined ? { daemonized: existing.daemonized } : {}),
      ...(hasGuardrails
        ? {
            guardrails: {
              ...(input.maxDurationMs ? { maxDurationMs: input.maxDurationMs } : {}),
              ...(input.maxTurns ? { maxTurns: input.maxTurns } : {}),
              startedAt: now,
              turnsObserved: 0,
            },
          }
        : {}),
    };

    this.records.set(delegationId, record);
    this.prune();
    this.save();
    this.emit();
    return structuredClone(record);
  }

  get(delegationId: string): DelegationRecord | null {
    const rec = this.records.get(delegationId);
    return rec ? structuredClone(rec) : null;
  }

  list(filter?: { subscriberId?: string; workdeskId?: string; targetId?: string; activeOnly?: boolean }): DelegationRecord[] {
    const out: DelegationRecord[] = [];
    for (const rec of this.records.values()) {
      if (filter?.subscriberId && rec.subscriberId !== filter.subscriberId) continue;
      if (filter?.workdeskId && rec.workdeskId !== filter.workdeskId) continue;
      if (filter?.targetId && rec.targetId !== filter.targetId) continue;
      if (filter?.activeOnly && !ACTIVE_STATES.has(rec.state)) continue;
      out.push(structuredClone(rec));
    }
    return out.sort((a, b) => b.updatedAt - a.updatedAt);
  }

  /** Marks an active attempt as waiting on human approval/input. */
  markWaitingHuman(delegationId: string, attemptId?: string): boolean {
    const rec = this.records.get(delegationId);
    if (!rec || !ACTIVE_STATES.has(rec.state)) return false;
    if (attemptId && rec.attemptId !== attemptId) return false;
    if (rec.state === "waiting_human") return true;
    rec.state = "waiting_human";
    rec.updatedAt = this.now();
    this.save();
    this.emit();
    return true;
  }

  /** Resumes an active attempt from queued or waiting_human to running. */
  markRunning(delegationId: string, attemptId?: string): boolean {
    const rec = this.records.get(delegationId);
    if (!rec || !ACTIVE_STATES.has(rec.state)) return false;
    if (attemptId && rec.attemptId !== attemptId) return false;
    if (rec.state === "running") return true;
    rec.state = "running";
    rec.updatedAt = this.now();
    this.save();
    this.emit();
    return true;
  }

  /**
   * Records one completed worker turn against any active delegations for
   * `targetId`. `finished`: that turn was its last, so the limit has nothing
   * left to stop; it still counts, for when the worker is given more to do.
   */
  recordTargetTurn(targetId: string, finished = false): GuardrailTrip[] {
    const now = this.now();
    let dirty = false;
    const trips: GuardrailTrip[] = [];
    for (const rec of this.records.values()) {
      if (rec.targetId !== targetId || !ACTIVE_STATES.has(rec.state)) continue;
      if (!rec.guardrails) continue;
      rec.guardrails.turnsObserved += 1;
      rec.updatedAt = now;
      dirty = true;
      const trip = finished ? null : this.evaluateGuardrail(rec, now);
      if (trip) trips.push(trip);
    }
    if (dirty) {
      this.save();
      this.emit();
    }
    for (const trip of trips) this.deps.onGuardrailTrip?.(trip);
    return trips;
  }

  /** The subscriber prompted a worker it had opened without one: its first turn is this delegation's. */
  notePrompted(delegationId: string, turnSeq: number | undefined): void {
    const rec = this.records.get(delegationId);
    if (!rec || !ACTIVE_STATES.has(rec.state)) return;
    rec.promptedAt = this.now();
    if (turnSeq !== undefined) rec.turnSeq = turnSeq;
    rec.updatedAt = rec.promptedAt;
    this.save();
    this.emit();
  }

  /**
   * Whoever delegated gave the worker more to do after that had finished: it's
   * a new attempt of the same delegation. Nobody else's prompt opens it again. One that was cancelled, or stopped
   * by its limits, stays closed. Limits count across attempts, so a worker
   * already at one trips at once.
   */
  resumeTarget(subscriberId: string, targetId: string, turnSeq?: number, started = false): DelegationRecord | null {
    if (this.list({ subscriberId, targetId, activeOnly: true }).length > 0) return null;
    const last = this.list({ subscriberId, targetId }).find((rec) => rec.kind === "worker");
    if (!last || last.state === "cancelled" || last.guardrails?.tripped) return null;
    const turnsObserved = last.guardrails?.turnsObserved ?? 0;
    const activeMs = last.guardrails ? usedMs(last.guardrails, last.completedAt ?? last.updatedAt) : 0;
    this.beginAttempt({
      delegationId: last.delegationId,
      kind: last.kind,
      workdeskId: last.workdeskId,
      subscriberId: last.subscriberId,
      targetId: last.targetId,
      targetTitle: last.targetTitle,
      initialState: started ? "running" : "queued",
      turnSeq,
      promptedAt: this.now(),
      maxDurationMs: last.guardrails?.maxDurationMs,
      maxTurns: last.guardrails?.maxTurns,
    });
    const rec = this.records.get(last.delegationId)!;
    if (rec.guardrails && (turnsObserved > 0 || activeMs > 0)) {
      rec.guardrails.turnsObserved = turnsObserved;
      rec.guardrails.activeMs = activeMs;
      this.save();
      this.checkGuardrails();
    }
    return structuredClone(rec);
  }

  /**
   * Completes or fails an attempt ONLY if `attemptId` matches the current active attempt.
   * Any late result from a cancelled or superseded attempt is rejected cleanly.
   */
  completeAttempt(
    delegationId: string,
    attemptId: string,
    outcome: { ok: boolean; summary?: string; reportPath?: string; error?: string; exitCode?: number | null },
  ): CompleteAttemptResult {
    const rec = this.records.get(delegationId);
    if (!rec) return { accepted: false, reason: "not_found" };
    if (rec.state === "cancelled") return { accepted: false, reason: "cancelled" };
    if (rec.attemptId !== attemptId) return { accepted: false, reason: "stale_attempt" };
    if (!ACTIVE_STATES.has(rec.state)) return { accepted: false, reason: "already_completed" };
    const now = this.now();
    rec.state = outcome.ok ? "completed" : "failed";
    rec.completedAt = now;
    rec.updatedAt = now;
    if (outcome.summary !== undefined) rec.outcomeSummary = outcome.summary;
    if (outcome.reportPath !== undefined) rec.reportPath = outcome.reportPath;
    if (outcome.error !== undefined) rec.error = outcome.error;
    if (outcome.exitCode !== undefined) rec.exitCode = outcome.exitCode;
    this.save();
    this.emit();
    return { accepted: true, record: structuredClone(rec) };
  }

  /** Marks active delegations for a target as completed/failed when a process exits. */
  completeByTarget(
    targetId: string,
    outcome: { ok: boolean; summary?: string; reportPath?: string; error?: string; exitCode?: number | null },
  ): DelegationRecord[] {
    const updated: DelegationRecord[] = [];
    for (const rec of this.records.values()) {
      if (rec.targetId !== targetId || !ACTIVE_STATES.has(rec.state)) continue;
      const res = this.completeAttempt(rec.delegationId, rec.attemptId, outcome);
      if (res.accepted) updated.push(res.record);
    }
    return updated;
  }

  /** Idempotent recipient delivery acknowledgement keyed by `deliveryId`. */
  acknowledgeDelivery(delegationId: string, deliveryId: string): boolean {
    const rec = this.records.get(delegationId);
    if (!rec || rec.deliveryId !== deliveryId) return false;
    if (rec.state === "acknowledged") return true;
    if (rec.state !== "completed" && rec.state !== "failed") return false;
    rec.state = "acknowledged";
    rec.acknowledgedAt = this.now();
    rec.updatedAt = rec.acknowledgedAt;
    this.save();
    this.emit();
    return true;
  }

  /** The subscriber has been told about this target: what finished there is acknowledged. */
  acknowledgeTarget(subscriberId: string, targetId: string): number {
    return this.list({ subscriberId, targetId })
      .filter((rec) => (rec.state === "completed" || rec.state === "failed") && this.acknowledgeDelivery(rec.delegationId, rec.deliveryId))
      .length;
  }

  /**
   * Cancels a delegation so any subsequent late reply from that attempt is
   * dropped. False when there's nothing left to cancel: a finished one keeps
   * its outcome.
   */
  cancelAttempt(delegationId: string, reason = "Cancelled", closedBy?: string): boolean {
    const rec = this.records.get(delegationId);
    if (!rec) return false;
    if (rec.state === "cancelled") return true;
    if (!ACTIVE_STATES.has(rec.state)) return false;
    rec.state = "cancelled";
    rec.error = reason;
    if (closedBy) rec.closedBy = closedBy;
    rec.updatedAt = this.now();
    this.save();
    this.emit();
    return true;
  }

  /**
   * Reconciles persisted in-flight delegations on app startup against live and
   * recently-exited daemonized workers. One still working past its limits is
   * stopped here rather than at the next check; `turnOver` names those whose
   * turn had ended, which have finished rather than run over.
   */
  reconcileOnRestart(
    aliveTargetIds: ReadonlySet<string>,
    exitedTargets: ReadonlyMap<string, { exitCode: number | null; exitedAt?: number }> = new Map(),
    turnOver: (targetId: string) => boolean = () => false,
  ): RestartReconcileSummary {
    const now = this.now();
    const summary: RestartReconcileSummary = {
      resumedRunning: [],
      completedWhileClosed: [],
      interrupted: [],
    };
    const trips: GuardrailTrip[] = [];
    let dirty = false;

    for (const rec of this.records.values()) {
      if (!ACTIVE_STATES.has(rec.state)) continue;
      if (aliveTargetIds.has(rec.targetId)) {
        rec.updatedAt = now;
        const trip = turnOver(rec.targetId) ? null : this.evaluateGuardrail(rec, now);
        if (trip) {
          trips.push(trip);
          dirty = true;
          continue;
        }
        summary.resumedRunning.push(structuredClone(rec));
        continue;
      }
      const exited = exitedTargets.get(rec.targetId);
      if (exited) {
        const ok = exited.exitCode === 0;
        rec.state = ok ? "completed" : "failed";
        rec.exitCode = exited.exitCode;
        rec.completedAt = exited.exitedAt ?? now;
        rec.updatedAt = now;
        rec.outcomeSummary = ok
          ? `${rec.targetTitle} finished while Feynest was closed (exit 0).`
          : `${rec.targetTitle} exited with code ${exited.exitCode ?? "unknown"} while Feynest was closed.`;
        if (!ok) rec.error = rec.outcomeSummary;
        summary.completedWhileClosed.push(structuredClone(rec));
        dirty = true;
        continue;
      }
      // It stopped with the app, not now: the time between isn't work.
      if (rec.guardrails) {
        rec.guardrails.activeMs = usedMs(rec.guardrails, rec.updatedAt);
        rec.guardrails.startedAt = now;
      }
      rec.state = "failed";
      rec.completedAt = now;
      rec.updatedAt = now;
      rec.error = "Interrupted when Feynest restarted.";
      summary.interrupted.push(structuredClone(rec));
      dirty = true;
    }

    if (dirty) {
      this.save();
      this.emit();
    }
    for (const trip of trips) this.deps.onGuardrailTrip?.(trip);
    return summary;
  }

  /** Checks active delegations for duration or turn circuit-breaker trips. */
  checkGuardrails(now = this.now()): GuardrailTrip[] {
    const trips: GuardrailTrip[] = [];
    let dirty = false;
    for (const rec of this.records.values()) {
      if (!ACTIVE_STATES.has(rec.state) || !rec.guardrails || rec.guardrails.tripped) continue;
      const trip = this.evaluateGuardrail(rec, now);
      if (trip) {
        trips.push(trip);
        dirty = true;
      }
    }
    if (dirty) {
      this.save();
      this.emit();
    }
    for (const trip of trips) this.deps.onGuardrailTrip?.(trip);
    return trips;
  }

  private evaluateGuardrail(rec: DelegationRecord, now: number): GuardrailTrip | null {
    const g = rec.guardrails;
    if (!g || g.tripped) return null;
    let reason: string | null = null;
    if (typeof g.maxTurns === "number" && g.maxTurns > 0 && g.turnsObserved >= g.maxTurns) {
      reason = `Reached turn limit (${g.turnsObserved}/${g.maxTurns} turns).`;
    } else if (typeof g.maxDurationMs === "number" && g.maxDurationMs > 0 && usedMs(g, now) >= g.maxDurationMs) {
      const mins = Math.max(1, Math.round(g.maxDurationMs / 60_000));
      reason = `Exceeded duration limit (${mins}m).`;
    }
    if (!reason) return null;
    g.tripped = reason;
    g.trippedAt = now;
    rec.updatedAt = now;
    return {
      delegationId: rec.delegationId,
      attemptId: rec.attemptId,
      subscriberId: rec.subscriberId,
      targetId: rec.targetId,
      targetTitle: rec.targetTitle,
      reason,
    };
  }

  /**
   * Builds a concise active-delegations summary to prepend to a Manager's first
   * turn after context compaction so it never forgets running workers or worktrees.
   */
  formatRehydrationSummary(
    subscriberId: string,
    extras?: {
      heldWakes?: ReadonlyArray<{ source: string; targetId?: string; summary: string; heldReason: string }>;
      activeWatches?: ReadonlyArray<{ targetId: string; targetTitle: string }>;
      pendingHandoffs?: ReadonlyArray<{ id: string; targetId: string; resultFile: string }>;
    },
  ): string | null {
    const active = this.list({ subscriberId, activeOnly: true });
    const lines: string[] = [];

    for (const rec of active) {
      const wt = rec.worktreePath
        ? ` | worktree: ${rec.worktreePath}${rec.branch ? ` (${rec.branch})` : ""}`
        : rec.cwd
          ? ` | folder: ${rec.cwd}`
          : "";
      const pack = rec.toolPack && rec.toolPack !== "full" ? ` | pack: ${rec.toolPack}` : "";
      const daemon = rec.daemonized ? " | daemon" : "";
      const trip = rec.guardrails?.tripped ? ` | GUARDRAIL: ${rec.guardrails.tripped}` : "";
      lines.push(`- [${rec.kind}:${rec.state}] ${rec.targetTitle} (${rec.targetId}, attempt ${rec.attemptId})${wt}${pack}${daemon}${trip}`);
    }

    // Finished, but the subscriber hasn't been told: it would never learn of them.
    const untold = this.list({ subscriberId }).filter((r) => r.state === "completed" || r.state === "failed");
    for (const rec of untold.slice(0, 8)) {
      const where = rec.worktreePath ? ` | worktree: ${rec.worktreePath}${rec.branch ? ` (${rec.branch})` : ""}` : "";
      lines.push(`- [${rec.kind}:${rec.state}, not confirmed as reported to you] ${rec.targetTitle} (${rec.targetId})${where}${rec.error ? ` | ${rec.error.slice(0, 120)}` : ""}`);
    }

    const trackedTargets = new Set([...active, ...untold].map((r) => r.targetId));
    for (const w of extras?.activeWatches ?? []) {
      if (trackedTargets.has(w.targetId)) continue;
      lines.push(`- [watch:running] ${w.targetTitle} (${w.targetId})`);
    }
    for (const h of extras?.pendingHandoffs ?? []) {
      lines.push(`- [handoff:pending] target ${h.targetId} -> ${h.resultFile}`);
    }
    for (const wake of extras?.heldWakes ?? []) {
      lines.push(`- [wake:held:${wake.heldReason}] ${wake.summary.slice(0, 180)}`);
    }

    if (lines.length === 0) return null;
    return [
      "[Feynest] Active delegations after compaction (host-verified state; do not assume these finished unless reported):",
      ...lines.slice(0, 20),
    ].join("\n");
  }

  /**
   * Writer delegations sharing a checkout (for parallel-writer auto-isolation).
   * `sameCheckout` tells whether two folders are the same working tree.
   */
  activeWritersInFolder(
    folderPath: string,
    opts: { sameCheckout?: (a: string, b: string) => boolean } = {},
  ): DelegationRecord[] {
    const same = opts.sameCheckout ?? ((a: string, b: string) => path.resolve(a) === path.resolve(b));
    return this.list().filter((rec) => {
      if (rec.kind !== "worker" || !ACTIVE_STATES.has(rec.state)) return false;
      if (rec.toolPack && !packCanWrite(rec.toolPack)) return false;
      const recCwd = rec.worktreePath ?? rec.cwd;
      return typeof recCwd === "string" && same(recCwd, folderPath);
    });
  }

  private emit(): void {
    this.deps.onChange?.(this.list());
  }

  private prune(): void {
    if (this.records.size <= MAX_RECORDS) return;
    const settled = [...this.records.values()]
      .filter((r) => !ACTIVE_STATES.has(r.state))
      .sort((a, b) => a.updatedAt - b.updatedAt);
    const excess = this.records.size - MAX_RECORDS;
    for (const rec of settled.slice(0, excess)) {
      this.records.delete(rec.delegationId);
    }
  }

  private load(): void {
    const file = this.deps.file;
    if (!file) return;
    try {
      if (!fs.existsSync(file)) return;
      const parsed = JSON.parse(fs.readFileSync(file, "utf8")) as { records?: unknown };
      const list = Array.isArray(parsed?.records) ? parsed.records : [];
      for (const item of list) {
        if (!item || typeof item !== "object") continue;
        const rec = item as Partial<DelegationRecord>;
        if (typeof rec.delegationId !== "string" || typeof rec.attemptId !== "string") continue;
        this.records.set(rec.delegationId, rec as DelegationRecord);
      }
    } catch (error) {
      this.deps.log?.(`[delegation-store] could not load ledger: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  private save(): void {
    const file = this.deps.file;
    if (!file) return;
    const tmp = `${file}.${randomUUID()}.tmp`;
    let fd: number | null = null;
    try {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      const payload = JSON.stringify({ version: 1, records: [...this.records.values()] });
      fd = fs.openSync(tmp, "w", 0o600);
      fs.writeFileSync(fd, payload, "utf8");
      fs.fsyncSync(fd);
      fs.closeSync(fd);
      fd = null;
      fs.renameSync(tmp, file);
    } catch (error) {
      if (fd !== null) {
        try { fs.closeSync(fd); } catch {}
      }
      try { if (fs.existsSync(tmp)) fs.unlinkSync(tmp); } catch {}
      this.deps.log?.(`[delegation-store] could not save ledger: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
}
