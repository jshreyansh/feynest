import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { ApprovalDecision, AskOutcome } from "../../shared/chat-events";
import { maskSecrets } from "../../shared/secret-mask";

/**
 * Durable Single-Settlement CAS Approval Ledger & Replay-Proof Ask Identity
 * (Featherweight Feynest Wave 2 — Track T4, Audit 2 Section 2.2).
 *
 * Security invariants enforced ALWAYS ON:
 * 1. Every pending ask is bound to a globally unique `askId = "${instanceId}:${requestId}"`
 *    (`instanceId` may never contain `:`) so recycled small-integer IDs (`acp-1`, `codex-1`)
 *    across daemon reattaches or process restarts can NEVER misroute an approval.
 * 2. Every pending ask carries `actionHash = sha256(canonicalJson({ kind, toolName, input }))`.
 *    Raw `input` is NEVER stored on disk in `DurableApprovalRecord` (prevents secret leakage
 *    and unbounded ledger bloat); only minimal non-secret RPC reply metadata + bounded
 *    secret-masked summary are held while pending, and `rpcMeta` is stripped on settlement.
 * 3. `feynest-allow-once-v2` rejects `\r`/`\n` injection and non-safe-integer `seq`, binding
 *    mobile Face ID challenges to `(macId, deviceId, terminalId, instanceId, requestId, actionHash, seq)`.
 * 4. Single-settlement compare-and-swap (CAS) persists atomically using `O_CREAT | O_EXCL | O_NOFOLLOW`
 *    temp files (`0o600` + `fchmodSync` + `fsyncSync` + `renameSync`) with symlink rejection on load.
 * 5. Phone sources may NEVER settle an ask with `allow_always` (`forbidden_decision`).
 */

export const APPROVAL_CHALLENGE_V2_DOMAIN = "feynest-allow-once-v2";

export const DEFAULT_MAX_LEDGER_ENTRIES = 2_000;

const MAX_DISPLAY_SUMMARY_CHARS = 240;

export type ApprovalLedgerState = "pending" | "settling" | "settled";

export type ApprovalSettlementSource = "desktop" | "phone" | "agent" | "system";

export type ApprovalSettlementOutcome =
  | "allowed_once"
  | "allowed_always"
  | "denied"
  | "answered"
  | "skipped"
  | "cancelled"
  | "expired";

export type ApprovalWindowState = "window_open" | "window_closed";

/**
 * Minimal non-secret RPC reply metadata held ONLY while an ask is `pending`,
 * enabling pre-quit pending asks to be rehydrated and answered after daemon reattach.
 * Stripped immediately upon settlement.
 */
export interface PendingApprovalRpcMeta {
  protocol: "claude" | "codex" | "acp";
  rpcId?: string | number;
  method?: string;
  options?: ReadonlyArray<{ optionId: string; kind: string }>;
  toolCallId?: string;
}

export interface DurableApprovalRecord {
  askId: string;
  terminalId: string;
  instanceId: string;
  requestId: string;
  kind: "approval" | "question";
  toolName: string;
  /** Bounded, secret-masked display summary (never raw secret tool input). */
  displaySummary?: string;
  /** Minimal non-secret RPC reply metadata; present ONLY while `state === "pending"`. */
  rpcMeta?: PendingApprovalRpcMeta;
  actionHash: string;
  state: ApprovalLedgerState;
  windowStateAtRequest: ApprovalWindowState;
  openedAt: string;
  settledAt?: string;
  outcome?: ApprovalSettlementOutcome;
  decision?: ApprovalDecision;
  settledBy?: ApprovalSettlementSource;
  note?: string;
  afterTurn?: boolean;
}

export interface ApprovalChallengeV2Parts {
  macId: string;
  deviceId: string;
  terminalId: string;
  instanceId: string;
  requestId: string;
  actionHash: string;
  seq: number;
}

function assertNoNewlines(fieldName: string, value: string): void {
  if (typeof value !== "string" || value.length === 0) {
    throw new Error(`approvalChallengeV2 requires non-empty ${fieldName}`);
  }
  if (value.includes("\n") || value.includes("\r") || value.includes("\0")) {
    throw new Error(`approvalChallengeV2 rejects control/newline characters in ${fieldName}`);
  }
}

