import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { isValidPullIntentId, type PullOnWakeIntentV1, type PullIntentStatus } from "../shared/host-contract";
import { validateBringRequest } from "../electron/cloud-sessions/handoff-service";

export type PullIntentInput = Pick<PullOnWakeIntentV1, "terminalId" | "cwd" | "mode" | "expectedOwnershipEpoch"> & Partial<Pick<PullOnWakeIntentV1, "remoteBranch" | "commitOid" | "worktreeName" | "importOutboxSlugs" | "expiresAt">>;
const transitions: Record<PullIntentStatus, readonly PullIntentStatus[]> = {
  pending: ["waiting_host", "accepted", "cancelled", "expired", "needs_review"],
  waiting_host: ["accepted", "cancelled", "expired", "needs_review"],
  accepted: ["running", "cancelled", "expired", "needs_review"],
  running: ["completed", "needs_review", "failed"],
  needs_review: ["cancelled"], completed: [], failed: [], expired: [], cancelled: [],
};
const allowed = ["terminalId", "cwd", "remoteBranch", "commitOid", "mode", "worktreeName", "importOutboxSlugs", "expectedOwnershipEpoch", "expiresAt"];
export function validatePullIntentInput(raw: unknown): asserts raw is PullIntentInput {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new Error("Invalid pull intent");
  const value = raw as Record<string, unknown>;
  if (Object.keys(value).some((k) => !allowed.includes(k))) throw new Error("Unknown pull intent field");
  const { expectedOwnershipEpoch, expiresAt, ...request } = value;
  validateBringRequest(request, true);
  if (value.mode !== "isolated_worktree" && value.mode !== "artifacts_only") throw new Error("Pull imports must be isolated or artifacts only");
  if (!Number.isSafeInteger(expectedOwnershipEpoch) || (expectedOwnershipEpoch as number) < 1) throw new Error("Invalid ownership epoch");
  if (expiresAt !== undefined && (!Number.isSafeInteger(expiresAt) || (expiresAt as number) < 0)) throw new Error("Invalid expiry");
}
export class PullOnWakeQueue {
  private readonly db: DatabaseSync;
  constructor(hostDir: string) {
    fs.mkdirSync(hostDir, { recursive: true, mode: 0o700 });
    const file = path.join(hostDir, "pull-intents.sqlite");
    if (fs.existsSync(file) && fs.lstatSync(file).isSymbolicLink()) throw new Error("Queue cannot be a symbolic link");
    this.db = new DatabaseSync(file); fs.chmodSync(file, 0o600);
    this.db.exec("PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; PRAGMA busy_timeout=5000; CREATE TABLE IF NOT EXISTS pull_intents(id TEXT PRIMARY KEY, record TEXT NOT NULL)");
  }
  close(): void { this.db.close(); }
  private transaction<T>(fn: () => T): T {
    this.db.exec("BEGIN IMMEDIATE");
    try { const result = fn(); this.db.exec("COMMIT"); return result; }
    catch (error) { this.db.exec("ROLLBACK"); throw error; }
  }
  get(id: string): PullOnWakeIntentV1 | null {
    if (!isValidPullIntentId(id)) throw new Error("Invalid pull intent ID");
    const row = this.db.prepare("SELECT record FROM pull_intents WHERE id=?").get(id) as { record: string } | undefined;
    return row ? JSON.parse(row.record) : null;
  }
  list(): PullOnWakeIntentV1[] {
    return (this.db.prepare("SELECT record FROM pull_intents ORDER BY rowid").all() as Array<{ record: string }>).map((row) => JSON.parse(row.record));
  }
  enqueue(input: PullIntentInput, now = Date.now()): PullOnWakeIntentV1 {
    validatePullIntentInput(input);
    const expiresAt = input.expiresAt ?? now + 7 * 24 * 60 * 60 * 1000;
    if (expiresAt <= now) throw new Error("Pull intent has expired");
    const intent: PullOnWakeIntentV1 = { ...structuredClone(input), schema: "feynest/pull-on-wake/v1", intentId: randomUUID(), conflictPolicy: "hold_for_review", status: "pending", createdAt: now, updatedAt: now, expiresAt };
    return this.transaction(() => {
      const key = (value: PullOnWakeIntentV1) => JSON.stringify([value.terminalId, value.cwd, value.remoteBranch ?? null, value.commitOid ?? null, value.mode, value.worktreeName ?? null, [...(value.importOutboxSlugs ?? [])].sort(), value.expectedOwnershipEpoch]);
      const existing = this.list().find((entry) => ["pending", "waiting_host", "accepted", "running", "needs_review"].includes(entry.status) && (entry.expiresAt > now || ["running", "needs_review"].includes(entry.status)) && key(entry) === key(intent));
      if (existing) return existing;
      this.db.prepare("INSERT INTO pull_intents(id,record) VALUES(?,?)").run(intent.intentId, JSON.stringify(intent));
      return intent;
    });
  }
  markState(id: string, state: PullIntentStatus, patch: Partial<Pick<PullOnWakeIntentV1, "reason" | "resultBranch" | "resultWorktreePath">> = {}, expectedState?: PullIntentStatus, now = Date.now()): PullOnWakeIntentV1 {
    return this.transaction(() => {
      const current = this.get(id); if (!current) throw new Error("Unknown pull intent");
      if (expectedState !== undefined && current.status !== expectedState) throw new Error("Pull intent state changed");
      if (!transitions[current.status]?.includes(state)) throw new Error("Invalid pull intent transition");
      if (Object.keys(patch).some((k) => !["reason", "resultBranch", "resultWorktreePath"].includes(k)) || Object.values(patch).some((v) => typeof v !== "string" || v.length > 4096 || v.includes("\0"))) throw new Error("Invalid pull result patch");
      const next = { ...current, ...patch, status: state, updatedAt: Math.max(current.updatedAt, now) };
      this.db.prepare("UPDATE pull_intents SET record=? WHERE id=?").run(JSON.stringify(next), id); return next;
    });
  }
  cancel(id: string): PullOnWakeIntentV1 {
    const current = this.get(id); if (current?.status === "cancelled") return current;
    return this.markState(id, "cancelled");
  }
  expireStale(now = Date.now()): number {
    let count = 0;
    for (const intent of this.list()) if (intent.expiresAt <= now && ["pending", "waiting_host", "accepted"].includes(intent.status)) {
      try { this.markState(intent.intentId, "expired", { reason: "Intent expired before execution" }, intent.status, now); count++; }
      catch (error) { if (this.get(intent.intentId)?.status === intent.status) throw error; }
    }
    return count;
  }
  recoverInterrupted(): void {
    for (const intent of this.list()) if (intent.status === "running") this.markState(intent.intentId, "needs_review", { reason: "Host restarted during import. Inspect partial results before trying again." }, "running");
  }
}
