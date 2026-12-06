import { createHash } from "node:crypto";
import { execFile, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import readline from "node:readline";
import { isServable, searchNotes, type MemoryNote } from "../shared/memory";
import type { RecallDoc, RecallHit } from "../shared/recall";

/**
 * The slot behind recall and query_memory (docs/architecture/memory-engine-pilot.md).
 *
 * The markdown notes stay the source of truth. An engine is an index over
 * them that can be thrown away and rebuilt; it never stores a note and never
 * decides who may see one: every search is handed the notes the asking
 * terminal can see, and nothing outside them comes back.
 *
 * The default engine is today's `searchNotes`, so nothing changes until a
 * main-process setting picks another one. The only other engine is an
 * external runner process speaking the pilot's runner contract, so whichever
 * engine wins the pilot can be tried live without rewriting this.
 */

export type MemorySource = "note" | "session";

export interface MemorySearchOptions {
  /** The notes the caller may see. Nothing outside them is returned. */
  notes: readonly MemoryNote[];
  limit?: number;
  /** What to search; default notes only. Sessions only come from an engine that indexes them. */
  sources?: readonly MemorySource[];
  includeOutdated?: boolean;
  includeRecheck?: boolean;
  records?: readonly RecallHit[];
  audience?: { workdesk: string | null; folder: string | null; worktree: string | null };
}

export interface MemorySearchResponse {
  hits: MemoryEngineHit[];
  records?: RecallHit[];
  abstained: boolean;
  coverage: { notes: "ok" | "degraded" | "off"; sessions: "ok" | "degraded" | "off"; reason?: string };
}

export async function searchMemory(engine: MemoryEngine, query: string, opts: MemorySearchOptions): Promise<MemorySearchResponse> {
  if (engine.searchDetailed) return engine.searchDetailed(query, opts);
  const hits = await engine.search(query, opts);
  return { hits, abstained: hits.length === 0, coverage: { notes: "ok", sessions: "off", reason: "legacy memory engine" } };
}

export interface MemorySessionHit {
  /** `claude` or `codex`. */
  cli: string;
  sessionId: string;
  title: string;
  /** The start of the chunk that matched. */
  snippet: string;
  updated: string;
  path: string;
}

export type MemoryEngineHit =
  | { source: "note"; id: string; score: number; note: MemoryNote }
  | { source: "session"; id: string; score: number; session: MemorySessionHit };

export interface MemoryEngine {
  /** "default", or the runner's name. */
  readonly name: string;
  readonly isDefault: boolean;
  readonly ranksRecord?: boolean;
  search(query: string, opts: MemorySearchOptions): Promise<MemoryEngineHit[]>;
  searchDetailed?(query: string, opts: MemorySearchOptions): Promise<MemorySearchResponse>;
  /** Re-index from the notes on disk. A no-op for an engine that keeps no index. */
  rebuild(): Promise<void>;
  /** A note was written, forgotten, approved or edited. */
  onNotesChanged(): void;
  dispose(): void;
}

/**
 * A note's id in an engine's corpus (the pilot's MemoryDoc id):
 * `note:<scope>/<name>`, with a CLI's own memory as `note:<scope>/<cli>/<name>`.
 */
export function memoryDocId(note: Pick<MemoryNote, "scope" | "name" | "native">): string {
  return `note:${note.scope}/${note.native ? `${note.native}/` : ""}${note.name}`;
}

// ---------------------------------------------------------------------------
// Default: today's search, unchanged

export class DefaultMemoryEngine implements MemoryEngine {
  readonly name = "default";
  readonly isDefault = true;

  async search(query: string, opts: MemorySearchOptions): Promise<MemoryEngineHit[]> {
    return this.searchNow(query, opts);
  }

  /** Synchronous, for the runner's fallback. */
  searchNow(query: string, opts: MemorySearchOptions): MemoryEngineHit[] {
    if (opts.sources && !opts.sources.includes("note")) return [];
    return searchNotes(opts.notes, query, { limit: opts.limit, includeOutdated: opts.includeOutdated }).map(({ note, score }) => ({
      source: "note" as const,
      id: memoryDocId(note),
      score,
      note,
    }));
  }

  async rebuild(): Promise<void> {}
  onNotesChanged(): void {}
  dispose(): void {}
}

// ---------------------------------------------------------------------------
// The setting

export type MemoryEngineConfig =
  | { engine: "default" }
  | {
      engine: "runner";
      /** Shown in recall's `why` and in logs. */
      name: string;
      /** The runner: an absolute executable and its leading arguments. */
      command: string[];
      /** The runner's folder for its corpus and index. Never inside Feynest's or a CLI's data. */
      store: string;
      /** A pilot corpus.jsonl whose `session` lines are indexed with the notes. */
      sessions: string | null;
      /** How long one search may take before the default engine answers instead. */
      searchTimeoutMs: number;
      indexTimeoutMs: number;
    };

/** Folders an engine's store may never be inside: notes and session logs are read, not written. */
export function protectedDataDirs(home = os.homedir()): string[] {
  return [".feynest", ".feynest-dev", ".claude", ".codex"].map((d) => path.join(home, d));
}

function expandHome(p: string, home: string): string {
  return p === "~" ? home : p.startsWith("~/") ? path.join(home, p.slice(2)) : p;
}

function isInside(child: string, parent: string): boolean {
  const rel = path.relative(parent, child);
  return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel));
}

