/**
 * The memory engine's index and search (contract 3 in
 * docs/architecture/compounding-memory/execution.md): SQLite FTS5 for words,
 * a small local embedding model for meaning, fused by reciprocal rank.
 *
 * Everything here is a cache of other files: notes are the markdown files of
 * Feynest's memory, sessions are the masked transcript copies in the record.
 * Deleting the index loses nothing; `sync*` rebuilds it.
 *
 * Search runs its gates before ranking: audience (which notes and sessions
 * the asker may see), status (active only; recheck when asked), environment
 * (a procedure's applies_to); a note another one replaced is history, left
 * out unless history is asked for. Then it ranks, and abstains when nothing
 * is relevant enough rather than return the nearest neighbours.
 *
 * No Electron and no native module is imported here: the embedder (and with
 * it the ONNX runtime) is passed in, so the eval runs the same code.
 */
import { createHash } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import type { Embedder } from "./embedder.ts";
import type { Reranker } from "./reranker.ts";
import { dot } from "./embedder.ts";

export type EngineSource = "notes" | "sessions";
export type CoverageState = "ok" | "degraded" | "off";

export interface EngineNote {
  /** `note:<scope dir relative to the memory root>/<name>`; stable across runs. */
  id: string;
  /** The note's directory; the audience gate matches it. */
  dir: string;
  scope: string;
  kind: string;
  status: string;
  name: string;
  description: string;
  body: string;
  created: string;
  updated: string;
  supersedes: string | null;
  replacedBy: string | null;
  tainted: boolean;
  appliesTo?: { branch?: string; tools?: Record<string, string> } | null;
}

export interface EngineSessionChunk {
  /** `session:<provider>:<session id>#<chunk>` */
  id: string;
  /** The repository folder the session worked in (its main folder for a linked worktree). */
  folder: string | null;
  worktree: string | null;
  /** The workdesk it ran in, when the record says. */
  workdesk: string | null;
  title: string;
  text: string;
  updated: string;
}

export interface EngineAudience {
  workdesk: string | null;
  folder: string | null;
  worktree: string | null;
  /** The note directories this asker may read (resolved from the above by the caller). */
  noteDirs: readonly string[];
}

export interface EngineEnvironment {
  branch?: string | null;
  tools?: Record<string, string>;
}

export interface EngineSearchOptions {
  audience: EngineAudience;
  kinds?: readonly string[];
  sources?: readonly EngineSource[];
  limit?: number;
  /** Also return notes waiting for a recheck, marked as such. */
  includeRecheck?: boolean;
  /** Also return notes a newer one replaced (history), ranked below it. */
  includeHistory?: boolean;
  environment?: EngineEnvironment;
}

export interface EngineHit {
  doc: string;
  source: "note" | "session";
  scope?: string;
  kind?: string;
  status?: string;
  score: number;
  why: string[];
}

export interface EngineSearchResult {
  hits: EngineHit[];
  abstained: boolean;
  coverage: { notes: CoverageState; sessions: CoverageState; reason?: string };
  /** Measurements behind the answer, for the eval and for debugging. */
  signals: SearchSignals;
}

export interface SearchSignals {
  /** Best meaning similarity among gated documents (null without meaning search). */
  topMeaning: number | null;
  /** Share of the query's content words found in the best-covered top document. */
  wordCoverage: number;
  /** Share of the query's content words that no gated document contains. */
  unknownWords: number;
  contentWords: number;
  /** The relevance model's best score among the top candidates (null without it). */
  topRelevance: number | null;
}

/** Thresholds, tuned on the development questions only (eval/memory/README.md). */
export interface EngineTuning {
  /** Meaning similarity below which the engine abstains, whatever the words say. */
  abstainBelow: number;
  /** Meaning similarity below which it abstains unless the words strongly agree. */
  weakMeaning: number;
  /** Word coverage that rescues a weak-meaning answer. */
  wordRescue: number;
  /** Keyword-only mode: word coverage below which it abstains. */
  keywordOnlyCoverage: number;
  /** Candidates from each list before fusion. */
  depth: number;
  /** Candidates the relevance model reads. */
  rerankDepth: number;
  /** Relevance score (a logit) below which the engine abstains, when the relevance model is there. */
  relevanceFloor: number;
  /** Order the candidates the relevance model read by its score. */
  rerankOrder: boolean;
  /** Candidates (notes and session passages) whose token evidence is read; only these can be returned. */
  evidenceDepth: number;
  /** Each returned candidate needs this much meaning similarity of its own, */
  evidenceMeaningFloor: number;
  /** this lower-quartile token coverage (no query word left unsupported), */
  evidenceTokenQuartile: number;
  /** and either this much meaning or this mean token coverage. */
  evidenceMeaning: number;
  evidenceTokenMean: number;
  /** A prompt of several sentences is also searched sentence by sentence, at most this many (0: off). */
  sentences: number;
  /** Two returned notes in one place this similar are on the same topic: the newer goes first (above 1: off). */
  sameTopic: number;
}

/**
 * Note-to-note meaning at which two returned notes in one place restate one
 * topic. Measured restatements and corrections: 0.73 to 0.88 (0.59 for a live
 * correction saved without `replaces`). On the pilot corpus related but
 * different notes in one folder reach 0.58 and more, and putting the newer
 * first there cost hit@1, so only near restatements count.
 */
const SAME_TOPIC = 0.75;

