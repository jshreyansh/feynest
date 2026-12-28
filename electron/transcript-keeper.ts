import { HistoryPolicy } from './history-policy';
import fs from "node:fs";
import path from "node:path";
import readline from "node:readline";
import { Readable } from "node:stream";
import { finished } from "node:stream/promises";
import { transcriptPath } from "../shared/capture";
import { resolveFeatherweightFlags } from "../shared/featherweight-flags";
import { maskSecrets } from "../shared/secret-mask";
import { exportOpenCodeSession } from "./opencode-session";
import { exportAntigravitySession } from "./antigravity-transcript";
import { RECORD_DIR_MODE, RECORD_FILE_MODE } from "./capture-service";
import { endStream, watchFailure, writeChunk } from "./stream-safety";
import {
  readTranscriptText,
  resolveTranscriptPath,
  stripZstSuffix,
  toZstPath,
  writeTranscriptText,
} from "./transcript-codec";

/**
 * Keeps a copy of each agent session a run used, under the record
 * (`record/transcripts/<provider>/<session_id>.jsonl`), so an agent's own
 * cleanup can't take it before the week's analysis (Claude deletes
 * transcripts after `cleanupPeriodDays`, 30 by default). SHR-115.
 *
 * One copy per session, not per run: transcripts only grow, so an incremental
 * byte-offset cursor appends only newly written complete lines instead of
 * re-reading and re-masking multi-hundred-MB files on every run end. Truncation,
 * inode rotation, or privacy-policy changes safely fall back to a full rewrite.
 * Claude's subagent transcripts (`<session>/subagents/`) come along.
 */

export interface TranscriptSource {
  workdesk?: string;
  provider: string;
  sessionId: string;
  /** Claude's and Codex's transcript file; OpenCode's database; agy's summaries database. */
  sessionFile: string | null;
}

interface CopyCursor {
  ino: number;
  srcBytes: number;
  targetSize: number;
  workdesk: string;
  policySig: string;
  format?: "plain" | "zst";
}

type CursorMap = Record<string, CopyCursor>;

const CURSORS_FILE = path.join("transcripts", ".cursors.json");
const FEATHERWEIGHT_FLAGS_FILE = "featherweight-flags.json";

function policySignature(recordDir: string): string {
  const policyPath = path.join(recordDir, "history-policy.json");
  try {
    const st = fs.statSync(policyPath);
    return `${st.size}:${Math.trunc(st.mtimeMs)}`;
  } catch {
    return "none";
  }
}

function readCursors(recordDir: string): CursorMap {
  try {
    const raw = fs.readFileSync(path.join(recordDir, CURSORS_FILE), "utf-8");
    const parsed = JSON.parse(raw) as unknown;
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? (parsed as CursorMap) : {};
  } catch {
    return {};
  }
}

function saveCursors(recordDir: string, cursors: CursorMap): void {
  const file = path.join(recordDir, CURSORS_FILE);
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: RECORD_DIR_MODE });
  const temp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(temp, JSON.stringify(cursors), { encoding: "utf-8", mode: RECORD_FILE_MODE });
  fs.renameSync(temp, file);
}

/** Deduplicates identical `(provider, sessionId)` entries in a batch, keeping the latest. */
function coalesceSources(sources: readonly TranscriptSource[]): TranscriptSource[] {
  const byKey = new Map<string, TranscriptSource>();
  for (const source of sources) {
    byKey.set(`${source.provider}:${source.sessionId}`, source);
  }
  return [...byKey.values()];
}

/** Optional deployment overrides; invalid values keep the safe defaults. */
function budgetNumber(value: string | undefined, fallback: number): number {
  const parsed = value === undefined || value.trim() === "" ? NaN : Number(value);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : fallback;
}

export interface TranscriptBudget {
  maxBytes?: number;
  retentionMs?: number;
  /** Live sessions not yet named by the durable record. Re-read before pruning. */
  protectedSessions?: () => readonly { provider: string; sessionId: string }[];
  now?: () => number;
  currentRunFile?: string;
  /**
   * Explicit override for the Featherweight `compressedTranscripts` switch.
   * When omitted, resolved dynamically from `FEYNEST_FW_COMPRESSED_TRANSCRIPTS`
   * and `<feynestDir>/featherweight-flags.json` (defaults to `false`).
   */
  compressedTranscripts?: boolean;
}

