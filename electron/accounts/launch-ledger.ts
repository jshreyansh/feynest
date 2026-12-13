import fs from "node:fs";
import path from "node:path";
import { writeFileAtomically } from "../agent-launch";

/**
 * Append-only Launch Ledger (`${FEYNEST_DIR}/launch-ledger.jsonl`, mode 0600) (T-105 Phase 2).
 *
 * Records every Feynest-launched agent session (`terminalId`, `sessionId`, `harness`,
 * `accountId`, `connectionId`, `profileId`, `cwd`) so usage attribution joins on
 * `sessionId`:
 * - Sessions routed through a `ModelConnection` (e.g. OpenRouter / Anthropic API)
 *   attribute to `connection:<connectionId>` as real API spend, NEVER falsely
 *   inflating a subscription sign-in's usage or quota metrics.
 * - Subscription sessions attribute cleanly to their bound `accountId`.
 * - Sessions started outside Feynest fall back to directory -> AccountHomes, or
 *   `"unattributed"` (never guessed).
 */

export interface LaunchLedgerEntry {
  ts: string;
  terminalId: string;
  sessionId?: string;
  harness: string;
  accountId?: string;
  connectionId?: string;
  profileId?: string;
  cwd?: string;
}

const MAX_LEDGER_BYTES = 2 * 1024 * 1024;
const KEEP_LEDGER_LINES = 4000;

export class LaunchLedger {
  private readonly filePath: string;
  private readonly now: () => string;
  private readonly bySessionId = new Map<string, LaunchLedgerEntry>();
  private readonly byTerminalId = new Map<string, LaunchLedgerEntry>();

  constructor(options: { feynestDir: string; now?: () => string }) {
    this.filePath = path.join(options.feynestDir, "launch-ledger.jsonl");
    this.now = options.now ?? (() => new Date().toISOString());
    this.load();
  }

  private load(): void {
    this.bySessionId.clear();
    this.byTerminalId.clear();
    let raw: string;
    try {
      raw = fs.readFileSync(this.filePath, "utf8");
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === "ENOENT") return;
      console.warn("[LaunchLedger] Failed to read launch-ledger.jsonl:", err);
      return;
    }

    for (const line of raw.split("\n")) {
      if (!line.trim()) continue;
      try {
        const parsed = JSON.parse(line) as Partial<LaunchLedgerEntry>;
        if (typeof parsed.terminalId !== "string" || typeof parsed.harness !== "string") continue;
        const entry: LaunchLedgerEntry = {
          ts: typeof parsed.ts === "string" ? parsed.ts : this.now(),
          terminalId: parsed.terminalId,
          harness: parsed.harness,
          ...(typeof parsed.sessionId === "string" && parsed.sessionId ? { sessionId: parsed.sessionId } : {}),
          ...(typeof parsed.accountId === "string" && parsed.accountId ? { accountId: parsed.accountId } : {}),
          ...(typeof parsed.connectionId === "string" && parsed.connectionId ? { connectionId: parsed.connectionId } : {}),
          ...(typeof parsed.profileId === "string" && parsed.profileId ? { profileId: parsed.profileId } : {}),
          ...(typeof parsed.cwd === "string" && parsed.cwd ? { cwd: parsed.cwd } : {}),
        };
        this.byTerminalId.set(entry.terminalId, entry);
        if (entry.sessionId) {
          this.bySessionId.set(entry.sessionId, entry);
        }
      } catch {
        // skip malformed line
      }
    }
  }

  private appendLine(entry: LaunchLedgerEntry): void {
    try {
      fs.mkdirSync(path.dirname(this.filePath), { recursive: true });
      fs.appendFileSync(this.filePath, JSON.stringify(entry) + "\n", { mode: 0o600 });
      const stat = fs.statSync(this.filePath);
      if (stat.size > MAX_LEDGER_BYTES) {
        const lines = fs.readFileSync(this.filePath, "utf8").split("\n").filter(Boolean);
        writeFileAtomically(this.filePath, lines.slice(-KEEP_LEDGER_LINES).join("\n") + "\n");
        try {
          fs.chmodSync(this.filePath, 0o600);
        } catch {
          // ignore on non-POSIX
        }
      }
    } catch {
      // ledger persistence must never break session launch
    }
  }

  /** Records launch metadata when a terminal or chat starts. */
  recordLaunch(input: Omit<LaunchLedgerEntry, "ts">): LaunchLedgerEntry {
    const entry: LaunchLedgerEntry = {
      ts: this.now(),
      ...input,
    };
    this.byTerminalId.set(entry.terminalId, entry);
    if (entry.sessionId) {
      this.bySessionId.set(entry.sessionId, entry);
    }
    this.appendLine(entry);
    return entry;
  }

  /** Binds a CLI session ID once emitted by the chat/terminal driver. */
  attachSessionId(terminalId: string, sessionId: string): LaunchLedgerEntry | null {
    const trimmedSession = sessionId.trim();
    if (!terminalId || !trimmedSession) return null;
    const base = this.byTerminalId.get(terminalId);
    if (!base) return null;
    if (base.sessionId === trimmedSession && this.bySessionId.get(trimmedSession) === base) {
      return base;
    }
    const updated: LaunchLedgerEntry = {
      ...base,
      ts: this.now(),
      sessionId: trimmedSession,
    };
    this.byTerminalId.set(terminalId, updated);
    this.bySessionId.set(trimmedSession, updated);
    this.appendLine(updated);
    return updated;
  }

  lookupBySessionId(sessionId: string | null | undefined): LaunchLedgerEntry | null {
    if (!sessionId) return null;
    const direct = this.bySessionId.get(sessionId);
    if (direct) return direct;
    // Codex rollout filenames look like `rollout-2026-12-13T10-00-00-<uuid>`; match suffix if needed.
    if (sessionId.startsWith("rollout-")) {
      const m = /([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i.exec(sessionId);
      if (m) {
        return this.bySessionId.get(m[1]) ?? null;
      }
    }
    return null;
  }

  lookupByTerminalId(terminalId: string | null | undefined): LaunchLedgerEntry | null {
    if (!terminalId) return null;
    return this.byTerminalId.get(terminalId) ?? null;
  }
}