/**
 * Builds the `feynest-allow-once-v2` signing transcript binding a mobile approval
 * to the exact daemon process instance (`instanceId`) and tool/input digest (`actionHash`).
 * Rejects `\r`/`\n`/`\0` in any field and non-safe-integer or negative `seq`.
 */
export function approvalChallengeV2(parts: ApprovalChallengeV2Parts): string {
  assertNoNewlines("macId", parts.macId);
  assertNoNewlines("deviceId", parts.deviceId);
  assertNoNewlines("terminalId", parts.terminalId);
  assertNoNewlines("instanceId", parts.instanceId);
  assertNoNewlines("requestId", parts.requestId);
  assertNoNewlines("actionHash", parts.actionHash);
  if (parts.instanceId.includes(":")) {
    throw new Error("approvalChallengeV2 rejects ':' in instanceId");
  }
  if (!Number.isSafeInteger(parts.seq) || parts.seq < 0) {
    throw new Error("approvalChallengeV2 requires non-negative safe integer seq");
  }
  return [
    APPROVAL_CHALLENGE_V2_DOMAIN,
    parts.macId,
    parts.deviceId,
    parts.terminalId,
    parts.instanceId,
    parts.requestId,
    parts.actionHash,
    String(parts.seq),
  ].join("\n");
}

/** Constructs the globally unique composite ask identity `${instanceId}:${requestId}`. */
export function makeAskId(instanceId: string, requestId: string): string {
  if (!instanceId || !requestId) {
    throw new Error("makeAskId requires non-empty instanceId and requestId");
  }
  if (instanceId.includes(":")) {
    throw new Error("makeAskId rejects ':' inside instanceId");
  }
  return `${instanceId}:${requestId}`;
}

/** Parses `${instanceId}:${requestId}` on the first `:` separator, or null if malformed. */
export function parseAskId(askId: string): { instanceId: string; requestId: string } | null {
  if (typeof askId !== "string") return null;
  const idx = askId.indexOf(":");
  if (idx <= 0 || idx >= askId.length - 1) return null;
  const instanceId = askId.slice(0, idx);
  const requestId = askId.slice(idx + 1);
  if (!instanceId || !requestId || instanceId.includes(":")) return null;
  return { instanceId, requestId };
}

/**
 * Deterministic canonical JSON serialization with lexicographically sorted object keys.
 * Ensures semantically identical payloads always produce the exact same `actionHash`.
 */
export function canonicalJson(value: unknown, depth = 0): string {
  if (depth > 32) return "\"[max-depth]\"";
  if (value === null || value === undefined) return "null";
  if (typeof value === "boolean") return value ? "true" : "false";
  if (typeof value === "number") return Number.isFinite(value) ? JSON.stringify(value) : "null";
  if (typeof value === "string") return JSON.stringify(value);
  if (typeof value === "bigint") return JSON.stringify(value.toString());
  if (Array.isArray(value)) {
    return `[${value.map((item) => canonicalJson(item, depth + 1)).join(",")}]`;
  }
  if (typeof value === "object") {
    const record = value as Record<string, unknown>;
    const keys = Object.keys(record)
      .filter((k) => record[k] !== undefined)
      .sort();
    const parts = keys.map((k) => `${JSON.stringify(k)}:${canonicalJson(record[k], depth + 1)}`);
    return `{${parts.join(",")}}`;
  }
  return "null";
}

/** Computes SHA-256 hex digest over the canonical action payload. */
export function computeActionHash(payload: {
  toolName: string;
  input: unknown;
  kind?: "approval" | "question";
}): string {
  const canonical = canonicalJson({
    kind: payload.kind ?? "approval",
    toolName: payload.toolName,
    input: payload.input ?? null,
  });
  return createHash("sha256").update(canonical, "utf8").digest("hex");
}

function sanitizeDisplaySummary(raw: string | undefined): string | undefined {
  if (typeof raw !== "string") return undefined;
  const cleaned = maskSecrets(raw).replace(/\s+/g, " ").trim();
  if (!cleaned) return undefined;
  return cleaned.length > MAX_DISPLAY_SUMMARY_CHARS
    ? `${cleaned.slice(0, MAX_DISPLAY_SUMMARY_CHARS - 1).trimEnd()}…`
    : cleaned;
}

