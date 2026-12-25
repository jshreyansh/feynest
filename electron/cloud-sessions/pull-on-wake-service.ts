import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { CloudLaunchRequest, CloudVendor, ExecutionTargetV1 } from "../../shared/execution-target";
import { isValidPullIntentId, type PullOnWakeIntentV1 } from "../../shared/host-contract";
import { MOBILE_LIMITS, type MobilePullIntent, type MobileRefusal } from "../../shared/mobile-protocol";
import { PullOnWakeQueue } from "../../host/pull-queue";
import type { HandoffService } from "./handoff-service";

interface PullIntentMeta {
  requestId: string;
  deviceId: string;
  workdeskId?: string;
  threadName?: string;
  provider?: CloudVendor;
  needsConfirmation?: "already_resumed";
  confirmedOverride?: boolean;
}

export interface PullOnWakeServiceOptions {
  queueDir: string;
  handoffs: HandoffService;
  getExecution: (terminalId: string) => ExecutionTargetV1 | null;
  getLaunchRequest: (terminalId: string) => CloudLaunchRequest | null;
  /** Returns true when the chat/thread was already resumed locally on this Mac after `sinceMs`. */
  isChatResumedOnMac?: (terminalId: string, sinceMs: number) => boolean;
  /** Optional friendly metadata for the phone UI (workdeskId & thread name). */
  resolveThreadMeta?: (terminalId: string) => { workdeskId?: string; threadName?: string } | null;
  onChanged?: (intents: MobilePullIntent[]) => void;
  onWorktreeCreated?: (terminalId: string, result: { worktreePath?: string; branch?: string }) => void;
  now?: () => number;
}

export interface SubmitPullOnWakeInput {
  requestId: string;
  deviceId: string;
  terminalId: string;
  remoteBranch?: string;
  commitOid?: string;
  expectedOwnershipEpoch: number;
  expiresAt: number;
}

export type PullOnWakeOpResult =
  | { ok: true; intent: MobilePullIntent }
  | { ok: false; refusal: MobileRefusal; detail?: string };

/**
 * Durable Mac-side pull-on-wake coordinator for phone requests.
 *
 * - Persists requests in `PullOnWakeQueue` (`pull-intents.sqlite`) plus a private
 *   `pull-requests.sqlite` replay/metadata store so intents and single-use request IDs
 *   survive Mac restarts.
 * - Always imports into a separate worktree via `HandoffService` (`mode: "isolated_worktree"`),
 *   never merging into main or the current branch.
 * - Enforces expiry, cancellation, single-use request IDs, and stop-and-ask whenever the
 *   chat was already resumed locally on the Mac.
 */
export class PullOnWakeService {
  readonly queue: PullOnWakeQueue;
  private readonly metaDb: DatabaseSync;
  private drainPromise: Promise<void> | null = null;
  private drainRequested = false;
  private closed = false;
  private readonly now: () => number;

  constructor(private readonly options: PullOnWakeServiceOptions) {
    this.now = options.now ?? Date.now;
    fs.mkdirSync(options.queueDir, { recursive: true, mode: 0o700 });
    this.queue = new PullOnWakeQueue(options.queueDir);
    const metaFile = path.join(options.queueDir, "pull-requests.sqlite");
    if (fs.existsSync(metaFile) && fs.lstatSync(metaFile).isSymbolicLink()) {
      this.queue.close();
      throw new Error("Pull request store cannot be a symbolic link");
    }
    this.metaDb = new DatabaseSync(metaFile);
    fs.chmodSync(metaFile, 0o600);
    this.metaDb.exec(
      "PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; PRAGMA busy_timeout=5000;" +
        "CREATE TABLE IF NOT EXISTS used_requests(request_id TEXT PRIMARY KEY, intent_id TEXT NOT NULL, device_id TEXT NOT NULL, created_at INTEGER NOT NULL);" +
        "CREATE TABLE IF NOT EXISTS intent_meta(intent_id TEXT PRIMARY KEY, meta TEXT NOT NULL);",
    );
    // Recover any intent that was mid-pull when the Mac restarted, and expire stale ones.
    this.queue.recoverInterrupted();
    this.queue.expireStale(this.now());
  }