export const DEFAULT_TUNING: EngineTuning = {
  abstainBelow: 0.25,
  weakMeaning: 0.5,
  wordRescue: 0.4,
  keywordOnlyCoverage: 0.6,
  depth: 60,
  rerankDepth: 8,
  relevanceFloor: 0,
  rerankOrder: false,
  evidenceDepth: 8,
  evidenceMeaningFloor: 0.3,
  evidenceTokenQuartile: 0.25,
  evidenceMeaning: 0.45,
  evidenceTokenMean: 0.4,
  sentences: 6,
  sameTopic: SAME_TOPIC,
};

const RRF_K = 60;
const SCHEMA_VERSION = "2";
/** Session passages: about what the model reads at once (256 tokens), overlapping a little. */
const PASSAGE_WORDS = 170;
const PASSAGE_STRIDE = 150;

/** A session chunk's text in overlapping passages of words. */
export function passages(text: string): string[] {
  const words = text.split(/\s+/).filter(Boolean);
  if (words.length <= PASSAGE_WORDS) return [words.join(" ")];
  const out: string[] = [];
  for (let start = 0; start < words.length; start += PASSAGE_STRIDE) {
    out.push(words.slice(start, start + PASSAGE_WORDS).join(" "));
    if (start + PASSAGE_WORDS >= words.length) break;
  }
  return out;
}

const STOPWORDS = new Set(
  (
    "a about above after again against all am an and any are as at be because been before being below between both but by can could did do does doing down during each few for from further had has have having he her here hers herself him himself his how i if in into is it its itself just me more most my myself no nor not now of off on once only or other our ours ourselves out over own same she should so some such than that the their theirs them themselves then there these they this those through to too under until up very was we were what when where which while who whom why will with would you your yours yourself yourselves " +
    "ever still also get got use used using make made way thing things something anything know want need tell said says say let lets one ones our us feynest"
  ).split(" "),
);

interface DocRow {
  n: number;
  /** A note's id, or one passage of a session chunk (`<chunk id>~<i>`). */
  id: string;
  /** What a hit names: the note, or the session chunk the passage is from. */
  parent: string;
  source: "note" | "session";
  meta: NoteMeta | SessionMeta;
  vec: Float32Array | null;
}

interface NoteMeta {
  source: "note";
  dir: string;
  scope: string;
  kind: string;
  status: string;
  name: string;
  updated: string;
  supersedes: string | null;
  replacedBy: string | null;
  tainted: boolean;
  appliesTo: EngineNote["appliesTo"] | null;
}

interface SessionMeta {
  source: "session";
  parent: string;
  folder: string | null;
  worktree: string | null;
  workdesk: string | null;
  updated: string;
}

export interface MemorySearchEngineOptions {
  /** A file, or ":memory:". */
  dbPath: string;
  /** Null: keyword-only; coverage says why. */
  embedder: Embedder | null;
  /** Identifies the model's vectors; changing it re-embeds everything. */
  modelId: string;
  /** Why there is no embedder, when there isn't. */
  embedderProblem?: string | null;
  /** Says whether a candidate is relevant at all; without it, abstention uses meaning and words only. */
  reranker?: Reranker | null;
  tuning?: Partial<EngineTuning>;
}

function hashOf(parts: unknown[]): string {
  return createHash("sha256").update(JSON.stringify(parts)).digest("hex").slice(0, 32);
}

export function contentWords(query: string): string[] {
  const words = (query.toLowerCase().match(/[\p{L}\p{N}_]+/gu) ?? []).filter((w) => w.length > 1 && !STOPWORDS.has(w));
  return [...new Set(words)];
}

/**
 * A task prompt's sentences, when it has more than one: "What should the git
 * tag for the next patch release be called? Just the tag name." The second
 * sentence tells the agent how to answer and says nothing about which note
 * holds the answer, yet it dilutes the whole prompt's meaning below the gate.
 */
export function promptSentences(query: string, max: number): string[] {
  if (max < 1) return [];
  const parts = query.split(/\n+|(?<=[.!?;])\s+/).map((s) => s.trim()).filter((s) => contentWords(s).length > 0);
  return parts.length > 1 ? parts.slice(0, max) : [];
}

function ftsPhrase(word: string): string {
  return `"${word.replace(/"/g, '""')}"`;
}

function toBlob(vec: Float32Array): Uint8Array {
  return new Uint8Array(vec.buffer, vec.byteOffset, vec.byteLength);
}

function fromBlob(blob: Uint8Array): Float32Array {
  const copy = new Uint8Array(blob.byteLength);
  copy.set(blob);
  return new Float32Array(copy.buffer);
}

function noteText(note: EngineNote): { title: string; text: string } {
  return { title: `${note.description}\n${note.name.replace(/-/g, " ")}${note.supersedes ? `\nreplaces ${note.supersedes.replace(/-/g, " ")}` : ''}`, text: note.body };
}

export class MemorySearchEngine {
  readonly tuning: EngineTuning;
  private readonly db: DatabaseSync;
  private readonly embedder: Embedder | null;
  private readonly reranker: Reranker | null;
  private readonly modelId: string;
  private readonly embedderProblem: string | null;
  private rows = new Map<number, DocRow>();
  private byId = new Map<string, DocRow>();
  /** Documents still waiting for their vector. */
  private pending = new Set<number>();
  private embedding: Promise<void> | null = null;
  private embedError: string | null = null;
  private synced = { notes: false, sessions: false };
  private sessionProblem: string | null = null;
  private eligibility: string | null = null;