function sanitizeRpcMeta(meta: PendingApprovalRpcMeta | undefined): PendingApprovalRpcMeta | undefined {
  if (!meta) return undefined;
  if (meta.protocol !== "claude" && meta.protocol !== "codex" && meta.protocol !== "acp") return undefined;
  const out: PendingApprovalRpcMeta = { protocol: meta.protocol };
  if (typeof meta.rpcId === "string" || (typeof meta.rpcId === "number" && Number.isFinite(meta.rpcId))) {
    out.rpcId = meta.rpcId;
  }
  if (typeof meta.method === "string" && meta.method.length > 0 && meta.method.length <= 200) {
    out.method = meta.method;
  }
  if (typeof meta.toolCallId === "string" && meta.toolCallId.length > 0 && meta.toolCallId.length <= 256) {
    out.toolCallId = meta.toolCallId;
  }
  if (Array.isArray(meta.options) && meta.options.length > 0) {
    out.options = meta.options
      .slice(0, 16)
      .filter(
        (o): o is { optionId: string; kind: string } =>
          Boolean(o && typeof o.optionId === "string" && typeof o.kind === "string"),
      )
      .map((o) => ({ optionId: o.optionId.slice(0, 128), kind: o.kind.slice(0, 64) }));
  }
  return out;
}

function hashesEqual(a: string, b: string): boolean {
  if (typeof a !== "string" || typeof b !== "string") return false;
  const ba = Buffer.from(a, "utf8");
  const bb = Buffer.from(b, "utf8");
  if (ba.length === 0 || ba.length !== bb.length) return false;
  return timingSafeEqual(ba, bb);
}

function decisionToOutcome(decision: ApprovalDecision): ApprovalSettlementOutcome {
  if (decision === "allow_once") return "allowed_once";
  if (decision === "allow_always") return "allowed_always";
  return "denied";
}

export function ledgerOutcomeToAskOutcome(outcome: ApprovalSettlementOutcome | undefined): AskOutcome {
  if (outcome === "cancelled") return "cancelled";
  if (outcome === "expired") return "expired";
  if (outcome === "skipped") return "skipped";
  return "answered";
}

export interface RecordPendingAskInput {
  terminalId: string;
  instanceId: string;
  requestId: string;
  kind: "approval" | "question";
  toolName: string;
  /** Used transiently to compute `actionHash` if not supplied; NEVER persisted to disk. */
  input?: unknown;
  /** Bounded display summary masked via `maskSecrets` before storage. */
  displaySummary?: string;
  /** Minimal non-secret RPC metadata needed to answer after daemon reattach; stripped on settle. */
  rpcMeta?: PendingApprovalRpcMeta;
  actionHash?: string;
  windowStateAtRequest: ApprovalWindowState;
  openedAt?: string;
  afterTurn?: boolean;
}

export type RecordPendingAskResult =
  | { status: "opened"; record: DurableApprovalRecord }
  | { status: "already_pending"; record: DurableApprovalRecord }
  | { status: "already_settled"; record: DurableApprovalRecord };

export interface SettleAskOptions {
  source?: ApprovalSettlementSource;
  note?: string;
  expectedInstanceId?: string;
  expectedTerminalId?: string;
  settledAt?: string;
}

export type LedgerSettleResult =
  | { ok: true; record: DurableApprovalRecord }
  | { ok: false; reason: "not_found" }
  | { ok: false; reason: "instance_mismatch" }
  | { ok: false; reason: "action_hash_mismatch"; expectedHash: string }
  | { ok: false; reason: "forbidden_decision" }
  | {
      ok: false;
      reason: "already_settled";
      outcome: ApprovalSettlementOutcome;
      settledBy?: ApprovalSettlementSource;
    };

export interface DurableApprovalLedgerOptions {
  /** Absolute file path for atomic 0o600 persistence; omit for in-memory-only mode. */
  filePath?: string;
  /** Maximum total records retained on disk/RAM (oldest settled evicted first; pending NEVER evicted). */
  maxEntries?: number;
  now?: () => Date;
  log?: (line: string) => void;
}