/**
 * Reads the engine setting. Missing means the default engine; anything
 * malformed also means the default engine, with the reason, so a bad file
 * can't break recall.
 */
export function parseMemoryEngineConfig(raw: unknown, home = os.homedir()): { config: MemoryEngineConfig; problem: string | null } {
  const fallback = (problem: string) => ({ config: { engine: "default" } as MemoryEngineConfig, problem });
  if (!raw || typeof raw !== "object") return fallback("not an object");
  const r = raw as Record<string, unknown>;
  if (r.engine === undefined || r.engine === "default") return { config: { engine: "default" }, problem: null };
  if (r.engine !== "runner") return fallback(`unknown engine ${JSON.stringify(r.engine)}`);
  const name = typeof r.name === "string" && /^[a-z0-9][a-z0-9._-]{0,40}$/i.test(r.name) ? r.name : null;
  if (!name) return fallback("runner needs a short name");
  const command = Array.isArray(r.command) && r.command.length > 0 && r.command.every((c) => typeof c === "string" && c.length > 0)
    ? (r.command as string[]).map((c, i) => (i === 0 ? expandHome(c, home) : c))
    : null;
  if (!command || !path.isAbsolute(command[0])) return fallback("command must start with an absolute executable");
  const store = typeof r.store === "string" ? path.resolve(expandHome(r.store, home)) : null;
  if (!store || !path.isAbsolute(store)) return fallback("store must be an absolute folder");
  if (protectedDataDirs(home).some((d) => isInside(store, d))) return fallback(`store ${store} is inside Feynest's or a CLI's data`);
  const sessions = typeof r.sessions === "string" && r.sessions ? path.resolve(expandHome(r.sessions, home)) : null;
  const ms = (v: unknown, dflt: number, max: number) => (typeof v === "number" && v > 0 ? Math.min(v, max) : dflt);
  return {
    config: {
      engine: "runner",
      name,
      command,
      store,
      sessions,
      searchTimeoutMs: ms(r.searchTimeoutMs, 8_000, 60_000),
      indexTimeoutMs: ms(r.indexTimeoutMs, 30 * 60_000, 6 * 60 * 60_000),
    },
    problem: null,
  };
}

export function loadMemoryEngineConfig(file: string, home = os.homedir()): { config: MemoryEngineConfig; problem: string | null } {
  let text: string;
  try {
    text = fs.readFileSync(file, "utf8");
  } catch {
    return { config: { engine: "default" }, problem: null };
  }
  try {
    return parseMemoryEngineConfig(JSON.parse(text), home);
  } catch (error) {
    return { config: { engine: "default" }, problem: `unreadable: ${error instanceof Error ? error.message : String(error)}` };
  }
}

export interface MemoryEngineDeps {
  /** Every note in Feynest's memory, any status; the runner indexes the active ones. */
  allNotes: () => MemoryNote[];
  log?: (line: string) => void;
}

export function createMemoryEngine(config: MemoryEngineConfig, deps: MemoryEngineDeps): MemoryEngine {
  return config.engine === "runner" ? new RunnerMemoryEngine(config, deps) : new DefaultMemoryEngine();
}

