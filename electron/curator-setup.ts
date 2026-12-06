// Which curator runs, as the person chose it: none (the default), the local
// Qwen3 model, or an agent terminal they already have. Main-process only; the
// renderer reaches it through the narrow `curator:*` IPC (window.feynest.curator).
// v1 is confirm-only: nothing here turns on automatic admission or graduation,
// and every proposal waits for the person's review.
import fs from "node:fs";
import path from "node:path";
import type { MemoryCuratorService } from "./memory-curator-service";
import type { CuratorModelStore } from "./curator-model";
import { LLAMA_BUILD, type LlamaRuntime } from "./curator-llama";
import type { CuratorChoice, CuratorSetupStatus } from "../shared/curator";
import type { LocalCuratorRunner } from "./curator-local-runner";
import { AGENT_CURATOR_CLIS, AgentCuratorRunner, type AgentCuratorCli } from "./curator-agent-runner";

export type { CuratorChoice, CuratorSetupStatus };

export interface CuratorSetupDeps {
  file: string;
  /** Experimental only; v1 defaults off. */
  localEnabled?: boolean;
  service: MemoryCuratorService;
  model: CuratorModelStore;
  runtime: () => LlamaRuntime | null;
  local: () => LocalCuratorRunner;
  agent: (terminal: string, cli: AgentCuratorCli) => AgentCuratorRunner;
  terminal: (id: string) => Promise<{ workdesk: string; type: string } | null>;
  onChange?: (status: CuratorSetupStatus) => void;
}

const NONE: CuratorChoice = { runner: "none" };

function parseChoice(raw: unknown): CuratorChoice {
  const v = raw as Record<string, unknown> | null;
  if (v?.runner === "local") return { runner: "local" };
  if (v?.runner === "agent" && typeof v.terminal === "string" && /^[A-Za-z0-9._-]{1,128}$/.test(v.terminal) && (AGENT_CURATOR_CLIS as readonly unknown[]).includes(v.cli)) {
    return { runner: "agent", terminal: v.terminal, cli: v.cli as AgentCuratorCli };
  }
  return NONE;
}

export class CuratorSetup {
  private choice: CuratorChoice = NONE;
  private blocked: string | null = null;
  private agentRunner: AgentCuratorRunner | null = null;

  constructor(private deps: CuratorSetupDeps) {}

  /** Restores the saved choice at launch. A local choice needs its model and runtime again. */
  async load(): Promise<CuratorSetupStatus> {
    let saved: CuratorChoice = NONE;
    try { saved = parseChoice(JSON.parse(fs.readFileSync(this.deps.file, "utf8"))); } catch { /* none yet */ }
    this.choice = saved.runner === "local" && !this.deps.localEnabled ? NONE : saved;
    await this.apply(false);
    return this.status();
  }

  status(): CuratorSetupStatus {
    const runtime = this.deps.localEnabled ? this.deps.runtime() : null;
    return {
      choice: { ...this.choice },
      capabilities: { agent: true, local: this.deps.localEnabled === true },
      configured: this.deps.service.status().configured,
      blocked: this.blocked,
      model: this.deps.model.status(),
      runtime: { available: !!runtime, from: runtime?.from ?? null, build: LLAMA_BUILD.tag, licence: LLAMA_BUILD.licence },
      curator: this.deps.service.status(),
      policy: { confirmOnly: true, automatic: false, graduation: false },
    };
  }

  /** The agent runner, for the authenticated curation tools. */
  agent(): AgentCuratorRunner | null { return this.agentRunner; }

  async choose(input: unknown): Promise<CuratorSetupStatus> {
    const next = parseChoice(input);
    if (next.runner === "local" && !this.deps.localEnabled) throw new Error("Local curator is disabled in v1; assign an agent");
    if ((input as { runner?: unknown } | null)?.runner !== next.runner) throw new Error("Choose none or an agent terminal running Claude, Codex or OpenCode");
    if (next.runner === "agent") {
      const t = await this.deps.terminal(next.terminal);
      if (!t) throw new Error("That terminal isn't open");
      if (t.type !== next.cli) throw new Error(`That terminal runs ${t.type}, not ${next.cli}`);
    }
    this.choice = next;
    this.save();
    await this.apply(true);
    return this.status();
  }

  async download(): Promise<CuratorSetupStatus> {
    if (!this.deps.localEnabled) throw new Error("Local curator is disabled in v1");
    await this.deps.model.download();
    if (this.choice.runner === "local") await this.apply(false);
    return this.status();
  }

  cancelDownload(): CuratorSetupStatus {
    this.deps.model.cancel();
    return this.status();
  }

  async removeModel(): Promise<CuratorSetupStatus> {
    if (this.choice.runner === "local") this.unassign();
    this.deps.model.remove();
    // Re-check: blocked until downloaded again (a development copy is never removed).
    if (this.choice.runner === "local") await this.apply(false);
    else this.emit();
    return this.status();
  }

  private unassign() {
    this.agentRunner?.dispose();
    this.agentRunner = null;
    this.deps.service.cancel();
    this.deps.service.assign(null);
  }

  /** Assigns the chosen runner only when it can run; otherwise the curator stays unconfigured. */
  private async apply(strict: boolean) {
    this.unassign();
    this.blocked = null;
    try {
      if (this.choice.runner === "local") {
        if (!this.deps.localEnabled) this.blocked = "Local curator is disabled in v1";
        else if (!this.deps.runtime()) this.blocked = "The llama.cpp runtime isn't available in this build";
        else if (!(await this.deps.model.ready())) this.blocked = "Download the model to use the local curator";
        else this.deps.service.assign({ runner: this.deps.local(), assigned: true, qualified: true });
      } else if (this.choice.runner === "agent") {
        this.agentRunner = this.deps.agent(this.choice.terminal, this.choice.cli);
        this.deps.service.assign({ runner: this.agentRunner, assigned: true, qualified: true });
      }
    } catch (error) {
      this.unassign();
      this.blocked = error instanceof Error ? error.message : "Curator couldn't be assigned";
      if (strict) { this.emit(); throw error; }
    }
    this.emit();
  }

  private save() {
    fs.mkdirSync(path.dirname(this.deps.file), { recursive: true, mode: 0o700 });
    const tmp = `${this.deps.file}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(this.choice) + "\n", { mode: 0o600 });
    fs.renameSync(tmp, this.deps.file);
  }

  private emit() { this.deps.onChange?.(this.status()); }
}
