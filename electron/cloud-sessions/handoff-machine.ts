import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { HANDOFF_STAGES, handoffStageIndex, isValidHandoffId, type HandoffRecordV1, type HandoffStage } from "../../shared/handoff-contract";
import { HandoffRefusal } from "./handoff-snapshot";

export interface HandoffEffectContext { handoffId: string; epoch: number; key: string }
export type HandoffEffect = (context: HandoffEffectContext) => unknown | Promise<unknown>;
export type CrashHook = (stage: HandoffStage, point: "before_effect" | "after_effect" | "after_journal") => void;
/** Stage receipts fence journal writes. External effects still need their own idempotency proof. */
export class HandoffMachine {
  private readonly db: DatabaseSync;
  private readonly listeners = new Set<(record: HandoffRecordV1) => void>();
  constructor(file: string) {
    fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
    this.db = new DatabaseSync(file);
    fs.chmodSync(file, 0o600);
    this.db.exec("PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; PRAGMA busy_timeout=5000; CREATE TABLE IF NOT EXISTS handoffs(id TEXT PRIMARY KEY, record TEXT NOT NULL); CREATE TABLE IF NOT EXISTS receipts(key TEXT PRIMARY KEY, value TEXT NOT NULL); CREATE TABLE IF NOT EXISTS attempts(key TEXT PRIMARY KEY);");
  }
  close(): void { this.db.close(); }
  onChange(listener: (record: HandoffRecordV1) => void) { this.listeners.add(listener); return () => this.listeners.delete(listener); }
  get(id: string): HandoffRecordV1 | null {
    const row = this.db.prepare("SELECT record FROM handoffs WHERE id=?").get(id) as { record: string } | undefined;
    return row ? JSON.parse(row.record) as HandoffRecordV1 : null;
  }
  list(): HandoffRecordV1[] { return (this.db.prepare("SELECT record FROM handoffs ORDER BY id").all() as Array<{ record: string }>).map((row) => JSON.parse(row.record)); }
  private transaction<T>(fn: () => T): T {
    this.db.exec("BEGIN IMMEDIATE");
    try { const result = fn(); this.db.exec("COMMIT"); return result; }
    catch (error) { this.db.exec("ROLLBACK"); throw error; }
  }
  private write(record: HandoffRecordV1): HandoffRecordV1 {
    this.db.prepare("INSERT INTO handoffs(id,record) VALUES(?,?) ON CONFLICT(id) DO UPDATE SET record=excluded.record").run(record.handoffId, JSON.stringify(record)); return record;
  }
  private changed(record: HandoffRecordV1): HandoffRecordV1 { for (const listener of this.listeners) listener(structuredClone(record)); return structuredClone(record); }
  create(record: HandoffRecordV1, context?: unknown): HandoffRecordV1 {
    if (!isValidHandoffId(record.handoffId) || record.stage !== "preflight" || record.status !== "active" || record.owner !== "source" || record.ownershipEpoch !== 1) throw new Error("Invalid initial handoff record");
    const result = this.transaction(() => {
      const existing = this.get(record.handoffId);
      if (existing) { if (JSON.stringify(existing) !== JSON.stringify(record)) throw new Error("Handoff ID already exists"); return existing; }
      if (context !== undefined) this.db.prepare("INSERT INTO receipts(key,value) VALUES(?,?)").run(`${record.handoffId}:context`, JSON.stringify(context));
      return this.write(structuredClone(record));
    });
    return this.changed(result);
  }
  assertEpoch(id: string, epoch: number): HandoffRecordV1 {
    const record = this.get(id);
    if (!record || record.ownershipEpoch !== epoch) throw new HandoffRefusal("stale_epoch", "Stale handoff ownership epoch");
    return record;
  }
  claim(id: string): HandoffRecordV1 {
    return this.changed(this.transaction(() => {
      const record = this.get(id); if (!record || record.status !== "active") throw new Error("Only active handoffs can be claimed");
      return this.write({ ...record, ownershipEpoch: record.ownershipEpoch + 1, updatedAt: Date.now() });
    }));
  }
  patch(id: string, epoch: number, patch: Partial<Pick<HandoffRecordV1, "headOid" | "stagedCommitOid" | "snapshotCommitOid" | "wipRef" | "remoteBranch" | "outboxSlugs" | "targetTerminalId" | "error" | "blockers">>): HandoffRecordV1 {
    return this.changed(this.transaction(() => {
      const record = this.assertEpoch(id, epoch); if (record.status !== "active") throw new Error("Handoff is no longer active");
      return this.write({ ...record, ...patch, updatedAt: Date.now() });
    }));
  }
  receipt(id: string, stage: HandoffStage | "context"): unknown | undefined {
    const row = this.db.prepare("SELECT value FROM receipts WHERE key=?").get(`${id}:${stage}`) as { value: string } | undefined;
    return row ? JSON.parse(row.value) : undefined;
  }
  advance(id: string, epoch: number, expected: HandoffStage, value: unknown = null): HandoffRecordV1 {
    return this.changed(this.transaction(() => {
      const record = this.assertEpoch(id, epoch);
      if (record.status !== "active" || record.stage !== expected) throw new Error("Handoff stage changed");
      this.db.prepare("INSERT OR IGNORE INTO receipts(key,value) VALUES(?,?)").run(`${id}:${expected}`, JSON.stringify(value ?? null));
      const next = HANDOFF_STAGES[Math.min(handoffStageIndex(expected) + 1, HANDOFF_STAGES.length - 1)];
      return this.write({ ...record, stage: next, status: expected === "committed" ? "committed" : "active", owner: expected === "committed" ? "destination" : "source", updatedAt: Date.now() });
    }));
  }
  async run(id: string, epoch: number, effects: Partial<Record<HandoffStage, HandoffEffect>>, crash?: CrashHook): Promise<HandoffRecordV1> {
    while (true) {
      const record = this.assertEpoch(id, epoch); if (record.status !== "active") return record;
      const effect = effects[record.stage]; if (!effect) return record;
      crash?.(record.stage, "before_effect"); this.assertEpoch(id, epoch);
      this.transaction(() => {
        this.assertEpoch(id, epoch);
        const attempt = this.db.prepare("INSERT OR IGNORE INTO attempts(key) VALUES(?)").run(`${id}:${record.stage}`);
        if (record.stage === "launching" && attempt.changes === 0) throw new Error("Prior launch outcome is unknown. Reconcile the destination before retrying.");
      });
      const value = await effect({ handoffId: id, epoch, key: `${id}:${record.stage}` });
      crash?.(record.stage, "after_effect");
      this.advance(id, epoch, record.stage, value);
      crash?.(record.stage, "after_journal");
    }
  }
  rollback(id: string, epoch: number, destinationCancellationConfirmed = false): HandoffRecordV1 {
    return this.changed(this.transaction(() => {
      const record = this.assertEpoch(id, epoch);
      if (record.status === "committed") throw new Error("Committed ownership cannot be rolled back");
      if (record.status === "rolled_back") return record;
      if (handoffStageIndex(record.stage) >= handoffStageIndex("launching") && !destinationCancellationConfirmed) throw new Error("Destination cancellation is not confirmed. Ownership remains fenced.");
      return this.write({ ...record, status: "rolled_back", owner: "source", ownershipEpoch: epoch + 1, updatedAt: Date.now() });
    }));
  }
  block(id: string, epoch: number, blockers: HandoffRecordV1["blockers"], error: string): HandoffRecordV1 {
    return this.changed(this.transaction(() => {
      const record = this.assertEpoch(id, epoch);
      if (handoffStageIndex(record.stage) >= handoffStageIndex("launching")) throw new Error("A launched handoff cannot be declared safely blocked");
      return this.write({ ...record, status: "blocked", owner: "source", blockers, error, updatedAt: Date.now() });
    }));
  }
}