  close(): void {
    this.closed = true;
    this.queue.close();
    this.metaDb.close();
  }

  private isRequestUsed(requestId: string): boolean {
    const row = this.metaDb.prepare("SELECT 1 FROM used_requests WHERE request_id=?").get(requestId);
    return Boolean(row);
  }

  private markRequestUsed(requestId: string, intentId: string, deviceId: string, at: number): void {
    this.metaDb
      .prepare("INSERT INTO used_requests(request_id, intent_id, device_id, created_at) VALUES(?,?,?,?)")
      .run(requestId, intentId, deviceId, at);
  }

  private getMeta(intentId: string): PullIntentMeta | null {
    const row = this.metaDb.prepare("SELECT meta FROM intent_meta WHERE intent_id=?").get(intentId) as { meta: string } | undefined;
    if (!row) return null;
    try {
      return JSON.parse(row.meta) as PullIntentMeta;
    } catch {
      return null;
    }
  }

  private setMeta(intentId: string, meta: PullIntentMeta): void {
    this.metaDb
      .prepare("INSERT INTO intent_meta(intent_id, meta) VALUES(?,?) ON CONFLICT(intent_id) DO UPDATE SET meta=excluded.meta")
      .run(intentId, JSON.stringify(meta));
  }

  private toMobileIntent(intent: PullOnWakeIntentV1): MobilePullIntent {
    const meta = this.getMeta(intent.intentId);
    const worktreeLabel = intent.resultWorktreePath ? path.basename(intent.resultWorktreePath) : undefined;
    return {
      intentId: intent.intentId,
      requestId: meta?.requestId ?? intent.intentId,
      terminalId: intent.terminalId,
      ...(meta?.workdeskId ? { workdeskId: meta.workdeskId } : {}),
      ...(meta?.threadName ? { threadName: meta.threadName } : {}),
      ...(meta?.provider ? { provider: meta.provider } : {}),
      ...(intent.remoteBranch ? { remoteBranch: intent.remoteBranch } : {}),
      ...(intent.commitOid ? { commitOid: intent.commitOid } : {}),
      status: intent.status,
      createdAt: intent.createdAt,
      expiresAt: intent.expiresAt,
      updatedAt: intent.updatedAt,
      ...(intent.resultBranch ? { resultBranch: intent.resultBranch } : {}),
      ...(worktreeLabel ? { worktreeLabel } : {}),
      ...(intent.reason ? { reason: intent.reason } : {}),
      ...(meta?.needsConfirmation && intent.status === "needs_review" ? { needsConfirmation: meta.needsConfirmation } : {}),
    };
  }

  get(intentId: string): MobilePullIntent | null {
    if (!isValidPullIntentId(intentId)) return null;
    const raw = this.queue.get(intentId);
    return raw ? this.toMobileIntent(raw) : null;
  }

  list(): MobilePullIntent[] {
    this.queue.expireStale(this.now());
    return this.queue.list().map((intent) => this.toMobileIntent(intent));
  }

