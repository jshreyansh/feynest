import { withCuratorLock, eraseCuratorPayloads, curatorPlace } from "./memory-curator-persistence";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  claudeProjectDirName,
  isEvidenceRef,
  isLedgerEventType,
  LEDGER_BARE_KEYS,
  parseNote,
  planWrite,
  procedureProblem,
  serializeNote,
  slugify,
  supersession,
  type LedgerEvent,
  type LedgerEventType,
  type MemoryDraft,
  type MemoryNote,
  type MemoryScope,
  type WritePlan,
} from "../shared/memory";

/**
 * Feynest's memory on disk (see shared/memory.ts for what it is):
 *
 *   ~/.feynest/memory/you/                                  you
 *   ~/.feynest/memory/workdesks/<workdesk id>/              workdesk
 *   ~/.feynest/memory/folders/<repository>/                 folder
 *   ~/.feynest/memory/folders/<repository>/worktrees/<wt>/  worktree
 *   ~/.feynest/memory/.ledger/<YYYY-MM>.jsonl               what happened to each note
 *
 * Each scope folder also keeps `.history/<name>/v<version>.md` (every
 * version a write replaced), `.journal/` (a change in progress, so a crash
 * recovers to all of it) and `.lock` (one writer at a time, across
 * processes).
 *
 * A folder is a repository, so every worktree of it shares one folder
 * memory; a folder that isn't in git is its own repository. Each CLI's own
 * memory is read from where that CLI keeps it and never written.
 */

export interface MemoryPlace {
  workdeskId?: string | null;
  /** The repository's main folder (all its worktrees share it). */
  folder?: string | null;
  /** A linked worktree's own folder, when it isn't the main one. */
  worktree?: string | null;
}

export interface MemoryWriteResult {
  action: WritePlan["action"] | "conflict";
  scope: MemoryScope;
  name: string;
  status: MemoryNote["status"] | null;
  filePath: string | null;
  /** The note's version after the write (or, on a conflict, the version on disk; 0 = no such note). */
  version?: number;
  reason?: string;
  /** The note this write marked outdated; `inferred` when Feynest guessed it (no `replaces` was given). */
  replaced?: { name: string; inferred: boolean; why?: string[] };
  /** Notes this one may replace, not linked: pass `replaces` to confirm. */
  possiblyReplaces?: Array<{ name: string; description: string; why: string[] }>;
}

/** What a change to one note came to. */
export type MemoryChange =
  | { ok: true; name: string; version: number; status: MemoryNote["status"] | null }
  | { ok: false; reason: "missing" | "conflict" | "invalid" | "state" | "no-scope"; detail?: string; currentVersion?: number };

/** Who is acting and why, for the ledger, and the version they last saw. */
export interface MemoryWriteOptions {
  /** Compare-and-swap: the version the caller last read (0 = it expects no such note). A mismatch is a conflict. */
  expectedVersion?: number;
  /** Who did it; default the draft's author, or `you` for the person's actions. */
  by?: string;
  reason?: string;
  episode?: string;
  task?: string;
  /** A new note without `replaces`: guess what it corrects in the same scope (agents' remember). */
  inferReplaces?: boolean;
}

export interface MemoryStoreOptions {
  /** How long to wait for another writer's lock before giving up; default 10 s. */
  lockTimeoutMs?: number;
  /** A lock older than this whose owner can't be checked is taken as abandoned; default 30 s. */
  staleLockMs?: number;
  /** Tests: called after each file of a journalled change is in place, to simulate a crash. */
  afterJournalStep?: (step: number, file: string) => void;
}

/** Another writer held the scope's lock for too long. */
export class MemoryBusyError extends Error {
  constructor(readonly dir: string) {
    super(`memory is busy: another writer holds ${dir}`);
  }
}

const NOTE_EXT = ".md";
const HISTORY_DIR = ".history";
const JOURNAL_DIR = ".journal";
const LEDGER_DIR = ".ledger";
const LOCK_FILE = ".lock";

