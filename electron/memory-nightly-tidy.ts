import fs from "node:fs";
import path from "node:path";
import { createHash, randomUUID } from "node:crypto";
import type { CuratorNightlyConfig, CuratorNightlyState, CuratorTidyDiff } from "../shared/curator";
import type { MemoryNote, MemoryScope } from "../shared/memory";
import type { MemoryStore } from "./memory-store";
export interface MemoryNightlyTidyDeps {
  file: string;
  store: MemoryStore;
  places: () => Array<{ workdeskId: string | null; folder: string | null; worktree: string | null }>;
  idle?: () => boolean;
  now?: () => Date;
  onChange?: () => void;
}
interface StoredTidyDiff extends CuratorTidyDiff {
  proposalKey?: string;
  targetVersion?: number;
  targetUpdated?: string;
  secondaryVersion?: number;
  backup?: { targetBody: string; targetDescription: string; secondaryWasActive?: boolean };
}
const normalize = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
const stop = new Set(["the", "and", "for", "with", "from", "that", "this", "are", "was", "use", "to", "of", "in", "a", "an", "is"]);
const tokens = (s: string) => normalize(s).split(" ").filter(w => w.length > 2 && !stop.has(w)).map(w => w.replace(/(ing|ed|s)$/, ""));
const dateKey = (d: Date) => `${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()}`;
const publicDiff = ({ backup: _backup, ...diff }: StoredTidyDiff): CuratorTidyDiff => ({ ...diff });
export class MemoryNightlyTidyService {
  private config: CuratorNightlyConfig = { enabled: false, hour: 3, lastRunAt: null, lastSummary: null };
  private diffs: StoredTidyDiff[] = [];
  private suppressedKeys = new Set<string>();
  private timer?: ReturnType<typeof setInterval>;
  constructor(private readonly deps: MemoryNightlyTidyDeps) {}
  private now() { return this.deps.now?.() ?? new Date(); }
  load(): CuratorNightlyState {
    try {
      const state = JSON.parse(fs.readFileSync(this.deps.file, "utf8"));
      if (state.version !== 1 || !state.config || !Array.isArray(state.diffs) || !Number.isInteger(state.config.hour) || state.config.hour < 0 || state.config.hour > 23) throw new Error("Invalid nightly tidy state.");
      this.config = state.config;
      this.diffs = state.diffs;
      this.suppressedKeys = new Set(Array.isArray(state.suppressedKeys) ? state.suppressedKeys.filter((x:unknown)=>typeof x==='string') : []);
    } catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; }
    return this.status();
  }
  status(workdeskId?: string | null): CuratorNightlyState {
    return { config: { ...this.config }, diffs: this.diffs.filter(d => workdeskId == null || d.workdeskId === null || d.workdeskId === workdeskId).sort((a, b) => b.createdAt.localeCompare(a.createdAt)).slice(0, 50).map(publicDiff) };
  }
  private save() {
    fs.mkdirSync(path.dirname(this.deps.file), { recursive: true });
    const tmp = `${this.deps.file}.${randomUUID()}.tmp`;
    try {
      fs.writeFileSync(tmp, JSON.stringify({ version: 1, config: this.config, diffs: this.diffs, suppressedKeys:[...this.suppressedKeys] }), { mode: 0o600 });
      fs.renameSync(tmp, this.deps.file);
    } finally { fs.rmSync(tmp, { force: true }); }
    this.deps.onChange?.();
  }
  setConfig(patch: { enabled?: boolean; hour?: number }): CuratorNightlyConfig {
    if (patch.hour !== undefined && (!Number.isInteger(patch.hour) || patch.hour < 0 || patch.hour > 23)) throw new Error("Hour must be an integer from 0 to 23.");
    this.config = { ...this.config, ...patch };
    this.save();
    return { ...this.config };
  }
  start(intervalMs = 15 * 60 * 1000): void {
    this.stop();
    this.timer = setInterval(() => {
      const now = this.now();
      if (this.config.enabled && (this.deps.idle?.() ?? true) && now.getHours() >= this.config.hour && (!this.config.lastRunAt || dateKey(new Date(this.config.lastRunAt)) !== dateKey(now))) this.runNow();
    }, intervalMs);
    this.timer.unref();
  }
  stop(): void { if (this.timer) clearInterval(this.timer); this.timer = undefined; }
  runNow(workdeskId?: string | null): { created: number; summary: string; diffs: CuratorTidyDiff[] } {
    const seen = new Set<string>();
    const groups: Array<{ notes: MemoryNote[]; workdeskId: string | null; scope: MemoryScope }> = [];
    const add = (scope: MemoryScope, place: ReturnType<MemoryNightlyTidyDeps["places"]>[number]) => {
      const notes = this.deps.store.list(scope, place).filter(n => {
        if (n.status !== "active" || !n.filePath || seen.has(n.filePath)) return false;
        seen.add(n.filePath); return true;
      });
      groups.push({ notes, scope, workdeskId: scope === "you" ? null : place.workdeskId });
    };
    add("you", { workdeskId: null, folder: null, worktree: null });
    for (const place of this.deps.places().filter(p => workdeskId == null || p.workdeskId === workdeskId)) for (const scope of ["workdesk", "folder", "worktree"] as const) add(scope, place);
    const created: StoredTidyDiff[] = [];
    for (const group of groups) for (let i = 0; i < group.notes.length; i++) for (let j = i + 1; j < group.notes.length; j++) {
      if (created.length >= 10) continue;
      const pair = [group.notes[i], group.notes[j]].sort((a, b) => b.updated.localeCompare(a.updated) || b.version - a.version);
      const [target, secondary] = pair;
      const proposalKey=createHash("sha256").update(JSON.stringify(pair.map(n=>[n.filePath,normalize(n.description),normalize(n.body)]).sort())).digest("hex");
      if(this.suppressedKeys.has(proposalKey)) continue;
      if (target.kind !== secondary.kind || this.diffs.some(d => ["pending","dismissed","kept","undone"].includes(d.status) && [d.targetFilePath,d.secondaryFilePath].includes(target.filePath!) && [d.targetFilePath,d.secondaryFilePath].includes(secondary.filePath!))) continue;
      const a = new Set(tokens(target.description + " " + target.body)), b = new Set(tokens(secondary.description + " " + secondary.body));
      const overlap = [...a].filter(t => b.has(t)).length / new Set([...a, ...b]).size;
      const duplicate = !!normalize(target.description) && normalize(target.description) === normalize(secondary.description) || Math.min(a.size, b.size) >= 3 && overlap >= .7;
      const prefix = (n: MemoryNote) => tokens(n.description).slice(0, 3);
      const stale = prefix(target).length === 3 && prefix(target).join(" ") === prefix(secondary).join(" ") && target.updated > secondary.updated && target.body.length >= secondary.body.length * 1.3 && target.body.length - secondary.body.length >= 30;
      if (!duplicate && !stale) continue;
      const lines = target.body.split("\n");
      const have = new Set(lines.map(normalize));
      for (const line of secondary.body.split("\n")) if (!have.has(normalize(line)) && !lines.some(existing => { const a=new Set(tokens(existing)), b=new Set(tokens(line)); return Math.min(a.size,b.size)>=3 && [...a].filter(w=>b.has(w)).length/new Set([...a,...b]).size>=0.9; })) { lines.push(line); have.add(normalize(line)); }
      created.push({ proposalKey,targetVersion:target.version,targetUpdated:target.updated,secondaryVersion:secondary.version,id: randomUUID(), createdAt: this.now().toISOString(), workdeskId: group.workdeskId, scope: group.scope, kind: duplicate ? "merge_duplicates" : "supersede_stale", title: target.description, why: duplicate ? "These notes describe the same guidance; preserve unique lines in the newer note." : "The newer note substantially expands guidance with the same title prefix.", targetFilePath: target.filePath!, secondaryFilePath: secondary.filePath!, before: `${target.description}\n${target.body}\n\n${secondary.description}\n${secondary.body}`, after: duplicate ? lines.join("\n").trim() : target.body, status: "pending" });
    }
    const resolved=this.diffs.filter(d=>d.status!=='pending' && this.now().getTime()-Date.parse(d.resolvedAt ?? d.createdAt)<=14*86400000).slice(-50);
    this.diffs=[...this.diffs.filter(d=>d.status==='pending'),...resolved,...created];
    const summary = created.length ? `Found ${created.length} suggested cleanup${created.length === 1 ? "" : "s"}.` : `Checked ${seen.size} notes; everything looks tidy.`;
    this.config.lastRunAt = this.now().toISOString(); this.config.lastSummary = summary;
    this.save();
    return { created: created.length, summary, diffs: created.map(publicDiff) };
  }
  resolve(id: string, act: "keep" | "undo"): { ok: boolean; reason?: string } {
    const diff = this.diffs.find(d => d.id === id);
    if (!diff) return { ok: false, reason: "Cleanup item not found." };
    if (diff.status === "undone") return { ok: false, reason: "Already undone." };
    if (act === "keep" && diff.status !== "pending") return { ok: false, reason: "Already kept." };
    const change = (file: string, action: Parameters<MemoryStore["actOnNote"]>[1]) => this.deps.store.actOnNote(file, action);
    if (act === "keep") {
      const target = this.deps.store.noteAt(diff.targetFilePath);
      if (!target) return { ok: false, reason: "Target note is no longer available." };
      if((diff.targetVersion !== undefined && (target.version !== diff.targetVersion || target.updated !== diff.targetUpdated)) || (diff.secondaryFilePath && diff.secondaryVersion !== undefined && this.deps.store.noteAt(diff.secondaryFilePath)?.version !== diff.secondaryVersion)) return {ok:false,reason:'Note changed since this cleanup was proposed. Review the current notes before merging.'};
      diff.backup = { targetBody: target.body, targetDescription: target.description, secondaryWasActive: Boolean(diff.secondaryFilePath && this.deps.store.noteAt(diff.secondaryFilePath)?.status === "active") };
      if (diff.kind === "merge_duplicates" && diff.after !== target.body) {
        const result = change(diff.targetFilePath, { body: diff.after });
        if (!result.ok) return { ok: false, reason: result.reason };
      }
      if (diff.secondaryFilePath) { const result = change(diff.secondaryFilePath, "forget"); if (!result.ok) return { ok: false, reason: result.reason }; }
    } else if (diff.status === "kept") {
      if (diff.backup) { const result = change(diff.targetFilePath, { description: diff.backup.targetDescription, body: diff.backup.targetBody }); if (!result.ok) return { ok: false, reason: result.reason }; }
      if (diff.secondaryFilePath && diff.backup?.secondaryWasActive) { const result = change(diff.secondaryFilePath, "restore"); if (!result.ok) return { ok: false, reason: result.reason }; }
    }
    if(diff.proposalKey) this.suppressedKeys.add(diff.proposalKey);
    diff.status = act === "keep" ? "kept" : "undone"; diff.resolvedAt = this.now().toISOString(); this.save(); return { ok: true };
  }
}
