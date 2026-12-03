// The local curator runner: frozen r2 selection (curator-select.ts) on the
// person's own words and witnessed fixes, plus a local model step that only
// chooses a procedure's command among exact spans. Every draft goes through
// production validation here and again in the controller, which holds it for
// review (confirm-only v1). The runner is trusted main-process code: it gets
// read-only lookups, never the controller, tools or a store writer.
import type { Episode } from "../shared/episodes";
import type { MemoryNote, MemoryScope } from "../shared/memory";
import { select, wordsProposal, procedureProposal, type KnownNote } from "../eval/memory/compounding/curator-select.ts";
import type { Proposal, Sources } from "../eval/memory/compounding/contracts.ts";
import { validateProposal, type ValidationContext } from "./memory-curator";
import type { MemoryPlace } from "./memory-store";
import type { CuratorRunner } from "./memory-curator-service";
import type { CommandPicker } from "./curator-llama";

export interface LocalRunnerDeps {
  /** Trusted durable-record sources for these episodes. */
  sources: (workdesk: string, episodes: readonly Episode[]) => Sources | null;
  /** Notes at a place, for repeats and replacements. */
  notes: (scope: MemoryScope, place: MemoryPlace) => MemoryNote[];
  /** The controller's own store context for a place. */
  context: (place: MemoryPlace) => ValidationContext;
  /** Resolves the model step when a procedure needs one; null when the model isn't ready. */
  picker: () => Promise<CommandPicker | null>;
  /** At most this many drafts per run (the service accepts three). */
  max?: number;
}

const placeOf = (e: Episode): MemoryPlace => ({ workdeskId: e.scope.workdesk, folder: e.scope.folder, worktree: e.scope.worktree });

export class LocalCuratorRunner implements CuratorRunner {
  readonly id = "local";
  readonly timeoutMs = 180_000;
  /** Why the last run dropped drafts: counts by reason only, never text. */
  lastDropped: Record<string, number> = {};
  constructor(private deps: LocalRunnerDeps) {}

  async propose({ episodes, signal }: { episodes: readonly Episode[]; signal: AbortSignal }): Promise<Proposal[]> {
    this.lastDropped = {};
    const first = episodes[0];
    if (!first) return [];
    const place = placeOf(first);
    const known: KnownNote[] = (["you", "workdesk", "folder", "worktree"] as const).flatMap((scope) => this.deps.notes(scope, place).map((n) => ({
      scope, name: n.name, kind: n.kind, status: n.status, body: n.body, version: n.version,
      place: scope === "you" ? null : { workdesk: first.scope.workdesk, folder: scope === "workdesk" ? null : first.scope.folder, worktree: scope === "worktree" ? first.scope.worktree : null },
    })));
    const context = this.deps.context(place);
    const refs = new Set(episodes.flatMap((e) => [...e.evidence, ...e.corrections.map((x) => x.ref), ...e.decisions.map((x) => x.ref), ...e.checks.map((x) => x.ref)]));
    const erased = new Set([...refs].filter((ref) => context.resolves?.(ref) === false));
    const { candidates } = select({ episodes: [...episodes], sources: this.deps.sources(first.scope.workdesk, episodes), notes: known, erased });
    const out: Proposal[] = [];
    const drop = (reason: string) => { this.lastDropped[reason] = (this.lastDropped[reason] ?? 0) + 1; };
    let picker: CommandPicker | null | undefined;
    for (const c of candidates.slice(0, 5)) {
      if (out.length >= (this.deps.max ?? 3)) break;
      if (signal.aborted) throw new Error("Curator run cancelled");
      let p: Proposal;
      if (c.kind === "procedure") {
        let command = c.command;
        if (!command) {
          picker ??= await this.deps.picker();
          if (!picker) { drop("model not ready"); continue; }
          try { command = await picker({ correction: c.correction, check: c.check }, signal); }
          catch (error) {
            if (signal.aborted) throw error;
            drop("invalid model output"); continue;
          }
        }
        p = procedureProposal(c, command, this.id);
      } else p = wordsProposal(c, this.id);
      const v = validateProposal(p, episodes, placeOf(c.episode), this.deps.context(placeOf(c.episode)));
      if (v.outcome !== "held") { drop("failed validation"); continue; }
      out.push(p);
    }
    return out;
  }
}