export class TranscriptKeeper {
  private queue: Promise<void> = Promise.resolve();
  private cursors: CursorMap | null = null;

  private readonly pending = new Map<string, number>();
  private lastPrunedAt = -Infinity;
  constructor(private readonly recordDir: string, private readonly budget: TranscriptBudget = {}) {}

  /** Resolves whether new transcript writes should use zstd + image blob dedupe. */
  isCompressionEnabled(): boolean {
    if (typeof this.budget.compressedTranscripts === "boolean") {
      return this.budget.compressedTranscripts;
    }
    const configPath = path.join(path.dirname(this.recordDir), FEATHERWEIGHT_FLAGS_FILE);
    let rawConfig: string | null = null;
    try {
      rawConfig = fs.readFileSync(configPath, "utf8");
    } catch {
      rawConfig = null;
    }
    return resolveFeatherweightFlags({ env: process.env, config: rawConfig }).compressedTranscripts;
  }

  /** Resolves a kept transcript path across both plain `.jsonl` and `.jsonl.zst`. */
  resolve(provider: string, sessionId: string): string | null {
    const relative = transcriptPath(provider, sessionId);
    if (!relative) return null;
    return resolveTranscriptPath(path.join(this.recordDir, relative));
  }

  /** Transparently reads a kept transcript (plain or `.zst` + restored image blobs). */
  read(provider: string, sessionId: string): string | null {
    const resolved = this.resolve(provider, sessionId);
    if (!resolved) return null;
    return readTranscriptText(resolved, { recordDir: this.recordDir });
  }