  constructor(options: MemorySearchEngineOptions) {
    this.tuning = { ...DEFAULT_TUNING, ...options.tuning };
    this.embedder = options.embedder;
    this.reranker = options.reranker ?? null;
    this.modelId = options.modelId;
    this.embedderProblem = options.embedder ? null : options.embedderProblem ?? "meaning search is off";
    this.db = new DatabaseSync(options.dbPath);
    this.db.exec(`
      PRAGMA journal_mode = WAL;
      PRAGMA temp_store = MEMORY;
      CREATE TABLE IF NOT EXISTS info(key TEXT PRIMARY KEY, value TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS docs(
        n INTEGER PRIMARY KEY,
        id TEXT NOT NULL UNIQUE,
        source TEXT NOT NULL,
        hash TEXT NOT NULL,
        meta TEXT NOT NULL,
        vec BLOB,
        model TEXT
      );
      CREATE VIRTUAL TABLE IF NOT EXISTS fts USING fts5(title, body, tokenize = 'porter unicode61');
      CREATE VIRTUAL TABLE temp.eligible USING fts5(title, body, tokenize = 'porter unicode61');
    `);
    const version = this.db.prepare("SELECT value FROM info WHERE key = 'schema'").get() as { value: string } | undefined;
    if (version && version.value !== SCHEMA_VERSION) {
      // An index from another layout is a cache: start again.
      this.db.exec("DELETE FROM docs; DELETE FROM fts;");
    }
    this.db.prepare("INSERT OR REPLACE INTO info(key, value) VALUES ('schema', ?)").run(SCHEMA_VERSION);
    for (const row of this.db.prepare("SELECT n, id, source, meta, vec, model FROM docs").all() as Array<{
      n: number;
      id: string;
      source: "note" | "session";
      meta: string;
      vec: Uint8Array | null;
      model: string | null;
    }>) {
      const meta = JSON.parse(row.meta) as NoteMeta | SessionMeta;
      const doc: DocRow = {
        n: row.n,
        id: row.id,
        parent: meta.source === "session" ? meta.parent : row.id,
        source: row.source,
        meta,
        vec: row.vec && row.model === this.modelId ? fromBlob(row.vec) : null,
      };
      this.rows.set(doc.n, doc);
      this.byId.set(doc.id, doc);
      if (!doc.vec) this.pending.add(doc.n);
    }
  }

  get documentCount(): { notes: number; sessions: number; waitingForMeaning: number } {
    let notes = 0;
    let sessions = 0;
    for (const row of this.rows.values()) row.source === "note" ? notes++ : sessions++;
    return { notes, sessions, waitingForMeaning: this.embedder ? this.pending.size : 0 };
  }

  /** Replaces the indexed notes with these. */
  syncNotes(notes: readonly EngineNote[]): { added: number; changed: number; removed: number } {
    const result = this.syncSource(
      "note",
      notes.map((note) => {
        const { title, text } = noteText(note);
        const meta: NoteMeta = {
          source: "note",
          dir: note.dir,
          scope: note.scope,
          kind: note.kind,
          status: note.status,
          name: note.name,
          updated: note.updated,
          supersedes: note.supersedes,
          replacedBy: note.replacedBy,
          tainted: note.tainted,
          appliesTo: note.appliesTo ?? null,
        };
        return { id: note.id, title, text, meta };
      }),
    );
    this.synced.notes = true;
    return result;
  }

  /** Replaces the indexed session chunks with these. */
  syncSessions(chunks: readonly EngineSessionChunk[], problem: string | null = null): { added: number; changed: number; removed: number } {
    const result = this.syncSource(
      "session",
      chunks.flatMap((chunk) => {
        const meta: SessionMeta = { source: "session", parent: chunk.id, folder: chunk.folder, worktree: chunk.worktree, workdesk: chunk.workdesk, updated: chunk.updated };
        return passages(chunk.text).map((text, i) => ({ id: `${chunk.id}~${i}`, title: chunk.title, text, meta }));
      }),
    );
    this.synced.sessions = true;
    this.sessionProblem = problem;
    return result;
  }