interface SerializedLedgerV1 {
  version: 1;
  records: DurableApprovalRecord[];
}

function isRecordShape(value: unknown): value is DurableApprovalRecord {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const r = value as Record<string, unknown>;
  return (
    typeof r.askId === "string" &&
    typeof r.terminalId === "string" &&
    typeof r.instanceId === "string" &&
    !r.instanceId.includes(":") &&
    typeof r.requestId === "string" &&
    (r.kind === "approval" || r.kind === "question") &&
    typeof r.toolName === "string" &&
    typeof r.actionHash === "string" &&
    (r.state === "pending" || r.state === "settling" || r.state === "settled") &&
    (r.windowStateAtRequest === "window_open" || r.windowStateAtRequest === "window_closed") &&
    typeof r.openedAt === "string"
  );
}

/**
 * Durable single-settlement CAS ledger for approval and question asks.
 *
 * Every mutation persists synchronously via atomic `0o600` (`O_EXCL | O_NOFOLLOW`)
 * temp-file + `fchmodSync` + `fsyncSync` + `renameSync` when `filePath` is configured.
 */
export class DurableApprovalLedger {
  private readonly records = new Map<string, DurableApprovalRecord>();
  private readonly maxEntries: number;

  constructor(private readonly options: DurableApprovalLedgerOptions = {}) {
    this.maxEntries = Math.max(10, options.maxEntries ?? DEFAULT_MAX_LEDGER_ENTRIES);
    this.loadFromDisk();
  }

  private nowIso(): string {
    return (this.options.now?.() ?? new Date()).toISOString();
  }

  private writeCorruptBackup(filePath: string, rawData: Buffer): void {
    const backupPath = `${filePath}.corrupt`;
    try {
      const existing = fs.lstatSync(backupPath, { throwIfNoEntry: false });
      if (existing?.isSymbolicLink()) return;
      const flags = fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_TRUNC | fs.constants.O_NOFOLLOW;
      const fd = fs.openSync(backupPath, flags, 0o600);
      try {
        fs.fchmodSync(fd, 0o600);
        fs.writeFileSync(fd, rawData);
        fs.fsyncSync(fd);
      } finally {
        fs.closeSync(fd);
      }
    } catch {
      // Best-effort backup of unreadable file.
    }
  }