  /** A soft budget: durable history references and live sessions always win. */
  async prune(): Promise<void> {
    const protectedPaths = new Set(this.pending.keys());
    for (const source of this.budget.protectedSessions?.() ?? []) {
      const relative = transcriptPath(source.provider, source.sessionId);
      if (relative) protectedPaths.add(relative);
    }
    if (this.budget.currentRunFile) {
      try {
        const run = JSON.parse(await fs.promises.readFile(this.budget.currentRunFile, "utf8"));
        for (const session of run.sessions ?? []) {
          const relative = transcriptPath(session.provider, session.session_id);
          if (relative) protectedPaths.add(relative);
        }
      } catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; }
    }
    // The record is the join key used by history-service and memory-search.
    // Refuse pruning if any record cannot be read or decoded safely.
    const names = await fs.promises.readdir(this.recordDir);
    const seenDays = new Set<string>();
    for (const name of names.filter(n => /^\d{4}-\d{2}-\d{2}\.jsonl(?:\.zst)?$/.test(n))) {
      const day = name.slice(0, 10);
      if (seenDays.has(day)) continue;
      seenDays.add(day);
      const dayFile = resolveTranscriptPath(path.join(this.recordDir, `${day}.jsonl`));
      if (!dayFile) continue;
      if (dayFile.endsWith(".zst")) {
        const text = readTranscriptText(dayFile, { recordDir: this.recordDir });
        for (const line of text.split("\n")) {
          if (!line.trim()) continue;
          const entry = JSON.parse(line);
          const refs = [...(entry.transcripts ?? []), ...(entry.provider && entry.session_id ? [entry] : [])];
          for (const ref of refs) {
            const relative = transcriptPath(ref.provider, ref.session_id);
            if (relative) protectedPaths.add(relative);
          }
        }
      } else {
        const lines = readline.createInterface({ input: fs.createReadStream(dayFile), crlfDelay: Infinity });
        for await (const line of lines) {
          if (!line.trim()) continue;
          const entry = JSON.parse(line);
          const refs = [...(entry.transcripts ?? []), ...(entry.provider && entry.session_id ? [entry] : [])];
          for (const ref of refs) {
            const relative = transcriptPath(ref.provider, ref.session_id);
            if (relative) protectedPaths.add(relative);
          }
        }
      }
    }
    const root = path.join(this.recordDir, "transcripts");
    const files: Array<{ relative: string; size: number; mtime: number }> = [];
    const walk = async (dir: string) => {
      for (const entry of await fs.promises.readdir(dir, { withFileTypes: true })) {
        const file = path.join(dir, entry.name);
        if (entry.isDirectory()) {
          // Content-addressed image blobs are shared across transcripts and never pruned here.
          if (dir === root && entry.name === "blobs") continue;
          await walk(file);
        } else if (entry.isFile() && /\.(jsonl|json)(?:\.zst)?$/.test(entry.name) && !entry.name.startsWith(".")) {
          const stat = await fs.promises.stat(file);
          files.push({ relative: path.relative(this.recordDir, file), size: stat.size, mtime: stat.mtimeMs });
        }
      }
    };
    try { await walk(root); } catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return; throw error; }
    let bytes = files.reduce((n, f) => n + f.size, 0);
    const maxBytes = this.budget.maxBytes ?? budgetNumber(process.env.FEYNEST_TRANSCRIPT_MAX_BYTES, 500 * 1024 * 1024);
    const cutoff = (this.budget.now?.() ?? Date.now()) - (this.budget.retentionMs ?? budgetNumber(process.env.FEYNEST_TRANSCRIPT_RETENTION_DAYS, 30) * 24 * 60 * 60_000);
    for (const file of files.sort((a,b) => a.mtime - b.mtime)) {
      if (bytes <= maxBytes && file.mtime >= cutoff) continue;
      // Protect a session's subagents with the parent too (plain or .zst). Re-check pending
      // sources because a keep() can arrive while directory traversal awaits.
      const canonicalRelative = stripZstSuffix(file.relative);
      const parentSession = canonicalRelative.split(path.sep).slice(0, 3).join(path.sep) + ".jsonl";
      const protectedBy = (held: ReadonlySet<string>) =>
        held.has(canonicalRelative) || held.has(file.relative) || held.has(parentSession);
      // Most copies are history-linked: do not repeatedly clone live telemetry
      // for each of those, or scan the full reference set for each subagent.
      if (protectedBy(protectedPaths) || protectedBy(new Set(this.pending.keys()))) continue;
      const protectedNow = new Set<string>();
      for (const source of this.budget.protectedSessions?.() ?? []) {
        const relative = transcriptPath(source.provider, source.sessionId);
        if (relative) protectedNow.add(relative);
      }
      if (protectedBy(protectedNow)) continue;
      await fs.promises.unlink(path.join(this.recordDir, file.relative));
      bytes -= file.size;
      const cursors = this.getCursors();
      delete cursors[file.relative];
      delete cursors[canonicalRelative];
    }
    if (bytes > maxBytes) {
      console.warn(`[TranscriptKeeper] protected history/live copies use ${bytes} bytes, exceeding the ${maxBytes}-byte budget; retained to preserve lookups`);
    }
    if (this.cursors) saveCursors(this.recordDir, this.cursors);
    this.lastPrunedAt = this.budget.now?.() ?? Date.now();
  }

  /** Episode assembly waits for already scheduled masked copies, never native files. */
  whenIdle(): Promise<void> { return this.queue; }

  /** Copies each session's transcript. Copies run one at a time, in order. */
  keep(sources: TranscriptSource[]): Promise<void> {
    const batch = coalesceSources(sources);
    const held = batch.flatMap(source => {
      const relative = transcriptPath(source.provider, source.sessionId);
      return relative ? [relative] : [];
    });
    for (const key of held) this.pending.set(key, (this.pending.get(key) ?? 0) + 1);
    const run = this.queue.then(async () => {
      let dirty = false;
      for (const source of batch) {
        try {
          if (await this.keepOne(source)) dirty = true;
        } catch (error) {
          // The record still names the session; only this copy is missing.
          console.warn(
            `[TranscriptKeeper] couldn't copy ${source.provider} session ${source.sessionId}:`,
            error instanceof Error ? error.message : error,
          );
        }
      }
      if (dirty && this.cursors) {
        try {
          saveCursors(this.recordDir, this.cursors);
        } catch {
          // Next run will re-verify via full copy if cursor wasn't saved.
        }
      }
    });
    const maintained = run.then(() => (this.budget.now?.() ?? Date.now()) - this.lastPrunedAt >= 5 * 60_000 ? this.prune() : undefined).catch(error => {
      console.warn("[TranscriptKeeper] retention failed safely:", error);
    }).finally(() => {
      for (const key of held) {
        const count = (this.pending.get(key) ?? 1) - 1;
        if (count) this.pending.set(key, count); else this.pending.delete(key);
      }
    });
    this.queue = maintained;
    return maintained;
  }

  private getCursors(): CursorMap {
    if (!this.cursors) this.cursors = readCursors(this.recordDir);
    return this.cursors;
  }

  private async keepOne(source: TranscriptSource): Promise<boolean> {
    const relative = transcriptPath(source.provider, source.sessionId);
    const policy = new HistoryPolicy(this.recordDir);
    if (!relative || !source.sessionFile || !policy.sessionAllowed(source.provider, source.sessionId)) return false;
    const target = path.join(this.recordDir, relative);
    const allowed = (line: string) => policy.transcriptLineAllowed(source.workdesk, line);
    const compress = this.isCompressionEnabled();
    if (source.provider === "opencode") {
      const lines = exportOpenCodeSession(source.sessionFile, source.sessionId);
      if (!lines) throw new Error("OpenCode's database couldn't be read");
      await writeMasked(target, lines.filter(allowed), { compress, recordDir: this.recordDir });
      return false;
    }
    if (source.provider === "antigravity") {
      // Its conversations are binary; agy's step log beside the database is read instead.
      const lines = exportAntigravitySession(source.sessionFile, source.sessionId);
      if (!lines) throw new Error("Antigravity kept no step log for this conversation");
      await writeMasked(target, lines.filter(allowed), { compress, recordDir: this.recordDir });
      return false;
    }
    const policySig = policySignature(this.recordDir);
    const workdesk = source.workdesk ?? "";
    const cursors = this.getCursors();
    let changed = await copyMaskedIncremental(source.sessionFile, target, allowed, relative, workdesk, policySig, cursors, {
      compress,
      recordDir: this.recordDir,
    });
    if (!policy.sessionAllowed(source.provider, source.sessionId)) {
      fs.rmSync(target, { force: true });
      fs.rmSync(toZstPath(target), { force: true });
      delete cursors[relative];
      return true;
    }
    if (source.provider === "claude") {
      if (await this.keepClaudeSubagents(source.sessionFile, target, relative, workdesk, policySig, allowed, cursors, compress)) {
        changed = true;
      }
    }
    if (!policy.sessionAllowed(source.provider, source.sessionId)) {
      fs.rmSync(target, { force: true });
      fs.rmSync(toZstPath(target), { force: true });
      fs.rmSync(target.replace(/\.jsonl$/, ""), { recursive: true, force: true });
      delete cursors[relative];
      return true;
    }
    return changed;
  }

  /** `<session>/subagents/*` beside the session file, to `<copy>/subagents/`. */
  private async keepClaudeSubagents(
    sessionFile: string,
    target: string,
    parentRelative: string,
    workdesk: string,
    policySig: string,
    allowed: (line: string) => boolean,
    cursors: CursorMap,
    compress: boolean,
  ): Promise<boolean> {
    const from = path.join(sessionFile.replace(/\.jsonl$/, ""), "subagents");
    let names: string[];
    try {
      names = fs.readdirSync(from);
    } catch {
      return false; // No subagents in this session.
    }
    const to = path.join(target.replace(/\.jsonl$/, ""), "subagents");
    const relDir = path.join(parentRelative.replace(/\.jsonl$/, ""), "subagents");
    let changed = false;
    for (const name of names) {
      if (!/^[A-Za-z0-9._-]+\.(jsonl|json)$/.test(name)) continue;
      if (
        await copyMaskedIncremental(
          path.join(from, name),
          path.join(to, name),
          allowed,
          path.join(relDir, name),
          workdesk,
          policySig,
          cursors,
          { compress, recordDir: this.recordDir },
        )
      ) {
        changed = true;
      }
    }
    return changed;
  }
}