  private syncSource(
    source: "note" | "session",
    docs: Array<{ id: string; title: string; text: string; meta: NoteMeta | SessionMeta }>,
  ): { added: number; changed: number; removed: number } {
    const seen = new Set<string>();
    let added = 0;
    let changed = 0;
    let removed = 0;
    const insert = this.db.prepare("INSERT INTO docs(id, source, hash, meta, vec, model) VALUES (?, ?, ?, ?, NULL, NULL)");
    const insertText = this.db.prepare("INSERT INTO fts(rowid, title, body) VALUES (?, ?, ?)");
    const updateMeta = this.db.prepare("UPDATE docs SET meta = ? WHERE n = ?");
    const updateDoc = this.db.prepare("UPDATE docs SET hash = ?, meta = ?, vec = NULL, model = NULL WHERE n = ?");
    const deleteText = this.db.prepare("DELETE FROM fts WHERE rowid = ?");
    const deleteDoc = this.db.prepare("DELETE FROM docs WHERE n = ?");
    const metaHash = this.db.prepare("SELECT hash, meta FROM docs WHERE n = ?");
    const oldRows = new Map([...this.rows].map(([n, row]) => [n, { ...row }]));
    const oldPending = new Set(this.pending);
    this.db.exec("BEGIN");
    try {
      for (const doc of docs) {
        if (seen.has(doc.id)) throw new Error(`duplicate memory document ${doc.id}`);
        seen.add(doc.id);
        const hash = hashOf([doc.title, doc.text]);
        const meta = JSON.stringify(doc.meta);
        const existing = this.byId.get(doc.id);
        if (!existing) {
          const info = insert.run(doc.id, source, hash, meta);
          const n = Number(info.lastInsertRowid);
          insertText.run(n, doc.title, doc.text);
          const row: DocRow = { n, id: doc.id, parent: doc.meta.source === "session" ? doc.meta.parent : doc.id, source, meta: doc.meta, vec: null };
          this.rows.set(n, row);
          this.byId.set(doc.id, row);
          this.pending.add(n);
          added++;
          continue;
        }
        const stored = metaHash.get(existing.n) as { hash: string; meta: string };
        if (stored.hash !== hash) {
          updateDoc.run(hash, meta, existing.n);
          deleteText.run(existing.n);
          insertText.run(existing.n, doc.title, doc.text);
          existing.vec = null;
          existing.meta = doc.meta;
          this.pending.add(existing.n);
          changed++;
        } else if (stored.meta !== meta) {
          // Status, links or place changed; the words didn't, so the vector stands.
          updateMeta.run(meta, existing.n);
          existing.meta = doc.meta;
          changed++;
        }
      }
      for (const row of [...this.rows.values()]) {
        if (row.source !== source || seen.has(row.id)) continue;
        deleteText.run(row.n);
        deleteDoc.run(row.n);
        this.rows.delete(row.n);
        this.byId.delete(row.id);
        this.pending.delete(row.n);
        removed++;
      }
      this.db.exec("COMMIT");
    } catch (error) {
      this.db.exec("ROLLBACK");
      this.rows = oldRows;
      this.byId = new Map([...oldRows.values()].map(row => [row.id, row]));
      this.pending = oldPending;
      throw error;
    }
    if (added || changed || removed) this.eligibility = null;
    return { added, changed, removed };
  }

  /**
   * Embeds every document still without a vector, notes first. Resolves when
   * done; a failure is kept and reported as degraded coverage, not thrown at
   * searches.
   */
  embedPending(onProgress?: (done: number, total: number) => void): Promise<void> {
    if (!this.embedder) return Promise.resolve();
    if (this.embedding) return this.embedding;
    const embedder = this.embedder;
    const run = async () => {
      const save = this.db.prepare("UPDATE docs SET vec = ?, model = ? WHERE n = ?");
      const textOf = this.db.prepare("SELECT title, body FROM fts WHERE rowid = ?");
      while (this.pending.size) {
        const order = [...this.pending].sort((a, b) => {
          const ra = this.rows.get(a)!;
          const rb = this.rows.get(b)!;
          return (ra.source === "note" ? 0 : 1) - (rb.source === "note" ? 0 : 1) || a - b;
        });
        const total = order.length;
        let done = 0;
        for (const n of order) {
          const row = this.rows.get(n);
          if (!row || !this.pending.has(n)) continue;
          const text = textOf.get(n) as { title: string; body: string } | undefined;
          if (!text) throw new Error(`memory index: ${row.id} has no text`);
          const before = hashOf([text.title, text.body]);
          const vec = await embedder.embed(`${text.title}\n${text.body}`);
          const after = textOf.get(n) as { title: string; body: string } | undefined;
          if (!after || hashOf([after.title, after.body]) !== before) continue;
          // The document may have changed or gone while the model ran.
          if (this.rows.get(n) !== row || !this.pending.has(n)) continue;
          save.run(toBlob(vec), this.modelId, n);
          row.vec = vec;
          this.pending.delete(n);
          onProgress?.(++done, total);
        }
      }
    };
    this.embedding = run()
      .then(() => {
        this.embedError = null;
      })
      .catch((error: unknown) => {
        this.embedError = error instanceof Error ? error.message : String(error);
      })
      .finally(() => {
        this.embedding = null;
      });
    return this.embedding;
  }

  private coverage(sources: readonly EngineSource[]): EngineSearchResult["coverage"] {
    const reasons: string[] = [];
    const waiting = { note: 0, session: 0 };
    if (this.embedder) for (const n of this.pending) waiting[this.rows.get(n)!.source]++;
    const meaningProblem = this.embedderProblem ?? this.embedError;
    const state = (source: "note" | "session", synced: boolean, extra: string | null): CoverageState => {
      if (!synced) return "off";
      if (meaningProblem || waiting[source] || extra) return "degraded";
      return "ok";
    };
    const notes = sources.includes("notes") ? state("note", this.synced.notes, null) : "off";
    const sessions = sources.includes("sessions") ? state("session", this.synced.sessions, this.sessionProblem) : "off";
    if (meaningProblem) reasons.push(`words only: ${meaningProblem}`);
    if (sources.includes("notes") && !this.synced.notes) reasons.push("notes not indexed yet");
    if (sources.includes("sessions") && !this.synced.sessions) reasons.push("past sessions not indexed yet");
    if (waiting.note && sources.includes("notes")) reasons.push(`${waiting.note} notes still being read for meaning`);
    if (waiting.session && sources.includes("sessions")) reasons.push(`${waiting.session} session parts still being read for meaning`);
    if (this.sessionProblem && sources.includes("sessions")) reasons.push(this.sessionProblem);
    return reasons.length ? { notes, sessions, reason: reasons.join("; ") } : { notes, sessions };
  }