/** Written beside the target and renamed over it, so a reader never sees half a note. */
function writeAtomically(file: string, contents: string): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const staging = `${file}.tmp-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  fs.writeFileSync(staging, contents, { encoding: "utf-8", mode: 0o600 });
  fs.renameSync(staging, file);
}

/** A safe single path segment for a workdesk id. */
function safeSegment(value: string): string {
  return value.replace(/[^A-Za-z0-9._-]/g, "-").replace(/^\.+/, "-").slice(0, 120) || "-";
}

const sleeper = new Int32Array(new SharedArrayBuffer(4));
const sleepSync = (ms: number) => Atomics.wait(sleeper, 0, 0, ms);

function processAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === "EPERM";
  }
}

/**
 * A change to one scope's files, written down before it is made so a crash
 * part-way recovers to the whole change: each file's final contents (null
 * removes it), history to erase, ledger events to append.
 */
/** One scope's folder: where a change goes. */
interface Target {
  dir: string;
  scope: MemoryScope;
}

interface JournalEntry {
  id: string;
  files: Array<{ path: string; contents: string | null }>;
  eraseHistory?: string[];
  /** A forget: strip this note's earlier ledger events to bare ones. */
  scrubLedger?: { scope: MemoryScope; place: string; note: string };
  events: LedgerEvent[];
}

export class MemoryStore {
  private readonly repoCache = new Map<string, { folder: string; worktree: string | null }>();
  private readonly changeListeners = new Set<() => void>();
  private readonly held = new Set<string>();
  private journalSeq = 0;

  /** Called after any note is written, forgotten, approved, edited or deleted through the store. */
  onChanged(listener: () => void): () => void {
    this.changeListeners.add(listener);
    return () => this.changeListeners.delete(listener);
  }

  private changed() {
    for (const listener of this.changeListeners) {
      try {
        listener();
      } catch {
        // A listener (an engine's index) must never fail a write.
      }
    }
  }

  constructor(
    readonly root: string = path.join(os.homedir(), ".feynest", "memory"),
    private readonly claudeProjectsDir: string = path.join(os.homedir(), ".claude", "projects"),
    private readonly gitTopLevel: (cwd: string) => { top: string; common: string } | null = defaultGitTopLevel,
    private readonly options: MemoryStoreOptions = {},
  ) {}

  /**
   * Which folder and worktree a working directory belongs to: the
   * repository's main folder, and the linked worktree when `cwd` is in one.
   */
  placeOf(cwd: string): { folder: string; worktree: string | null } {
    const resolved = path.resolve(cwd);
    const cached = this.repoCache.get(resolved);
    if (cached) return cached;
    const git = this.gitTopLevel(resolved);
    let place: { folder: string; worktree: string | null };
    if (!git) {
      place = { folder: resolved, worktree: null };
    } else {
      // The common git dir is `<main>/.git` for every worktree of a repository
      // (git prints it relative to where it was asked).
      const common = path.resolve(resolved, git.common);
      const main = path.basename(common) === ".git" ? path.dirname(common) : git.top;
      place = { folder: main, worktree: path.resolve(git.top) === path.resolve(main) ? null : path.resolve(git.top) };
    }
    this.repoCache.set(resolved, place);
    return place;
  }

  dirFor(scope: MemoryScope, place: MemoryPlace): string | null {
    switch (scope) {
      case "you":
        return path.join(this.root, "you");
      case "workdesk":
        return place.workdeskId ? path.join(this.root, "workdesks", safeSegment(place.workdeskId)) : null;
      case "folder":
        return place.folder ? path.join(this.root, "folders", claudeProjectDirName(place.folder)) : null;
      case "worktree":
        return place.folder && place.worktree
          ? path.join(this.root, "folders", claudeProjectDirName(place.folder), "worktrees", claudeProjectDirName(place.worktree))
          : null;
    }
  }

  list(scope: MemoryScope, place: MemoryPlace): MemoryNote[] {
    const dir = this.dirFor(scope, place);
    return dir ? this.readScope(dir, scope) : [];
  }

  /** One note by name, or null. */
  get(scope: MemoryScope, place: MemoryPlace, name: string): MemoryNote | null {
    return this.list(scope, place).find((n) => n.name === slugify(name)) ?? null;
  }

  write(scope: MemoryScope, place: MemoryPlace, draft: MemoryDraft, now = new Date().toISOString(), opts: MemoryWriteOptions = {}): MemoryWriteResult {
    const dir = this.dirFor(scope, place);
    const name = slugify(draft.name);
    if (!dir) {
      return { action: "skip", scope, name, status: null, filePath: null, reason: `no ${scope} here` };
    }
    const result = this.withLock(dir, (): MemoryWriteResult => {
      const existing = readNotesIn(dir, scope, null);
      const current = existing.find((n) => n.name === name) ?? null;
      if (opts.expectedVersion !== undefined && (current?.version ?? 0) !== opts.expectedVersion) {
        return {
          action: "conflict",
          scope,
          name,
          status: current?.status ?? null,
          filePath: current?.filePath ?? null,
          version: current?.version ?? 0,
          reason: `the note is at version ${current?.version ?? 0}, not ${opts.expectedVersion}; read it again and retry`,
        };
      }
      const plan = planWrite(existing, scope, draft, now, { inferReplaces: opts.inferReplaces === true });
      if (plan.action === "invalid") return { action: "invalid", scope, name, status: null, filePath: null, reason: plan.reason };
      if (plan.action === "skip") {
        return {
          action: "skip",
          scope,
          name: plan.existing.name,
          status: plan.existing.status,
          filePath: plan.existing.filePath ?? null,
          version: plan.existing.version,
          reason: plan.reason,
        };
      }
      const by = opts.by ?? draft.author;
      const prev = plan.previous;
      const type: LedgerEventType =
        plan.note.status === "pending" ? "proposed" : prev && (prev.status === "active" || prev.status === "recheck") ? "edited" : "admitted";
      const events: LedgerEvent[] = [this.event(dir, plan.note, type, by, now, opts, plan.note.evidence.length ? plan.note.evidence : undefined)];
      const files = [...this.replaceFiles(prev, plan.note)];
      const guessed = plan.inferred?.replace ?? null;
      if (plan.outdated) {
        files.push(...this.replaceFiles(existing.find((n) => n.name === plan.outdated!.name) ?? null, plan.outdated));
        events.push(
          guessed
            ? this.event(dir, plan.outdated, "superseded_inferred", by, now, opts, undefined, { replacedBy: plan.note.name, confidence: guessed.confidence, why: guessed.why })
            : this.event(dir, plan.outdated, "superseded", by, now, opts, undefined, { replacedBy: plan.note.name }),
        );
      }
      this.commit(dir, { files, events });
      const suggested = plan.inferred?.suggest ?? [];
      return {
        action: plan.action,
        scope,
        name: plan.note.name,
        status: plan.note.status,
        filePath: path.join(dir, `${plan.note.name}${NOTE_EXT}`),
        version: plan.note.version,
        ...(plan.outdated ? { replaced: { name: plan.outdated.name, inferred: !!guessed, ...(guessed ? { why: guessed.why } : {}) } } : {}),
        ...(suggested.length ? { possiblyReplaces: suggested.map(({ name, description, why }) => ({ name, description, why })) } : {}),
      };
    });
    if (result.action === "add" || result.action === "update") this.changed();
    return result;
  }

  /**
   * An agent's "this is wrong now" retires a note (archived); the person's
   * forget (`delete`) erases it, its history and what the ledger said of it.
   * Returns false when there was no such note.
   */
  forget(scope: MemoryScope, place: MemoryPlace, name: string, opts: { delete?: boolean; now?: string; by?: string } = {}): boolean {
    if (opts.delete) return this.erase(scope, place, name, { now: opts.now, by: opts.by }).ok;
    const result = this.archive(scope, place, name, { now: opts.now, by: opts.by });
    // Already outdated or archived: it isn't served either way.
    return result.ok || result.reason === "state";
  }

  /** The person's yes to a note waiting for approval; what it replaces is superseded now. */
  approve(scope: MemoryScope, place: MemoryPlace, name: string, now = new Date().toISOString()): boolean {
    return this.admit(scope, place, name, { now }).ok;
  }

  /** Admits a pending note, and applies the supersession it was waiting for. */
  admit(scope: MemoryScope, place: MemoryPlace, name: string, opts: MemoryWriteOptions & { now?: string } = {}): MemoryChange {
    return this.transitionAt(this.target(scope, place), name, ["pending"], "active", "admitted", opts);
  }

  /** Discards an unapproved note while retaining a rejection event for audit. */
  reject(scope: MemoryScope, place: MemoryPlace, name: string, opts: MemoryWriteOptions & { now?: string } = {}): MemoryChange {
    return this.rejectAt(this.target(scope, place), name, opts);
  }

  /** Retired: no longer served, kept for the record. Archive is not erase. */
  archive(scope: MemoryScope, place: MemoryPlace, name: string, opts: MemoryWriteOptions & { now?: string } = {}): MemoryChange {
    return this.transitionAt(this.target(scope, place), name, ["active", "recheck", "pending"], "archived", "archived", opts);
  }

  /** Needs revalidating before it is served again. */
  markRecheck(scope: MemoryScope, place: MemoryPlace, name: string, opts: MemoryWriteOptions & { now?: string } = {}): MemoryChange {
    return this.transitionAt(this.target(scope, place), name, ["active"], "recheck", "recheck", opts);
  }

  /**
   * Back to active from outdated, archived or recheck. An outdated note
   * comes back unlinked: the note that replaced it no longer says it does.
   */
  restore(scope: MemoryScope, place: MemoryPlace, name: string, opts: MemoryWriteOptions & { now?: string } = {}): MemoryChange {
    return this.transitionAt(this.target(scope, place), name, ["outdated", "archived", "recheck"], "active", "restored", opts);
  }

  /**
   * Undoes a replacement (one Feynest guessed, or one named with `replaces`):
   * `older` is live again and `newer` no longer replaces it. Both stay;
   * the ledger records who undid it.
   */
  unsupersede(scope: MemoryScope, place: MemoryPlace, newer: string, older: string, opts: MemoryWriteOptions & { now?: string } = {}): MemoryChange {
    return this.unsupersedeAt(this.target(scope, place), newer, older, opts);
  }

  private unsupersedeAt(t: Target | null, newer: string, older: string, opts: MemoryWriteOptions & { now?: string }): MemoryChange {
    if (!t) return { ok: false, reason: "no-scope" };
    const { scope } = t;
    const old = readNote(path.join(t.dir, `${slugify(older)}${NOTE_EXT}`), scope, null);
    if (!old) return { ok: false, reason: "missing", detail: `no ${scope} note named ${slugify(older)}` };
    if (old.status !== "outdated" || old.replacedBy !== slugify(newer)) {
      return { ok: false, reason: "state", detail: `${old.name} was not replaced by ${slugify(newer)}` };
    }
    return this.transitionAt(t, old.name, ["outdated"], "active", "restored", { ...opts, expectedVersion: opts.expectedVersion ?? old.version });
  }

  /** The person's own edit: whatever they write is trusted. */
  edit(scope: MemoryScope, place: MemoryPlace, name: string, change: { description?: string; body?: string }, now = new Date().toISOString()): boolean {
    return this.editNote(scope, place, name, change, { now }).ok;
  }

  /**
   * Changes a note's description or body (a new version). With `approve`,
   * a pending note becomes active too (the person's words are trusted).
   */
  editNote(
    scope: MemoryScope,
    place: MemoryPlace,
    name: string,
    change: { description?: string; body?: string },
    opts: MemoryWriteOptions & { now?: string; approve?: boolean } = {},
  ): MemoryChange {
    return this.editAt(this.target(scope, place), name, change, opts);
  }

  private editAt(
    t: Target | null,
    name: string,
    change: { description?: string; body?: string },
    opts: MemoryWriteOptions & { now?: string; approve?: boolean },
  ): MemoryChange {
    if (!t) return { ok: false, reason: "no-scope" };
    const { dir, scope } = t;
    const now = opts.now ?? new Date().toISOString();
    const result = this.withLock(dir, (): MemoryChange => {
      const existing = readNotesIn(dir, scope, null);
      const note = existing.find((n) => n.name === slugify(name));
      if (!note) return { ok: false, reason: "missing" };
      const conflict = this.checkVersion(note, opts.expectedVersion);
      if (conflict) return conflict;
      const description = change.description?.replace(/[\r\n]+/g, " ").trim() || note.description;
      const body = change.body !== undefined ? change.body.trim() : note.body;
      if (note.kind === "procedure" && body !== note.body) {
        const problem = procedureProblem(body);
        if (problem) return { ok: false, reason: "invalid", detail: problem };
      }
      const contentChanged = description !== note.description || body !== note.body;
      const admitting = opts.approve === true && note.status === "pending";
      const next: MemoryNote = {
        ...note,
        description,
        body,
        version: note.version + (contentChanged ? 1 : 0),
        strength: note.kind === "procedure" && contentChanged ? "provisional" : note.strength,
        status: admitting ? "active" : note.status,
        pendingReason: admitting ? null : note.pendingReason,
        updated: now,
      };
      if (!contentChanged && !admitting) return { ok: true, name: note.name, version: note.version, status: note.status };
      const by = opts.by ?? "you";
      const events: LedgerEvent[] = [];
      if (contentChanged) events.push(this.event(dir, next, "edited", by, now, opts));
      if (admitting) events.push(this.event(dir, next, "admitted", by, now, opts));
      const files = [...this.replaceFiles(note, next)];
      const outdated = admitting ? supersession(existing, next, now) : null;
      if (outdated) {
        files.push(...this.replaceFiles(existing.find((n) => n.name === outdated.name) ?? null, outdated));
        events.push(this.event(dir, outdated, "superseded", by, now, opts, undefined, { replacedBy: next.name }));
      }
      this.commit(dir, { files, events });
      return { ok: true, name: next.name, version: next.version, status: next.status };
    });
    if (result.ok) this.changed();
    return result;
  }

  /** A note's earlier versions, oldest first. */
  history(scope: MemoryScope, place: MemoryPlace, name: string): Array<{ version: number; note: MemoryNote }> {
    const dir = this.dirFor(scope, place);
    return dir ? this.historyIn(dir, scope, slugify(name)) : [];
  }

  private historyIn(dir: string, scope: MemoryScope, name: string): Array<{ version: number; note: MemoryNote }> {
    const hdir = path.join(dir, HISTORY_DIR, name);
    let files: string[];
    try {
      files = fs.readdirSync(hdir);
    } catch {
      return [];
    }
    const out: Array<{ version: number; note: MemoryNote }> = [];
    for (const file of files) {
      const m = file.match(/^v(\d+)\.md$/);
      if (!m) continue;
      const note = readNote(path.join(hdir, file), scope, null);
      if (note) out.push({ version: Number(m[1]), note });
    }
    return out.sort((a, b) => a.version - b.version);
  }

  /**
   * Brings back an earlier version's description and body as a new version
   * (the current one goes to history like any overwrite). Status is kept.
   */
  restoreVersion(scope: MemoryScope, place: MemoryPlace, name: string, version: number, opts: MemoryWriteOptions & { now?: string } = {}): MemoryChange {
    return this.restoreVersionAt(this.target(scope, place), name, version, opts);
  }

  private restoreVersionAt(t: Target | null, name: string, version: number, opts: MemoryWriteOptions & { now?: string }): MemoryChange {
    if (!t) return { ok: false, reason: "no-scope" };
    const { dir, scope } = t;
    const now = opts.now ?? new Date().toISOString();
    const result = this.withLock(dir, (): MemoryChange => {
      const note = readNote(path.join(dir, `${slugify(name)}${NOTE_EXT}`), scope, null);
      if (!note) return { ok: false, reason: "missing" };
      const conflict = this.checkVersion(note, opts.expectedVersion);
      if (conflict) return conflict;
      const old = readNote(path.join(dir, HISTORY_DIR, note.name, `v${version}${NOTE_EXT}`), scope, null);
      if (!old) return { ok: false, reason: "missing", detail: `no version ${version} of ${note.name}` };
      const next: MemoryNote = {
        ...note,
        description: old.description,
        body: old.body,
        kind: old.kind,
        strength: old.kind === "procedure" ? "provisional" : null,
        appliesTo: old.appliesTo,
        evidence: old.evidence,
        version: note.version + 1,
        updated: now,
      };
      this.commit(dir, {
        files: this.replaceFiles(note, next),
        events: [this.event(dir, next, "restored", opts.by ?? "you", now, opts, undefined, { fromVersion: version })],
      });
      return { ok: true, name: next.name, version: next.version, status: next.status };
    });
    if (result.ok) this.changed();
    return result;
  }

  /**
   * Forget: erases the note, its history and what the ledger said about it,
   * leaving only bare events (that something happened, and when) and one
   * bare `forgotten` event.
   */
  erase(scope: MemoryScope, place: MemoryPlace, name: string, opts: { now?: string; by?: string } = {}): MemoryChange {
    return this.eraseAt(this.target(scope, place), name, opts);
  }

  private eraseAt(t: Target | null, name: string, opts: { now?: string; by?: string }): MemoryChange {
    return withCuratorLock(this.root, () => this.eraseLocked(t, name, opts));
  }
  private eraseLocked(t: Target | null, name: string, opts: { now?: string; by?: string }): MemoryChange {
    if (!t) return { ok: false, reason: "no-scope" };
    const { dir, scope } = t;
    const slug = slugify(name);
    const now = opts.now ?? new Date().toISOString();
    const result = this.withLock(dir, (): MemoryChange => {
      const file = path.join(dir, `${slug}${NOTE_EXT}`);
      const note = readNote(file, scope, null);
      const hasHistory = fs.existsSync(path.join(dir, HISTORY_DIR, slug));
      if (!note && !hasHistory) return { ok: false, reason: "missing" };
      const version = note?.version ?? 0;
      const placeKey = this.placeKey(dir);
      const forgotten: LedgerEvent = { at: now, type: "forgotten", scope, note: slug, version, by: opts.by ?? "you", place: placeKey };
      this.scrubCurator(forgotten, [...(note?.evidence ?? []), ...this.historyIn(dir, scope, slug).flatMap(v => v.note.evidence)]);
      this.commit(dir, {
        files: [{ path: `${slug}${NOTE_EXT}`, contents: null }],
        eraseHistory: [slug],
        scrubLedger: { scope, place: placeKey, note: slug },
        events: [forgotten],
      });
      return { ok: true, name: slug, version, status: null };
    });
    if (result.ok) this.changed();
    return result;
  }

  /** Records a ledger event about a note (served, applied, outcome, auto-enabled…). */
  recordEvent(scope: MemoryScope, place: MemoryPlace, event: Omit<LedgerEvent, "scope" | "place" | "at"> & { at?: string }, opts: { servedProcedureVersion?: number } = {}): boolean {
    const dir = this.dirFor(scope, place);
    if (!dir || !isLedgerEventType(event.type)) return false;
    if (event.evidence?.some((ref) => !isEvidenceRef(ref))) return false;
    const name = slugify(event.note);
    return this.withLock(dir, () => {
      // Erase uses this same lock. An event written before erase is scrubbed;
      // one arriving after erase must not put the deleted payload back.
      const current = readNote(path.join(dir, `${name}${NOTE_EXT}`), scope, null);
      if (!current) return false;
      // A concurrent edit, withdrawal or forget must not serve a stale procedure.
      if (opts.servedProcedureVersion !== undefined && (event.type !== "served" || current.kind !== "procedure" ||
        current.version !== opts.servedProcedureVersion || current.version !== event.version || current.status !== "active" ||
        current.tainted || current.replacedBy)) return false;
      this.appendEvents([{ ...event, at: event.at ?? new Date().toISOString(), scope, place: this.placeKey(dir), note: name }]);
      return true;
    });
  }

  /** Internal feedback transaction. Only main-process evidence adapters call outcome.
   * Receipt, audience and version checks share the scope lock with forget/edit.
   */
  procedureFeedback(scope: MemoryScope, place: MemoryPlace, input: {
    name: string; version: number; receipt: string; terminal: string; task: string; attempt: string;
    type: "applied" | "outcome"; ok?: boolean; evidence?: string[];
  }, now = new Date().toISOString()): MemoryChange {
    const dir = this.dirFor(scope, place);
    if (!dir) return { ok: false, reason: "no-scope" };
    const result = this.withLock(dir, (): MemoryChange => {
      const note = readNote(path.join(dir, `${slugify(input.name)}${NOTE_EXT}`), scope, null);
      if (!note) return { ok: false, reason: "missing" };
      const conflict = this.checkVersion(note, input.version);
      if (conflict) return conflict;
      if (note.kind !== "procedure" || note.tainted || note.replacedBy ||
        !["active", "recheck"].includes(note.status)) return { ok: false, reason: "state" };
      const audience = { workdeskId: place.workdeskId ?? null, folder: place.folder ?? null, worktree: place.worktree ?? null };
      const ledger = this.readLedger().filter(e => e.scope === scope && e.place === this.placeKey(dir) &&
        e.note === note.name && e.version === input.version);
      const served = ledger.find(e => e.type === "served" && e.detail?.receipt === input.receipt && e.by === `terminal:${input.terminal}` &&
        e.detail?.surface === "get_procedure" && JSON.stringify(e.detail.audience) === JSON.stringify(audience));
      if (!served) return { ok: false, reason: "invalid", detail: "no matching served receipt for this audience/version" };
      const sameUse = (e: LedgerEvent) => e.task === input.task && e.detail?.attempt === input.attempt &&
        JSON.stringify(e.detail.audience) === JSON.stringify(audience);
      if (ledger.some(e => e.type === "applied" && e.detail?.receipt === input.receipt && !sameUse(e))) return { ok: false, reason: "invalid", detail: "receipt already belongs to another task try" };
      const applied = ledger.find(e => e.type === "applied" && sameUse(e));
      if (input.type === "outcome" && (!applied || typeof input.ok !== "boolean" ||
        !input.evidence?.length || input.evidence.some(ref => !isEvidenceRef(ref)))) {
        return { ok: false, reason: "invalid", detail: "outcome requires an applied use and observed evidence" };
      }
      if (ledger.some(e => e.type === input.type && sameUse(e) &&
        (input.type !== "outcome" || input.ok === true || e.detail?.ok === false))) return { ok: true, name: note.name, version: note.version, status: note.status };
      if (input.type === "applied" && note.status !== "active") return { ok: false, reason: "state" };
      const event = this.event(dir, note, input.type, input.type === "applied" ? `terminal:${input.terminal}` : "feynest", now,
        { task: input.task }, input.evidence, { receipt: input.receipt, attempt: input.attempt, audience,
          verified: input.type === "outcome", ...(input.type === "outcome" ? { ok: input.ok } : {}) });
      const failed = input.type === "outcome" && input.ok === false && note.status === "active";
      const next = failed ? { ...note, status: "recheck" as const, updated: now } : note;
      const events = [event];
      if (failed) events.push(this.event(dir, next, "recheck", "feynest", now,
        { task: input.task, reason: "verified procedure failure" }, input.evidence, { receipt: input.receipt, attempt: input.attempt }));
      this.commit(dir, { files: failed ? this.replaceFiles(note, next) : [], events });
      return { ok: true, name: note.name, version: note.version, status: next.status };
    });
    if (result.ok && result.status === "recheck") this.changed();
    return result;
  }

  /** The ledger's events, oldest first: one month (`YYYY-MM`), or all of it. */
  readLedger(month?: string): LedgerEvent[] {
    const dir = path.join(this.root, LEDGER_DIR);
    let files: string[];
    try {
      files = fs.readdirSync(dir).filter((f) => /^\d{4}-\d{2}\.jsonl$/.test(f) && (!month || f === `${month}.jsonl`)).sort();
    } catch {
      return [];
    }
    const out: LedgerEvent[] = [];
    for (const file of files) {
      for (const line of fs.readFileSync(path.join(dir, file), "utf-8").split("\n")) {
        if (!line.trim()) continue;
        try {
          out.push(JSON.parse(line) as LedgerEvent);
        } catch {
          // A torn last line from a crash mid-append; the rest stands.
        }
      }
    }
    return out;
  }

  /** Every note waiting for the person's approval, in every scope Feynest has. */
  pending(): MemoryNote[] {
    return this.all().filter((note) => note.status === "pending");
  }

  /** Every note in Feynest's memory, any status, every workdesk, folder and worktree; newest first. */
  all(): MemoryNote[] {
    const out: MemoryNote[] = [];
    const walk = (dir: string, scope: MemoryScope) => {
      for (const note of this.readScope(dir, scope)) out.push(note);
    };
    walk(path.join(this.root, "you"), "you");
    for (const sub of listDirs(path.join(this.root, "workdesks"))) walk(sub, "workdesk");
    for (const folder of listDirs(path.join(this.root, "folders"))) {
      walk(folder, "folder");
      for (const wt of listDirs(path.join(folder, "worktrees"))) walk(wt, "worktree");
    }
    return out.sort((a, b) => b.updated.localeCompare(a.updated));
  }

  /**
   * A note of Feynest's by its file, for the person's actions in the Memory
   * view. Null for anything outside Feynest's memory folder, or in its own
   * bookkeeping (history, journal, ledger), so a path from the renderer
   * can't reach any other file.
   */
  noteAt(filePath: string): MemoryNote | null {
    const located = this.locate(filePath);
    return located ? readNote(located.file, located.scope, null) : null;
  }

  private locate(filePath: string): { file: string; dir: string; scope: MemoryScope } | null {
    const resolved = path.resolve(filePath);
    const rel = path.relative(this.root, resolved);
    if (!rel || rel.startsWith("..") || path.isAbsolute(rel) || !resolved.endsWith(NOTE_EXT)) return null;
    if (rel.split(path.sep).some((part) => part.startsWith("."))) return null;
    const scope: MemoryScope = rel.startsWith(`you${path.sep}`)
      ? "you"
      : rel.startsWith(`workdesks${path.sep}`)
        ? "workdesk"
        : rel.includes(`${path.sep}worktrees${path.sep}`)
          ? "worktree"
          : "folder";
    return { file: resolved, dir: path.dirname(resolved), scope };
  }

  /** The person's action on one of Feynest's notes, by its file. */
  actOn(filePath: string, action: "approve" | "restore" | "forget" | "delete" | { description?: string; body?: string }, now = new Date().toISOString()): boolean {
    return this.actOnNote(filePath, action, { now }).ok;
  }

  /**
   * The person's action, with the version they were looking at: approve,
   * restore (from outdated, archived or recheck), forget (retire: archived),
   * delete (erase), or an edit (which approves too).
   */
  actOnNote(
    filePath: string,
    action: "approve" | "reject" | "restore" | "forget" | "delete" | { description?: string; body?: string },
    opts: { now?: string; expectedVersion?: number } = {},
  ): MemoryChange {
    const located = this.locate(filePath);
    const note = located ? readNote(located.file, located.scope, null) : null;
    if (!located || !note) return { ok: false, reason: "missing" };
    const t: Target = { dir: located.dir, scope: located.scope };
    const o = { now: opts.now, by: "you", expectedVersion: opts.expectedVersion };
    switch (action) {
      case "approve":
        return this.transitionAt(t, note.name, ["pending"], "active", "admitted", o);
      case "reject":
        return this.rejectAt(t, note.name, o);
      case "restore":
        return this.transitionAt(t, note.name, ["outdated", "archived", "recheck"], "active", "restored", o);
      case "forget":
        return this.transitionAt(t, note.name, ["active", "recheck", "pending"], "archived", "archived", o);
      case "delete":
        if (opts.expectedVersion !== undefined && opts.expectedVersion !== note.version) return this.checkVersion(note, opts.expectedVersion)!;
        return this.eraseAt(t, note.name, o);
      default:
        return this.editAt(t, note.name, action, { ...o, approve: true });
    }
  }

  /**
   * The person's Keep on an outdated note (the Memory view): the note that
   * replaced it no longer does, and both are current. Only for a note that
   * was superseded; the same path as `unsupersede`.
   */
  keepAt(filePath: string, opts: { now?: string; expectedVersion?: number } = {}): MemoryChange {
    const located = this.locate(filePath);
    const note = located ? readNote(located.file, located.scope, null) : null;
    if (!located || !note) return { ok: false, reason: "missing" };
    if (note.status !== "outdated" || !note.replacedBy) return { ok: false, reason: "state", detail: `${note.name} was not replaced` };
    return this.unsupersedeAt({ dir: located.dir, scope: located.scope }, note.replacedBy, note.name, { now: opts.now, by: "you", expectedVersion: opts.expectedVersion });
  }

  /** The person's restore of an earlier version, by the note's file: a new version, nothing deleted. */
  restoreVersionAtFile(filePath: string, version: number, opts: { now?: string; expectedVersion?: number } = {}): MemoryChange {
    const located = this.locate(filePath);
    const note = located ? readNote(located.file, located.scope, null) : null;
    if (!located || !note) return { ok: false, reason: "missing" };
    return this.restoreVersionAt({ dir: located.dir, scope: located.scope }, note.name, version, { now: opts.now, by: "you", expectedVersion: opts.expectedVersion });
  }

  /**
   * What the Memory view shows about one note, read-only: its earlier
   * versions (newest first) and what the ledger says happened to it.
   */
  detailAt(filePath: string): { note: MemoryNote; versions: Array<{ version: number; description: string; body: string; updated: string; author: string }>; events: LedgerEvent[] } | null {
    const located = this.locate(filePath);
    const note = located ? readNote(located.file, located.scope, null) : null;
    if (!located || !note) return null;
    const place = this.placeKey(located.dir);
    const versions = this.historyIn(located.dir, located.scope, note.name)
      .filter((v) => v.version < note.version)
      .reverse()
      .map((v) => ({ version: v.version, description: v.note.description, body: v.note.body, updated: v.note.updated, author: v.note.author }));
    const events = this.readLedger().filter((e) => e.scope === located.scope && e.note === note.name && (e.place === undefined || e.place === place));
    return { note, versions, events };
  }

  /**
   * How often each note was given to an agent or verified, from the ledger,
   * keyed by its file. One read of the ledger for the whole list.
   */
  usageOf(notes: readonly MemoryNote[]): Record<string, { served: number; lastServed: string | null; verified: number; worked: number }> {
    const wanted = new Map<string, string>();
    for (const n of notes) {
      if (!n.filePath) continue;
      const located = this.locate(n.filePath);
      if (located) wanted.set(`${located.scope}|${this.placeKey(located.dir)}|${n.name}`, n.filePath);
    }
    const out: Record<string, { served: number; lastServed: string | null; verified: number; worked: number }> = {};
    if (wanted.size === 0) return out;
    for (const e of this.readLedger()) {
      if (e.type !== "served" && e.type !== "outcome") continue;
      const file = wanted.get(`${e.scope}|${e.place ?? ""}|${e.note}`);
      if (!file) continue;
      const u = (out[file] ??= { served: 0, lastServed: null, verified: 0, worked: 0 });
      if (e.type === "served") {
        u.served += 1;
        if (!u.lastServed || e.at > u.lastServed) u.lastServed = e.at;
      } else if (e.detail?.verified === true) {
        u.verified += 1;
        if (e.detail.ok === true) u.worked += 1;
      }
    }
    return out;
  }

  /**
   * Claude Code's own memory for a folder, read-only. Claude keeps one per
   * repository, under the main folder's name, shared by its worktrees.
   */
  claudeMemory(folder: string): MemoryNote[] {
    const dir = path.join(this.claudeProjectsDir, claudeProjectDirName(folder), "memory");
    return readNotesIn(dir, "folder", "claude-memory");
  }

  /** The folder Claude Code reads its memory from, for showing where it lives. */
  claudeMemoryDir(folder: string): string {
    return path.join(this.claudeProjectsDir, claudeProjectDirName(folder), "memory");
  }

  // -------------------------------------------------------------------------
  // Status changes, history, the journal, the ledger, the lock

  private rejectAt(t: Target | null, name: string, opts: MemoryWriteOptions & { now?: string }): MemoryChange {
    if (!t) return { ok: false, reason: "no-scope" };
    const { dir, scope } = t;
    const slug = slugify(name);
    const filename = `${slug}${NOTE_EXT}`;
    const now = opts.now ?? new Date().toISOString();
    const result = this.withLock(dir, (): MemoryChange => {
      const note = readNote(path.join(dir, filename), scope, null);
      if (!note) return { ok: false, reason: "missing" };
      const conflict = this.checkVersion(note, opts.expectedVersion);
      if (conflict) return conflict;
      if (note.status !== "pending") return { ok: false, reason: "state", detail: `${slug} is ${note.status}` };

      const history = this.historyIn(dir, scope, slug);
      // Older versions of the store could replace a current note in place with
      // a pending edit. Rejecting that draft should bring back the prior note.
      const previous = [...history].reverse().find((entry) => entry.note.status !== "pending")?.note;
      const restored = previous ? { ...previous, version: note.version + 1 } : null;
      const files: JournalEntry["files"] = [{ path: filename, contents: restored ? serializeNote(restored) : null }];
      for (const entry of history) {
        if (entry.note.status === "pending") files.push({ path: path.join(HISTORY_DIR, slug, `v${entry.version}${NOTE_EXT}`), contents: null });
      }
      const by = opts.by ?? "you";
      const events = [this.event(dir, note, "rejected", by, now, opts)];
      if (restored) events.push(this.event(dir, restored, "restored", by, now, opts));
      this.commit(dir, { files, events });
      return { ok: true, name: slug, version: restored?.version ?? note.version, status: restored?.status ?? null };
    });
    if (result.ok) this.changed();
    return result;
  }

  private transitionAt(
    t: Target | null,
    name: string,
    from: readonly MemoryNote["status"][],
    to: MemoryNote["status"],
    type: LedgerEventType,
    opts: MemoryWriteOptions & { now?: string },
  ): MemoryChange {
    if (!t) return { ok: false, reason: "no-scope" };
    const { dir, scope } = t;
    const now = opts.now ?? new Date().toISOString();
    const result = this.withLock(dir, (): MemoryChange => {
      const existing = readNotesIn(dir, scope, null);
      const note = existing.find((n) => n.name === slugify(name));
      if (!note) return { ok: false, reason: "missing" };
      const conflict = this.checkVersion(note, opts.expectedVersion);
      if (conflict) return conflict;
      if (!from.includes(note.status)) return { ok: false, reason: "state", detail: `${note.name} is ${note.status}` };
      const unlinking = type === "restored" && note.status === "outdated" && note.replacedBy ? note.replacedBy : null;
      const next: MemoryNote = {
        ...note,
        status: to,
        pendingReason: to === "pending" ? note.pendingReason : null,
        ...(unlinking ? { replacedBy: null } : {}),
        updated: now,
      };
      const by = opts.by ?? "you";
      const files = [...this.replaceFiles(note, next)];
      const events = [this.event(dir, next, type, by, now, opts, undefined, unlinking ? { undid: "superseded", replacedBy: unlinking } : undefined)];
      const replacer = unlinking ? existing.find((n) => n.name === unlinking && n.supersedes === note.name) : null;
      if (replacer) files.push(...this.replaceFiles(replacer, { ...replacer, supersedes: null, updated: now }));
      const outdated = type === "admitted" ? supersession(existing, next, now) : null;
      if (outdated) {
        files.push(...this.replaceFiles(existing.find((n) => n.name === outdated.name) ?? null, outdated));
        events.push(this.event(dir, outdated, "superseded", by, now, opts, undefined, { replacedBy: next.name }));
      }
      this.commit(dir, { files, events });
      return { ok: true, name: next.name, version: next.version, status: next.status };
    });
    if (result.ok) this.changed();
    return result;
  }

  private checkVersion(note: MemoryNote, expected: number | undefined): MemoryChange | null {
    if (expected === undefined || note.version === expected) return null;
    return {
      ok: false,
      reason: "conflict",
      currentVersion: note.version,
      detail: `${note.name} is at version ${note.version}, not ${expected}; read it again and retry`,
    };
  }

  /** The files that put `next` in place of `prev`: the old file copied to history first. */
  private replaceFiles(prev: MemoryNote | null, next: MemoryNote): JournalEntry["files"] {
    const files: JournalEntry["files"] = [];
    if (prev?.filePath) {
      try {
        const raw = fs.readFileSync(prev.filePath, "utf-8");
        files.push({ path: path.join(HISTORY_DIR, prev.name, `v${prev.version}${NOTE_EXT}`), contents: raw });
      } catch {
        // Gone since it was read: nothing to keep.
      }
    }
    files.push({ path: `${next.name}${NOTE_EXT}`, contents: serializeNote(next) });
    return files;
  }

  private event(
    dir: string,
    note: MemoryNote,
    type: LedgerEventType,
    by: string,
    at: string,
    opts: MemoryWriteOptions,
    evidence?: string[],
    detail?: Record<string, unknown>,
  ): LedgerEvent {
    return {
      at,
      type,
      scope: note.scope,
      note: note.name,
      version: note.version,
      by,
      ...(opts.reason ? { reason: opts.reason } : {}),
      ...(opts.episode ? { episode: opts.episode } : {}),
      ...(opts.task ? { task: opts.task } : {}),
      ...(evidence?.length ? { evidence } : {}),
      ...(detail ? { detail } : {}),
      place: this.placeKey(dir),
    };
  }

  private scrubCurator(event: LedgerEvent, evidence: readonly string[] = []) {
    eraseCuratorPayloads(this.root, event, evidence, (scope, place) => {
      const dir = this.dirFor(scope as MemoryScope, place);
      return dir ? curatorPlace(this.root, dir) : null;
    });
  }

  /** A scope's folder relative to the memory root, with `/` separators. */
  private placeKey(dir: string): string {
    return path.relative(this.root, dir).split(path.sep).join("/");
  }

  private target(scope: MemoryScope, place: MemoryPlace): Target | null {
    const dir = this.dirFor(scope, place);
    return dir ? { dir, scope } : null;
  }

  /** Reads a scope's notes, first finishing any change a crash interrupted. */
  private readScope(dir: string, scope: MemoryScope): MemoryNote[] {
    if (this.hasJournal(dir) && fs.existsSync(dir)) this.withLock(dir, () => undefined);
    return readNotesIn(dir, scope, null);
  }

  private hasJournal(dir: string): boolean {
    try {
      return fs.readdirSync(path.join(dir, JOURNAL_DIR)).some((f) => f.endsWith(".json"));
    } catch {
      return false;
    }
  }

  /** Writes the journal entry, makes the change, then drops the entry. */
  private commit(dir: string, change: Omit<JournalEntry, "id">): void {
    const entry: JournalEntry = { id: `${Date.now()}-${process.pid}-${++this.journalSeq}`, ...change };
    const journal = path.join(dir, JOURNAL_DIR, `${entry.id}.json`);
    writeAtomically(journal, JSON.stringify(entry));
    this.apply(dir, entry, false);
    fs.rmSync(journal, { force: true });
  }

  /** Puts a journal entry's change in place. Idempotent, so a replay after a crash is safe. */
  private apply(dir: string, entry: JournalEntry, replay: boolean): void {
    let step = 0;
    for (const file of entry.files) {
      const target = path.join(dir, file.path);
      if (file.contents === null) fs.rmSync(target, { force: true });
      else writeAtomically(target, file.contents);
      this.options.afterJournalStep?.(++step, file.path);
    }
    for (const name of entry.eraseHistory ?? []) fs.rmSync(path.join(dir, HISTORY_DIR, name), { recursive: true, force: true });
    if (entry.scrubLedger) {
      const forgotten = entry.events.find(e => e.type === "forgotten");
      if (forgotten) this.scrubCurator(forgotten);
      this.scrubLedger(entry.scrubLedger);
    }
    this.appendEvents(entry.events, replay);
  }

  /** Finishes every change a crash left half-made in this scope. Caller holds the lock. */
  private recover(dir: string): void {
    const jdir = path.join(dir, JOURNAL_DIR);
    let files: string[];
    try {
      files = fs.readdirSync(jdir).filter((f) => f.endsWith(".json")).sort();
    } catch {
      return;
    }
    for (const file of files) {
      const full = path.join(jdir, file);
      let entry: JournalEntry;
      try {
        entry = JSON.parse(fs.readFileSync(full, "utf-8")) as JournalEntry;
      } catch {
        // Written atomically, so a torn entry means it was never committed: nothing was changed yet.
        fs.rmSync(full, { force: true });
        continue;
      }
      this.apply(dir, entry, true);
      fs.rmSync(full, { force: true });
    }
  }

  private appendEvents(events: readonly LedgerEvent[], dedupe = false): void {
    if (events.length === 0) return;
    const ldir = path.join(this.root, LEDGER_DIR);
    fs.mkdirSync(ldir, { recursive: true });
    this.withLock(ldir, () => {
      const byMonth = new Map<string, string[]>();
      for (const event of events) {
        const month = event.at.slice(0, 7);
        const line = JSON.stringify(event);
        const lines = byMonth.get(month) ?? [];
        lines.push(line);
        byMonth.set(month, lines);
      }
      for (const [month, lines] of byMonth) {
        const file = path.join(ldir, `${month}.jsonl`);
        let keep = lines;
        if (dedupe) {
          let have = "";
          try {
            have = fs.readFileSync(file, "utf-8");
          } catch {
            have = "";
          }
          const present = new Set(have.split("\n"));
          keep = lines.filter((l) => !present.has(l));
        }
        if (keep.length) fs.appendFileSync(file, `${keep.join("\n")}\n`, { encoding: "utf-8", mode: 0o600 });
      }
    });
  }

  /** A forgotten note's earlier events keep only that they happened. */
  private scrubLedger(target: { scope: MemoryScope; place: string; note: string }): void {
    const ldir = path.join(this.root, LEDGER_DIR);
    if (!fs.existsSync(ldir)) return;
    this.withLock(ldir, () => {
      for (const file of fs.readdirSync(ldir).filter((f) => f.endsWith(".jsonl"))) {
        const full = path.join(ldir, file);
        const lines = fs.readFileSync(full, "utf-8").split("\n");
        let touched = false;
        const out = lines.map((line) => {
          if (!line.trim()) return line;
          let event: LedgerEvent;
          try {
            event = JSON.parse(line) as LedgerEvent;
          } catch {
            return line;
          }
          if (event.scope !== target.scope || event.note !== target.note || event.place !== target.place) return line;
          const bare: Record<string, unknown> = {};
          for (const key of LEDGER_BARE_KEYS) if (event[key] !== undefined) bare[key] = event[key];
          const next = JSON.stringify(bare);
          if (next !== line) touched = true;
          return next;
        });
        if (touched) writeAtomically(full, out.join("\n"));
      }
    });
  }

  /**
   * One writer per scope, across processes: an exclusive lock file. A lock
   * whose owner has died, or that is older than `staleLockMs` with an owner
   * that can't be checked, is taken over. Under the lock, any change a crash
   * interrupted is finished first.
   */
  private withLock<T>(dir: string, fn: () => T): T {
    if (this.held.has(dir)) return fn();
    fs.mkdirSync(dir, { recursive: true });
    const lock = path.join(dir, LOCK_FILE);
    const deadline = Date.now() + (this.options.lockTimeoutMs ?? 10_000);
    const stale = this.options.staleLockMs ?? 30_000;
    for (;;) {
      try {
        const fd = fs.openSync(lock, "wx", 0o600);
        fs.writeSync(fd, JSON.stringify({ pid: process.pid, at: new Date().toISOString() }));
        fs.closeSync(fd);
        break;
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code !== "EEXIST") throw err;
      }
      if (this.lockAbandoned(lock, stale)) {
        // Rename first, so two takers can't both remove a lock one of them has just made.
        const grave = `${lock}.stale-${process.pid}-${Math.random().toString(36).slice(2, 8)}`;
        try {
          fs.renameSync(lock, grave);
          fs.rmSync(grave, { force: true });
        } catch {
          // Someone else took it over first.
        }
        continue;
      }
      if (Date.now() > deadline) throw new MemoryBusyError(dir);
      sleepSync(5 + Math.floor(Math.random() * 10));
    }
    this.held.add(dir);
    try {
      if (path.basename(dir) !== LEDGER_DIR) this.recover(dir);
      return fn();
    } finally {
      this.held.delete(dir);
      fs.rmSync(lock, { force: true });
    }
  }

  private lockAbandoned(lock: string, staleMs: number): boolean {
    try {
      const text = fs.readFileSync(lock, "utf-8");
      const owner = JSON.parse(text) as { pid?: number };
      if (typeof owner.pid === "number") return owner.pid !== process.pid && !processAlive(owner.pid);
    } catch {
      // Being written right now, or unreadable: fall back to its age.
    }
    try {
      return Date.now() - fs.statSync(lock).mtimeMs > staleMs;
    } catch {
      return false;
    }
  }
}

function listDirs(dir: string): string[] {
  try {
    return fs
      .readdirSync(dir, { withFileTypes: true })
      .filter((e) => e.isDirectory())
      .map((e) => path.join(dir, e.name));
  } catch {
    return [];
  }
}

function readNote(file: string, scope: MemoryScope, native: string | null): MemoryNote | null {
  let text: string;
  let mtime: string;
  try {
    text = fs.readFileSync(file, "utf-8");
    mtime = fs.statSync(file).mtime.toISOString();
  } catch {
    return null;
  }
  const note = parseNote(text, { scope, fileName: path.basename(file), mtime, native });
  if (!note) return null;
  // A CLI's own note dates from when it was last written, whatever it says.
  if (native) note.updated = mtime;
  return { ...note, filePath: file };
}

function readNotesIn(dir: string, scope: MemoryScope, native: string | null): MemoryNote[] {
  let names: string[];
  try {
    names = fs.readdirSync(dir);
  } catch {
    return [];
  }
  const out: MemoryNote[] = [];
  for (const name of names) {
    if (!name.endsWith(NOTE_EXT) || name.toUpperCase() === "MEMORY.MD") continue;
    const note = readNote(path.join(dir, name), scope, native);
    if (note) out.push(note);
  }
  return out;
}

function defaultGitTopLevel(cwd: string): { top: string; common: string } | null {
  try {
    const out = execFileSync("git", ["rev-parse", "--show-toplevel", "--git-common-dir"], {
      cwd,
      encoding: "utf8",
      timeout: 5_000,
      stdio: ["ignore", "pipe", "ignore"],
    })
      .trim()
      .split("\n");
    if (out.length < 2) return null;
    return { top: out[0], common: out[1] };
  } catch {
    return null;
  }
}
