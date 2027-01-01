import { createHash } from "node:crypto";

import { readSteps, walkInput, walkPrompt, type ChangedFile, type ChangeWalkthrough, type WalkthroughResult } from "../shared/change-walkthrough";
import { installedReadonlyClis, lastJsonObject, readonlyQueue, runReadonlyAgent, type ReadonlyRunResult, type ReadonlyRunSpec } from "./readonly-agent-run";
import { pickVerifierCli } from "./task-verifier";

const TIMEOUT_MS = 240_000;
const MAX_KEPT = 20;

export interface WalkthroughDeps {
  diff: (folder: string) => Promise<{ diff: string; files: readonly ChangedFile[] }>;
  /** What the folder holds, as git's hash of it; null where that can't be had. */
  treeOf: (folder: string) => Promise<{ tree: string; head: string | null } | null>;
  installedClis?: () => Promise<readonly string[]>;
  runCli?: (spec: ReadonlyRunSpec) => Promise<ReadonlyRunResult>;
}

/** Written when the person asks, kept while the app is open, and always for one exact state of the folder. */
export class ChangeWalkthroughs {
  private readonly kept = new Map<string, ChangeWalkthrough>();
  private readonly running = new Map<string, Promise<WalkthroughResult>>();
  private readonly controllers = new Map<string, AbortController>();

  constructor(private readonly deps: WalkthroughDeps) {}

  stop(): void {
    for (const c of this.controllers.values()) c.abort();
    this.controllers.clear();
  }

  /** Whether `key` is still what the folder holds. */
  async isCurrent(folder: string, key: string): Promise<boolean> {
    return (await this.keyOf(folder)) === key;
  }

  read(folder: string): Promise<WalkthroughResult> {
    const already = this.running.get(folder);
    if (already) return already;
    const controller = new AbortController();
    this.controllers.set(folder, controller);
    const run = this.write(folder, controller.signal)
      .catch((error: unknown): WalkthroughResult => ({ ok: false, reason: "failed", error: error instanceof Error ? error.message : String(error) }))
      .finally(() => {
        if (this.controllers.get(folder) === controller) this.controllers.delete(folder);
        this.running.delete(folder);
      });
    this.running.set(folder, run);
    return run;
  }

  private async keyOf(folder: string): Promise<string> {
    const at = await this.deps.treeOf(folder).catch(() => null);
    if (at) return `${at.head ?? ""}:${at.tree}`;
    const { diff } = await this.deps.diff(folder);
    return createHash("sha256").update(diff).digest("hex");
  }

  private async write(folder: string, signal: AbortSignal): Promise<WalkthroughResult> {
    // Before the diff: an edit from here on makes what's written out of date.
    const key = await this.keyOf(folder);
    const kept = this.kept.get(folder);
    if (kept?.key === key) return { ok: true, walk: kept };
    const { diff, files } = await this.deps.diff(folder);
    if (files.length === 0) return { ok: false, reason: "no_changes" };
    const { text, shown } = walkInput(diff, files);
    if (shown.length === 0) return { ok: false, reason: "unreadable" };
    const agent = pickVerifierCli(null, await (this.deps.installedClis ?? installedReadonlyClis)());
    if (!agent) return { ok: false, reason: "no_agent" };
    const { stdout } = await readonlyQueue.run((s) => (this.deps.runCli ?? runReadonlyAgent)({ cli: agent.cli, prompt: walkPrompt(text, shown), cwd: folder, timeoutMs: TIMEOUT_MS, signal: s }), signal);
    const told = readSteps(lastJsonObject(stdout), files, shown);
    if (!told) return { ok: false, reason: "failed", error: `${agent.label} didn't answer in steps.` };
    const walk = { key, by: agent.label, ...told };
    this.kept.delete(folder);
    this.kept.set(folder, walk);
    if (this.kept.size > MAX_KEPT) this.kept.delete(this.kept.keys().next().value!);
    return { ok: true, walk };
  }
}