  private gate(row: DocRow, options: EngineSearchOptions, dirs: Set<string>, sources: readonly EngineSource[]): string | null {
    const audience = options.audience;
    if (row.meta.source === "note") {
      if (!sources.includes("notes")) return null;
      const meta = row.meta;
      if (!dirs.has(meta.dir) || meta.tainted) return null;
      if (options.kinds && !options.kinds.includes(meta.kind)) return null;
      if (meta.status === "active") {
        // An active note another one names as its replacement is history.
        if (meta.replacedBy) return options.includeHistory ? "history" : null;
        return "ok";
      }
      if (meta.status === "recheck") return options.includeRecheck ? "recheck" : null;
      if (meta.status === "outdated") return options.includeHistory ? "history" : null;
      return null; // pending, archived, anything unknown
    }
    if (!sources.includes("sessions")) return null;
    if (options.kinds) return null; // Kinds name notes; sessions have none.
    const meta = row.meta;
    // A session belongs to the folder it worked in and to the workdesk it ran in.
    if (!audience.folder || meta.folder !== audience.folder) return null;
    if (!audience.workdesk || !meta.workdesk || meta.workdesk !== audience.workdesk) return null;
    if (meta.worktree !== audience.worktree) return null;
    return "ok";
  }

  /** The note that replaced this one, among what the asker may see: in the same place first, then wider. */
  private replacementOf(older: NoteMeta, allowed: Map<number, string>): DocRow | null {
    if (!older.replacedBy) return null;
    let wider: DocRow | null = null;
    for (const n of allowed.keys()) {
      const row = this.rows.get(n)!;
      if (row.meta.source !== "note" || row.meta.name !== older.replacedBy || allowed.get(n) === "history") continue;
      if (row.meta.dir === older.dir) return row;
      wider ??= row;
    }
    return wider;
  }

  private environmentProblem(meta: NoteMeta, env: EngineEnvironment | undefined): string | null {
    const applies = meta.appliesTo;
    if (!applies) return null;
    if (!env) return "its environment couldn't be checked";
    if (applies.branch && applies.branch !== env.branch) return `it holds on branch ${applies.branch}`;
    for (const [tool, version] of Object.entries(applies.tools ?? {})) {
      const have = env.tools?.[tool];
      if (have === undefined) return `it needs ${tool}`;
      if (have !== version && !have.startsWith(`${version}.`)) return `it holds for ${tool} ${version}, here ${have}`;
    }
    return null;
  }

  /**
   * Searches the query; a prompt of several sentences is searched whole and
   * sentence by sentence, each through every gate and test below, and the
   * results merged: the whole prompt's first, then the sentences' by rank.
   * A one-sentence query is searched exactly as before.
   */
  async search(query: string, given: EngineSearchOptions): Promise<EngineSearchResult> {
    const limit = Math.max(1, Math.min(given.limit ?? 10, 50));
    const sentences = promptSentences(query, this.tuning.sentences);
    const whole = await this.searchOne(query, given);
    if (!sentences.length) return { ...whole, hits: this.newerFirst(whole.hits) };
    const lists = [whole.hits];
    let coverage = whole.coverage;
    for (const sentence of sentences) {
      const r = await this.searchOne(sentence, given);
      lists.push(r.hits.map((h) => ({ ...h, why: [...h.why, "matched one sentence of the prompt"] })));
      coverage = r.coverage;
    }
    const hits: EngineHit[] = [];
    const seen = new Set<string>();
    for (const hit of whole.hits) { seen.add(hit.doc); hits.push(hit); }
    for (let rank = 0; lists.some((l) => rank < l.length); rank++) {
      for (const list of lists.slice(1)) {
        const hit = list[rank];
        if (!hit || seen.has(hit.doc)) continue;
        seen.add(hit.doc);
        hits.push(hit);
      }
    }
    const merged = this.newerFirst(hits).slice(0, limit);
    return { hits: merged, abstained: merged.length === 0, coverage, signals: whole.signals };
  }

  /**
   * Two returned notes in one place on the same topic, neither naming the
   * other as replaced (a correction saved as a new note): the newer goes
   * first, where the first of them ranked. Explicit replacement is the
   * status gate's job, above.
   */
  private newerFirst(hits: EngineHit[]): EngineHit[] {
    if (this.tuning.sameTopic > 1) return hits;
    const noteOf = (hit: EngineHit) => {
      const row = hit.source === "note" && hit.status === "active" ? this.byId.get(hit.doc) : undefined;
      return row && row.meta.source === "note" && row.vec && !row.meta.replacedBy ? { vec: row.vec, meta: row.meta } : null;
    };
    const out: EngineHit[] = [];
    const placed = new Set<number>();
    hits.forEach((hit, i) => {
      if (placed.has(i)) return;
      const first = noteOf(hit);
      const group = [i];
      if (first) {
        for (let j = i + 1; j < hits.length; j++) {
          const other = noteOf(hits[j]);
          if (other && !placed.has(j) && other.meta.dir === first.meta.dir && dot(first.vec, other.vec) >= this.tuning.sameTopic) group.push(j);
        }
      }
      const updated = (k: number) => (noteOf(hits[k])?.meta.updated ?? "");
      // Newest first; a tie keeps rank order.
      if (group.length > 1) group.sort((a, b) => updated(b).localeCompare(updated(a)) || a - b);
      for (const k of group) {
        placed.add(k);
        // Say so when a newer note moved above the one that ranked first.
        out.push(k === group[0] && k !== i ? { ...hits[k], why: [...hits[k].why, "newer note on the same topic"] } : hits[k]);
      }
    });
    return out;
  }

