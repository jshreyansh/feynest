/**
 * Today's Feynest as a subject: the real MemoryStore, the real `recall` ranking
 * (shared/recall.ts, which is what the recall tool runs with the default
 * engine), and the real launch brief. It implements only what exists today, so
 * every check that needs a later stream comes back pending, and what it does
 * run is the baseline later streams are compared with.
 */
import fs from "node:fs";
import path from "node:path";
import { MemoryStore, type MemoryPlace, type MemoryStoreOptions } from "../../../../electron/memory-store.ts";
import { buildBrief, isLearnedBy, serializeNote, type MemoryKind, type MemoryNote, type MemoryScope } from "../../../../shared/memory.ts";
import { recall, type RecallDoc } from "../../../../shared/recall.ts";
import type { Capability, Fixture, FixtureNote, SearchOptions, SearchResponse, StoreOp, StoreOpResult, StoreState, Subject } from "../contracts.ts";

/** Recall's recency weighting reads the clock; the fixtures are dated around this moment. */
export const FIXTURE_NOW = Date.parse("2026-12-02T12:00:00.000Z");

/** Mirror of api-server.ts noteRecallDoc (not exported there): how recall sees a memory note. */
export function noteRecallDoc(note: MemoryNote): RecallDoc {
  return {
    id: `memory:${note.scope}/${note.native ? `${note.native}/` : ""}${note.name}`,
    at: note.updated,
    kind: "note",
    origin: "memory",
    text: `${note.name} ${note.description} ${note.body}`,
    nodes: /^terminal:/.test(note.author) ? [note.author] : [],
    actor: note.author,
    summary: `[${note.scope}] ${note.description}`,
  };
}

/** Serialize fixture notes through the same writer used by the store. */
export function fixtureNoteFile(n: FixtureNote): string {
  if (n.raw) return n.raw;
  const note: MemoryNote = {
    name: n.name,
    scope: n.scope,
    kind: n.kind as MemoryKind,
    description: n.description,
    body: n.body,
    author: n.author,
    harness: n.harness ?? null,
    created: n.created,
    updated: n.updated,
    status: n.status as MemoryNote["status"],
    pendingReason: n.pendingReason ?? null,
    tainted: n.tainted ?? false,
    supersedes: n.supersedes ?? null,
    replacedBy: n.replacedBy ?? null,
    sources: n.sources ?? [],
    native: null,
    version: n.version ?? 1,
    strength: n.strength ?? null,
    learnedBy: isLearnedBy(n.learned_by) ? n.learned_by : null,
    evidence: n.evidence ?? [],
    appliesTo: n.applies_to ?? null,
  };
  return serializeNote(note);
}

function walk(dir: string): string[] {
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(path.join(dir, e.name)) : [path.join(dir, e.name)]));
}

export class TodaySubject implements Subject {
  readonly name: string = "today";
  readonly capabilities: ReadonlySet<Capability> = new Set<Capability>(["notes", "search", "brief"]);
  private fixture!: Fixture;
  private root!: string;
  protected memory!: MemoryStore;

  async setUp(fixture: Fixture, dir: string): Promise<void> {
    this.fixture = fixture;
    this.root = path.join(dir, "memory");
    this.memory = this.open();
    for (const n of fixture.notes) {
      const target = this.memory.dirFor(n.scope as MemoryScope, this.place(n.where));
      if (!target) throw new Error(`no ${n.scope} folder for audience ${n.where}`);
      fs.mkdirSync(target, { recursive: true });
      fs.writeFileSync(path.join(target, `${n.name}.md`), fixtureNoteFile(n));
    }
  }

  async dispose(): Promise<void> {}

  protected open(options?: MemoryStoreOptions) {
    // No git: places are given, never looked up. No Claude projects: no CLI memory in fixtures.
    return new MemoryStore(this.root, path.join(this.root, "..", "no-claude-projects"), () => null, options);
  }

  protected place(key: string): MemoryPlace {
    const a = this.fixture.world.audiences[key];
    if (!a) throw new Error(`unknown audience ${key}`);
    return { workdeskId: a.workdesk, folder: a.folder, worktree: a.worktree };
  }

  private placeOfAudience(a: SearchOptions["audience"]): MemoryPlace {
    return { workdeskId: a.workdesk, folder: a.folder, worktree: a.worktree };
  }

  /** What api-server.ts memoryNotesAt gives a terminal: its four scopes (and its folder's CLI memory, none here). */
  private visible(place: MemoryPlace): MemoryNote[] {
    return [
      ...this.memory.list("you", place),
      ...this.memory.list("workdesk", place),
      ...this.memory.list("folder", place),
      ...this.memory.list("worktree", place),
    ];
  }