interface CopyMaskedOptions {
  compress: boolean;
  recordDir: string;
}

/**
 * Copies only newly appended complete lines when the source file grew in place
 * with the same inode and unchanged privacy policy. Falls back to full atomic
 * copy on first copy, truncation, rotation, target tampering, format change, or
 * policy change. When `compressedTranscripts` is enabled, writes atomic `.zst`
 * + deduplicated image blobs and skips unchanged files with 0 reads/writes.
 */
async function copyMaskedIncremental(
  from: string,
  to: string,
  allowed: (line: string) => boolean,
  cursorKey: string,
  workdesk: string,
  policySig: string,
  cursors: CursorMap,
  options: CopyMaskedOptions,
): Promise<boolean> {
  const srcStat = await fs.promises.stat(from);
  const prev = cursors[cursorKey];
  const desiredFormat = options.compress ? "zst" : "plain";
  const actualTarget = options.compress ? toZstPath(to) : to;

  if (
    prev &&
    prev.srcBytes > 0 &&
    (prev.format ?? "plain") === desiredFormat &&
    prev.ino === srcStat.ino &&
    prev.workdesk === workdesk &&
    prev.policySig === policySig
  ) {
    let targetStat: fs.Stats | null = null;
    try {
      targetStat = await fs.promises.stat(actualTarget);
    } catch {
      targetStat = null;
    }

    if (targetStat && targetStat.size === prev.targetSize) {
      if (srcStat.size === prev.srcBytes) {
        return false; // Unchanged: 0 bytes read, 0 bytes written.
      }
      if (!options.compress && srcStat.size > prev.srcBytes) {
        const consumedBytes = await appendMaskedDelta(from, to, prev.srcBytes, srcStat.size, allowed);
        if (consumedBytes > 0) {
          const newTargetStat = await fs.promises.stat(to);
          cursors[cursorKey] = {
            ino: srcStat.ino,
            srcBytes: prev.srcBytes + consumedBytes,
            targetSize: newTargetStat.size,
            workdesk,
            policySig,
            format: "plain",
          };
          return true;
        }
        return false;
      }
    }
  }

  const copiedSrcBytes = options.compress
    ? await copyMaskedCompressed(from, to, allowed, options.recordDir)
    : await copyMasked(from, to, allowed);

  if (copiedSrcBytes > 0) {
    const targetStat = await fs.promises.stat(actualTarget);
    cursors[cursorKey] = {
      ino: srcStat.ino,
      srcBytes: copiedSrcBytes,
      targetSize: targetStat.size,
      workdesk,
      policySig,
      format: desiredFormat,
    };
  } else {
    delete cursors[cursorKey];
  }
  return true;
}