// ---------------------------------------------------------------------------
// An external runner process (the pilot's runner contract)
//
//   <runner> index  --corpus <file> --store <dir>
//   <runner> search --store <dir> --questions <file> --k <n> --out <file>
//
// Corpus lines are MemoryDocs; result lines are
// {"id", "hits": [{"doc", "score"}], "ms"}.

interface CorpusEntry {
  /** The note's file, to match a hit to a note the caller can see. */
  notePath?: string;
  session?: MemorySessionHit;
}

interface LiveIndex {
  dir: string;
  signature: string;
  entries: Map<string, CorpusEntry>;
  refs: number;
  retired: boolean;
}

type RunnerConfig = Extract<MemoryEngineConfig, { engine: "runner" }>;

export class RunnerMemoryEngine implements MemoryEngine {
  readonly isDefault = false;
  readonly name: string;
  private readonly fallback = new DefaultMemoryEngine();
  private current: LiveIndex | null = null;
  private building: Promise<void> | null = null;
  private rebuildAgain = false;
  private timer: NodeJS.Timeout | null = null;
  /** Notes seen in searches but not in Feynest's store, such as a CLI's own memory. */
  private readonly seen = new Map<string, MemoryNote>();
  private queryCount = 0;
  private disposed = false;
  private readonly children = new Set<ChildProcess>();

  constructor(
    private readonly config: RunnerConfig,
    private readonly deps: MemoryEngineDeps,
  ) {
    this.name = config.name;
  }

  async search(query: string, opts: MemorySearchOptions): Promise<MemoryEngineHit[]> {
    const sources = opts.sources ?? ["note"];
    // Listing (no words) is not a ranking question.
    if (!query.trim()) return this.fallback.searchNow(query, opts);
    for (const n of opts.notes) if (n.native && n.filePath && n.status === "active") this.seen.set(n.filePath, n);

    const index = this.current;
    if (!index) {
      this.scheduleRebuild(0);
      return this.fallback.searchNow(query, opts);
    }
    // Answer from the index there is; refresh it behind the answer if the notes moved on.
    if (index.signature !== this.signature(this.corpusNotes())) this.scheduleRebuild(0);

    const limit = opts.limit ?? 20;
    index.refs += 1;
    try {
      const ranked = await this.runSearch(index, query, Math.max(limit * 4, 40));
      const visible = new Map<string, MemoryNote>();
      for (const n of opts.notes) {
        if (!isServable(n, { includeOutdated: opts.includeOutdated })) continue;
        if (n.filePath) visible.set(path.resolve(n.filePath), n);
      }
      const out: MemoryEngineHit[] = [];
      const taken = new Set<string>();
      for (const hit of ranked) {
        const key = hit.doc.split("#")[0];
        const entry = index.entries.get(hit.doc) ?? index.entries.get(key);
        if (!entry) continue;
        if (entry.notePath && sources.includes("note")) {
          const note = visible.get(entry.notePath);
          if (!note || taken.has(entry.notePath)) continue;
          taken.add(entry.notePath);
          out.push({ source: "note", id: hit.doc, score: hit.score, note });
        } else if (entry.session && sources.includes("session")) {
          // One hit per session: a session is the answer, not its chunk.
          const sessionKey = `session:${entry.session.cli}:${entry.session.sessionId}`;
          if (taken.has(sessionKey)) continue;
          taken.add(sessionKey);
          out.push({ source: "session", id: hit.doc, score: hit.score, session: entry.session });
        }
        if (out.length >= limit) break;
      }
      return out;
    } catch (error) {
      this.log(`search failed, default engine answers: ${message(error)}`);
      return this.fallback.searchNow(query, opts);
    } finally {
      index.refs -= 1;
      this.dropIfRetired(index);
    }
  }

  onNotesChanged(): void {
    // A burst of writes (a note and the one it replaces) is one rebuild.
    if (this.current || this.building) this.scheduleRebuild(5_000);
  }

  rebuild(): Promise<void> {
    if (this.building) {
      this.rebuildAgain = true;
      return this.building;
    }
    this.building = this.build()
      .catch((error) => this.log(`index failed: ${message(error)}`))
      .finally(() => {
        this.building = null;
        if (this.rebuildAgain && !this.disposed) {
          this.rebuildAgain = false;
          void this.rebuild();
        }
      });
    return this.building;
  }

  dispose(): void {
    this.disposed = true;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    for (const child of this.children) child.kill();
    this.children.clear();
  }

