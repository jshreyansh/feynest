import { HistoryPolicy } from './history-policy';
import fs from "node:fs";
import path from "node:path";
import readline from "node:readline";
import { finished } from "node:stream/promises";
import { transcriptPath } from "../shared/capture";
import { maskSecrets } from "../shared/secret-mask";
import { exportOpenCodeSession } from "./opencode-session";
import { exportAntigravitySession } from "./antigravity-transcript";
import { RECORD_DIR_MODE, RECORD_FILE_MODE } from "./capture-service";
import { endStream, watchFailure, writeChunk } from "./stream-safety";

/**
 * Keeps a copy of each agent session a run used, under the record
 * (`record/transcripts/<provider>/<session_id>.jsonl`), so an agent's own
 * cleanup can't take it before the week's analysis (Claude deletes
 * transcripts after `cleanupPeriodDays`, 30 by default). SHR-115.
 *
 * One copy per session, not per run: transcripts only grow, so the latest
 * copy holds every earlier run's part, and a session used by many short runs
 * isn't copied many times. Secrets are masked line by line on the way.
 * Claude's subagent transcripts (`<session>/subagents/`) come along.
 */

export interface TranscriptSource {
  workdesk?: string;
  provider: string;
  sessionId: string;
  /** Claude's and Codex's transcript file; OpenCode's database; agy's summaries database. */
  sessionFile: string | null;
}

export class TranscriptKeeper {
  private queue: Promise<void> = Promise.resolve();

  constructor(private readonly recordDir: string) {}

  /** Episode assembly waits for already scheduled masked copies, never native files. */
  whenIdle(): Promise<void> { return this.queue; }

  /** Copies each session's transcript. Copies run one at a time, in order. */
  keep(sources: TranscriptSource[]): Promise<void> {
    const run = this.queue.then(async () => {
      for (const source of sources) {
        try {
          await this.keepOne(source);
        } catch (error) {
          // The record still names the session; only this copy is missing.
          console.warn(
            `[TranscriptKeeper] couldn't copy ${source.provider} session ${source.sessionId}:`,
            error instanceof Error ? error.message : error,
          );
        }
      }
    });
    this.queue = run;
    return run;
  }

  private async keepOne(source: TranscriptSource): Promise<void> {
    const relative = transcriptPath(source.provider, source.sessionId);
    const policy = new HistoryPolicy(this.recordDir);
    if (!relative || !source.sessionFile || !policy.sessionAllowed(source.provider, source.sessionId)) return;
    const target = path.join(this.recordDir, relative);
    const allowed = (line: string) => policy.transcriptLineAllowed(source.workdesk,line);
    if (source.provider === "opencode") {
      const lines = exportOpenCodeSession(source.sessionFile, source.sessionId);
      if (!lines) throw new Error("OpenCode's database couldn't be read");
      writeMasked(target, lines.filter(allowed));
      return;
    }
    if (source.provider === "antigravity") {
      // Its conversations are binary; agy's step log beside the database is read instead.
      const lines = exportAntigravitySession(source.sessionFile, source.sessionId);
      if (!lines) throw new Error("Antigravity kept no step log for this conversation");
      writeMasked(target, lines.filter(allowed));
      return;
    }
    await copyMasked(source.sessionFile, target, allowed);
    if (!policy.sessionAllowed(source.provider, source.sessionId)) { fs.rmSync(target, { force: true }); return; }
    if (source.provider === "claude") await this.keepClaudeSubagents(source.sessionFile, target, allowed);
    if (!policy.sessionAllowed(source.provider, source.sessionId)) { fs.rmSync(target, { force: true }); fs.rmSync(target.replace(/\.jsonl$/, ""), { recursive: true, force: true }); }
  }

  /** `<session>/subagents/*` beside the session file, to `<copy>/subagents/`. */
  private async keepClaudeSubagents(sessionFile: string, target: string, allowed: (line:string) => boolean): Promise<void> {
    const from = path.join(sessionFile.replace(/\.jsonl$/, ""), "subagents");
    let names: string[];
    try {
      names = fs.readdirSync(from);
    } catch {
      return; // No subagents in this session.
    }
    const to = path.join(target.replace(/\.jsonl$/, ""), "subagents");
    for (const name of names) {
      if (!/^[A-Za-z0-9._-]+\.(jsonl|json)$/.test(name)) continue;
      await copyMasked(path.join(from, name), path.join(to, name), allowed);
    }
  }
}

/** Copies a text file line by line, masked, replacing the target at the end. */
async function copyMasked(from: string, to: string, allowed: (line:string) => boolean): Promise<void> {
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
    const lines = readline.createInterface({ input: fs.createReadStream(from, { encoding: "utf-8" }), crlfDelay: Infinity });
    for await (const line of lines) if (allowed(line)) await writeChunk(out, `${maskSecrets(line)}\n`, failure);
    await endStream(out, failure);
    fs.renameSync(temp, to);
  } catch (error) {
    out.destroy();
    await closed;
    fs.rmSync(temp, { force: true });
    throw error;
  }
}

function writeMasked(to: string, lines: string[]): void {
  fs.mkdirSync(path.dirname(to), { recursive: true, mode: RECORD_DIR_MODE });
  const temp = `${to}.${process.pid}.tmp`;
  fs.writeFileSync(temp, lines.map((line) => `${maskSecrets(line)}\n`).join(""), { encoding: "utf-8", mode: RECORD_FILE_MODE });
  fs.renameSync(temp, to);
}