/**
 * Appends masked complete lines from `[startOffset .. endOffset)` of `from`
 * onto `to`. Only advances up to the final newline byte so a partial trailing
 * write is never split across masking boundaries; returns consumed byte count.
 */
async function appendMaskedDelta(
  from: string,
  to: string,
  startOffset: number,
  endOffset: number,
  allowed: (line: string) => boolean,
): Promise<number> {
  const length = endOffset - startOffset;
  if (length <= 0) return 0;

  const fh = await fs.promises.open(from, "r");
  let buf: Buffer;
  try {
    buf = Buffer.alloc(length);
    let offset = 0;
    while (offset < length) {
      const { bytesRead } = await fh.read(buf, offset, length - offset, startOffset + offset);
      if (bytesRead <= 0) break;
      offset += bytesRead;
    }
    buf = buf.subarray(0, offset);
  } finally {
    await fh.close();
  }

  const lastNewline = buf.lastIndexOf(0x0a);
  if (lastNewline < 0) return 0; // Only an incomplete trailing line so far; wait for newline.

  const completeSlice = buf.subarray(0, lastNewline + 1);
  const text = completeSlice.toString("utf-8");
  const rawLines = text.split("\n");
  // Drop the trailing empty element produced by the terminating `\n`.
  rawLines.pop();
  const masked: string[] = [];
  for (const rawLine of rawLines) {
    const line = rawLine.endsWith("\r") ? rawLine.slice(0, -1) : rawLine;
    if (allowed(line)) masked.push(`${maskSecrets(line)}\n`);
  }
  if (masked.length > 0) {
    await fs.promises.appendFile(to, masked.join(""), { encoding: "utf-8", mode: RECORD_FILE_MODE });
  }
  return lastNewline + 1;
}