  /**
   * Accepts a verified signed pull-on-wake request from a paired phone and persists it
   * into `PullOnWakeQueue` so it survives a Mac restart.
   */
  submit(input: SubmitPullOnWakeInput): PullOnWakeOpResult {
    if (this.closed) return { ok: false, refusal: "failed", detail: "Pull queue is closed." };
    const now = this.now();
    if (!isValidPullIntentId(input.requestId)) return { ok: false, refusal: "malformed", detail: "Invalid pull request ID." };
    if (!Number.isSafeInteger(input.expectedOwnershipEpoch) || input.expectedOwnershipEpoch < 1) {
      return { ok: false, refusal: "malformed", detail: "Invalid ownership epoch." };
    }
    if (!Number.isSafeInteger(input.expiresAt) || input.expiresAt <= now) {
      return { ok: false, refusal: "pull_request_expired", detail: "This pull request has expired." };
    }
    if (input.expiresAt > now + MOBILE_LIMITS.pullOnWakeMaxMs) {
      return { ok: false, refusal: "malformed", detail: "Pull request expiry is too far in the future." };
    }
    if (this.isRequestUsed(input.requestId)) {
      return { ok: false, refusal: "pull_request_used", detail: "This signed pull request was already used." };
    }

    const execution = this.options.getExecution(input.terminalId);
    const launch = this.options.getLaunchRequest(input.terminalId);
    if (!execution || execution.location.kind !== "vendor_cloud" || !launch?.cwd || !path.isAbsolute(launch.cwd)) {
      return { ok: false, refusal: "unknown_manager", detail: "No Cloud session is registered for that chat." };
    }

    let remoteBranch = input.remoteBranch?.trim() || undefined;
    let commitOid = input.commitOid?.trim() || undefined;

    if (!remoteBranch && !commitOid) {
      if (execution.location.handoffBranch) {
        remoteBranch = execution.location.handoffBranch;
      } else {
        const provider = execution.location.provider;
        const listed = this.options.handoffs.listRemoteBranches({ terminalId: input.terminalId, cwd: launch.cwd });
        if (listed.ok) {
          const picked =
            listed.branches.find((b) => !b.isDefault && b.continuesHandoff) ??
            listed.branches.find((b) => !b.isDefault && !b.sentCopy && b.kind === provider) ??
            listed.branches.find((b) => !b.isDefault && !b.sentCopy);
          if (picked) {
            remoteBranch = picked.name;
            commitOid = picked.commitOid;
          }
        }
      }
    }

    if (!remoteBranch && !commitOid) {
      return {
        ok: false,
        refusal: "failed",
        detail: "No pushed Cloud branch was found yet. Wait for the Cloud session to push, or open it in the browser.",
      };
    }

    let enqueued: PullOnWakeIntentV1;
    try {
      enqueued = this.queue.enqueue(
        {
          terminalId: input.terminalId,
          cwd: launch.cwd,
          mode: "isolated_worktree",
          ...(remoteBranch ? { remoteBranch } : {}),
          ...(commitOid ? { commitOid } : {}),
          expectedOwnershipEpoch: input.expectedOwnershipEpoch,
          expiresAt: input.expiresAt,
        },
        now,
      );
    } catch (error) {
      return { ok: false, refusal: "malformed", detail: error instanceof Error ? error.message : "Invalid pull request." };
    }

    const threadMeta = this.options.resolveThreadMeta?.(input.terminalId);
    const existingMeta = this.getMeta(enqueued.intentId);
    this.markRequestUsed(input.requestId, enqueued.intentId, input.deviceId, now);
    this.setMeta(enqueued.intentId, {
      requestId: existingMeta?.requestId ?? input.requestId,
      deviceId: input.deviceId,
      ...(threadMeta?.workdeskId ? { workdeskId: threadMeta.workdeskId } : launch.workdeskId ? { workdeskId: launch.workdeskId } : {}),
      ...(threadMeta?.threadName ? { threadName: threadMeta.threadName } : {}),
      provider: execution.location.provider,
    });

    const projected = this.toMobileIntent(enqueued);
    this.options.onChanged?.(this.list());
    return { ok: true, intent: projected };
  }

