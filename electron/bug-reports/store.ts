/**
 * Durable local store for Feynest Bug Reports (§2.4).
 *
 * Modeled on `electron/canvas-requests.ts`:
 *  - Atomic write-then-rename with owner-only `0o600` permissions.
 *  - Unreadable state files are moved aside (`*.unreadable-<ts>`).
 *  - Redacted PNG attachments sit beside the record in `assets/<id>.png` (`0o600`);
 *    original captures NEVER touch disk.
 *  - Unfiled drafts (`draft`, `reviewed`, `failed`) expire after 14 days.
 *  - Any leftover `publishing` record on startup transitions immediately to `uncertain`
 *    so it is reconciled against the server instead of blindly retried.
 */

import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { BUG_REPORT_LIMITS, type BugReport, type ReportState } from "../../shared/bug-report";

export interface StoredBugReport {
  report: BugReport;
  /** Random secret generated on this Mac; authenticates status & picture removal. Never sent to React or agents. */
  reportKey: string;
}

interface OnDiskState {
  version: 1;
  installId?: string;
  records: StoredBugReport[];
}

const VALID_STATES: ReadonlySet<string> = new Set<ReportState>([
  "draft",
  "reviewed",
  "publishing",
  "filed",
  "uncertain",
  "failed",
]);

const ASSET_ID_RE = /^ra_[A-Za-z0-9_-]{8,64}$/;
const DAY_MS = 86_400_000;

function isValidStoredRecord(raw: unknown): raw is StoredBugReport {
  if (!raw || typeof raw !== "object") return false;
  const r = raw as Record<string, unknown>;
  if (typeof r.reportKey !== "string" || r.reportKey.length < 16) return false;
  if (!r.report || typeof r.report !== "object") return false;
  const rep = r.report as Record<string, unknown>;
  return (
    typeof rep.id === "string" &&
    rep.id.startsWith("br_") &&
    typeof rep.rev === "number" &&
    Number.isInteger(rep.rev) &&
    rep.rev >= 1 &&
    typeof rep.state === "string" &&
    VALID_STATES.has(rep.state) &&
    typeof rep.title === "string" &&
    typeof rep.body === "string" &&
    typeof rep.createdAt === "number" &&
    typeof rep.updatedAt === "number"
  );
}

function cloneReport(report: BugReport): BugReport {
  return structuredClone(report);
}

export class BugReportStore {
  private readonly stateFile: string;
  private readonly assetsDir: string;
  private readonly records = new Map<string, StoredBugReport>();
  private installId: string | undefined;
  private tempSeq = 0;
  private unreadable = false;

  constructor(
    private readonly dir: string,
    private readonly onChanged: (reports: BugReport[]) => void = () => {},
    private readonly now: () => number = Date.now,
  ) {
    this.stateFile = path.join(dir, "reports.json");
    this.assetsDir = path.join(dir, "assets");
    this.load();
  }

  private load(): void {
    let raw: string;
    try {
      raw = fs.readFileSync(this.stateFile, "utf8");
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== "ENOENT") {
        this.unreadable = true;
        console.error("[bug-reports] couldn't read reports store:", err);
      }
      return;
    }

    try {
      const parsed = JSON.parse(raw) as Partial<OnDiskState>;
      if (!parsed || parsed.version !== 1 || !Array.isArray(parsed.records)) {
        throw new Error("Invalid bug reports store format");
      }
      if (typeof parsed.installId === "string" && /^ri_[A-Za-z0-9_-]{16,64}$/.test(parsed.installId)) {
        this.installId = parsed.installId;
      }
      for (const rec of parsed.records) {
        if (isValidStoredRecord(rec)) {
          this.records.set(rec.report.id, structuredClone(rec));
        }
      }
    } catch (err) {
      this.unreadable = true;
      const aside = `${this.stateFile}.unreadable-${this.now()}`;
      console.error(`[bug-reports] couldn't parse store; moving aside to ${aside}:`, err);
      try {
        fs.renameSync(this.stateFile, aside);
      } catch (moveErr) {
        console.error("[bug-reports] couldn't move unreadable store aside:", moveErr);
      }
      return;
    }