  private async searchOne(query: string, given: EngineSearchOptions): Promise<EngineSearchResult> {
    // History is always an explicit caller choice.
    const options = { ...given, includeHistory: given.includeHistory === true };
    const sources = options.sources ?? ["notes", "sessions"];
    const limit = Math.max(1, Math.min(options.limit ?? 10, 50));
    let coverage = this.coverage(sources);
    const dirs = new Set(options.audience.noteDirs);
    const words = contentWords(query);
    const emptySignals: SearchSignals = { topMeaning: null, wordCoverage: 0, unknownWords: 0, contentWords: words.length, topRelevance: null };

    // Gates first: what this asker may see at all.
    const allowed = new Map<number, string>();
    for (const row of this.rows.values()) {
      const gate = this.gate(row, options, dirs, sources);
      if (!gate) continue;
      if (row.meta.source === "note" && row.meta.kind === "procedure" && this.environmentProblem(row.meta, options.environment)) continue;
      allowed.set(row.n, gate);
    }
    if (!allowed.size) return { hits: [], abstained: true, coverage, signals: emptySignals };
    if (!query.trim()) {
      const hits: EngineHit[] = [...allowed.keys()].map(n => this.rows.get(n)!).filter(r => r.source === 'note')
        .sort((a,b) => b.meta.updated.localeCompare(a.meta.updated) || a.id.localeCompare(b.id)).slice(0, limit)
        .map(r => { const m = r.meta as NoteMeta; return { doc:r.parent, source:'note', scope:m.scope, kind:m.kind, status:m.status, score:0, why:['listed'] }; });
      return { hits, abstained: hits.length === 0, coverage, signals: emptySignals };
    }

    // Meaning, per row (a note, or one passage of a session).
    let queryVec: Float32Array | null = null;
    // A partially warmed index cannot use unrelated cached vectors to veto
    // a new document's exact keyword match. Use keyword ranking/abstention
    // until every eligible passage has its current vector.
    const meaningReady = [...allowed.keys()].every(n => this.rows.get(n)!.vec !== null);
    if (this.embedder && !this.embedderProblem && meaningReady) {
      try {
        queryVec = await this.embedder.embed(query);
      } catch (error) {
        this.embedError = error instanceof Error ? error.message : String(error);
      }
    }
    const meaning = new Map<number, number>();
    if (queryVec) {
      for (const n of allowed.keys()) {
        const vec = this.rows.get(n)!.vec;
        if (vec) meaning.set(n, dot(queryVec, vec));
      }
    }
    // Each list ranks documents (notes, session chunks) by their best row.
    // Notes and sessions are ranked apart, each list in its own order, so
    // thousands of session passages can't bury the few notes, and fused below.
    const best = new Map<string, number>(); // parent → its best row, by meaning, else by words
    const semantic = { note: [] as string[], session: [] as string[] };
    const meaningOf = new Map<string, number>();
    for (const [n, score] of [...meaning].sort((a, b) => b[1] - a[1] || a[0] - b[0])) {
      const row = this.rows.get(n)!;
      if (meaningOf.has(row.parent)) continue;
      const list = semantic[row.source];
      if (list.length >= this.tuning.depth) continue;
      meaningOf.set(row.parent, score);
      best.set(row.parent, n);
      list.push(row.parent);
    }

    const lexical = { note: [] as string[], session: [] as string[] };
    const terms = query.match(/[\p{L}\p{N}_]+/gu) ?? [];
    if (terms.length) {
      const match = terms.map(ftsPhrase).join(" OR ");
      // FTS5 computes IDF over its whole table. Rank a temporary, gated
      // corpus so another audience's text cannot affect even the scores.
      const eligibility = [...allowed.keys()].join(",");
      if (this.eligibility !== eligibility) {
      this.db.exec("BEGIN");
      try {
        this.db.exec("DELETE FROM temp.eligible");
        const copy = this.db.prepare("INSERT INTO temp.eligible(rowid, title, body) SELECT rowid, title, body FROM fts WHERE rowid = ?");
        for (const n of allowed.keys()) copy.run(n);
        this.db.exec("COMMIT");
      } catch (e) { this.db.exec("ROLLBACK"); throw e; }
      this.eligibility = eligibility;
      }
      const found = this.db.prepare("SELECT rowid AS n FROM temp.eligible WHERE eligible MATCH ? ORDER BY bm25(eligible, 2.0, 1.0)").all(match) as Array<{ n: number }>;
      const seen = new Set<string>();
      for (const { n } of found) {
        if (!allowed.has(n)) continue;
        const row = this.rows.get(n)!;
        if (seen.has(row.parent)) continue;
        seen.add(row.parent);
        const list = lexical[row.source];
        if (list.length >= this.tuning.depth) continue;
        if (!best.has(row.parent)) best.set(row.parent, n);
        list.push(row.parent);
      }
    }

    const fused = new Map<string, number>();
    for (const list of [semantic.note, semantic.session, lexical.note, lexical.session]) {
      list.forEach((key, rank) => fused.set(key, (fused.get(key) ?? 0) + 1 / (RRF_K + rank + 1)));
    }
    // On a tie, a note (written down on purpose) before a session.
    const isNote = (key: string) => this.rows.get(best.get(key)!)!.source === "note";
    const byScore = (a: [string, number], b: [string, number]) =>
      b[1] - a[1] || Number(isNote(b[0])) - Number(isNote(a[0])) || a[0].localeCompare(b[0]);
    let ranked = [...fused].sort(byScore).map(([key]) => key);
    const lexRankOf = (key: string) => {
      const i = lexical.note.indexOf(key);
      return i >= 0 ? i : lexical.session.indexOf(key);
    };

    // Abstention, from absolute measures rather than ranks.
    const topMeaning = queryVec && meaningOf.size ? Math.max(...meaningOf.values()) : null;
    const signals = this.signals(words, ranked.slice(0, 5).map((key) => best.get(key)!), allowed, topMeaning);
    const relevance = new Map<string, number>();
    if (this.reranker && !this.embedderProblem && (this.tuning.rerankOrder || this.shouldAbstain(signals, queryVec !== null))) {
      const read = ranked.slice(0, this.tuning.rerankDepth);
      const text = this.db.prepare("SELECT title, body FROM fts WHERE rowid = ?");
      const passages = read.map((key) => {
        const row = text.get(best.get(key)!) as { title: string; body: string };
        return `${row.title}\n${row.body}`;
      });
      try {
        const scores = await this.reranker.score(query, passages);
        read.forEach((key, i) => relevance.set(key, scores[i]));
        signals.topRelevance = Math.max(...scores);
        if (this.tuning.rerankOrder) {
          const order = [...read].sort((a, b) => relevance.get(b)! - relevance.get(a)!);
          ranked = [...order, ...ranked.slice(read.length)];
        }
      } catch (error) {
        this.embedError = error instanceof Error ? error.message : String(error);
      }
    }
    coverage = this.coverage(sources);
    let abstained = this.shouldAbstain(signals, queryVec !== null);
    const considered = ranked;
    // Each returned document needs its own corroboration. The query-level
    // test mixes evidence from different documents (meaning from one, word
    // coverage from another), and once it passed every ranked candidate came
    // back: unrelated near-domain questions returned a full page. Measured on
    // development data only (development/abstention.ts): a candidate needs
    // its own meaning and contextual token coverage of the query's content
    // words, read for a bounded shortlist of notes and session passages.
    if (queryVec && this.embedder?.evidence) {
      const t = this.tuning;
      const read = this.db.prepare('SELECT title, body FROM fts WHERE rowid = ?');
      const textOf = (key: string) => { const r = read.get(best.get(key)!) as { title: string; body: string }; return `${r.title}\n${r.body}`; };
      // Named terms in a weakly matched question (Jira, GPU, iCloud) must
      // appear in the document itself: token evidence can't stand in for a
      // missing entity. Plain capitalized words (December, Latest, Manager)
      // are not reliable entity hints, so they constrain only the note
      // rescue below, as before; identifiers constrain every weak match.
      const anchors = terms.filter((term, i) => term.length > 1 && !STOPWORDS.has(term.toLowerCase()) && (/[A-Z].*[A-Z]|[a-z][A-Z]|[A-Za-z]\d/.test(term) || (i > 0 && /^\p{Lu}/u.test(term))));
      const identifiers = anchors.filter(a => /[A-Z].*[A-Z]|[a-z][A-Z]|[A-Za-z]\d/.test(a));
      const names = (key: string, list: string[]) => {
        if (!list.length) return true;
        const tokens = new Set(textOf(key).toLowerCase().match(/[\p{L}\p{N}_]+/gu) ?? []);
        return list.every(a => tokens.has(a.toLowerCase()));
      };
      const weakQuery = topMeaning !== null && topMeaning < t.weakMeaning;
      let shortlist: string[];
      if (!abstained) shortlist = ranked.slice(0, t.evidenceDepth).filter(key => !weakQuery || names(key, identifiers));
      // A weak question the words did not carry may still match a note paraphrase.
      else if (weakQuery && sources.includes('notes')) shortlist = ranked.filter(key => isNote(key)).slice(0, t.evidenceDepth).filter(key => names(key, anchors));
      else shortlist = [];
      shortlist = shortlist.filter(key => (meaningOf.get(key) ?? -1) >= t.evidenceMeaningFloor);
      try {
        const evidence = await this.embedder.evidence(query, shortlist.map(textOf), words);
        ranked = shortlist.filter((key, i) => {
          const m = meaningOf.get(key)!, e = evidence[i];
          return e.lowerQuartile >= t.evidenceTokenQuartile && (m >= t.evidenceMeaning || e.mean >= t.evidenceTokenMean);
        });
      } catch (error) {
        // Without corroboration nothing is returned (fail closed); the
        // explicit session phrase match below still applies.
        this.embedError = `result evidence unavailable: ${error instanceof Error ? error.message : String(error)}`;
        ranked = [];
      }
      abstained = ranked.length === 0;
      coverage = this.coverage(sources);
    }
    if (abstained) {
      const explicitSessionSearch = sources.length === 1 && sources[0] === "sessions";
      ranked = explicitSessionSearch
        ? this.matchSessionPhrases(terms, considered, best, meaning)
        : [];
      if (ranked.length === 0) return { hits: [], abstained: true, coverage, signals };
    }

    // Replacement is explicit: a note's `replaces` outdates the older one,
    // which the status gate left out above. Similarity can't tell an update
    // from a neighbour; measured on the eval, hiding or demoting the older of
    // two similar notes cost hit@1 and still let superseded notes through.
    // History asked for: an outdated note keeps its place, with the note that
    // replaced it just above (brought in if it didn't rank on its own).
    if (options.includeHistory) {
      const order = [...ranked];
      for (const key of ranked) {
        const olderRow = this.rows.get(best.get(key)!)!;
        if (allowed.get(olderRow.n) !== "history") continue;
        const older = olderRow.meta as NoteMeta;
        const replacement = this.replacementOf(older, allowed);
        if (!replacement) continue;
        const at = order.indexOf(replacement.parent);
        const olderAt = order.indexOf(key);
        if (at >= 0 && at < olderAt) continue;
        if (at >= 0) order.splice(at, 1);
        else {
          best.set(replacement.parent, replacement.n);
          fused.set(replacement.parent, fused.get(key)!);
        }
        order.splice(order.indexOf(key), 0, replacement.parent);
      }
      ranked = order;
    }

    const hits: EngineHit[] = [];
    for (const key of ranked) {
      if (hits.length >= limit) break;
      const row = this.rows.get(best.get(key)!)!;
      const why: string[] = [];
      const m = meaningOf.get(key);
      if (m !== undefined) why.push(`meaning ${m.toFixed(2)}`);
      const r = relevance.get(key);
      if (r !== undefined) why.push(`relevance ${r.toFixed(1)}`);
      const lexRank = lexRankOf(key);
      if (lexRank >= 0) why.push(`words rank ${lexRank + 1}`);
      const gate = allowed.get(row.n);
      if (gate === "recheck") why.push("waiting for a recheck");
      if (gate === "history") why.push("outdated: replaced by a newer note");
      const score = fused.get(key)!;
      if (row.meta.source === "note") {
        const meta = row.meta;
        if (meta.supersedes) why.push(`replaces ${meta.supersedes}`);
        if (meta.tainted) why.push("shaped by web content");
        hits.push({ doc: key, source: "note", scope: meta.scope, kind: meta.kind, status: meta.status, score, why });
      } else {
        hits.push({ doc: key, source: "session", score, why });
      }
    }
    return { hits, abstained: false, coverage, signals };
  }

