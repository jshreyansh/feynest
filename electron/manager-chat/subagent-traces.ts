import fs from "node:fs/promises";
import { constants } from "node:fs";
import { randomUUID } from "node:crypto";
import path from "node:path";
import os from "node:os";
import { publicTrace, object, string, type SubagentSource } from "../../shared/chat-subagent-stream";
import { isSubagentTerminal, type SubagentRun, type SubagentTraceEntry, type SubagentTracePage } from "../../shared/chat-subagents";
import { loadOpenCodeReplay, parseOpenCodeSessionRef } from "../opencode-session";
import { antigravityTranscriptFile, antigravityTranscriptLines } from "../antigravity-transcript";
export interface TraceRequest {
  terminalId: string;
  runId: string;
  cursor?: string | null;
  limit?: number;
}
export interface TraceContext {
  sessionFile?: string;
  summariesDb?: string;
}
interface TraceSnapshot {
  token: string;
  entries: SubagentTraceEntry[];
  completeness: SubagentTracePage["completeness"];
  reason: string;
  truncated: boolean;
}
interface BufferState {
  snapshots: TraceSnapshot[];
  bytes: number;
  run: SubagentRun;
  source: SubagentSource;
  context: TraceContext;
  entries: SubagentTraceEntry[];
  start: number;
  truncated: boolean;
}
const MAX_ENTRIES = 512;
const MAX_RUNS = 256;
const MAX_BYTES = 2 * 1024 * 1024;
const safeId = (id: string) => /^[A-Za-z0-9_-]{1,160}$/.test(id);
/** JSONL inspection deliberately excludes provider private thinking/reasoning. */
export function parseClaudeChildTrace(text: string): SubagentTraceEntry[] {
  const entries: SubagentTraceEntry[] = [];
  for (const [i, line] of text.split("\n").entries()) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(line);
    }
    catch {
      continue;
    } // Partial/corrupt records are not executed.
    const r = object(parsed), m = object(r.message);
    const at = string(r.timestamp) ?? "1970-01-01T00:00:00.000Z";
    const content = typeof m.content === "string" ? [{ type: "text", text: m.content }] : m.content;
    if (r.type === "assistant" || r.type === "user" || r.type === "tool")
      entries.push(...publicTrace(content, at, string(r.uuid) ?? string(m.id) ?? `line-${i}`));
  }
  return entries;
}
/** A scoped registry: renderer requests cannot register sources or name paths. */
export class SubagentTraces {
  private buffers = new Map<string, Map<string, BufferState>>();
  private roots: string[];
  private totalBytes = 0;
  constructor(options: {
    allowedRoots?: string[];
    maxEntries?: number;
  } = {}) {
    this.roots = options.allowedRoots ?? [path.join(os.homedir(), ".claude"), path.join(os.homedir(), ".gemini"), os.tmpdir(), "/private/tmp"];
    this.maxEntries = Math.max(1, Math.min(MAX_ENTRIES, options.maxEntries ?? MAX_ENTRIES));
  }
  private maxEntries: number;
  record(terminalId: string, run: SubagentRun, entries: readonly SubagentTraceEntry[] = [], source: SubagentSource = {}, context: TraceContext = {}): void {
    let runs = this.buffers.get(terminalId);
    if (!runs) {
      if (this.buffers.size >= 64)
        return;
      runs = new Map();
      this.buffers.set(terminalId, runs);
    }
    let b = runs.get(run.id);
    if (!b) {
      // Evict only ended observations; active sources survive transcript compaction.
      if (runs.size >= MAX_RUNS) {
        const ended = [...runs].find(([, value]) => isSubagentTerminal(value.run.state) || value.run.state === "unknown");
        if (ended) {
          this.totalBytes -= ended[1].bytes;
          runs.delete(ended[0]);
        }
        else
          return;
      }
      b = { snapshots: [], bytes: 0, run, source: {}, context: {}, entries: [], start: 0, truncated: false };
      runs.set(run.id, b);
    }
    b.run = run;
    b.source = { ...b.source, ...source };
    b.context = { ...b.context, ...context };
    const status: SubagentTraceEntry = { id: `state:${run.state}:${run.observedAt}`, at: run.observedAt, kind: "status", text: run.state };
    const incoming = [...entries, ...(b.entries.at(-1)?.text !== run.state || b.entries.length === 0 ? [status] : [])];
    const ids = new Set(b.entries.map(e => e.id));
    for (const e of incoming)
      if (!ids.has(e.id)) {
        // Bound individual payloads, including untrusted provider strings.
        const bounded: SubagentTraceEntry = {
          ...e, text: e.text?.slice(0, 16000), inputPreview: e.inputPreview?.slice(0, 8000), outputPreview: e.outputPreview?.slice(0, 16000), files: e.files?.slice(0, 64)
        };
        b.entries.push(bounded);
        ids.add(e.id);
      }
    while (b.entries.length > this.maxEntries || Buffer.byteLength(JSON.stringify(b.entries)) > 256 * 1024) {
      b.entries.shift();
      b.start++;
      b.truncated = true;
    }
    this.account(b);
  }
  private account(b: BufferState): void {
    this.totalBytes -= b.bytes;
    b.bytes = Buffer.byteLength(JSON.stringify(b.entries)) + b.snapshots.reduce((n, s) => n + Buffer.byteLength(JSON.stringify(s.entries)), 0);
    this.totalBytes += b.bytes;
    // Trace observations can be evicted independently; authoritative active runs
    // remain in ChatEngine and never disappear with this disposable cache.
    if (this.totalBytes > 16 * 1024 * 1024)
      for (const runs of this.buffers.values())
        for (const other of runs.values()) {
          if (other === b || other.bytes === 0)
            continue;
          this.totalBytes -= other.bytes;
          other.bytes = 0;
          other.entries = [];
          other.snapshots = [];
          other.truncated = true;
          if (this.totalBytes <= 16 * 1024 * 1024)
            return;
        }
  }
  forget(terminalId: string): void {
    for (const b of this.buffers.get(terminalId)?.values() ?? [])
      this.totalBytes -= b.bytes;
    this.buffers.delete(terminalId);
  }
  /** Realpath containment blocks traversal and symlink escapes, even for provider paths. */
  private async readLocal(file: string, scopedRoot?: string): Promise<{
    text: string;
    truncated: boolean;
  }> {
    if (!path.isAbsolute(file) || file.includes("\0"))
      throw new Error("Trace source path is invalid");
    const resolved = await fs.realpath(file);
    const roots = await Promise.all([...this.roots, ...(scopedRoot ? [scopedRoot] : [])].map(async (root) => {
      try {
        return await fs.realpath(root);
      }
      catch {
        return path.resolve(root);
      }
    }));
    if (!roots.some(root => { const relative = path.relative(root, resolved); return relative !== ".." && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative); }))
      throw new Error("Trace source is outside allowed storage");
    const handle = await fs.open(resolved, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
      const stat = await handle.stat();
      if (!stat.isFile())
        throw new Error("Trace source is not a regular file");
      const bytes = Math.min(MAX_BYTES, stat.size), offset = stat.size - bytes;
      const buffer = Buffer.alloc(bytes);
      const result = await handle.read(buffer, 0, bytes, offset);
      let text = buffer.subarray(0, result.bytesRead).toString("utf8");
      if (offset > 0)
        text = text.slice(text.indexOf("\n") + 1);
      return { text, truncated: offset > 0 };
    }
    finally {
      await handle.close();
    }
  }
  async getTracePage(req: TraceRequest): Promise<SubagentTracePage> {
    const unavailable = (reason: string, ok = false): SubagentTracePage => ({ ok, runId: req.runId, completeness: "unavailable", reason, entries: [], nextCursor: null });
    if (!req || typeof req.terminalId !== "string" || typeof req.runId !== "string" || req.runId.length > 256 || req.terminalId.length > 256 ||
      (req.cursor !== undefined && req.cursor !== null && (typeof req.cursor !== "string" || req.cursor.length > 320)) ||
      Object.keys(req).some(key => !["terminalId", "runId", "cursor", "limit"].includes(key))) return unavailable("Invalid scoped trace request");
    const b = this.buffers.get(req.terminalId)?.get(req.runId);
    if (!b)
      return unavailable("Unknown subagent run for this chat");
    if (req.limit !== undefined && (!Number.isInteger(req.limit) || req.limit < 1 || req.limit > 200))
      return unavailable("Trace limit must be an integer from 1 to 200");
    let offset = 0;
    let snapshot: TraceSnapshot | undefined;
    if (req.cursor != null) {
      const prefix = `${req.runId}:`;
      if (!req.cursor.startsWith(prefix))
        return unavailable("Invalid trace cursor");
      const match = /^([A-Za-z0-9-]{36}):(\d{1,10})$/.exec(req.cursor.slice(prefix.length));
      if (!match)
        return unavailable("Invalid trace cursor");
      snapshot = b.snapshots.find(s => s.token === match[1]);
      if (!snapshot)
        return unavailable("Trace cursor expired; reload the first page");
      offset = Number(match[2]);
    }
    if (snapshot)
      return this.page(req, snapshot, offset);
    let entries = b.entries, truncated = b.truncated, completeness: SubagentTracePage["completeness"] = "partial";
    let reason = "Only live observed activity is available";
    try {
      const session = b.context.sessionFile;
      const agent = b.run.native?.agentId ?? b.run.native?.taskId;
      const candidates: string[] = [];
      if (b.source.outputFilePath) candidates.push(b.source.outputFilePath);
      if (b.run.provider === "claude" && session?.endsWith(".jsonl") && agent && safeId(agent)) candidates.push(path.join(session.slice(0, -6), "subagents", `agent-${agent}.jsonl`));
      if (b.run.provider === "antigravity" && b.context.summariesDb && b.source.conversationId && safeId(b.source.conversationId)) candidates.push(antigravityTranscriptFile(b.context.summariesDb, b.source.conversationId));
      if (candidates.length) {
        let local: { text: string; truncated: boolean } | undefined;
        let parsed: SubagentTraceEntry[] = [];
        let lastError: unknown;
        for (const file of [...new Set(candidates)]) {
          try {
            const read = await this.readLocal(file, session?.endsWith(".jsonl") ? path.dirname(session) : undefined);
            const observed = b.run.provider === "antigravity" ? parseClaudeChildTrace(antigravityTranscriptLines(read.text, null).join("\n")) : parseClaudeChildTrace(read.text);
            if (observed.length) { local = read; parsed = observed; break; }
          } catch (error) { lastError = error; }
        }
        if (!local && lastError) throw lastError;
        if (local && parsed.length) {
          // Local history plus only distinct observed entries; report partial unless the
          // entire local file was read and a final lifecycle outcome is confirmed.
          const ids = new Set(parsed.map(e => e.id));
          entries = [...parsed, ...b.entries.filter(e => !ids.has(e.id))];
          truncated = local.truncated;
          const malformed = local.text.split("\n").some(line => {
            if (!line.trim())
              return false;
            try {
              JSON.parse(line);
              return false;
            }
            catch {
              return true;
            }
          });
          completeness = isSubagentTerminal(b.run.state) && !truncated && !malformed ? "complete" : "partial";
          reason = completeness === "complete" ? "Complete local trace and confirmed final outcome" : "Local trace may still be growing or its beginning was truncated";
        }
        else
          reason = "Local source has no readable public trace records";
      }
      else if (b.run.provider === "opencode" && b.source.childSessionId && safeId(b.source.childSessionId) && session) {
        const ref = parseOpenCodeSessionRef(session);
        if (ref) {
          // Fixed local reader and registered child ID only; no renderer SQL or RPC.
          const replay = loadOpenCodeReplay(ref.dbPath, b.source.childSessionId);
          const rows: SubagentTraceEntry[] = [];
          for (const [i, e] of replay.events.entries()) {
            const event = object(e);
            if ((event.type === "assistant_text" || event.type === "user_prompt") && typeof event.textPreview === "string")
              rows.push({ id: `oc-${i}`, at: string(event.timestamp) ?? b.run.observedAt, kind: "message", text: event.textPreview.slice(0, 16000) });
            if (event.type === "tool_use" || event.type === "tool_result")
              rows.push({
                id: `oc-${i}`, at: string(event.timestamp) ?? b.run.observedAt, kind: "tool", toolName: string(event.toolName), status: event.type === "tool_use" ? "running" : event.isError ? "error" : "done", ...(event.type === "tool_use" ? { inputPreview: string(event.textPreview) } : { outputPreview: string(event.textPreview) })
              });
          }
          if (rows.length)
            entries = [...rows, ...b.entries];
          reason = "Scoped child session history; live post-prompt activity is not guaranteed";
        }
      }
    }
    catch (error) {
      const code = (error as NodeJS.ErrnoException)?.code;
      const knownReason = error instanceof Error && ["Trace source is outside allowed storage", "Trace source is not a regular file", "Trace source path is invalid"].includes(error.message) ? error.message : undefined;
      reason = knownReason ?? `Local trace unavailable${typeof code === "string" && /^[A-Z_]+$/.test(code) ? ` (${code})` : ""}`;
    }
    // Status-only records are not evidence of a readable activity trace.
    if (!entries.some(e => e.kind !== "status"))
      return unavailable(reason, true);
    if (entries.length > 2048) {
      entries = entries.slice(-2048);
      truncated = true;
      completeness = "partial";
      reason = "Trace entry budget exceeded; only the latest entries are retained";
    }
    snapshot = { token: randomUUID(), entries: [...entries], completeness, reason, truncated };
    b.snapshots.push(snapshot);
    if (b.snapshots.length > 2)
      b.snapshots.shift();
    this.account(b);
    return this.page(req, snapshot, 0);
  }
  private page(req: TraceRequest, snapshot: TraceSnapshot, offset: number): SubagentTracePage {
    const { entries, completeness, reason, truncated } = snapshot;
    if (offset > entries.length)
      return { ok: false, runId: req.runId, entries: [], completeness: "unavailable", reason: "Trace cursor is outside this page snapshot" };
    const limit = req.limit ?? 100;
    const page = entries.slice(offset, offset + limit);
    const next = offset + page.length;
    const files = [...new Map(entries.flatMap(e => e.files ?? []).map(f => [`${f.action}:${f.path}`, f])).values()];
    return {
      ok: true, runId: req.runId, completeness, reason, entries: page, files, nextCursor: next < entries.length ? `${req.runId}:${snapshot.token}:${next}` : null, truncated
    };
  }
}