    this.pruneExpired();
  }

  wasUnreadable(): boolean {
    return this.unreadable;
  }

  /**
   * Transitions any leftover `publishing` records from a prior crash/quit into
   * `uncertain` and persists immediately so startup reconciliation can check
   * them with the server without ever blind-retrying.
   */
  recoverInFlight(): string[] {
    const recovered: string[] = [];
    const ts = this.now();
    for (const entry of this.records.values()) {
      if (entry.report.state === "publishing") {
        entry.report = {
          ...entry.report,
          state: "uncertain",
          problem: {
            code: "network_error",
            message: "We don't know yet if this was posted. Checking with GitHub.",
          },
          updatedAt: ts,
        };
        recovered.push(entry.report.id);
      }
    }
    if (recovered.length > 0) {
      this.save();
    }
    return recovered;
  }

  /** Returns IDs of all records currently in `uncertain` state awaiting reconciliation. */
  uncertainIds(): string[] {
    const ids: string[] = [];
    for (const entry of this.records.values()) {
      if (entry.report.state === "uncertain") ids.push(entry.report.id);
    }
    return ids;
  }

  /** Independent random install id for signed-out reporting; never derived from device/relay id. */
  getOrCreateInstallId(): string {
    if (!this.installId) {
      this.installId = `ri_${crypto.randomBytes(16).toString("hex")}`;
      this.save(false);
    }
    return this.installId;
  }

  /** Removes unfiled drafts older than 14 days along with their redacted PNG files. */
  pruneExpired(): number {
    const cutoff = this.now() - BUG_REPORT_LIMITS.draftExpiryDays * DAY_MS;
    let removed = 0;
    for (const [id, entry] of this.records.entries()) {
      const s = entry.report.state;
      if ((s === "draft" || s === "reviewed" || s === "failed") && entry.report.updatedAt < cutoff) {
        if (entry.report.asset) {
          this.deleteAssetPng(entry.report.asset.id);
        }
        this.records.delete(id);
        removed++;
      }
    }
    if (removed > 0) {
      this.save();
    }
    return removed;
  }

  list(): BugReport[] {
    return [...this.records.values()]
      .map((entry) => cloneReport(entry.report))
      .sort((a, b) => b.updatedAt - a.updatedAt);
  }

  get(id: string): StoredBugReport | undefined {
    const entry = this.records.get(id);
    return entry ? { report: cloneReport(entry.report), reportKey: entry.reportKey } : undefined;
  }

  findActiveAgentDraft(terminalId: string): StoredBugReport | undefined {
    for (const entry of this.records.values()) {
      const r = entry.report;
      if (
        r.origin.by === "agent" &&
        r.origin.terminalId === terminalId &&
        (r.state === "draft" || r.state === "reviewed" || r.state === "failed")
      ) {
        return { report: cloneReport(r), reportKey: entry.reportKey };
      }
    }
    return undefined;
  }

  put(entry: StoredBugReport): BugReport {
    const stored: StoredBugReport = {
      report: cloneReport(entry.report),
      reportKey: entry.reportKey,
    };
    this.records.set(stored.report.id, stored);
    this.save();
    return cloneReport(stored.report);
  }

  delete(id: string): boolean {
    const existing = this.records.get(id);
    if (!existing) return false;
    if (existing.report.asset) {
      this.deleteAssetPng(existing.report.asset.id);
    }
    this.records.delete(id);
    this.save();
    return true;
  }

  // ── Redacted PNG Asset Persistence (mode 0o600) ──────────────────────────

  private assetPath(assetId: string): string {
    if (!ASSET_ID_RE.test(assetId)) {
      throw new Error("Invalid bug report asset id");
    }
    return path.join(this.assetsDir, `${assetId}.png`);
  }

  writeAssetPng(assetId: string, png: Buffer): void {
    const dest = this.assetPath(assetId);
    fs.mkdirSync(this.assetsDir, { recursive: true, mode: 0o700 });
    const tmp = `${dest}.${process.pid}.${++this.tempSeq}.tmp`;
    fs.writeFileSync(tmp, png, { mode: 0o600 });
    try {
      fs.chmodSync(tmp, 0o600);
    } catch {
      // Best-effort on non-POSIX filesystems.
    }
    fs.renameSync(tmp, dest);
  }

  readAssetPng(assetId: string): Buffer | null {
    try {
      return fs.readFileSync(this.assetPath(assetId));
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === "ENOENT") return null;
      throw err;
    }
  }

  deleteAssetPng(assetId: string): void {
    try {
      fs.unlinkSync(this.assetPath(assetId));
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== "ENOENT") {
        console.warn("[bug-reports] failed to delete asset PNG:", err);
      }
    }
  }

  private save(notify = true): void {
    fs.mkdirSync(this.dir, { recursive: true, mode: 0o700 });
    const payload: OnDiskState = {
      version: 1,
      ...(this.installId ? { installId: this.installId } : {}),
      records: [...this.records.values()],
    };
    const tmp = `${this.stateFile}.${process.pid}.${++this.tempSeq}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(payload, null, 2), { encoding: "utf8", mode: 0o600 });
    try {
      fs.chmodSync(tmp, 0o600);
    } catch {
      // Best-effort on non-POSIX filesystems.
    }
    fs.renameSync(tmp, this.stateFile);
    if (notify) {
      this.onChanged(this.list());
    }
  }
}