  /**
   * For explicit session searches, a passage just below the meaning cutoff
   * can answer a conversational query when it also contains an exact phrase.
   * Only return passages that supply both signals.
   */
  private matchSessionPhrases(
    terms: string[],
    ranked: string[],
    best: Map<string, number>,
    meaning: Map<number, number>,
  ): string[] {
    const minimumMeaning = Math.max(this.tuning.abstainBelow, this.tuning.weakMeaning - 0.025);
    const candidates = new Map<number, string>();
    for (const key of ranked) {
      const row = best.get(key)!;
      if ((meaning.get(row) ?? -1) >= minimumMeaning) candidates.set(row, key);
    }
    if (candidates.size === 0) return [];

    const phrases = new Set<string>();
    for (let i = 1; i < terms.length; i++) {
      const phrase = `${terms[i - 1]} ${terms[i]}`;
      if (contentWords(phrase).length === 2) phrases.add(ftsPhrase(phrase));
    }
    if (phrases.size === 0) return [];

    const matching = this.db.prepare("SELECT rowid AS n FROM temp.eligible WHERE eligible MATCH ?")
      .all([...phrases].join(" OR ")) as Array<{ n: number }>;
    const matched = new Set(matching.map(({ n }) => candidates.get(n)));
    return ranked.filter(key => matched.has(key));
  }