  private loadFromDisk(): void {
    const filePath = this.options.filePath;
    if (!filePath) return;
    let rawBytes: Buffer | null = null;
    try {
      const stat = fs.lstatSync(filePath, { throwIfNoEntry: false });
      if (!stat) return;
      if (stat.isSymbolicLink() || !stat.isFile()) {
        this.options.log?.(`[approval-ledger] refusing to read non-regular or symlinked ledger ${filePath}`);
        return;
      }
      const fd = fs.openSync(filePath, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
      try {
        rawBytes = fs.readFileSync(fd);
      } finally {
        fs.closeSync(fd);
      }
      const parsed = JSON.parse(rawBytes.toString("utf8")) as Partial<SerializedLedgerV1>;
      if (parsed?.version !== 1 || !Array.isArray(parsed.records)) {
        throw new Error("Unsupported approval ledger format");
      }
      for (const item of parsed.records) {
        if (!isRecordShape(item)) continue;
        const clean: DurableApprovalRecord = {
          askId: item.askId,
          terminalId: item.terminalId,
          instanceId: item.instanceId,
          requestId: item.requestId,
          kind: item.kind,
          toolName: item.toolName,
          ...(typeof item.displaySummary === "string"
            ? { displaySummary: sanitizeDisplaySummary(item.displaySummary) }
            : {}),
          actionHash: item.actionHash,
          state: item.state,
          windowStateAtRequest: item.windowStateAtRequest,
          openedAt: item.openedAt,
          ...(typeof item.settledAt === "string" ? { settledAt: item.settledAt } : {}),
          ...(item.outcome ? { outcome: item.outcome } : {}),
          ...(item.decision ? { decision: item.decision } : {}),
          ...(item.settledBy ? { settledBy: item.settledBy } : {}),
          ...(typeof item.note === "string" ? { note: item.note } : {}),
          ...(item.afterTurn ? { afterTurn: true } : {}),
        };
        // Fail closed if a previous crash left a record mid-settling: never auto-allow.
        if (clean.state === "settling") {
          clean.state = "settled";
          clean.outcome = "cancelled";
          clean.settledBy = "system";
          clean.settledAt = clean.settledAt ?? this.nowIso();
        } else if (clean.state === "pending" && item.rpcMeta) {
          const sanitizedMeta = sanitizeRpcMeta(item.rpcMeta);
          if (sanitizedMeta) clean.rpcMeta = sanitizedMeta;
        }
        this.records.set(clean.askId, clean);
      }
    } catch (error) {
      this.options.log?.(
        `[approval-ledger] failed to load ${filePath}: ${error instanceof Error ? error.message : String(error)}`,
      );
      if (rawBytes) this.writeCorruptBackup(filePath, rawBytes);
    }
  }

  private pruneBounded(): void {
    if (this.records.size <= this.maxEntries) return;
    for (const [askId, rec] of this.records) {
      if (this.records.size <= this.maxEntries) break;
      // NEVER evict pending asks; only settled history is bounded.
      if (rec.state === "settled") {
        this.records.delete(askId);
      }
    }
  }

  /**
   * Atomically writes the full ledger to disk using `O_CREAT | O_EXCL | O_NOFOLLOW`
   * random temp file (`0o600` + `fchmodSync` + `fsyncSync` + `renameSync`).
   */
  flushSync(): void {
    const filePath = this.options.filePath;
    if (!filePath) return;
    this.pruneBounded();
    const dir = path.dirname(filePath);
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    const existingTarget = fs.lstatSync(filePath, { throwIfNoEntry: false });
    if (existingTarget?.isSymbolicLink()) {
      throw new Error(`Refusing to overwrite symlinked approval ledger at ${filePath}`);
    }
    const payload: SerializedLedgerV1 = {
      version: 1,
      records: [...this.records.values()],
    };
    const data = JSON.stringify(payload);
    const temp = `${filePath}.${process.pid}.${randomBytes(8).toString("hex")}.tmp`;
    const flags = fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL | fs.constants.O_NOFOLLOW;
    let fd: number | null = null;
    try {
      fd = fs.openSync(temp, flags, 0o600);
      fs.fchmodSync(fd, 0o600);
      fs.writeFileSync(fd, data, "utf8");
      fs.fsyncSync(fd);
      fs.closeSync(fd);
      fd = null;
      fs.renameSync(temp, filePath);
    } catch (error) {
      if (fd !== null) {
        try {
          fs.closeSync(fd);
        } catch {
          // ignore
        }
      }
      try {
        fs.unlinkSync(temp);
      } catch {
        // ignore cleanup error
      }
      throw error;
    }
  }

  /**
   * Registers a new pending ask. Computes `actionHash` from `input` without storing raw
   * `input` on disk. If the same `askId` (`${instanceId}:${requestId}`) was already
   * settled (including before a restart), refuses to reopen it.
   */
  recordPending(input: RecordPendingAskInput): RecordPendingAskResult {
    const askId = makeAskId(input.instanceId, input.requestId);
    const existing = this.records.get(askId);
    if (existing) {
      if (existing.state === "settled" || existing.state === "settling") {
        return { status: "already_settled", record: { ...existing } };
      }
      let mutated = false;
      if (input.afterTurn && !existing.afterTurn) {
        existing.afterTurn = true;
        mutated = true;
      }
      if (!existing.rpcMeta && input.rpcMeta) {
        const sanitizedMeta = sanitizeRpcMeta(input.rpcMeta);
        if (sanitizedMeta) {
          existing.rpcMeta = sanitizedMeta;
          mutated = true;
        }
      }
      if (mutated) this.flushSync();
      return { status: "already_pending", record: { ...existing } };
    }
    const actionHash =
      input.actionHash ??
      computeActionHash({
        kind: input.kind,
        toolName: input.toolName,
        input: input.input,
      });
    const displaySummary = sanitizeDisplaySummary(input.displaySummary);
    const rpcMeta = sanitizeRpcMeta(input.rpcMeta);
    const record: DurableApprovalRecord = {
      askId,
      terminalId: input.terminalId,
      instanceId: input.instanceId,
      requestId: input.requestId,
      kind: input.kind,
      toolName: input.toolName,
      ...(displaySummary ? { displaySummary } : {}),
      ...(rpcMeta ? { rpcMeta } : {}),
      actionHash,
      state: "pending",
      windowStateAtRequest: input.windowStateAtRequest,
      openedAt: input.openedAt ?? this.nowIso(),
      ...(input.afterTurn ? { afterTurn: true } : {}),
    };
    this.records.set(askId, record);
    this.flushSync();
    return { status: "opened", record: { ...record } };
  }

  /**
   * Re-keys any open `pending` records from a temporary pre-ready `instanceId` to the
   * finalized daemon `instanceId` once `DaemonPipeProcess` binds its remote handle (B3).
   */
  rekeyInstance(oldInstanceId: string, newInstanceId: string): number {
    if (!oldInstanceId || !newInstanceId || oldInstanceId === newInstanceId) return 0;
    if (newInstanceId.includes(":")) {
      throw new Error("rekeyInstance rejects ':' inside newInstanceId");
    }
    const toMove: DurableApprovalRecord[] = [];
    for (const rec of this.records.values()) {
      if (rec.instanceId === oldInstanceId && rec.state === "pending") {
        toMove.push(rec);
      }
    }
    if (toMove.length === 0) return 0;
    for (const rec of toMove) {
      this.records.delete(rec.askId);
      const nextAskId = makeAskId(newInstanceId, rec.requestId);
      if (this.records.has(nextAskId)) continue;
      const moved: DurableApprovalRecord = {
        ...rec,
        askId: nextAskId,
        instanceId: newInstanceId,
      };
      this.records.set(nextAskId, moved);
    }
    this.flushSync();
    return toMove.length;
  }

  /**
   * Atomic single-settlement compare-and-swap (CAS) for an approval ask.
   * Requires exact `expectedActionHash` match and rejects any duplicate/concurrent
   * settlement with `already_settled`. Strips `rpcMeta` upon settlement.
   */
  settle(
    askId: string,
    decision: ApprovalDecision,
    expectedActionHash: string,
    opts: SettleAskOptions = {},
  ): LedgerSettleResult {
    const record = this.records.get(askId);
    if (!record) return { ok: false, reason: "not_found" };
    if (opts.expectedTerminalId !== undefined && record.terminalId !== opts.expectedTerminalId) {
      return { ok: false, reason: "instance_mismatch" };
    }
    if (opts.expectedInstanceId !== undefined && record.instanceId !== opts.expectedInstanceId) {
      return { ok: false, reason: "instance_mismatch" };
    }
    if (record.state !== "pending") {
      return {
        ok: false,
        reason: "already_settled",
        outcome: record.outcome ?? "answered",
        ...(record.settledBy ? { settledBy: record.settledBy } : {}),
      };
    }
    if (!hashesEqual(record.actionHash, expectedActionHash)) {
      return {
        ok: false,
        reason: "action_hash_mismatch",
        expectedHash: record.actionHash,
      };
    }
    const source = opts.source ?? "desktop";
    if (source === "phone" && decision === "allow_always") {
      return { ok: false, reason: "forbidden_decision" };
    }

    // Synchronous CAS transition: pending -> settling -> settled
    record.state = "settling";
    record.decision = decision;
    record.outcome = decisionToOutcome(decision);
    record.settledBy = source;
    record.settledAt = opts.settledAt ?? this.nowIso();
    if (opts.note !== undefined) record.note = opts.note;
    delete record.rpcMeta;
    record.state = "settled";
    this.flushSync();
    return { ok: true, record: { ...record } };
  }

  /** Atomic single-settlement CAS for a question ask (`answered` or `skipped`). */
  settleQuestion(
    askId: string,
    outcome: "answered" | "skipped",
    expectedActionHash?: string,
    opts: SettleAskOptions = {},
  ): LedgerSettleResult {
    const record = this.records.get(askId);
    if (!record) return { ok: false, reason: "not_found" };
    if (opts.expectedTerminalId !== undefined && record.terminalId !== opts.expectedTerminalId) {
      return { ok: false, reason: "instance_mismatch" };
    }
    if (opts.expectedInstanceId !== undefined && record.instanceId !== opts.expectedInstanceId) {
      return { ok: false, reason: "instance_mismatch" };
    }
    if (record.state !== "pending") {
      return {
        ok: false,
        reason: "already_settled",
        outcome: record.outcome ?? "answered",
        ...(record.settledBy ? { settledBy: record.settledBy } : {}),
      };
    }
    if (expectedActionHash !== undefined && !hashesEqual(record.actionHash, expectedActionHash)) {
      return {
        ok: false,
        reason: "action_hash_mismatch",
        expectedHash: record.actionHash,
      };
    }
    record.state = "settling";
    record.outcome = outcome;
    record.settledBy = opts.source ?? "desktop";
    record.settledAt = opts.settledAt ?? this.nowIso();
    delete record.rpcMeta;
    record.state = "settled";
    this.flushSync();
    return { ok: true, record: { ...record } };
  }

  /**
   * Transitions a pending ask to a non-allowing terminal state (`cancelled` or `expired`).
   * Never records an allow decision. Strips `rpcMeta`.
   */
  cancel(
    askId: string,
    outcome: "cancelled" | "expired" | "answered" | "skipped" = "cancelled",
    source: ApprovalSettlementSource = "agent",
  ): boolean {
    const record = this.records.get(askId);
    if (!record || record.state !== "pending") return false;
    record.state = "settled";
    record.outcome = outcome;
    record.settledBy = source;
    record.settledAt = this.nowIso();
    delete record.rpcMeta;
    this.flushSync();
    return true;
  }

  /** Cancels/expires all pending asks for an exited or superseded instance (fail-closed: never allow). */
  cancelAllForInstance(
    instanceId: string,
    outcome: "cancelled" | "expired" = "cancelled",
    source: ApprovalSettlementSource = "system",
  ): DurableApprovalRecord[] {
    const cancelled: DurableApprovalRecord[] = [];
    let changed = false;
    const at = this.nowIso();
    for (const record of this.records.values()) {
      if (record.instanceId !== instanceId || record.state !== "pending") continue;
      record.state = "settled";
      record.outcome = outcome;
      record.settledBy = source;
      record.settledAt = at;
      delete record.rpcMeta;
      changed = true;
      cancelled.push({ ...record });
    }
    if (changed) this.flushSync();
    return cancelled;
  }

  /** Cancels/expires all pending asks matching a predicate for a given instance. */
  cancelMatchingForInstance(
    instanceId: string,
    predicate: (record: DurableApprovalRecord) => boolean,
    outcome: "cancelled" | "expired" | "answered" = "cancelled",
    source: ApprovalSettlementSource = "agent",
  ): DurableApprovalRecord[] {
    const settled: DurableApprovalRecord[] = [];
    let changed = false;
    const at = this.nowIso();
    for (const record of this.records.values()) {
      if (record.instanceId !== instanceId || record.state !== "pending") continue;
      if (!predicate(record)) continue;
      record.state = "settled";
      record.outcome = outcome;
      record.settledBy = source;
      record.settledAt = at;
      delete record.rpcMeta;
      changed = true;
      settled.push({ ...record });
    }
    if (changed) this.flushSync();
    return settled;
  }

  get(askId: string): DurableApprovalRecord | null {
    const rec = this.records.get(askId);
    return rec ? { ...rec } : null;
  }

  isSettled(askId: string): boolean {
    const rec = this.records.get(askId);
    return rec?.state === "settled";
  }

  listPending(terminalId?: string): DurableApprovalRecord[] {
    const out: DurableApprovalRecord[] = [];
    for (const rec of this.records.values()) {
      if (rec.state !== "pending") continue;
      if (terminalId !== undefined && rec.terminalId !== terminalId) continue;
      out.push({ ...rec });
    }
    return out;
  }

  size(): number {
    return this.records.size;
  }
}
