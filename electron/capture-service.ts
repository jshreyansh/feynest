import { HistoryPolicy } from './history-policy';
import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import {
  buildCaptureEnvelope,
  maskCaptureSecrets,
  captureFileNameFor,
  truncateCaptureText,
  type CaptureEntry,
  type CaptureEvent,
  type CaptureHealth,
  type CaptureRecordContext,
} from "../shared/capture";

/**
 * Writes the decision record. See shared/capture.ts for what belongs in it.
 *
 * Plain JSONL, one file per local day, in a directory the user owns — no
 * database and no proprietary container, because the point of the record is
 * that it is portable. A record you cannot grep, diff or `git init` is the
 * lock-in this feature exists to avoid, and it would be ours.
 *
 * Every write is best-effort. Capture is an observer of real work: if it
 * cannot write, the correct behaviour is to lose the entry and count it, never
 * to surface an error into a session the user is in the middle of. `getHealth`
 * exists so silent loss is still *visible* on request.
 */
export class CaptureService {
  private readonly dirPath: string;
  private entriesWritten = 0;
  private writeErrors = 0;
  private lastWriteAt: string | null = null;
  private lastError: string | null = null;
  /** Per-file byte ceiling. A spine of choice points is small; anything near
   * this means something is writing activity, which is a bug worth noticing
   * rather than a file worth growing. */
  private readonly maxFileBytes: number;
  private readonly cappedFiles = new Set<string>();
  /** Which agent a node runs, for the entry's `harness` columns. */
  private readonly harnessOf: (ref: string) => string | null;
  /** Names this launch, so `seq` (which restarts at 1) stays unambiguous. */
  private readonly launch = randomUUID().slice(0, 8);
  private seq = 0;
  /**
   * The last value written per key, to skip an entry that repeats it: a
   * canvas's topology, a terminal's agent session, and the URL a browser was
   * last recorded on. Read back
   * from the record before the first such entry, so a restart doesn't write
   * them all again.
   */
  private readonly lastWritten = new Map<string, string>();
  private lastWrittenLoaded = false;
  /** The open run's id for an entry, its `task_id` (electron/run-tracker.ts). */
  private readonly taskIdFor: (event: CaptureEvent) => string | null;
  /** Sees each entry as it's built, whether or not the write lands. */
  private readonly onRecorded: (entry: CaptureEntry) => void;

  constructor(
    dirPath: string,
    maxFileBytes = 8 * 1024 * 1024,
    options: {
      harnessOf?: (ref: string) => string | null;
      taskIdFor?: (event: CaptureEvent) => string | null;
      onRecorded?: (entry: CaptureEntry) => void;
    } = {},
  ) {
    this.dirPath = dirPath;
    this.maxFileBytes = maxFileBytes;
    this.harnessOf = options.harnessOf ?? (() => null);
    this.taskIdFor = options.taskIdFor ?? (() => null);
    this.onRecorded = options.onRecorded ?? (() => {});
  }

  getHealth(): CaptureHealth {
    return {
      dirPath: this.dirPath,
      entriesWritten: this.entriesWritten,
      writeErrors: this.writeErrors,
      lastWriteAt: this.lastWriteAt,
      lastError: this.lastError,
    };
  }

  /**
   * Append one entry. Returns whether it landed, for tests — callers in the
   * app deliberately ignore it.
   */
  record(
    event: CaptureEvent,
    canvasId: string | null,
    now = new Date(),
    context: CaptureRecordContext = {},
  ): boolean {
    try {
      const policy = new HistoryPolicy(this.dirPath);
      if (policy.paused(canvasId)) return false;
      // Before anything reads it: an automatic run is named from the prompt.
      event = maskCaptureSecrets(event);
      // Asked before building: a prompt with no run open starts one, whose
      // run_started is written first. An entry that may repeat is
      // housekeeping, which never starts or extends a run.
      const taskId = context.taskId ?? this.taskIdFor(event);
      const repeat = repeatKey(event, canvasId, taskId);
      if (repeat) {
        this.loadLastWritten(now);
        if (this.lastWritten.get(repeat.key) === repeat.value) return true;
      }
      const entry = this.buildEntry(event, canvasId, now, { ...context, taskId });
      if (!policy.entryAllowed(entry)) return false;
      this.onRecorded(entry);
      const fileName = captureFileNameFor(now);
      const filePath = path.join(this.dirPath, fileName);

      if (this.cappedFiles.has(fileName)) return false;

      fs.mkdirSync(this.dirPath, { recursive: true, mode: RECORD_DIR_MODE });

      const line = `${JSON.stringify(entry)}\n`;

      // The line's own size is included so the cap is a true ceiling. Checking
      // only the existing size would let the last entry carry the file past it
      // — bounded overshoot, but then the cap isn't the number it claims.
      let currentSize = 0;
      try {
        currentSize = fs.statSync(filePath).size;
      } catch {
        // No file yet — the normal first write of the day.
      }
      if (currentSize + Buffer.byteLength(line, "utf-8") > this.maxFileBytes) {
        this.cappedFiles.add(fileName);
        this.lastError = `capture file ${fileName} would exceed the ${this.maxFileBytes} byte cap; skipping further entries today`;
        console.warn(`[CaptureService] ${this.lastError}`);
        return false;
      }

      fs.appendFileSync(filePath, line, { encoding: "utf-8", mode: RECORD_FILE_MODE });
      if (repeat) this.lastWritten.set(repeat.key, repeat.value);
      this.entriesWritten++;
      this.lastWriteAt = entry.at;
      return true;
    } catch (err) {
      this.writeErrors++;
      this.lastError = err instanceof Error ? err.message : String(err);
      // Warn, not error: a failed capture write is not a failure of the work
      // being captured, and shouldn't read like one in the log.
      console.warn("[CaptureService] failed to record entry:", this.lastError);
      return false;
    }
  }

