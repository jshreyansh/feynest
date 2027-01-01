/**
 * Unified Acknowledged Attempt Protocol & Durable Delegation Ledger (Phase 2).
 *
 * One durable contract across watches, asks, tracked hand-offs, cross-desk
 * links, and spawned workers so every delegation has:
 * - stable `delegationId` across retries
 * - monotonic `attemptId` that deterministically rejects late/cancelled results
 * - unique `deliveryId` for idempotent recipient acknowledgement
 * - optional worktree isolation metadata and turn/duration circuit breakers
 */

import type { AgentRowInput } from "./agent-activity";
import type { ToolPackId } from "./mcp-tool-packs";

export type DelegationKind = "worker" | "watch" | "ask" | "handoff" | "link";

export type DelegationState =
  | "queued"
  | "running"
  | "waiting_human"
  | "completed"
  | "failed"
  | "cancelled"
  | "acknowledged";

export type IsolationMode = "worktree" | "shared_single_writer" | "shared_explicit" | "non_git";

export interface DelegationGuardrails {
  /** Max wall-clock runtime before the circuit breaker trips (ms). */
  maxDurationMs?: number;
  /** Max observed worker turns before the circuit breaker trips. */
  maxTurns?: number;
  startedAt: number;
  /** Time earlier attempts of this delegation used (ms). Time between attempts isn't in it. */
  activeMs?: number;
  turnsObserved: number;
  /** Non-empty once tripped for this attempt (idempotent: trips at most once). */
  tripped?: string;
  trippedAt?: number;
}

export interface DelegationRecord {
  delegationId: string;
  attemptId: string;
  attemptNumber: number;
  deliveryId: string;
  kind: DelegationKind;
  workdeskId: string;
  subscriberId: string;
  targetId: string;
  targetTitle: string;
  state: DelegationState;
  createdAt: number;
  updatedAt: number;
  /** The first turn of the worker (`TurnStamp.seq`) that is part of this attempt. */
  turnSeq?: number;
  /** When this attempt's prompt was handed to the worker. Absent when it was opened without one. */
  promptedAt?: number;
  completedAt?: number;
  acknowledgedAt?: number;
  /** Folder where the worker runs (primary or isolated worktree). */
  cwd?: string;
  /** Primary repo root when isolated in a git worktree. */
  repoPath?: string;
  worktreePath?: string;
  branch?: string;
  baseBranch?: string;
  isolationMode?: IsolationMode;
  toolPack?: ToolPackId;
  /** Whether this worker is hosted by the detached local Worker Daemon. */
  daemonized?: boolean;
  guardrails?: DelegationGuardrails;
  outcomeSummary?: string;
  reportPath?: string;
  error?: string;
  exitCode?: number | null;
  /** Cancelled because this agent closed the worker on purpose. */
  closedBy?: string;
}

/** What a delegation says about its worker, for `deriveAgentRowState`. Never that it's working. */
export function delegationRowFacts(rec: DelegationRecord): Pick<AgentRowInput, "outcome" | "prompt" | "handOff"> {
  const active = rec.state === "queued" || rec.state === "running" || rec.state === "waiting_human";
  return {
    outcome: active ? null : rec.state === "cancelled" ? "cancelled" : rec.error ? "failed" : "finished",
    prompt: active && rec.promptedAt !== undefined && rec.turnSeq !== undefined ? { seqAtPrompt: rec.turnSeq - 1, at: rec.promptedAt } : null,
    handOff: { ...(rec.turnSeq !== undefined ? { turnSeq: rec.turnSeq } : {}), at: rec.promptedAt ?? rec.createdAt },
  };
}

export type CompleteAttemptResult =
  | { accepted: true; record: DelegationRecord }
  | { accepted: false; reason: "not_found" | "stale_attempt" | "cancelled" | "already_completed" };

export interface GuardrailTrip {
  delegationId: string;
  attemptId: string;
  subscriberId: string;
  targetId: string;
  targetTitle: string;
  reason: string;
}

export interface RestartReconcileSummary {
  resumedRunning: DelegationRecord[];
  completedWhileClosed: DelegationRecord[];
  interrupted: DelegationRecord[];
}
