import { createHash } from "node:crypto";
import type { Episode } from "../shared/episodes";
import type { Task } from "../shared/task";
import type { EpisodeStore } from "./episode-store";
import type { EpisodeService } from "./episode-service";
import { MemoryCuratorController, type ReviewBatch } from "./memory-curator";

/** A runner gets scoped data and cancellation only: never controller, tools,
 * credentials or a command executor. Selection/qualification is trusted config. */
export interface CuratorRunner {
  id: string;
  /** How long one run may take; the service default is 30 s. */
  timeoutMs?: number;
  propose(input: { episodes: readonly Episode[]; signal: AbortSignal }): Promise<unknown>;
}
export interface RunnerAssignment { runner: CuratorRunner; assigned: true; qualified: true }
export interface CurationResult {
  state: "unconfigured" | "deferred" | "busy" | "review" | "failed" | "unchanged";
  reason?: string; batch?: string; count?: number;
}
export class MemoryCuratorService {
  private assignment: RunnerAssignment | null = null;
  private running = false;
  private runningWorkdesk: string | null = null;
  private abort: AbortController | null = null;
  private seen = new Set<string>();
  private last: CurationResult = { state: "unconfigured", reason: "No assigned and qualified curator runner" };
  constructor(private deps: {
    controller: MemoryCuratorController;
    episodes: EpisodeStore;
    assembler: EpisodeService;
    idle: () => boolean;
    whenEvidenceIdle: () => Promise<void>;
    tasks: (workdesk: string) => Task[];
    timeoutMs?: number;
    paused?: (workdesk: string) => boolean;
    allowed?: (episode: Episode) => boolean;
    reviewed?: (episodes: readonly Episode[]) => void;
  }) {}
  /** Main-process configuration only. Nothing is selected automatically. */
  assign(assignment: RunnerAssignment | null) {
    // A run in progress for the old runner is cancelled; its episodes stay for later.
    if (this.running) this.abort?.abort();
    if (assignment && (assignment.assigned !== true || assignment.qualified !== true || !assignment.runner.id)) throw new Error("Runner must be assigned and qualified");
    this.assignment = assignment;
    this.seen.clear();
    this.last = assignment ? { state: "deferred", reason: "Waiting for idle activity" } : { state: "unconfigured", reason: "No assigned and qualified curator runner" };
  }
  /** Stops a run in progress; its episodes stay for a later idle notification. */
  cancel(workdesk?: string): boolean {
    if (workdesk && this.runningWorkdesk !== workdesk) return false;
    if (!this.abort) return false;
    this.abort.abort();
    return true;
  }
  status(): CurationResult & { runner: string | null; configured: boolean } {
    return { ...this.last, runner: this.assignment?.runner.id ?? null, configured: this.assignment !== null };
  }
  private result(result: CurationResult) { this.last = result; return { ...result }; }
  private submit(proposals: unknown, episodes: Episode[], runner: string): CurationResult {
    if (!Array.isArray(proposals) || proposals.length > 3) return this.result({ state: "failed", reason: "Runner must return an array of at most three Contract 5 proposals" });
    if (proposals.length === 0) return this.result({ state: "unchanged" });
    const scope = episodes[0]?.scope;
    if (!scope || episodes.some(e => e.scope.workdesk !== scope.workdesk || e.scope.folder !== scope.folder || e.scope.worktree !== scope.worktree)) return this.result({ state: "failed", reason: "Mixed or missing episode audience" });
    const attributed = proposals.map(p => p && typeof p === "object" && !Array.isArray(p) ? { ...p, runner } : p);
    const batch: ReviewBatch = this.deps.controller.propose(attributed, episodes, { workdeskId: scope.workdesk, folder: scope.folder, worktree: scope.worktree });
    return this.result({ state: "review", batch: batch.id, count: batch.items.length });
  }
  /** Explicit activity notification. Busy/deferred work remains in EpisodeStore
   * for a later idle notification; no source text is copied into a job cache. */
  async activity(workdesk: string): Promise<CurationResult> {
    if (this.deps.paused?.(workdesk)) return this.result({ state: "deferred", reason: "Recording paused" });
    const assignment = this.assignment;
    if (!assignment) return this.result({ state: "unconfigured", reason: "No assigned and qualified curator runner" });
    if (this.running) return this.result({ state: "busy" });
    if (!this.deps.idle()) return this.result({ state: "deferred", reason: "Agents are active" });
    this.running = true;
    this.runningWorkdesk = workdesk;
    const abort = new AbortController();
    this.abort = abort;
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const episodes = this.deps.controller.eligibleEpisodes(this.deps.episodes.list(workdesk));
      // One audience per run. Worktree/folder boundaries never become runner hints.
      const groups = new Map<string, Episode[]>();
      for (const episode of episodes) {
        const key = JSON.stringify(episode.scope);
        groups.set(key, [...(groups.get(key) ?? []), episode]);
      }
      for (const group of groups.values()) for (let offset = 0; offset < group.length; offset += 20) {
        const bounded = group.slice(offset, offset + 20);
        if (JSON.stringify(bounded).length > 64_000) return this.result({ state: "failed", reason: "Episode group exceeds runner context budget" });
        const stable = bounded.map(({ assembled_at: _at, ...e }) => e);
        const fingerprint = createHash("sha256").update(JSON.stringify([assignment.runner.id, stable])).digest("hex");
        if (this.seen.has(fingerprint)) continue;
        const proposals = await Promise.race([
          assignment.runner.propose({ episodes: structuredClone(bounded), signal: abort.signal }),
          new Promise<never>((_resolve, reject) => abort.signal.addEventListener("abort", () => reject(new Error("Curator run cancelled")), { once: true })),
          new Promise<never>((_resolve, reject) => { timer = setTimeout(() => { reject(new Error("Curator runner timed out")); abort.abort(); }, this.deps.timeoutMs ?? assignment.runner.timeoutMs ?? 30_000); }),
        ]);
        if (abort.signal.aborted || this.deps.paused?.(workdesk) || bounded.some(e => this.deps.allowed && !this.deps.allowed(e))) return this.result({ state: "deferred", reason: "Evidence paused or forgotten" });
        const result = this.submit(proposals, bounded, assignment.runner.id);
        if (result.state === "review" || result.state === "unchanged") this.deps.reviewed?.(bounded);
        if (result.state === "review" || result.state === "unchanged") this.seen.add(fingerprint);
        return result; // one bounded review batch per idle notification
      }
      return this.result({ state: "unchanged" });
    } catch (error) {
      const failed: CurationResult = { state: "failed", reason: error instanceof Error ? error.message : "Curator runner failed" };
      return this.assignment === assignment ? this.result(failed) : failed;
    } finally { if (timer) clearTimeout(timer); abort.abort(); if (this.abort === abort) this.abort = null; this.running = false; this.runningWorkdesk = null; }
  }
  /** TaskRunner supplies the authenticated terminal and witnessed saved task;
   * runner-authored fields cannot pick their own task, try or audience. */
  async atFinish(task: Task, tryId: string, terminal: string, lessons: unknown): Promise<CurationResult> {
    if (this.deps.paused?.(task.workdesk)) return { state: "deferred", reason: "Recording paused" };
    if (!Array.isArray(lessons) || lessons.length < 1 || lessons.length > 3) return { state: "failed", reason: "Supply one to three lessons" };
    const attempt = task.tries.find(t => t.id === tryId && t.terminal === terminal);
    if (!attempt || task.report?.try !== tryId || task.report.by !== `terminal:${terminal}` || task.report.stale) return { state: "failed", reason: "No authenticated finish report for this task attempt" };
    try {
      await this.deps.whenEvidenceIdle();
      const peers = this.deps.tasks(task.workdesk);
      const current = peers.find(t => t.id === task.id);
      if (!current || current.report?.try !== tryId || current.report.by !== `terminal:${terminal}` || current.report.stale || current.report.at !== task.report.at) return { state: "failed", reason: "Finish report changed while evidence was being assembled" };
      const episodes = this.deps.controller.eligibleEpisodes(this.deps.assembler.task(current, new Date(), peers).filter(e => e.task?.try === attempt.n));
      // Assembling may discover missing/ambiguous evidence; validation fails closed.
      if (this.deps.paused?.(task.workdesk) || episodes.some(e => this.deps.allowed && !this.deps.allowed(e))) return { state: "deferred", reason: "Evidence paused or forgotten" };
      const result = this.submit(lessons, episodes, `agent:${terminal}`);
      if (result.state === "review") this.deps.reviewed?.(episodes);
      return result;
    } catch (error) { return { state: "failed", reason: error instanceof Error ? error.message : "Lesson assembly failed" }; }
  }
}