  /** For tests and logs: the index searches go to, if any. */
  get indexDir(): string | null {
    return this.current?.dir ?? null;
  }

  private scheduleRebuild(delayMs: number) {
    if (this.disposed || this.timer) return;
    this.timer = setTimeout(() => {
      this.timer = null;
      void this.rebuild();
    }, delayMs);
    this.timer.unref?.();
  }

  private corpusNotes(): MemoryNote[] {
    const byPath = new Map<string, MemoryNote>();
    for (const n of this.deps.allNotes()) if (n.status === "active" && n.filePath) byPath.set(path.resolve(n.filePath), n);
    for (const [p, n] of this.seen) if (!byPath.has(path.resolve(p))) byPath.set(path.resolve(p), n);
    return [...byPath.values()].sort((a, b) => (a.filePath ?? "").localeCompare(b.filePath ?? ""));
  }

  private signature(notes: readonly MemoryNote[]): string {
    const h = createHash("sha1");
    for (const n of notes) h.update(`${n.filePath}\0${n.updated}\0${n.status}\0${n.description}\0${n.body}\0`);
    if (this.config.sessions) {
      try {
        const st = fs.statSync(this.config.sessions);
        h.update(`sessions\0${st.size}\0${st.mtimeMs}`);
      } catch {
        h.update("sessions\0missing");
      }
    }
    return h.digest("hex");
  }

  private async build(): Promise<void> {
    const notes = this.corpusNotes();
    const signature = this.signature(notes);
    if (this.current?.signature === signature) return;

    fs.mkdirSync(this.config.store, { recursive: true });
    const stamp = `${Date.now()}-${process.pid}`;
    const corpus = path.join(this.config.store, `corpus-${stamp}.jsonl`);
    const dir = path.join(this.config.store, `index-${stamp}`);
    const entries = new Map<string, CorpusEntry>();
    const started = Date.now();
    try {
      const out = fs.createWriteStream(corpus, { encoding: "utf8" });
      const write = (line: string) => new Promise<void>((resolve, reject) => {
        out.write(`${line}\n`, (err) => (err ? reject(err) : resolve()));
      });
      for (const note of notes) {
        let id = memoryDocId(note);
        // Two folders can each have a note of the same name; the file tells them apart.
        if (entries.has(id)) id = `${id}~${createHash("sha1").update(note.filePath ?? "").digest("hex").slice(0, 8)}`;
        entries.set(id, { notePath: path.resolve(note.filePath!) });
        await write(JSON.stringify({
          id,
          source: "note",
          scope: note.scope,
          kind: note.kind,
          title: note.description,
          text: `${note.name}\n${note.description}\n\n${note.body}`,
          updated: note.updated,
          path: note.filePath,
        }));
      }
      const sessionLines = this.config.sessions ? await this.copySessions(this.config.sessions, entries, write) : 0;
      await new Promise<void>((resolve, reject) => out.end((err?: Error | null) => (err ? reject(err) : resolve())));

      await this.run(["index", "--corpus", corpus, "--store", dir], this.config.indexTimeoutMs);
      const previous = this.current;
      this.current = { dir, signature, entries, refs: 0, retired: false };
      this.log(`indexed ${notes.length} notes and ${sessionLines} session chunks in ${Date.now() - started} ms`);
      if (previous) {
        previous.retired = true;
        this.dropIfRetired(previous);
      }
    } catch (error) {
      fs.rmSync(dir, { recursive: true, force: true });
      throw error;
    } finally {
      fs.rmSync(corpus, { force: true });
    }
  }