/** Copies a text file line by line, masked, replacing the target at the end. Returns bytes covered up to final newline (or full file when ending with newline). */
async function copyMasked(from: string, to: string, allowed: (line: string) => boolean): Promise<number> {
  fs.mkdirSync(path.dirname(to), { recursive: true, mode: RECORD_DIR_MODE });
  const temp = `${to}.${process.pid}.tmp`;
  const out = fs.createWriteStream(temp, { encoding: "utf-8", mode: RECORD_FILE_MODE });
  // Listened to at once: a failed open or write is reported here, not
  // thrown as an uncaught exception (electron/stream-safety.ts).
  const failure = watchFailure(out);
  // destroy() may run before the asynchronous open completes. Wait for
  // close before removing its temporary file, or the late open recreates it.
  const closed = finished(out).catch(() => {});
  try {
    const srcStat = await fs.promises.stat(from);
    let bytesRead = 0;
    let lastByte = -1;
    if (srcStat.size > 0) {
      // Bound the read strictly to the byte range observed in `srcStat` so
      // concurrent appends during a long copy are deferred to the next delta
      // instead of being duplicated or truncated.
      const bounded = fs.createReadStream(from, { start: 0, end: srcStat.size - 1 });
      const tracked = (async function* () {
        for await (const chunk of bounded as AsyncIterable<Buffer>) {
          if (chunk.length > 0) {
            bytesRead += chunk.length;
            lastByte = chunk[chunk.length - 1];
          }
          yield chunk;
        }
      })();
      const lines = readline.createInterface({
        input: Readable.from(tracked),
        crlfDelay: Infinity,
      });
      for await (const line of lines) {
        if (allowed(line)) await writeChunk(out, `${maskSecrets(line)}\n`, failure);
      }
    }
    await endStream(out, failure);
    await fs.promises.rename(temp, to);
    // If rolled back from compressed mode, remove stale .zst sibling.
    fs.rmSync(toZstPath(to), { force: true });
    // Only record an incremental cursor when the bounded slice ended cleanly on
    // a newline; otherwise return 0 so a subsequent run safely re-copies whole.
    return bytesRead > 0 && lastByte === 0x0a ? bytesRead : 0;
  } catch (error) {
    out.destroy();
    await closed;
    fs.rmSync(temp, { force: true });
    throw error;
  }
}

/**
 * Streams a text file bounded to its observed size, masks secrets, deduplicates
 * embedded images to `transcripts/blobs/sha256/...`, and atomically writes `.zst`.
 */
async function copyMaskedCompressed(
  from: string,
  to: string,
  allowed: (line: string) => boolean,
  recordDir: string,
): Promise<number> {
  const srcStat = await fs.promises.stat(from);
  let bytesRead = 0;
  let lastByte = -1;
  const maskedLines: string[] = [];

  if (srcStat.size > 0) {
    const bounded = fs.createReadStream(from, { start: 0, end: srcStat.size - 1 });
    const tracked = (async function* () {
      for await (const chunk of bounded as AsyncIterable<Buffer>) {
        if (chunk.length > 0) {
          bytesRead += chunk.length;
          lastByte = chunk[chunk.length - 1];
        }
        yield chunk;
      }
    })();
    const lines = readline.createInterface({
      input: Readable.from(tracked),
      crlfDelay: Infinity,
    });
    for await (const line of lines) {
      if (allowed(line)) maskedLines.push(`${maskSecrets(line)}\n`);
    }
  }

  writeTranscriptText(to, maskedLines.join(""), {
    compress: true,
    dedupe: true,
    recordDir,
    fileMode: RECORD_FILE_MODE,
    dirMode: RECORD_DIR_MODE,
    removeSiblingFormat: true,
  });

  return bytesRead > 0 && lastByte === 0x0a ? bytesRead : 0;
}

async function writeMasked(
  to: string,
  lines: string[],
  options: { compress?: boolean; recordDir?: string } = {},
): Promise<void> {
  const body = lines.map((line) => `${maskSecrets(line)}\n`).join("");
  if (options.compress) {
    writeTranscriptText(to, body, {
      compress: true,
      dedupe: true,
      recordDir: options.recordDir,
      fileMode: RECORD_FILE_MODE,
      dirMode: RECORD_DIR_MODE,
      removeSiblingFormat: true,
    });
    return;
  }
  fs.mkdirSync(path.dirname(to), { recursive: true, mode: RECORD_DIR_MODE });
  const temp = `${to}.${process.pid}.tmp`;
  await fs.promises.writeFile(temp, body, { encoding: "utf-8", mode: RECORD_FILE_MODE });
  await fs.promises.rename(temp, to);
  fs.rmSync(toZstPath(to), { force: true });
}