  /**
   * How well the best few documents cover the query's content words, each
   * word weighted by how rare it is among what this asker may see (a word
   * nothing contains weighs most), and how many words nothing contains.
   */
  private signals(words: string[], top: number[], allowed: Map<number, string>, topMeaning: number | null): SearchSignals {
    if (!words.length) return { topMeaning, wordCoverage: 0, unknownWords: 0, contentWords: 0, topRelevance: null };
    const presentIn = this.db.prepare(`SELECT rowid AS n FROM fts WHERE fts MATCH ?`);
    const total = allowed.size;
    let unknown = 0;
    let weightSum = 0;
    const perDoc = new Map<number, number>(top.map((n) => [n, 0]));
    for (const word of words) {
      const rows = presentIn.all(ftsPhrase(word)) as Array<{ n: number }>;
      let df = 0;
      const hitTop: number[] = [];
      for (const { n } of rows) {
        if (allowed.has(n)) df++;
        if (perDoc.has(n)) hitTop.push(n);
      }
      if (!df) unknown++;
      const weight = Math.log((total + 1) / (df + 0.5));
      weightSum += weight;
      for (const n of hitTop) perDoc.set(n, perDoc.get(n)! + weight);
    }
    const bestCovered = Math.max(0, ...perDoc.values());
    return { topMeaning, wordCoverage: weightSum > 0 ? bestCovered / weightSum : 0, unknownWords: unknown / words.length, contentWords: words.length, topRelevance: null };
  }

  private shouldAbstain(s: SearchSignals, withMeaning: boolean): boolean {
    const t = this.tuning;
    // Independent relevance evidence may rescue a weak semantic/word match.
    // A low cross-encoder score cannot discard a strong embedding match: the
    // development set includes domain-specific UI paraphrases it misjudges.
    if (s.topRelevance !== null && s.topRelevance >= t.relevanceFloor) return false;
    if (!withMeaning || s.topMeaning === null) return s.wordCoverage < t.keywordOnlyCoverage;
    if (s.topMeaning < t.abstainBelow) return true;
    if (s.topMeaning < t.weakMeaning) {
      // Unknown terms already carry the largest weight in wordCoverage.
      // A second unknown-word veto would count them twice and reject a
      // well-covered question merely for using a new conversational verb.
      return s.wordCoverage < t.wordRescue;
    }
    return false;
  }

  close(): void {
    this.db.close();
  }
}