  /** The pilot corpus's session chunks, streamed: the file can be large. */
  private async copySessions(file: string, entries: Map<string, CorpusEntry>, write: (line: string) => Promise<void>): Promise<number> {
    let count = 0;
    let input: fs.ReadStream;
    try {
      input = fs.createReadStream(file, { encoding: "utf8" });
    } catch {
      return 0;
    }
    const lines = readline.createInterface({ input, crlfDelay: Infinity });
    try {
      for await (const line of lines) {
        if (!line.includes('"session"')) continue;
        let doc: { id?: unknown; source?: unknown; title?: unknown; text?: unknown; updated?: unknown; path?: unknown };
        try {
          doc = JSON.parse(line);
        } catch {
          continue;
        }
        if (doc.source !== "session" || typeof doc.id !== "string") continue;
        const m = /^session:([^:]+):([^#]+)/.exec(doc.id);
        if (!m) continue;
        entries.set(doc.id, {
          session: {
            cli: m[1],
            sessionId: m[2],
            title: typeof doc.title === "string" ? doc.title.slice(0, 160) : "",
            snippet: typeof doc.text === "string" ? doc.text.replace(/\s+/g, " ").slice(0, 240) : "",
            updated: typeof doc.updated === "string" ? doc.updated : "",
            path: typeof doc.path === "string" ? doc.path : "",
          },
        });
        await write(line);
        count += 1;
      }
    } catch (error) {
      this.log(`sessions corpus unreadable: ${message(error)}`);
    }
    return count;
  }

  private async runSearch(index: LiveIndex, query: string, k: number): Promise<Array<{ doc: string; score: number }>> {
    const n = (this.queryCount += 1);
    const questions = path.join(this.config.store, `q-${process.pid}-${n}.jsonl`);
    const results = path.join(this.config.store, `r-${process.pid}-${n}.jsonl`);
    try {
      fs.writeFileSync(questions, `${JSON.stringify({ id: "q", query, category: "live", expected: [], forbidden: [] })}\n`);
      await this.run(["search", "--store", index.dir, "--questions", questions, "--k", String(k), "--out", results], this.config.searchTimeoutMs);
      const line = fs.readFileSync(results, "utf8").split("\n").find((l) => l.trim());
      if (!line) return [];
      const parsed = JSON.parse(line) as { hits?: Array<{ doc?: unknown; score?: unknown }> };
      return (parsed.hits ?? [])
        .filter((h): h is { doc: string; score: number } => typeof h.doc === "string")
        .map((h) => ({ doc: h.doc, score: typeof h.score === "number" ? h.score : 0 }));
    } finally {
      fs.rmSync(questions, { force: true });
      fs.rmSync(results, { force: true });
    }
  }

  private run(args: string[], timeout: number): Promise<void> {
    const [file, ...lead] = this.config.command;
    if (this.disposed) return Promise.reject(new Error("engine stopped"));
    return new Promise((resolve, reject) => {
      const child = execFile(file, [...lead, ...args], { timeout, maxBuffer: 4 * 1024 * 1024, windowsHide: true }, (error, _stdout, stderr) => {
        this.children.delete(child);
        if (error) reject(new Error(`${args[0]}: ${error.message}${stderr ? ` — ${String(stderr).slice(-400)}` : ""}`));
        else resolve();
      });
      this.children.add(child);
    });
  }

  private dropIfRetired(index: LiveIndex) {
    if (index.retired && index.refs === 0 && index !== this.current) {
      fs.rmSync(index.dir, { recursive: true, force: true });
    }
  }

  private log(line: string) {
    this.deps.log?.(`[memory-engine ${this.name}] ${line}`);
  }
}

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

// ---------------------------------------------------------------------------
// Recall: the record's ranking and an engine's ranking, merged

/** A session chunk as a recall document. */
export function sessionRecallDoc(id: string, s: MemorySessionHit): RecallDoc {
  return {
    id,
    at: s.updated,
    kind: "session",
    origin: "session",
    text: `${s.title} ${s.snippet}`,
    nodes: [],
    summary: `[${s.cli} session ${s.sessionId}] ${s.title ? `${s.title}: ` : ""}${s.snippet}`.slice(0, 400),
  };
}

/**
 * Reciprocal rank fusion of the engine's hits and the record's: the two
 * scores are on different scales, so only ranks are compared, alternating
 * between the lists. At equal rank a memory note comes first, as recall
 * already prefers a curated note to the record; any weight above that would
 * put every note ahead of the record's best match.
 */
export function fuseRecallHits(record: readonly RecallHit[], engine: readonly RecallHit[], limit: number, k = 60): RecallHit[] {
  const fused = new Map<string, RecallHit>();
  const add = (hits: readonly RecallHit[]) => {
    hits.forEach((hit, rank) => {
      const score = 1 / (k + rank + 1);
      const prior = fused.get(hit.doc.id);
      fused.set(hit.doc.id, prior ? { ...prior, score: prior.score + score } : { ...hit, score });
    });
  };
  // Engine first: the sort is stable, so ties keep it ahead.
  add(engine);
  add(record);
  return [...fused.values()].sort((a, b) => b.score - a.score).slice(0, limit);
}
