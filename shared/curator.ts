// What the renderer may know about the memory curator's setup (window.tacit.curator).
// Main owns the state (electron/curator-setup.ts); this file is types only.

export type ModelState =
  | { state: "absent"; partial: number }
  | { state: "downloading"; received: number; total: number }
  | { state: "verifying" }
  | { state: "ready"; path: string; external: boolean }
  | { state: "failed"; reason: string; partial: number };

export type ModelStatus = ModelState & { file: string; bytes: number; licence: string };

export type AgentCuratorCli = "claude" | "codex" | "opencode";

export type CuratorChoice = { runner: "none" } | { runner: "local" } | { runner: "agent"; terminal: string; cli: AgentCuratorCli };

export interface CuratorRunStatus {
  state: "unconfigured" | "deferred" | "busy" | "review" | "failed" | "unchanged";
  reason?: string;
  batch?: string;
  count?: number;
  runner: string | null;
  configured: boolean;
}

export interface CuratorSetupStatus {
  choice: CuratorChoice;
  capabilities: { agent: true; local: boolean };
  /** A runner is assigned and can be asked to curate. */
  configured: boolean;
  /** Why the chosen runner can't run yet, when it can't. */
  blocked: string | null;
  model: ModelStatus;
  runtime: { available: boolean; from: "bundled" | "development" | null; build: string; licence: string };
  curator: CuratorRunStatus;
  /** v1 policy, fixed: every proposal is held for review; no automatic admission or graduation. */
  policy: { confirmOnly: true; automatic: false; graduation: false };
}