  async search(query: string, opts: SearchOptions): Promise<SearchResponse> {
    if (opts.sources && !opts.sources.includes("notes")) {
      return { hits: [], abstained: true, coverage: { notes: "off", sessions: "off", reason: "today's recall has no session search" } };
    }
    // As api-server.ts recall(): active notes only, ranked with the record by shared/recall.ts.
    const notes = this.visible(this.placeOfAudience(opts.audience)).filter((n) => n.status === "active" && (!opts.kinds || opts.kinds.includes(n.kind)));
    const byId = new Map(notes.map((n) => [`memory:${n.scope}/${n.name}`, n]));
    const hits = recall(notes.map(noteRecallDoc), { text: query, limit: opts.limit ?? 10 }, FIXTURE_NOW).map((h) => {
      const n = byId.get(h.doc.id)!;
      return { doc: `note:${n.scope}/${n.name}`, source: "note" as const, scope: n.scope, kind: n.kind, status: n.status, score: h.score, why: h.why };
    });
    return { hits, abstained: hits.length === 0, coverage: { notes: "ok", sessions: "off", reason: "today's recall has no session search" } };
  }

  async brief(audience: string, opts: { cli: string; role: "manager" | "worker" }): Promise<string> {
    const place = this.place(audience);
    return buildBrief({
      harness: opts.cli,
      role: opts.role,
      lean: opts.role !== "manager",
      you: this.memory.list("you", place),
      workdesk: this.memory.list("workdesk", place),
      folder: this.memory.list("folder", place),
      worktree: this.memory.list("worktree", place),
      native: {},
      folderLabel: place.folder ? path.basename(place.folder) : null,
      worktreeLabel: place.worktree ? path.basename(place.worktree) : null,
      digest: null,
    }).text;
  }

  protected write(op: Extract<StoreOp, { op: "write" }>, expectedVersion?: number): StoreOpResult {
    const r = this.memory.write(op.scope, this.place(op.where), {
      name: op.draft.name,
      kind: op.draft.kind as MemoryKind,
      description: op.draft.description,
      body: op.draft.body,
      author: op.draft.author,
      harness: op.draft.harness ?? null,
      tainted: op.draft.tainted,
      replaces: op.draft.replaces ?? null,
    }, undefined, { expectedVersion });
    return {
      ok: r.action === "add" || r.action === "update" || r.reason === "unchanged",
      status: r.status,
      ...(r.action === "conflict" ? { conflict: true } : {}),
      ...(r.reason ? { error: r.reason } : {}),
    };
  }

  async store(op: StoreOp): Promise<StoreOpResult> {
    switch (op.op) {
      case "write":
        return this.write(op);
      case "admit":
        return { ok: this.memory.approve(op.scope, this.place(op.where), op.name) };
      case "reject": {
        // The Memory view's reject of a waiting note: it is deleted.
        const n = this.memory.get(op.scope, this.place(op.where), op.name);
        return { ok: !!n?.filePath && this.memory.actOn(n.filePath, "delete") };
      }
      case "forget":
        // The person's forget in the Memory view deletes the note's file.
        return { ok: this.memory.forget(op.scope, this.place(op.where), op.name, { delete: true }) };
      case "restart":
        this.memory = this.open();
        return { ok: true };
      case "crash-next":
        return { ok: false, error: "today's store has no crash hook" };
    }
  }

  async storeState(): Promise<StoreState> {
    const files = walk(this.root);
    const where = (file: string): string => {
      for (const key of Object.keys(this.fixture.world.audiences)) {
        for (const scope of ["workdesk", "folder", "worktree"] as const) {
          const d = this.memory.dirFor(scope, this.place(key));
          if (d && path.dirname(file) === d) return key;
        }
      }
      return "*";
    };
    return {
      notes: this.memory.all().map((n) => {
        const raw = n.filePath ? fs.readFileSync(n.filePath, "utf8") : "";
        const v = raw.match(/^version:\s*(\d+)\s*$/m);
        return { scope: n.scope, where: n.filePath ? where(n.filePath) : "*", name: n.name, status: n.status, version: v ? Number(v[1]) : null, body: n.body, replacedBy: n.replacedBy, supersedes: n.supersedes };
      }),
      files: files.map((f) => path.relative(this.root, f)),
      text: (needle: string) => files.filter((f) => fs.readFileSync(f, "utf8").includes(needle)).map((f) => path.relative(this.root, f)),
      ledger: [],
    };
  }
}

export default function create(): Subject {
  return new TodaySubject();
}
