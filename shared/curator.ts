// What the renderer may know about the memory curator's setup (window.feynest.curator).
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

/**
 * A curator proposal as the Memory view shows it (window.feynest.curator.reviews):
 * what it would save, where, why the curator thinks so, and its state.
 */
export interface CuratorReviewItem {
  batch: string;
  item: string;
  state: "held" | "rejected" | "admitted" | "undone" | "conflict" | "applying" | "undoing" | "skipped";
  kind: "decision" | "preference" | "fact" | "procedure";
  scope: "you" | "workdesk" | "folder" | "worktree";
  place: { workdeskId: string | null; folder: string | null; worktree: string | null };
  name: string;
  description: string;
  body: string;
  /** The curator's own reason. */
  why: string;
  /** The person's words it cites, verbatim from the episode. */
  quotes: Array<{ text: string; at: string }>;
  /** Board tasks it learned from: id and try number. */
  tasks: Array<{ id: string; n: number; try: number }>;
  /** What only the person may decide here (you scope, a paraphrase, a replacement). */
  review: string | null;
  tainted: boolean;
  replaces: string | null;
  runner: string;
  /** When the run proposed it. */
  at: string | null;
  error: string | null;
}

export interface CuratorReviews {
  items: CuratorReviewItem[];
  /** Today's counts, from the review audit. */
  today: { proposed: number; saved: number; rejected: number };
  /** The latest review events, newest first. */
  log: Array<{ at: string; type: string; by: string }>;
}

export type CuratorReviewAct = { batch: string; item: string; act: "approve" | "reject" | "undo"; taintedReviewed?: boolean };

export interface CuratorNightlyConfig {
  enabled: boolean;
  /** Local hour (0-23) when nightly consolidation runs. Default 3 (3:00 AM). */
  hour: number;
  /** ISO timestamp of the last completed consolidation pass, or null. */
  lastRunAt: string | null;
  /** Short plain-language summary of the last run. */
  lastSummary: string | null;
}

export interface CuratorTidyDiff {
  id: string;
  createdAt: string;
  workdeskId: string | null;
  scope: "you" | "workdesk" | "folder" | "worktree";
  kind: "merge_duplicates" | "supersede_stale" | "architecture_map";
  title: string;
  why: string;
  targetFilePath: string;
  secondaryFilePath?: string | null;
  before: string;
  after: string;
  status: "pending" | "kept" | "undone";
  resolvedAt?: string | null;
}

export interface CuratorNightlyState {
  config: CuratorNightlyConfig;
  diffs: CuratorTidyDiff[];
}