  /** Cancels a pending, waiting, accepted, or needs_review pull intent cleanly. */
  cancel(intentId: string): PullOnWakeOpResult {
    if (this.closed) return { ok: false, refusal: "failed", detail: "Pull queue is closed." };
    if (!isValidPullIntentId(intentId)) return { ok: false, refusal: "malformed" };
    const current = this.queue.get(intentId);
    if (!current) return { ok: false, refusal: "unknown_pull_intent" };
    if (current.status === "completed" || current.status === "failed" || current.status === "expired") {
      return { ok: false, refusal: "failed", detail: "That pull request has already finished." };
    }
    const cancelled = this.queue.cancel(intentId);
    const meta = this.getMeta(intentId);
    if (meta?.needsConfirmation) {
      const { needsConfirmation: _drop, ...rest } = meta;
      this.setMeta(intentId, rest);
    }
    this.options.onChanged?.(this.list());
    return { ok: true, intent: this.toMobileIntent(cancelled) };
  }

  /**
   * After the Mac stopped and asked because the chat was already resumed locally,
   * an explicit signed confirmation queues a fresh isolated-worktree pull.
   */
  confirmAfterResumeConflict(input: {
    intentId: string;
    requestId: string;
    deviceId: string;
    expiresAt: number;
  }): PullOnWakeOpResult {
    if (this.closed) return { ok: false, refusal: "failed", detail: "Pull queue is closed." };
    const now = this.now();
    if (!isValidPullIntentId(input.intentId) || !isValidPullIntentId(input.requestId)) {
      return { ok: false, refusal: "malformed" };
    }
    if (!Number.isSafeInteger(input.expiresAt) || input.expiresAt <= now) {
      return { ok: false, refusal: "pull_request_expired" };
    }
    if (input.expiresAt > now + MOBILE_LIMITS.pullOnWakeMaxMs) {
      return { ok: false, refusal: "malformed" };
    }
    if (this.isRequestUsed(input.requestId)) {
      return { ok: false, refusal: "pull_request_used" };
    }
    const prior = this.queue.get(input.intentId);
    if (!prior) return { ok: false, refusal: "unknown_pull_intent" };
    const priorMeta = this.getMeta(input.intentId);
    if (prior.status !== "needs_review" || priorMeta?.needsConfirmation !== "already_resumed") {
      return { ok: false, refusal: "failed", detail: "That pull request is not waiting for confirmation." };
    }

    const currentEpoch = this.options.getExecution(prior.terminalId)?.ownership.epoch ?? prior.expectedOwnershipEpoch;
    // Retire the paused intent and enqueue a fresh isolated-worktree pull with explicit override.
    this.queue.markState(prior.intentId, "cancelled", { reason: "Superseded by user confirmation to pull into a separate worktree." }, "needs_review", now);
    const fresh = this.queue.enqueue(
      {
        terminalId: prior.terminalId,
        cwd: prior.cwd,
        mode: "isolated_worktree",
        ...(prior.remoteBranch ? { remoteBranch: prior.remoteBranch } : {}),
        ...(prior.commitOid ? { commitOid: prior.commitOid } : {}),
        ...(prior.worktreeName ? { worktreeName: prior.worktreeName } : {}),
        ...(prior.importOutboxSlugs ? { importOutboxSlugs: prior.importOutboxSlugs } : {}),
        expectedOwnershipEpoch: currentEpoch,
        expiresAt: input.expiresAt,
      },
      now,
    );
    this.markRequestUsed(input.requestId, fresh.intentId, input.deviceId, now);
    this.setMeta(fresh.intentId, {
      requestId: input.requestId,
      deviceId: input.deviceId,
      ...(priorMeta.workdeskId ? { workdeskId: priorMeta.workdeskId } : {}),
      ...(priorMeta.threadName ? { threadName: priorMeta.threadName } : {}),
      ...(priorMeta.provider ? { provider: priorMeta.provider } : {}),
      confirmedOverride: true,
    });
    this.options.onChanged?.(this.list());
    return { ok: true, intent: this.toMobileIntent(fresh) };
  }