  /**
   * What the last few days of the record last wrote per repeat key. A
   * file that can't be read, or a line that isn't JSON, only means one
   * repeat may be written again.
   */
  private loadLastWritten(now: Date): void {
    if (this.lastWrittenLoaded) return;
    this.lastWrittenLoaded = true;
    let names: string[];
    try {
      names = fs.readdirSync(this.dirPath);
    } catch {
      return;
    }
    const today = captureFileNameFor(now);
    const recent = names
      .filter((name) => /^\d{4}-\d{2}-\d{2}\.jsonl$/.test(name) && name <= today)
      .sort()
      .slice(-LOOKBACK_FILES);
    for (const name of recent) {
      let text: string;
      try {
        text = fs.readFileSync(path.join(this.dirPath, name), "utf-8");
      } catch {
        continue;
      }
      for (const line of text.split("\n")) {
        if (!line.includes('"topology"') && !line.includes('"session"') && !line.includes('"navigate"')) continue;
        let entry: CaptureEntry;
        try {
          entry = JSON.parse(line) as CaptureEntry;
        } catch {
          continue;
        }
        const repeat = repeatKey(entry, entry.canvas ?? null, entry.task_id ?? null);
        if (repeat) this.lastWritten.set(repeat.key, repeat.value);
      }
    }
  }

  private buildEntry(
    event: CaptureEvent,
    canvasId: string | null,
    now: Date,
    context: CaptureRecordContext,
  ): CaptureEntry {
    let normalizedEvent = event;
    if (event.kind === "prompt" && typeof event.text === "string") {
      const { text, truncated } = truncateCaptureText(event.text);
      normalizedEvent = {
        ...event,
        text,
        ...(truncated ? { truncated: true as const } : {}),
      };
    }
    const entry = buildCaptureEnvelope(
      normalizedEvent,
      canvasId,
      now.toISOString(),
      context.eventId ?? randomUUID(),
      context,
    );
    const actor = entry.actor_identity.kind === "agent" ? entry.actor_identity.ref : null;
    return {
      ...entry,
      harness: entry.node_ref ? this.harnessOf(entry.node_ref) : null,
      actor_harness: actor ? this.harnessOf(actor) : null,
      // A failed write leaves a gap in seq rather than reusing the number.
      seq: ++this.seq,
      launch: this.launch,
    };
  }
}

/**
 * Lives beside the app's other per-instance artifacts (snapshots, pins) rather
 * than in one shared location, so a dev build's test entries never land in the
 * record a packaged build is accumulating. JSONL merges trivially if the two
 * ever need to become one history.
 */
/** Record files read back for the last value per repeat key: about a week. */
const LOOKBACK_FILES = 7;

/**
 * Entries that repeat the last one of their kind add nothing, and made up
 * most of the first 34 days of the record (10 Oct):
 *
 * - topology, a periodic checkpoint: 86% identical to the canvas's last one.
 *   The first one in a run is written anyway, so a run read on its own
 *   says what the canvas looked like.
 * - a session link, which each launch wrote again for every open terminal.
 *   Written when it changes (/clear, a resume), and first in each run, so a
 *   run read on its own can find its transcripts.
 * - a browser navigating to the URL it was already recorded on (a reload, or
 *   the tile remounting after a restart): 81% of navigations nobody asked for.
 *   A different URL, a new search included, is still written.
 */
function repeatKey(
  event: CaptureEvent,
  canvasId: string | null,
  taskId: string | null,
): { key: string; value: string } | null {
  if (event.kind === "topology") {
    return {
      key: `topology\0${canvasId ?? ""}`,
      value: JSON.stringify([taskId, event.terminals, event.browsers, event.notes, event.wires]),
    };
  }
  if (event.kind === "session") {
    return { key: `session\0${event.node}`, value: JSON.stringify([taskId, event.provider, event.session_id]) };
  }
  if (event.kind === "browser_action" && event.action === "navigate" && event.by === "system" && event.url) {
    return { key: `navigate\0${event.node}`, value: event.url };
  }
  return null;
}

/**
 * The record holds prompts and masked copies of whole agent sessions, which
 * the agents themselves keep readable only by this user (Claude's and
 * OpenCode's are 0600), so the record is kept the same way.
 */
export const RECORD_DIR_MODE = 0o700;
export const RECORD_FILE_MODE = 0o600;

/**
 * Makes the record readable only by this user, including what earlier
 * builds wrote readable by everyone. Run once at launch. A file it can't
 * change is left as it is and counted, not thrown.
 */
export function makeRecordPrivate(dir: string): { changed: number; failed: number } {
  const result = { changed: 0, failed: 0 };
  const tighten = (target: string, mode: number) => {
    try {
      const stat = fs.lstatSync(target);
      if (stat.isSymbolicLink()) return;
      if ((stat.mode & 0o777) === mode) return;
      fs.chmodSync(target, mode);
      result.changed++;
    } catch {
      result.failed++;
    }
  };
  const walk = (current: string) => {
    tighten(current, RECORD_DIR_MODE);
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(current, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const target = path.join(current, entry.name);
      if (entry.isDirectory()) walk(target);
      else if (entry.isFile()) tighten(target, RECORD_FILE_MODE);
    }
  };
  if (fs.existsSync(dir)) walk(dir);
  return result;
}

export function getCaptureDir(feynestDir: string): string {
  return path.join(feynestDir, "record");
}