  /**
   * Drains non-expired pending pull intents through `HandoffService.executeBringToMac`
   * into an isolated worktree (never merged). Stops and asks if the chat was already
   * resumed on the Mac.
   */
  drain(): Promise<void> {
    if (this.closed) return Promise.resolve();
    this.drainRequested = true;
    if (this.drainPromise) return this.drainPromise;
    this.drainPromise = Promise.resolve()
      .then(async () => {
        do {
          this.drainRequested = false;
          await this.runDrain();
        } while (this.drainRequested && !this.closed);
      })
      .finally(() => {
        this.drainPromise = null;
      });
    return this.drainPromise;
  }

  private async runDrain(): Promise<void> {
    let changed = this.queue.expireStale(this.now()) > 0;

    for (const candidate of this.queue.list()) {
      if (this.closed) break;
      if (!["pending", "waiting_host", "accepted"].includes(candidate.status)) continue;
      let current = this.queue.get(candidate.intentId);
      if (!current || current.status !== candidate.status) continue;

      const now = this.now();
      if (current.expiresAt <= now) {
        this.queue.expireStale(now);
        changed = true;
        continue;
      }

      const meta = this.getMeta(current.intentId);
      const execution = this.options.getExecution(current.terminalId);
      const resumedLocally =
        !meta?.confirmedOverride &&
        (!execution ||
          execution.location.kind !== "vendor_cloud" ||
          execution.ownership.epoch !== current.expectedOwnershipEpoch ||
          this.options.isChatResumedOnMac?.(current.terminalId, current.createdAt) === true);

      if (resumedLocally) {
        this.queue.markState(
          current.intentId,
          "needs_review",
          {
            reason:
              "This chat was already resumed on your Mac. Confirm whether to still pull into a separate worktree or cancel.",
          },
          current.status,
          now,
        );
        if (meta) {
          this.setMeta(current.intentId, { ...meta, needsConfirmation: "already_resumed" });
        } else {
          this.setMeta(current.intentId, {
            requestId: current.intentId,
            deviceId: "unknown",
            needsConfirmation: "already_resumed",
          });
        }
        changed = true;
        continue;
      }

      try {
        if (current.status !== "accepted") {
          current = this.queue.markState(current.intentId, "accepted", {}, current.status, now);
        }
        current = this.queue.markState(current.intentId, "running", {}, "accepted", this.now());
        changed = true;

        // Always isolated_worktree: never merges into main or the current branch.
        const result = await this.options.handoffs.executeBringToMac({
          terminalId: current.terminalId,
          cwd: current.cwd,
          mode: "isolated_worktree",
          ...(current.remoteBranch ? { remoteBranch: current.remoteBranch } : {}),
          ...(current.commitOid ? { commitOid: current.commitOid } : {}),
          ...(current.worktreeName ? { worktreeName: current.worktreeName } : {}),
          ...(current.importOutboxSlugs ? { importOutboxSlugs: current.importOutboxSlugs } : {}),
        });

        if (result.ok) {
          this.queue.markState(
            current.intentId,
            "completed",
            {
              ...(result.worktreePath ? { resultWorktreePath: result.worktreePath } : {}),
              ...(result.branch ? { resultBranch: result.branch } : {}),
              reason: "Pulled into a separate worktree for review. Not merged.",
            },
            "running",
            this.now(),
          );
          this.options.onWorktreeCreated?.(current.terminalId, {
            worktreePath: result.worktreePath,
            branch: result.branch,
          });
        } else {
          this.queue.markState(
            current.intentId,
            "failed",
            {
              reason: result.error || "Pull into a separate worktree failed. Inspect the repository on your Mac.",
            },
            "running",
            this.now(),
          );
        }
      } catch (error) {
        const persisted = this.queue.get(current.intentId);
        if (persisted && persisted.status === "running") {
          this.queue.markState(
            current.intentId,
            "failed",
            {
              reason: error instanceof Error ? error.message : "Pull into a separate worktree failed.",
            },
            "running",
            this.now(),
          );
        }
      }
      changed = true;
    }

    if (changed) {
      this.options.onChanged?.(this.list());
    }
  }
}
