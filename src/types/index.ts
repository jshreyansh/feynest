import type { NativeMenuCommand, NativeMenuState } from "../../shared/native-menu";
import type { SceneDocument } from "./scene";
import type { MobileStatus } from "../../shared/mobile-protocol";
import type { HostGrant, RemoteCommand, RemoteEvent, RemoteHost, RemoteResult } from "../../shared/host-protocol";
import type {
  TelemetryEventPage,
  TelemetryProvider,
  TerminalTelemetrySnapshot,
  WorkflowTelemetrySnapshot,
} from "../../shared/telemetry";
import type { TurnChangeResult, TurnListResult, TurnPreviewResult } from "../../shared/turns";
import type { AttentionNotice, AttentionState, AttentionTarget } from "../../shared/attention";
import type { EditorInfo, EditorOpenResult, EditorTarget } from "../../shared/editors";
import type {
  RenderDiagnosticEventInput,
  RenderDiagnosticsLogInfo,
} from "../../shared/render-diagnostics";
import type { SessionHistoryChangedEvent } from "../../shared/sessions";
import type { TerminalAttachment } from "../../shared/terminal-attach";
import type {
  ProjectInstructionsStatus,
  SetUpProjectInstructionsResult,
} from "../../shared/project-instructions";
import type { ChatEventItem } from "../../shared/chat-event-batch";
import type { ApprovalDecision, ChatEvent, SettleAskResult } from "../../shared/chat-events";
import type { OpenAsk } from "../../shared/chat-transcript";
import type {
  CaptureEntryView,
  CaptureEvent,
  CaptureHealth,
  RunChange,
  RunInfo,
} from "../../shared/capture";
import type { UpdaterSnapshot } from "../../electron/updater-state";
import type { BrowserObservationSummary } from "../../shared/browser-observation";
import type { ManagerSessionRow, ManagerTenure } from "../../shared/manager-role";
import type { AgentDetection } from "../../shared/agent-adapters";
import type { Task } from "../../shared/task";
import type {
  WeekShareCardData,
  WorkdeskActivitySummary,
} from "../../shared/workdesk-activity";
import type {
  MergedDeviceUsageV1,
  UsageRelayHostKind,
  UsageRelayRangeV1,
} from "../../shared/usage-relay";

export type { Task };
export type { TaskResult } from "../../shared/task-ops";
import type { TaskResult } from "../../shared/task-ops";

type SessionTelemetryProvider = Exclude<TelemetryProvider, "unknown">;

export type TaskEvent = { type: "changed"; task: Task } | { type: "removed"; workdesk: string; id: string };

export interface HandOverRequest {
  workdesk: string;
  id: string;
  part?: string | null;
  terminal: string;
  how?: "queue" | "interrupt" | "launch";
  as?: { name: string; worktree: string };
  allowed?: string;
  note?: string;
}

export * from "./scene";

export type TerminalType =
  | "shell"
  | "claude"
  | "codex"
  | "kimi"
  | "antigravity"
  | "opencode"
  | "wuu"
  | "lazygit"
  | "tmux"
  | "custom";

export interface Position {
  x: number;
  y: number;
}

export interface Viewport {
  x: number;
  y: number;
  scale: number;
}

export type TerminalStatus =
  | "running"
  | "active"
  | "waiting"
  | "completed"
  | "success"
  | "error"
  | "idle";

export type ComposerSupportedTerminalType = TerminalType;

/**
 * Fired by electron/api-server.ts's browserAction handler around every
 * browser-bridge MCP tool call (browser_navigate/read/click/eval), so the
 * canvas can visually pulse the connection for the call's real duration —
 * see src/stores/bridgeActivityStore.ts and src/canvas/ConnectionLayer.tsx.
 */
export interface BrowserBridgeCallEvent {
  phase: "start" | "end";
  requestId: string;
  browserId: string;
  action: string;
  ok?: boolean;
  error?: string;
}

/**
 * A comfort chord a browser node's page swallowed before the renderer's own
 * shortcut listener could see it — see electron/browser-guest-shortcuts.ts.
 */
export type BrowserGuestShortcut = "find" | "zoom-in" | "zoom-out" | "zoom-reset";

/**
 * A download started or finished inside a browser node. Carries the name main
 * actually wrote and never the path it wrote it to; the renderer's job is to
 * say something true about it, not to reach it.
 */
export interface BrowserDownloadEvent {
  phase: "started" | "done";
  filename: string;
  url: string;
  /** Which guest asked for it, matched back to a tile by webContents id. */
  sourceWebContentsId: number | null;
  /** Present on `done` only. */
  outcome?: "completed" | "cancelled" | "interrupted";
  /** Opaque handle for revealing the file; absent unless completed. */
  revealToken?: string | null;
}

/**
 * Fired by electron/api-server.ts's nodeEmit handler around each connected
 * endpoint an emit_event call notifies, one event per (source, target) pair
 * — so the canvas can pulse any connection an event travels across, not
 * just ones with an active browser-bridge call. See
 * src/stores/bridgeActivityStore.ts's activeConnectionEvents and
 * src/canvas/ConnectionLayer.tsx.
 */
export interface CanvasBridgeEvent {
  phase: "start" | "end";
  requestId: string;
  sourceKind: "terminal" | "browser";
  sourceId: string;
  targetKind: "terminal" | "browser" | "note";
  targetId: string;
  type: string;
  /** The message's first words, on "start", when it carried one. */
  preview?: string;
  ok?: boolean;
  error?: string;
}

export interface ComposerImageAttachment {
  id: string;
  name: string;
  dataUrl: string;
}

export interface ComposerSubmitRequest {
  terminalId: string;
  ptyId: number;
  terminalType: ComposerSupportedTerminalType;
  worktreePath: string;
  text: string;
  images: ComposerImageAttachment[];
  /**
   * When false, paste the text and stage any images but DO NOT send the
   * Enter key — leaves the prompt in the agent's input buffer for the user
   * to review/edit/submit themselves. Defaults to true to preserve the
   * existing composer:submit behavior; a paste-only send opts out.
   */
  submit?: boolean;
}

export type ComposerSubmitIssueStage =
  | "target"
  | "validate"
  | "read-images"
  | "prepare-images"
  | "paste-image"
  | "paste-text"
  | "submit";

export type ComposerSubmitIssueCode =
  | "target-not-running"
  | "unsupported-terminal"
  | "empty-submit"
  | "images-unsupported"
  | "image-read-failed"
  | "image-stage-failed"
  | "pty-write-failed"
  | "submit-key-failed"
  | "internal-error";

export interface ComposerSubmitResult {
  ok: boolean;
  requestId?: string;
  stagedImagePaths?: string[];
  error?: string;
  detail?: string;
  code?: ComposerSubmitIssueCode;
  stage?: ComposerSubmitIssueStage;
}

export type TerminalOrigin = "user" | "agent";

export interface TerminalData {
  id: string;
  title: string;
  customTitle?: string;
  /**
   * An agent's name, given once when it starts and kept everywhere it's
   * shown, never reused on its workdesk (src/tasks/agentNames.ts). A name
   * the user gives (customTitle) is shown instead.
   */
  agentName?: string;
  /** Where agentName came from (src/tasks/agentNames.ts): a number gives way to the agent's own session title. */
  agentNameFrom?: "role" | "session" | "number" | "prompt";
  /** For a session name: the agent's title it was made from, so a rename in the agent is seen. */
  agentNameBasis?: string;
  starred?: boolean;
  type: TerminalType;
  minimized: boolean;
  focused: boolean;
  ptyId: number | null;
  status: TerminalStatus;
  x: number;
  y: number;
  width: number;
  height: number;
  tags: string[];
  origin?: TerminalOrigin;
  parentTerminalId?: string;
  /** Persistent launch ancestry; closing a parent never promotes a worker to a root. */
  delegationRootId?: string;
  delegationDepth?: number;
  /**
   * The Axiom assignment this terminal is the worker for, when Axiom
   * dispatched it. Kept so its wire still shows its role and status after
   * a restart (electron/axiom-wire-status.ts).
   */
  axiom?: AxiomIdentity;
  scrollback?: string;
  sessionId?: string;
  initialPrompt?: string;
  /**
   * The initial prompt has been handed to the agent once. It stays on the
   * terminal as its stated intent, but a relaunch that can't resume the
   * session must not send it again: that restarted a manager's briefing, or
   * a worker's whole task, on every app restart.
   */
  initialPromptSent?: boolean;
  autoApprove?: boolean;
  stashed?: boolean;
  stashedAt?: number;
  /**
   * The workdesk manager runs in the docked chat instead of this tile (T6).
   * The tile keeps its place and id, since Feynest knows the manager by this
   * terminal, but starts no process: one owner of the session at a time.
   */
  chatMode?: boolean;
  /** Read-only view of a chat job. Never starts a shell, including after reload. */
  jobSource?: { terminalId: string; jobId: string };
  /**
   * The size its process was last told, kept so the next launch starts at
   * it when the tile can't be measured yet (a restart, a tile off screen).
   */
  ptySize?: { cols: number; rows: number };
  /** Optional Named Harness Profile id (T-98), resolved in main for both Terminal and Chat. */
  profileId?: string;
  /** Optional Custom CLI / ACP Registry agent id (T-99), resolved in main for Terminal and Chat. */
  customAgentId?: string;
  /** Bound Subscription Sign-in account id (T-105) persisted at first launch so resume never drifts. */
  accountId?: string;
  /** Transient Step B folder script reference — consumed once at first spawn, never persisted across reloads. */
  folderScript?: {
    repoPath: string;
    scriptId: string;
    branch?: string;
    isPrimary?: boolean;
  };
  /** Optional orthogonal execution target (Local / Worktree / Vendor Cloud / Paired Host). */
  execution?: import("../../shared/execution-target").ExecutionTargetV1;
}

export interface TerminalRuntimeState {
  ptyId: number | null;
  status: TerminalStatus;
}

export type PersistedTerminalData = Omit<
  TerminalData,
  keyof TerminalRuntimeState | "folderScript"
>;

export interface StashedTerminal {
  terminal: TerminalData;
  projectId: string;
  worktreeId: string;
  stashedAt: number;
}

export interface PersistedStashedTerminal {
  terminal: PersistedTerminalData;
  projectId: string;
  worktreeId: string;
  stashedAt: number;
}

export interface WorktreeData {
  id: string;
  name: string;
  path: string;
  isPrimary?: boolean;
  terminals: TerminalData[];
}

export interface PersistedWorktreeData extends Omit<WorktreeData, "terminals"> {
  terminals: PersistedTerminalData[];
}

/**
 * A named viewport position the user can jump back to. Slots 1..9
 * are addressed by string-keyed map so the persisted JSON is stable
 * across saves (numeric object keys round-trip as strings anyway).
 */
export interface SpatialWaypoint {
  x: number;
  y: number;
  scale: number;
  savedAt: number;
}

export type SpatialWaypointSlot = "1" | "2" | "3" | "4" | "5" | "6" | "7" | "8" | "9";

export type SpatialWaypointMap = Partial<Record<SpatialWaypointSlot, SpatialWaypoint>>;

export interface ProjectData {
  id: string;
  name: string;
  path: string;
  worktrees: WorktreeData[];
  waypoints?: SpatialWaypointMap;
}

export interface PersistedProjectData extends Omit<ProjectData, "worktrees"> {
  worktrees: PersistedWorktreeData[];
}

export interface CanvasState {
  version?: 1;
  viewport: Viewport;
  projects: ProjectData[];
  drawings?: unknown[];
  browserCards?: Record<string, unknown>;
}

export interface SceneCanvasState {
  version: 2;
  scene: SceneDocument;
}

export type PersistedCanvasState =
  | CanvasState
  | SceneCanvasState
  | { skipRestore: true };

export interface UsageBucket {
  label: string;
  hourStart: number;
  input: number;
  output: number;
  cacheRead: number;
  cacheCreate5m: number;
  cacheCreate1h: number;
  cost: number;
  calls: number;
}

export interface ProjectUsage {
  path: string;
  name: string;
  input: number;
  output: number;
  cacheRead: number;
  cacheCreate5m: number;
  cacheCreate1h: number;
  cost: number;
  calls: number;
}

export interface ModelUsage {
  model: string;
  input: number;
  output: number;
  cacheRead: number;
  cacheCreate5m: number;
  cacheCreate1h: number;
  cost: number;
  calls: number;
}

/** T-16: one agent session's input on the day; `cached` is the part of `input` read from cache. */
export interface SessionUsage {
  id: string;
  provider: "claude" | "codex" | "kimi" | "wuu" | "antigravity";
  projectPath: string;
  input: number;
  cached: number;
  calls: number;
  largestContext: number;
  lastAt: string;
}

export interface UsageSummary {
  date: string;
  sessions: number;
  sessionUsage: SessionUsage[];
  totalInput: number;
  totalOutput: number;
  totalCacheRead: number;
  totalCacheCreate5m: number;
  totalCacheCreate1h: number;
  totalCost: number;
  buckets: UsageBucket[];
  projects: ProjectUsage[];
  models: ModelUsage[];
  byAccount?: import("../../shared/accounts").AccountUsageBreakdown[];
}

export interface UsageRangeDay {
  date: string;
  input: number;
  output: number;
  cacheRead: number;
  cacheCreate5m: number;
  cacheCreate1h: number;
  cost: number;
  calls: number;
}

export interface UsageRangeSummary {
  startDate: string;
  endDate: string;
  days: UsageRangeDay[];
  sessions: number;
  totalInput: number;
  totalOutput: number;
  totalCacheRead: number;
  totalCacheCreate5m: number;
  totalCacheCreate1h: number;
  totalCost: number;
  projects: ProjectUsage[];
  models: ModelUsage[];
  byAccount?: import("../../shared/accounts").AccountUsageBreakdown[];
}

export interface CloudUsageRangeSummary extends UsageRangeSummary {
  devices: DeviceUsage[];
}

export interface QuotaData {
  fiveHour: { utilization: number; resetsAt: string };
  sevenDay: { utilization: number; resetsAt: string };
  fetchedAt: number;
}

export type QuotaFetchResult =
  | { ok: true; data: QuotaData }
  | { ok: false; rateLimited: boolean };

/** One of Antigravity's model groups that share a 5-hour and a weekly limit. */
export interface AntigravityQuotaGroup {
  /** agy's name for it, e.g. "Gemini Models" or "Claude and GPT models". */
  name: string;
  quota: QuotaData;
}

export type AntigravityQuotaFetchResult =
  | { ok: true; groups: AntigravityQuotaGroup[] }
  | { ok: false; rateLimited: boolean };

export interface DeviceUsage {
  deviceId: string;
  tokens: number;
  cost: number;
  calls: number;
}

export interface CloudUsageSummary extends UsageSummary {
  devices: DeviceUsage[];
}

export interface InsightsProgressEvent {
  jobId: string;
  stage:
    | "validating"
    | "scanning"
    | "extracting_facets"
    | "aggregating"
    | "analyzing"
    | "generating_report";
  current: number;
  total: number;
  message: string;
}

export type InsightsGenerateResult =
  | { ok: true; jobId: string; reportPath: string }
  | {
      ok: false;
      jobId: string;
      error: { code: string; message: string; detail?: string };
    };

export interface GitBranchInfo {
  name: string;
  hash: string;
  isCurrent: boolean;
  isRemote: boolean;
  upstream: string | null;
  ahead: number;
  behind: number;
}

export interface GitLogEntry {
  hash: string;
  parents: string[];
  refs: string[];
  author: string;
  date: string;
  message: string;
}

export interface GitCommitFile {
  name: string;
  additions: number;
  deletions: number;
  binary: boolean;
  isImage: boolean;
  imageOld: string | null;
  imageNew: string | null;
}

export interface GitCommitDetail {
  message: string;
  diff: string;
  files: GitCommitFile[];
}

export type GitFileStatus = "M" | "A" | "D" | "R" | "C" | "U" | "?";

export interface GitStatusEntry {
  path: string;
  status: GitFileStatus;
  staged: boolean;
  originalPath?: string;
}

export interface GitStashEntry {
  index: number;
  message: string;
  hash: string;
  date: string;
}

export interface GitTagInfo {
  name: string;
  hash: string;
  isAnnotated: boolean;
  message: string;
  date: string;
}

export interface GitRemoteInfo {
  name: string;
  fetchUrl: string;
  pushUrl: string;
}

export interface GitBlameEntry {
  hash: string;
  author: string;
  date: string;
  lineStart: number;
  lineCount: number;
  content: string;
}

export interface GitFileDiff {
  hunks: string[];
  isNew: boolean;
  isDeleted: boolean;
  isBinary: boolean;
}

export type GitMergeState =
  | { type: "none" }
  | { type: "merge" }
  | { type: "rebase"; current: string; total: string }
  | { type: "cherry-pick" };

export type AgentStreamEvent =
  | { type: "stream_start" }
  | { type: "stream_end" }
  | { type: "text_delta"; text: string }
  | { type: "thinking_delta"; thinking: string }
  | { type: "tool_use_start"; id: string; name: string }
  | { type: "tool_start"; name: string; input: Record<string, unknown> }
  | { type: "tool_end"; name: string; content: string; is_error?: boolean }
  | { type: "turn_start"; turn: number }
  | { type: "turn_end"; turn: number }
  | { type: "error"; error: { message: string } }
  | {
      type: "message_start";
      usage?: { input_tokens: number; output_tokens: number };
    }
  | { type: "message_delta"; stop_reason: string | null }
  | {
      type: "approval_request";
      request_id: string;
      tool_name: string;
      tool_input: Record<string, unknown>;
    }
  | {
      type: "system_init";
      model?: string;
      tools_count?: number;
      session_id?: string;
      slash_commands?: string[];
    }
  | {
      type: "result_info";
      cost_usd?: number;
      input_tokens?: number;
      output_tokens?: number;
      duration_ms?: number;
      num_turns?: number;
    };

export interface FeynestAPI {
  terminal: {
    create: (options: {
      cwd: string;
      shell?: string;
      args?: string[];
      terminalId?: string;
      terminalType?: string;
      origin?: string;
      theme?: "dark" | "light";
      /** The tile's measured size, so the process starts at it (SHR-95). */
      cols?: number;
      rows?: number;
      /** Agents compact themselves at this many tokens; null leaves the agent's own default. */
      autoCompactAt?: number | null;
      /** Restore an agent asleep: it starts when something is sent to it, or on wake. */
      asleep?: boolean;
      /** Optional Named Harness Profile id (T-98), resolved in main process. */
      profileId?: string;
      /** Optional Custom CLI / ACP Registry agent id (T-99), resolved in main process. */
      customAgentId?: string;
      /** Optional bound Subscription Sign-in account id (T-105), resolved in main process. */
      accountId?: string;
      /** Optional Step B folder script reference resolved & trust-checked in main. */
      folderScript?: {
        repoPath: string;
        scriptId: string;
        branch?: string;
        isPrimary?: boolean;
      };
    }) => Promise<number | { ptyId: number; accountId?: string }>;
    /** Starts a sleeping agent now; false when it isn't asleep. */
    wake?: (ptyId: number) => Promise<boolean>;
    /** A sleeping agent's process started (electron/pty-manager.ts). */
    onWoke?: (callback: (ptyId: number, pid: number) => void) => () => void;
    /** An idle agent's process was stopped; it starts again when needed. */
    onSlept?: (callback: (ptyId: number) => void) => () => void;
    /** A sleeping agent couldn't be started again. */
    onWakeFailed?: (callback: (ptyId: number, error: string) => void) => () => void;
    /**
     * The process this tile already has, still running after the window
     * closed, reloaded or crashed; null when there's none to reattach to.
     */
    attach: (terminalId: string) => Promise<TerminalAttachment | null>;
    /** Destroys a live PTY by terminalId (used when deleting an inactive workdesk). */
    destroyByTerminal?: (terminalId: string) => Promise<void>;
    destroy: (ptyId: number) => Promise<void>;
    getPid: (ptyId: number) => Promise<number | null>;
    input: (ptyId: number, data: string) => void;
    resize: (ptyId: number, cols: number, rows: number) => void;
    notifyThemeChanged: (ptyId: number) => void;
    onOutput: (callback: (ptyId: number, data: string) => void) => () => void;
    onExit: (callback: (ptyId: number, exitCode: number) => void) => () => void;
    /** Feynest's optional compaction override was skipped; native agent settings still apply. */
    onCompactionUnavailable: (callback: (notice: { terminalId: string; reason: string }) => void) => () => void;
    /**
     * An agent terminal started without Feynest's workspace tools, and why.
     * The terminal itself still opens.
     */
    onToolsUnavailable: (
      callback: (notice: {
        terminalId: string;
        terminalType?: string;
        reason: string;
      }) => void,
    ) => () => void;
    /** Fixed main-process cadence for detecting a CLI started inside a shell. */
    waitForCliDetection: () => Promise<void>;
    detectCli: (ptyId: number) => Promise<{
      cliType: TerminalType;
      pid?: number;
      sessionName?: string;
      autoApprove?: boolean;
    } | null>;
  };
  session: {
    /** Main-owned fixed poll cadence, unaffected by hidden-window timer throttling. */
    waitForDiscoveryPoll: (provider: string) => Promise<void>;
    getCodexLatest: () => Promise<string | null>;
    findCodex: (
      cwd: string,
      startedAt?: string,
      createdSince?: string,
    ) => Promise<{
      sessionId: string;
      filePath: string;
      confidence: "medium" | "weak";
    } | null>;
    findClaude: (
      cwd: string,
      startedAt?: string,
      pid?: number | null,
      terminalId?: string,
    ) => Promise<{
      sessionId: string;
      filePath: string;
      confidence: "strong" | "medium" | "weak";
    } | null>;
    findWuu: (
      cwd: string,
      startedAt?: string,
    ) => Promise<{
      sessionId: string;
      filePath: string;
      confidence: "medium" | "weak";
    } | null>;
    getPermissionMode: (
      sessionId: string,
      cwd: string,
    ) => Promise<string | null>;
    /** null when the session doesn't record its mode yet. */
    getBypassState: (
      type: string,
      sessionId: string,
      cwd: string,
    ) => Promise<boolean | null>;
    getClaudeByPid: (pid: number) => Promise<string | null>;
    findKimi: (
      cwd: string,
      startedAt?: string,
    ) => Promise<{
      sessionId: string;
      filePath: string;
      confidence: "medium" | "weak";
    } | null>;
    findAntigravity: (terminalId: string) => Promise<{
      sessionId: string;
      confidence: "strong";
    } | null>;
    findOpenCode: (
      cwd: string,
      startedAt?: string,
      /** This terminal, so sessions other terminals hold are skipped. */
      terminalId?: string,
    ) => Promise<{
      sessionId: string;
      filePath: string;
      confidence: "medium" | "weak";
    } | null>;
    /**
     * Resolves at OpenCode's next database write, or after 30s. OpenCode has
     * no hook and creates its session at the first message, so a terminal
     * not yet linked to one waits on this before looking again.
     */
    waitForOpenCodeWrite: () => Promise<void>;
    watch: (
      type: string,
      sessionId: string,
      cwd: string,
    ) => Promise<{ ok: boolean; reason?: string }>;
    unwatch: (sessionId: string) => Promise<void>;
    onTurnComplete: (callback: (sessionId: string) => void) => () => void;
    /**
     * The message this session ended on, or why there isn't one. Read in main
     * because transcripts are files; see electron/reply-transcript.ts for why
     * only the final message crosses back.
     */
    finalReply: (input: {
      sessionId: string;
      provider: string;
      cwd: string;
    }) => Promise<
      | { status: "ready"; text: string; turn?: string }
      | { status: "mid-task" }
      | { status: "no-reply" }
      | { status: "unavailable"; reason: string }
    >;
  };
  /** Undoing an agent's turn (T10): by terminal and turn, never by path. */
  turns: {
    list: (terminalId: string) => Promise<TurnListResult | null>;
    preview: (terminalId: string, seq: number) => Promise<TurnPreviewResult | null>;
    undo: (terminalId: string, seq: number) => Promise<TurnChangeResult | null>;
    redo: (terminalId: string) => Promise<TurnChangeResult | null>;
    onChanged: (callback: (payload: { terminalId: string }) => void) => () => void;
  };
  /**
   * Open in your editor (T20). Main finds the editors and refuses a path
   * outside the open projects.
   */
  editor: {
    list: () => Promise<EditorInfo[]>;
    open: (editorId: string, target: EditorTarget) => Promise<EditorOpenResult>;
  };
  /**
   * System notifications (T16). Main decides when; the window gives the
   * words for each notice and opens what a clicked one was about.
   */
  attention: {
    configure: (state: AttentionState) => Promise<void>;
    answer: (id: string, text: { title: string; body: string }) => Promise<boolean>;
    onNotice: (callback: (notice: AttentionNotice) => void) => () => void;
    onOpen: (callback: (target: AttentionTarget) => void) => () => void;
  };
  telemetry: {
    attachSession: (input: {
      terminalId: string;
      provider: SessionTelemetryProvider;
      sessionId: string;
      cwd: string;
      confidence: "strong" | "medium" | "weak";
    }) => Promise<{ ok: boolean; sessionFile: string | null }>;
    detachSession: (terminalId: string) => Promise<void>;
    updateTerminal: (input: {
      terminalId: string;
      worktreePath?: string;
      provider?: TelemetryProvider;
      ptyId?: number | null;
      shellPid?: number | null;
    }) => Promise<TerminalTelemetrySnapshot>;
    getTerminal: (
      terminalId: string,
    ) => Promise<TerminalTelemetrySnapshot | null>;
    getWorkflow: (
      workflowId: string,
      repoPath: string,
    ) => Promise<WorkflowTelemetrySnapshot | null>;
    listEvents: (input: {
      terminalId: string;
      limit?: number;
      cursor?: string;
    }) => Promise<TelemetryEventPage>;
    onSnapshotChanged: (
      callback: (payload: {
        terminalId: string;
        snapshot: TerminalTelemetrySnapshot;
      }) => void,
    ) => () => void;
  };
  capture: {
    /** Returns void, not a promise — nothing awaits a decision record. */
    record: (entry: CaptureEvent) => void;
    setCanvas: (canvasId: string | null) => void;
    getHealth: () => Promise<CaptureHealth>;
  };
  /** The task being recorded (T4.1; a "run" in the record). */
  run: {
    current: () => Promise<RunInfo | null>;
    /** Starts a run as the user; an open one ends as superseded. */
    start: (goal: string | null) => Promise<RunInfo | null>;
    end: () => Promise<boolean>;
    /** Names the open task; naming it makes it the person's. */
    rename: (goal: string) => Promise<RunInfo | null>;
    onChanged: (
      callback: (update: { run: RunInfo | null; change: RunChange | null }) => void,
    ) => () => void;
  };
  /**
   * Handoffs (SHR-62): where focus is, and when a node copied or an agent
   * terminal was pasted into or had files dropped on it. Main reads the
   * clipboard itself and keeps only a keyed fingerprint.
   */
  /** The workdesk manager in chat mode (T6.2). */
  chat: {
    configureContext: (terminalId: string, policy: import("../../shared/chat-context").ContextPolicy) => Promise<{ ok: boolean; reason?: string }>;
    compact: (terminalId: string) => Promise<{ ok: boolean; reason?: string }>;
    start: (request: { terminalId: string; agent: "claude" | "codex" | "opencode" | "antigravity" | "custom"; cwd: string; sessionId: string | null; fullAccess?: boolean; profileId?: string; customAgentId?: string; accountId?: string }) => Promise<{ ok: boolean; error?: string; accountId?: string }>;
    /** Sends a message with the files attached to it, by id; rejects when a file is gone. */
    send: (terminalId: string, text: string, attachmentIds?: string[]) => Promise<boolean>;
    /** The open dialog, starting in the chat's folder. */
    pickAttachments: (terminalId: string) => Promise<import("../../shared/chat-events").ChatAttachResult>;
    /** Files dragged from Feynest's own Files panel, by path. */
    attachPaths: (paths: string[]) => Promise<import("../../shared/chat-events").ChatAttachResult>;
    /** An attached file in the Mac's Quick Look (elsewhere, its default app). */
    quickLook: (attachmentId: string) => Promise<void>;
    /** A picture an agent looked at in this chat, by the tool call that viewed it (T-80); null when that call viewed none. */
    viewedImage: (terminalId: string, toolCallId: string) => Promise<import("../../shared/viewed-image").ViewedImage | null>;
    /** That picture in the Mac's Quick Look, by the id viewedImage gave it. */
    quickLookViewedImage: (id: string) => Promise<void>;
    /** Files dropped or pasted on the message box. */
    attachFiles: (files: File[]) => Promise<import("../../shared/chat-events").ChatAttachResult>;
    /** Part of Feynest's own window, as an image for the message (CSS px, clamped to the window). */
    attachScreenshot: (rect: { x: number; y: number; width: number; height: number }) => Promise<import("../../shared/chat-events").ChatAttachResult>;
    interrupt: (terminalId: string) => Promise<void>;
    /** Cancels an open ACP turn and sends immediately, or steers on steering drivers (T-108 Phase 2). */
    sendNow: (terminalId: string, text: string, attachmentIds?: string[]) => Promise<boolean>;
    /** Keeps a message for after this turn, though the agent could take it now. It is saved before this answers; false: it wasn't taken. */
    queue: (terminalId: string, text: string, attachmentIds?: string[]) => Promise<boolean>;
    /** Sends a waiting message now, ahead of the others. */
    sendQueued: (terminalId: string, id: string) => Promise<boolean>;
    editQueued: (terminalId: string, id: string, text: string) => Promise<boolean>;
    removeQueued: (terminalId: string, id: string) => Promise<boolean>;
    /** Holds what waits until a usage limit resets (ISO); null stops waiting. */
    waitForLimit: (terminalId: string, until: string | null) => Promise<boolean>;
    /** The person's reaction on something the agent said; null takes it away. */
    react: (terminalId: string, messageId: string, emoji: import("../../shared/chat-reactions").ChatReactionEmoji | null) => Promise<boolean>;
    fork: (
      terminalId: string,
      options?: { turnIndex?: number; targetProvider?: "claude" | "codex" },
    ) => Promise<
      | { ok: true; sessionId: string; agent: "claude" | "codex" | "opencode" | "antigravity" | "custom"; customAgentId?: string; accountId?: string; profileId?: string }
      | { ok: false; error: string }
    >;
    /** Reports whether the chat composer currently holds unsent text so host wakes wait (T-108 Phase 2). */
    setDraftState: (terminalId: string, hasDraft: boolean) => Promise<void>;
    /** `note`: what the person said with a deny; keeping on planning, what they'd change. */
    answer: (terminalId: string, requestId: string, decision: ApprovalDecision, note?: string) => Promise<SettleAskResult>;
    /** Answers the agent's questions, by question id; null skips them. */
    answerQuestion: (terminalId: string, requestId: string, answers: Record<string, string[]> | null) => Promise<SettleAskResult>;
    /** Every chat's currently open asks, for initial dock hydration. `chat:events` keeps it current. */
    openAsks: () => Promise<OpenAsk[]>;
    /** Picks the model, effort or mode for the chat from its next step. */
    configure: (terminalId: string, settings: { model?: string | null; effort?: string | null; mode?: string | null }) => Promise<void>;
    /** The model this agent's chats may switch to when theirs fails (T-107 step 3); null: never. Only a model the agent offers. */
    setFallbackModel: (terminalId: string, model: string | null) => Promise<{ ok: boolean; reason?: string }>;
    stop: (terminalId: string) => Promise<void>;
    /** The terminal's agent is about to be stopped for its chat to take over: it's moving, not closing. */
    expectMove: (terminalId: string) => Promise<void>;
    /** Stops one of the chat agent's background jobs (T-3); false when it can't be stopped. */
    stopJob: (terminalId: string, jobId: string) => Promise<boolean>;
    /** The latest output of one of the chat agent's background jobs, or null. */
    jobOutput: (terminalId: string, jobId: string) => Promise<string | null>;
    /** Opens (or finds) a terminal tile on the canvas that follows one job's output; its id, or not ok. */
    openJobTile: (terminalId: string, jobId: string) => Promise<{ ok: boolean; id?: string; reason?: string }>;
    /** Lists known internal subagent runs for a chat (optional until main handler is wired). */
    subagentRuns?: (terminalId: string) => Promise<import("../../shared/chat-subagents").SubagentRun[]>;
    /** Fetches a bounded trace page for one internal subagent run; main resolves files internally. */
    subagentTrace?: (request: { terminalId: string; runId: string; cursor?: string | null; limit?: number }) => Promise<import("../../shared/chat-subagents").SubagentTracePage>;
    /** Stops one internal subagent run when the provider supports it. */
    stopSubagent?: (request: { terminalId: string; runId: string }) => Promise<{ ok: boolean; reason?: string }>;
    /** The manager's terminal was closed: stops its chat agent and drops the chat. */
    forget: (terminalId: string) => Promise<void>;
    /** `seq` is the latest group of `onEvents` the record holds. Show it with `loadChat`, which minds the order. */
    snapshot: (terminalId: string) => Promise<{ running: boolean; sessionId: string | null; events: ChatEvent[]; seq?: number }>;
    onEvent: (callback: (payload: { terminalId: string; event: ChatEvent }) => void) => () => void;
    /** The same events as they're sent, several at a time: for drawing them in one go. */
    onEvents: (callback: (items: ChatEventItem[]) => void) => () => void;
  };
  handoff: {
    /** A node ref (`terminal:…`, `browser:…`, `note:…`), or null for Feynest's panels. */
    focus: (node: string | null) => Promise<void>;
    copied: (node: string) => Promise<void>;
    pasted: (terminalId: string) => Promise<void>;
    droppedFiles: (terminalId: string, paths: string[], fromFilesPanel: boolean) => Promise<void>;
    /** A copy in a browser tile's page, which only main can see. */
    onGuestCopied: (callback: (payload: { sourceWebContentsId: number }) => void) => () => void;
  };
  browserConnection: {
    beginPairing: () => Promise<{
      endpoint: string;
      code: string;
      expiresAt: string;
    }>;
    listTabs: () => Promise<Array<{
      binding: import("../../shared/browser-connection").ConnectedTabBinding;
      connection: import("../../shared/browser-connection").ConnectedBrowserConnection;
    }>>;
    openExtensionFolder: () => Promise<string>;
    execute: (input: {
      bindingId: string;
      action: import("../../shared/browser-controller").BrowserActionName;
      params: Record<string, unknown>;
    }) => Promise<unknown>;
  };
  managerRole: {
    set: (
      input: {
        terminalId: string;
        cli: string | null;
        canvasId: string | null;
        sessionId?: string | null;
        sessionFile?: string | null;
      } | null,
    ) => void;
    listSessions: () => Promise<ManagerSessionRow[]>;
    getCurrent: () => Promise<ManagerTenure | null>;
  };
  managerChat: {
    send: (
      target: {
        terminalId: string;
        ptyId: number;
        terminalType: string;
        worktreePath: string;
      },
      message: string,
    ) => Promise<{ ok: boolean; error?: string; detail?: string }>;
  };
  diagnostics: {
    recordRenderEvent: (input: RenderDiagnosticEventInput) => Promise<void>;
    getRenderLogInfo: () => Promise<RenderDiagnosticsLogInfo>;
  };
  lifecycle: {
    onVisible: (
      callback: (payload: { reason: string; timestamp: number }) => void,
    ) => () => void;
  };
  project: {
    selectDirectory: () => Promise<string | null>;
    /** Those of these folders that no longer exist (or aren't folders). */
    missingFolders: (paths: string[]) => Promise<string[]>;
    /** Multi-select sibling of `selectDirectory`; `[]` when the sheet is
     * cancelled. Used by first-run setup, which asks for folders plural. */
    selectDirectories: () => Promise<string[]>;
    createDirectory: () => Promise<string | null>;
    scan: (dirPath: string) => Promise<{
      name: string;
      path: string;
      worktrees: { path: string; branch: string; isPrimary: boolean }[];
    } | null>;
    listChildGitRepos: (
      dirPath: string,
    ) => Promise<{ name: string; path: string }[]>;
    rescanWorktrees: (
      dirPath: string,
    ) => Promise<{ path: string; branch: string; isPrimary: boolean }[]>;
    verifyWorktreeMerge?: (input: {
      repoPath: string;
      worktreePath: string;
      targetBranch?: string;
      verifyCommand?: string;
      timeoutMs?: number;
    }) => Promise<{
      ok: boolean;
      branch: string;
      targetBranch: string;
      cleanMerge: boolean;
      conflicts: string[];
      verifyRan: boolean;
      verifyPassed: boolean | null;
      verifyExitCode: number | null;
      timedOut?: boolean;
      dirtyWorktree?: boolean;
      uncommittedFiles?: string[];
      outputTail: string;
      durationMs: number;
      error?: string;
    }>;
    createWorktree: (
      repoPath: string,
      branch: string,
      options?: { baseBranch?: string | null; copyFiles?: boolean },
    ) => Promise<
      | {
          ok: true;
          path: string;
          branch?: string;
          port?: number;
          worktrees: { path: string; branch: string; isPrimary: boolean }[];
          copiedFiles?: string[];
          copyWarnings?: string[];
          setupScripts?: import("../../shared/folder-config").FolderScript[];
          setupRequiresTrust?: boolean;
          repoScriptsHash?: string | null;
          repoConfigFormat?: import("../../shared/folder-config").RepoConfigFormat | null;
        }
      | { ok: false; error: string }
    >;
    removeWorktree: (
      repoPath: string,
      worktreePath: string,
      force?: boolean,
      options?: { runArchive?: boolean; deleteBranch?: boolean },
    ) => Promise<
      | {
          ok: true;
          worktrees: { path: string; branch: string; isPrimary: boolean }[];
          archiveRan?: boolean;
          archiveWarnings?: string[];
          branchDeleted?: boolean;
          branchDeleteWarning?: string;
        }
      | { ok: false; error: string }
    >;
    worktreeSummary?: (
      repoPath: string,
      worktreePath: string,
    ) => Promise<{
      branch: string;
      primaryBranch: string | null;
      dirtyCount: number;
      ahead: number;
      behind: number;
      baseBranch: string | null;
      port: number;
    }>;
    mergeWorktree?: (
      repoPath: string,
      worktreePath: string,
      expectedTargetBranch?: string,
    ) => Promise<{
      ok: boolean;
      branch: string;
      targetBranch: string;
      summary?: string;
      conflicts?: string[];
      error?: string;
    }>;
    deleteFolder: (
      projectPath: string,
    ) => Promise<{ ok: true } | { ok: false; error: string }>;
    /** Whether to offer agent instructions for this project folder, and what they'd change. Only reads. */
    instructionsStatus: (dirPath: string) => Promise<ProjectInstructionsStatus>;
    /** Adds or updates Feynest's agent instructions: AGENTS.md, and CLAUDE.md importing it. */
    setUpInstructions: (dirPath: string) => Promise<SetUpProjectInstructionsResult>;
    /** Has an agent tell a folder's changes in a few steps. Runs one only when they aren't told yet. */
    readThrough: (folder: string) => Promise<import("../../shared/change-walkthrough").WalkthroughResult>;
    /** Whether the folder is still as it was when `key` was made. */
    readThroughCurrent: (folder: string, key: string) => Promise<boolean>;
    diff: (worktreePath: string) => Promise<{
      diff: string;
      files: {
        name: string;
        additions: number;
        deletions: number;
        binary: boolean;
        isImage: boolean;
        imageOld: string | null;
        imageNew: string | null;
      }[];
    }>;
  };
  git: {
    watch: (worktreePath: string) => Promise<void>;
    unwatch: (worktreePath: string) => Promise<void>;
    branches: (worktreePath: string) => Promise<GitBranchInfo[]>;
    log: (worktreePath: string, count?: number) => Promise<GitLogEntry[]>;
    isRepo: (dirPath: string) => Promise<boolean>;
    commitDetail: (
      worktreePath: string,
      hash: string,
    ) => Promise<GitCommitDetail | null>;
    checkout: (worktreePath: string, ref: string) => Promise<void>;
    init: (worktreePath: string) => Promise<void>;
    status: (worktreePath: string) => Promise<GitStatusEntry[]>;
    stage: (worktreePath: string, paths: string[]) => Promise<void>;
    unstage: (worktreePath: string, paths: string[]) => Promise<void>;
    discard: (
      worktreePath: string,
      trackedPaths: string[],
      untrackedPaths: string[],
    ) => Promise<void>;
    commit: (worktreePath: string, message: string) => Promise<string>;
    push: (worktreePath: string) => Promise<string>;
    pull: (worktreePath: string) => Promise<string>;
    amend: (worktreePath: string, message: string) => Promise<string>;
    fetch: (worktreePath: string, remote?: string) => Promise<string>;
    // Stash
    stashList: (worktreePath: string) => Promise<GitStashEntry[]>;
    stashCreate: (
      worktreePath: string,
      message: string,
      includeUntracked: boolean,
    ) => Promise<void>;
    stashApply: (worktreePath: string, index: number) => Promise<void>;
    stashPop: (worktreePath: string, index: number) => Promise<void>;
    stashDrop: (worktreePath: string, index: number) => Promise<void>;
    // Branch management
    branchCreate: (
      worktreePath: string,
      name: string,
      startPoint?: string,
    ) => Promise<void>;
    branchDelete: (
      worktreePath: string,
      name: string,
      force: boolean,
    ) => Promise<void>;
    branchRename: (
      worktreePath: string,
      oldName: string,
      newName: string,
    ) => Promise<void>;
    // Tags
    tagList: (worktreePath: string) => Promise<GitTagInfo[]>;
    tagCreate: (
      worktreePath: string,
      name: string,
      ref: string,
      message?: string,
    ) => Promise<void>;
    tagDelete: (worktreePath: string, name: string) => Promise<void>;
    // Remotes
    remoteList: (worktreePath: string) => Promise<GitRemoteInfo[]>;
    remoteAdd: (
      worktreePath: string,
      name: string,
      url: string,
    ) => Promise<void>;
    remoteRemove: (worktreePath: string, name: string) => Promise<void>;
    remoteRename: (
      worktreePath: string,
      oldName: string,
      newName: string,
    ) => Promise<void>;
    // Merge / Rebase / Cherry-pick
    merge: (worktreePath: string, ref: string) => Promise<string>;
    mergeAbort: (worktreePath: string) => Promise<void>;
    rebase: (worktreePath: string, ref: string) => Promise<string>;
    rebaseAbort: (worktreePath: string) => Promise<void>;
    rebaseContinue: (worktreePath: string) => Promise<string>;
    cherryPick: (worktreePath: string, hash: string) => Promise<string>;
    cherryPickAbort: (worktreePath: string) => Promise<void>;
    mergeState: (worktreePath: string) => Promise<GitMergeState>;
    // File diff & partial staging
    fileDiff: (
      worktreePath: string,
      filePath: string,
      staged: boolean,
    ) => Promise<GitFileDiff>;
    stageHunk: (
      worktreePath: string,
      filePath: string,
      hunkHeader: string,
    ) => Promise<void>;
    unstageHunk: (
      worktreePath: string,
      filePath: string,
      hunkHeader: string,
    ) => Promise<void>;
    // Blame
    blame: (worktreePath: string, filePath: string) => Promise<GitBlameEntry[]>;
    // Events
    onChanged: (callback: (worktreePath: string) => void) => () => void;
    onLogChanged: (callback: (worktreePath: string) => void) => () => void;
    onPresenceChanged: (
      callback: (worktreePath: string, payload: { isGitRepo: boolean }) => void,
    ) => () => void;
  };
  search: {
    fileContents: (
      query: string,
      worktreePath?: string,
    ) => Promise<Array<{ filePath: string; line: number; preview: string }>>;
    sessionContents: (
      query: string,
    ) => Promise<
      Array<{
        sessionId: string;
        filePath: string;
        lineNumber: number;
        preview: string;
      }>
    >;
    listSessions: (projectDirs: string[]) => Promise<
      Array<{
        sessionId: string;
        provider: "claude" | "codex" | "kimi" | "opencode";
        projectDir: string;
        filePath: string;
        firstPrompt: string;
        startedAt: string;
        lastActivityAt: string;
        estimatedMessageCount: number;
        fileSize: number;
      }>
    >;
    listSessionsPage: (
      projectDirs: string[],
      options: { limit: number; offset?: number; excludeSessionIds?: string[] },
    ) => Promise<{
      entries: Array<{
        sessionId: string;
        provider: "claude" | "codex" | "kimi" | "opencode";
        projectDir: string;
        filePath: string;
        firstPrompt: string;
        startedAt: string;
        lastActivityAt: string;
        estimatedMessageCount: number;
        fileSize: number;
      }>;
      total: number;
      hasMore?: boolean;
    }>;
  };
  /** What agents ask to change on the canvas, that isn't theirs. */
  canvasRequests: {
    list: () => Promise<import("../../shared/canvas-ops").CanvasRequest[]>;
    /** Whether what was waiting before couldn't be read. True once. */
    unread: () => Promise<boolean>;
    answer: (id: string, decision: import("../../shared/canvas-ops").CanvasDecision, note?: string) => Promise<{ ok: true } | { ok: false; error: string }>;
    drop: (id: string) => Promise<void>;
    onChanged: (callback: (list: import("../../shared/canvas-ops").CanvasRequest[]) => void) => () => void;
  };
  state: {
    load: () => Promise<PersistedCanvasState | null>;
    /** What was loaded is open. Until then nothing is saved. */
    opened: () => Promise<void>;
    /** Save what's open over what couldn't be opened, which is kept beside it. */
    replace: () => Promise<void>;
    save: (state: unknown) => Promise<void>;
    onFlushBeforeQuit: (callback: () => void) => () => void;
    notifyFlushComplete: () => void;
  };
  snapshots: {
    list: () => Promise<
      Array<{
        id: string;
        savedAt: number;
        terminalCount: number;
        projectCount: number;
        label?: string;
      }>
    >;
    read: (id: string) => Promise<unknown | null>;
    append: (args: {
      savedAt: number;
      terminalCount: number;
      projectCount: number;
      label?: string;
      body: unknown;
    }) => Promise<{
      id: string;
      savedAt: number;
      terminalCount: number;
      projectCount: number;
      label?: string;
    }>;
  };
  workspace: {
    save: (data: string) => Promise<string | null>;
    open: () => Promise<string | null>;
    saveToPath: (filePath: string, data: string) => Promise<void>;
    setTitle: (title: string) => Promise<void>;
  };
  canvas: {
    pickBackgroundImage: () => Promise<string | null>;
  };
  browserIdentity: {
    clearData: (
      identityId: string,
    ) => Promise<
      import("../../shared/browser-partition-registry").BrowserPartitionEraseResult
    >;
    listOrphanPartitions: (
      identityIds: string[],
    ) => Promise<
      import("../../shared/browser-partition-registry").OrphanPartitionSummary[]
    >;
    eraseOrphanPartition: (input: {
      identityId: string;
      identityIds: string[];
    }) => Promise<
      import("../../shared/browser-partition-registry").BrowserPartitionEraseResult
    >;
    listImportProfiles: () => Promise<
      import("../../shared/browser-profile-import").ImportableBrowserProfile[]
    >;
    importChromeProfiles: (input: {
      profileIds: string[];
      existingIdentityNames: string[];
    }) => Promise<
      import("../../shared/browser-profile-import").BrowserProfileImportBatchResult
    >;
    /** Copies each imported profile's logins from its Chrome profile again (SHR-132). */
    syncFromChrome: (input: {
      profiles: import("../../shared/browser-profile-sync").ChromeSyncRequest[];
    }) => Promise<import("../../shared/browser-profile-sync").ChromeSyncBatch>;
    /** Tells main which Chrome profile each imported profile came from. */
    setSyncSources: (input: {
      profiles: import("../../shared/browser-profile-sync").ChromeSyncRequest[];
    }) => Promise<void>;
    /** Main says an automatic sync is due: the Mac woke, hours passed, or Chrome got a new login. */
    onSyncDue: (callback: (due: import("../../shared/browser-profile-sync").ChromeSyncDue) => void) => () => void;
    listLocalSignIns: () => Promise<
      Record<string, import("../../shared/browser-local-signins").LocalSignInEntry[]>
    >;
    useChromeLogin: (input: { identityId: string; site: string }) => Promise<{
      cleared: boolean;
      synced: boolean;
    }>;
  };
  /**
   * Files shown as tiles on the canvas and in the grid. Only files inside
   * one of the workdesk's folders; main checks each path.
   */
  fileTiles: {
    /** What the file is, its size, and for media the URL it streams from. */
    inspect: (filePath: string) => Promise<import("../../shared/file-tiles").FileTileInfo>;
    /** In the app the system picks for it. */
    openInApp: (filePath: string) => Promise<void>;
    /** Quick Look on a Mac; elsewhere, in its app. */
    quickLook: (filePath: string) => Promise<void>;
    /**
     * Save a picture, video, sound or PDF pasted or dropped from outside in
     * `<folder>/.feynest/media/`; `folder` must be one of this workdesk's.
     */
    saveMedia: (
      folder: string,
      bytes: Uint8Array,
      name: string,
    ) => Promise<{ ok: true; path: string } | { ok: false; reason: "not_a_folder" | "empty" | "unsupported" | "too_large" }>;
  };
  fs: {
    /** One folder's entries, folders first, or why it can't be read. */
    listDir: (
      dirPath: string,
    ) => Promise<{ entries: { name: string; isDirectory: boolean; size: number; mtimeMs: number; isSymlink: boolean }[] } | { error: string }>;
    /**
     * A git project's whole tree, or word to load it a folder at a time:
     * a folder that isn't a git repository, or a project too large for one tree.
     */
    thumbnail: (filePath: string, maxSize?: number) => Promise<import("../../shared/fs-thumbnail").ThumbnailResult>;
    listAllFiles: (
      dirPath: string,
    ) => Promise<
      | { type: "git"; paths: string[] }
      | { type: "lazy"; reason: "not-git" | "large" }
    >;
    /** Ignored paths; `collapsed` gives a wholly ignored folder by its name only, not every file inside it. */
    listIgnoredFiles: (dirPath: string, options?: { collapsed?: boolean }) => Promise<string[]>;
    readFile: (
      filePath: string,
    ) => Promise<
      { type: string; content: string } | { error: string; size?: string }
    >;
    writeFile: (
      filePath: string,
      content: string,
    ) => Promise<{ changed: boolean }>;
    copy: (
      sources: string[],
      destDir: string,
    ) => Promise<{
      copied: string[];
      skipped: string[];
    }>;
    getFilePath: (file: File) => string;
    rename: (oldPath: string, newName: string) => Promise<void>;
    move: (oldPath: string, newPath: string) => Promise<void>;
    delete: (targetPath: string) => Promise<void>;
    mkdir: (dirPath: string, name: string) => Promise<void>;
    createFile: (dirPath: string, name: string) => Promise<void>;
    reveal: (targetPath: string) => Promise<void>;
    /**
     * Watches a folder: its whole tree (`recursive`), or only its own
     * entries. Main may refuse (too many folders watched, or the folder is
     * gone); a refused watch isn't watched and needs no unwatch.
     */
    watchDir: (dirPath: string, recursive: boolean) => Promise<import("../../shared/file-watch").WatchDirResult>;
    unwatchDir: (dirPath: string, recursive: boolean) => Promise<void>;
    unwatchAllDirs: () => Promise<void>;
    onDirChanged: (callback: (dirPath: string) => void) => () => void;
    /** Watches that stopped (macOS couldn't keep them); they're no longer watched. */
    onWatchFailed: (
      callback: (failures: import("../../shared/file-watch").WatchDirFailure[]) => void,
    ) => () => void;
  };
  agents: {
    /**
     * Which agent CLIs are installed, and their versions. Cached in main for
     * the app's lifetime; `refresh` re-runs detection.
     */
    detect: (options?: {
      commandOverrides?: Record<string, string>;
      refresh?: boolean;
    }) => Promise<AgentDetection[]>;
  };
  onboarding: {
    /** Pre-flight system-default auth readiness for installed built-in CLIs. */
    checkAuth: (options?: {
      agents?: string[];
      commandOverrides?: Record<string, string>;
    }) => Promise<
      Record<
        string,
        {
          status: "ready" | "needs_signin" | "unknown";
          email?: string;
          detail?: string;
        }
      >
    >;
    /** Inline guided OAuth sign-in for a built-in CLI during first-run setup. */
    signIn: (input: {
      harness: "claude" | "codex" | "antigravity";
      commandOverrides?: Record<string, string>;
    }) => Promise<{
      ok: boolean;
      email?: string;
      error?: string;
    }>;
    /** Creates or reuses ~/Feynest Starter with sample brief, notes, and script. */
    createStarter: () => Promise<{
      path: string;
      name: string;
      created: boolean;
    }>;
    /** Classifies a chosen folder to tailor Magic First Prompts automatically. */
    inspectFolder: (dirPath: string) => Promise<{
      kind: "starter" | "code" | "general";
      hasGit: boolean;
      hasPackageJson: boolean;
      fileCount: number;
    }>;
    /** Explicitly pre-trusts a folder for Claude/Codex/Antigravity when the user opts in. */
    trustFolder: (input: {
      folder: string;
      agents: Array<"claude" | "codex" | "antigravity">;
    }) => Promise<
      Array<{
        agent: "claude" | "codex" | "antigravity";
        status: "trusted" | "already" | "left_alone" | "failed";
        detail?: string;
      }>
    >;
  };
  record: {
    /**
     * Newest-first slice of the decision record — the same append-only log
     * the `recall` tool reads, finally pointed at the UI as well.
     */
    list: (options?: {
      limit?: number;
      canvasId?: string | null;
    }) => Promise<CaptureEntryView[]>;
  };
  artifacts: {
    /** A workdesk's artifacts, by folder and worktree (docs/architecture/artifacts.md). */
    list: (workdeskId: string) => Promise<import("../../shared/artifacts").ArtifactSummary[]>;
    /** The artifact a tile's manifest path names, when it is one of a workdesk's; null otherwise. */
    inspect: (manifestPath: string, workdeskId?: string) => Promise<import("../../shared/artifacts").ArtifactSummary | null>;
    get: (key: string) => Promise<import("../../shared/artifacts").ArtifactSummary | null>;
    versions: (key: string) => Promise<import("../../shared/artifacts").ArtifactVersion[]>;
    /** The person's "Save version": snapshots the live folder. */
    saveVersion: (key: string, note?: string) => Promise<import("../../shared/artifacts").ArtifactVersion>;
    /** Puts a version back as the live folder, as a new version. */
    restore: (key: string, n: number) => Promise<import("../../shared/artifacts").ArtifactVersion>;
    setAllowInternet: (key: string, on: boolean) => Promise<import("../../shared/artifacts").ArtifactSummary | null>;
    reveal: (key: string) => Promise<void>;
    /** Moves the artifact's folder to the Trash. */
    trash: (key: string) => Promise<boolean>;
    /** Draws its thumbnail now; its address, or null. */
    thumbnail: (key: string) => Promise<string | null>;
    /** Returns the last saved check report from `.versions/check.json`, if any. */
    lastCheck: (key: string) => Promise<import("../../shared/artifact-check").ArtifactCheckReport | null>;
    /** Runs honest multi-viewport verification across dark, light, phone, tile, and declared states. */
    check: (key: string, opts?: import("../../shared/artifact-check").ArtifactCheckOptions) => Promise<import("../../shared/artifact-check").ArtifactCheckReport>;
    /** Exports the artifact in a type-appropriate format via a native Save dialog. */
    export: (key: string, format: import("../../shared/artifact-export").ArtifactExportFormat) => Promise<import("../../shared/artifact-export").ArtifactExportResult>;
    onChanged: (callback: (change: import("../../shared/artifacts").ArtifactsChanged) => void) => () => void;
  };
  memory: {
    /** Feynest's memory for a workdesk or a folder (shared/memory.ts). */
    view: (request: import("../../shared/memory").MemoryViewRequest) => Promise<import("../../shared/memory").MemoryViewData | null>;
    /** A saved note's status now, or null when it's gone. */
    noteStatus: (filePath: string) => Promise<import("../../shared/memory").MemoryNote["status"] | null>;
    /** The person's approve, edit, forget, keep, restore or new note. */
    act: (action: import("../../shared/memory").MemoryAction) => Promise<{ ok: boolean; reason?: string; version?: number }>;
    /** One note in full: earlier versions, what happened to it, and the curator's reason. */
    detail: (filePath: string) => Promise<import("../../shared/memory").MemoryNoteDetail | null>;
    launchBrief: (terminalId: string) => Promise<import("../../shared/memory").LaunchBrief | null>;
    onLaunchBrief: (callback: (terminalId: string) => void) => () => void;
    /** Anything in Feynest's memory changed. */
    onStoreChanged: (callback: () => void) => () => void;
  };
  history: import('../../shared/history').HistoryApi;
  /** The memory curator: which runner, its model, status, and its proposals. Confirm-only. */
  curator: {
    status: () => Promise<import("../../shared/curator").CuratorSetupStatus | null>;
    /** Its proposals for a workdesk, for the Memory view. */
    reviews: (workdeskId: string) => Promise<import("../../shared/curator").CuratorReviews | null>;
    /** The person's Save, Reject or Undo on a proposal. */
    review: (act: import("../../shared/curator").CuratorReviewAct) => Promise<{ ok: boolean; reason?: string }>;
    choose: (choice: import("../../shared/curator").CuratorChoice) => Promise<{ ok: boolean; reason?: string; status: import("../../shared/curator").CuratorSetupStatus } | null>;
    /** Starts or resumes the pinned model download; only on the person's click. */
    downloadModel: () => Promise<import("../../shared/curator").CuratorSetupStatus | null>;
    cancelDownload: () => Promise<import("../../shared/curator").CuratorSetupStatus | null>;
    removeModel: () => Promise<import("../../shared/curator").CuratorSetupStatus | null>;
    cancelRun: () => Promise<import("../../shared/curator").CuratorSetupStatus | null>;
    nightlyStatus?: (workdeskId?: string | null) => Promise<import("../../shared/curator").CuratorNightlyState | null>;
    setNightlyConfig?: (patch: { enabled?: boolean; hour?: number }) => Promise<{ ok: boolean; config?: import("../../shared/curator").CuratorNightlyConfig; reason?: string }>;
    runNightlyTidyNow?: (workdeskId?: string | null) => Promise<{ ok: boolean; created: number; summary: string; diffs: import("../../shared/curator").CuratorTidyDiff[]; reason?: string }>;
    /** Has the curator map a folder; only on the person's click. */
    mapFolder?: (workdeskId: string, folder: string) => Promise<import("../../shared/architecture-map").FolderMapResult>;
    resolveTidyDiff?: (id: string, act: "keep" | "undo") => Promise<{ ok: boolean; reason?: string }>;
    onChanged: (callback: () => void) => () => void;
  };
  fonts: {
    listDownloaded: () => Promise<string[]>;
    /** A downloaded font's file, by its registry file name. */
    read: (fileName: string) => Promise<ArrayBuffer>;
    /** Downloads a registry font, by its file name. */
    download: (fileName: string) => Promise<{
      ok: boolean;
      error?: string;
    }>;
  };

  cli: {
    isRegistered: () => Promise<boolean>;
    register: () => Promise<{ ok: boolean; skillInstalled: boolean }>;
    unregister: () => Promise<boolean>;
    validateCommand: (
      command: string,
      args?: string[],
    ) => Promise<
      | { ok: true; resolvedPath: string; version: string | null }
      | { ok: false; error: string }
    >;
  };
  composer: {
    submit: (request: ComposerSubmitRequest) => Promise<ComposerSubmitResult>;
    compactAgent: (terminalId: string, ptyId: number) => Promise<{ ok: boolean; reason?: "invalid" | "unsupported" | "not_attached" | "not_running" | "busy" | "draft" | "failed"; detail?: string }>;
  };
  usage: {
    query: (dateStr: string) => Promise<UsageSummary>;
    queryRange: (
      startDate: string,
      endDate: string,
    ) => Promise<UsageRangeSummary>;
    queryCloud?: (dateStr: string) => Promise<CloudUsageSummary | null>;
    queryRangeCloud?: (
      startDate: string,
      endDate: string,
    ) => Promise<CloudUsageRangeSummary | null>;
    heatmap: () => Promise<Record<string, { tokens: number; cost: number }>>;
    workdeskActivity?: () => Promise<WorkdeskActivitySummary>;
    weekShareCard?: (days?: number) => Promise<WeekShareCardData>;
    heatmapCloud?: () => Promise<Record<string, { tokens: number; cost: number }> | null>;
    listDevices?: () => Promise<Array<{
      hostId: string;
      hostName: string;
      channel?: "dev";
      kind?: UsageRelayHostKind;
      isLocal: boolean;
      online: boolean;
      lastSeenAt?: string;
      hasCachedSnapshot: boolean;
    }>>;
    queryMultiDevice?: (input?: {
      range?: UsageRelayRangeV1;
      selectedHostIds?: string[];
      forceRefresh?: boolean;
    }) => Promise<MergedDeviceUsageV1>;
  };
  quota: {
    fetch: () => Promise<QuotaFetchResult>;
  };
  codexQuota: {
    fetch: () => Promise<QuotaFetchResult>;
  };
  antigravityQuota: {
    fetch: () => Promise<AntigravityQuotaFetchResult>;
  };
  summary: {
    generate: (input: {
      terminalId: string;
      sessionId: string;
      sessionType: "claude" | "codex";
      cwd: string;
      summaryCli: "claude" | "codex";
      locale: "en" | "zh";
    }) => Promise<{
      ok: boolean;
      summary?: string;
      error?: string;
      sessionFileSize?: number;
    }>;
  };
  insights: {
    generate: (
      cliTool: "claude" | "codex",
      jobId: string,
    ) => Promise<InsightsGenerateResult>;
    onProgress: (
      callback: (progress: InsightsProgressEvent) => void,
    ) => () => void;
    openReport: (filePath: string) => Promise<void>;
    getLastReport: () => Promise<string | null>;
  };
  agentKey: {
    status: () => Promise<{ available: boolean; hasKey: boolean; maskedHint: string | null }>;
    set: (apiKey: string) => Promise<{ available: boolean; hasKey: boolean; maskedHint: string | null }>;
    migrateLegacy: (rawValue: string) => Promise<{ available: boolean; hasKey: boolean; maskedHint: string | null }>;
  };
  browserLogins: {
    status: () => Promise<{ available: boolean; touchIdAvailable: boolean }>;
    list: (filter?: { identityId?: string; site?: string }) => Promise<import("../../shared/browser-logins").BrowserLoginSummary[]>;
    save: (input: import("../../shared/browser-logins").SaveBrowserLoginInput) => Promise<import("../../shared/browser-logins").BrowserLoginSummary>;
    delete: (id: string) => Promise<boolean>;
    copyPassword: (id: string) => Promise<{ copied: boolean; clearAfterSec: number }>;
    listNeverSave: (identityId: string) => Promise<string[]>;
    removeNeverSave: (identityId: string, site: string) => Promise<boolean>;
    previewChrome: (chromeProfileId: string) => Promise<import("../../shared/browser-logins").ChromeImportableLoginPreview[]>;
    importChrome: (input: { chromeProfileId: string; targetIdentityId: string; selectedKeys: string[] }) => Promise<import("../../shared/browser-logins").ChromeLoginImportResult>;
    matchesForPage: (cardId: string) => Promise<import("../../shared/browser-logins").BrowserAutofillMatch | null>;
    fillForPerson: (cardId: string, loginId: string) => Promise<{ ok: boolean; error?: string }>;
    acceptSaveOffer: (offerId: string) => Promise<import("../../shared/browser-logins").BrowserLoginSummary | null>;
    dismissSaveOffer: (offerId: string) => Promise<boolean>;
    neverSaveOffer: (offerId: string) => Promise<boolean>;
    onSaveOffer: (callback: (offer: import("../../shared/browser-logins").PendingSaveLoginOffer) => void) => () => void;
  };
  agent: {
    start: (
      sessionId: string,
      config: {
        type: "claude-code";
        cwd?: string;
        resumeSessionId?: string;
        baseURL: string;
        apiKey: string;
        model: string;
      },
    ) => Promise<{ slashCommands: string[] }>;
    send: (
      sessionId: string,
      text: string,
      config: {
        type: "anthropic" | "openai" | "claude-code";
        baseURL: string;
        apiKey: string;
        model: string;
        cwd?: string;
        resumeSessionId?: string;
      },
    ) => Promise<void>;
    abort: (sessionId: string) => Promise<void>;
    clear: (sessionId: string) => Promise<void>;
    delete: (sessionId: string) => Promise<void>;
    approve: (sessionId: string, requestId: string) => Promise<void>;
    deny: (
      sessionId: string,
      requestId: string,
      reason?: string,
    ) => Promise<void>;
    onEvent: (
      callback: (sessionId: string, event: AgentStreamEvent) => void,
    ) => () => void;
  };
  wires: {
    onMailboxChanged: (callback: (payload: WireMailboxChange) => void) => () => void;
    onTrackedFlag: (callback: (payload: TrackedHandoffFlag) => void) => () => void;
    onAxiomStatus: (callback: (payload: AxiomWireStatus) => void) => () => void;
    onRestartSummary: (callback: (payload: WireRestartSummary) => void) => () => void;
    onHandoffStatus: (callback: (payload: TrackedHandoffStatus) => void) => () => void;
    /** Something about the wires the user should know, e.g. saving failed. */
    onNotice: (callback: (payload: { message: string }) => void) => () => void;
    /** The window has loaded its workdesk and listens for wire events. */
    windowReady: () => Promise<void>;
    /** Deliver everything waiting for an agent now, in order. */
    flushWaiting: (terminalId: string) => Promise<{ delivered: number; failed: number }>;
    /** Throw away what is waiting for an agent. */
    discardWaiting: (terminalId: string) => Promise<{ discarded: number }>;
    /** Send, from a wire's panel, into a terminal at the end of the wire. */
    sendToTerminal: (request: WireSendRequest) => Promise<WireSendResult>;
    /**
     * Whether a finished turn of `from` (keyed by shared/agent-reply.ts
     * replyKey) already went to `to` as the answer to its question.
     */
    replyAnswered: (input: { from: string; to: string; key: string }) => Promise<boolean>;
  };
  browser: {
    /** A browser action the person starts from the window (Send on a wire), done in main. */
    drive: (cardId: string, action: string, params?: Record<string, unknown>) => Promise<unknown>;
    onDriver: (callback: (state: { cardId: string; driver: string | null; held: "user" | "stopped" | null; asks: import("../../shared/browser-permission").BrowserAsk[] }) => void) => () => void;
    stopDriver: (cardId: string) => Promise<void>;
    resumeDriver: (cardId: string) => Promise<void>;
    /** The person's answer to an agent asking before a risky step (shared/browser-permission.ts); true if it was still open. */
    answerAsk: (askId: string, answer: import("../../shared/browser-permission").BrowserAnswer) => Promise<boolean>;
    /** A tile's record of what agents did on it, newest first (shared/browser-action-log.ts). */
    actions: (cardId: string) => Promise<import("../../shared/browser-action-log").BrowserActionEntry[]>;
    /** One entry's picture of the page before or after, as a data URL; null when it isn't kept. */
    actionPicture: (cardId: string, entryId: string, which: "before" | "after") => Promise<{ url: string; width: number; height: number } | null>;
    clearActions: (cardId: string) => Promise<void>;
    /** What's at a spot on a page this computer serves, for a comment pinned there. */
    pinContext: (cardId: string, point: import("../../shared/browser-pin").PinPoint) => Promise<import("../../shared/browser-pin").PinResult>;
    onAction: (callback: (entry: import("../../shared/browser-action-log").BrowserActionEntry) => void) => () => void;
    notifyWired: (
      target: {
        terminalId: string;
        ptyId: number;
        terminalType: ComposerSupportedTerminalType;
        worktreePath: string;
      },
      message: string,
    ) => Promise<ComposerSubmitResult>;
    onBridgeCall: (
      callback: (payload: BrowserBridgeCallEvent) => void,
    ) => () => void;
    onCanvasBridgeEvent: (
      callback: (payload: CanvasBridgeEvent) => void,
    ) => () => void;
    /** `identityId` when sign-in opened in that profile's own Chrome profile. */
    onExternalAuthRedirect: (
      callback: (payload: { url: string; identityId?: string }) => void,
    ) => () => void;
    revealDownload: (token: string) => Promise<boolean>;
    /** The page in the system's own browser (http and https only). */
    openInDefaultBrowser: (url: string) => Promise<boolean>;
    observationSummary: () => Promise<BrowserObservationSummary>;
    clearObservations: (identityId?: string) => Promise<{ cleared: number }>;
    onPopupRequested: (
      callback: (payload: {
        url: string;
        profileId: string;
        sourceWebContentsId: number;
      }) => void,
    ) => () => void;
    onGuestShortcut: (
      callback: (payload: {
        shortcut: BrowserGuestShortcut;
        sourceWebContentsId: number;
      }) => void,
    ) => () => void;
    onDownloadEvent: (
      callback: (payload: BrowserDownloadEvent) => void,
    ) => () => void;
  };
  app: {
    getMemoryInfo: () => Promise<{ totalBytes: number; availableBytes: number }>;
    homePath: string;
    platform: "darwin" | "win32" | "linux";
    requestClose: () => void;
    setQuitOnLastWindowClosed: (value: boolean) => void;
    /** Whether the window is full screen now. */
    isFullScreen: () => Promise<boolean>;
    /** The window entered or left full screen. */
    onFullScreenChange: (callback: (fullScreen: boolean) => void) => () => void;
  };
  /** Looks for secrets before a commit or a push in Feynest's terminals. */
  secretShield: {
    list: () => Promise<import("../../shared/secret-ask").SecretAsk[]>;
    /** False when it was no longer waiting. */
    answer: (id: string, decision: "once" | "keep") => Promise<boolean>;
    status: () => Promise<{ enabled: boolean; available: boolean }>;
    setEnabled: (enabled: boolean) => Promise<{ enabled: boolean; available: boolean }>;
    onChanged: (callback: (asks: import("../../shared/secret-ask").SecretAsk[]) => void) => () => void;
  };
  analytics: {
    getStatus: () => Promise<{ enabled: boolean; envDisabled: boolean; saveError?: string }>;
    setEnabled: (enabled: boolean) => Promise<{ enabled: boolean; envDisabled: boolean; saveError?: string }>;
  };
  hooks: {
    getSocketPath: () => Promise<string | null>;
    getHealth: () => Promise<{
      socketPath: string | null;
      lastEventAt: string | null;
      eventsReceived: number;
      parseErrors: number;
    }>;
    onSessionStarted: (
      callback: (payload: {
        terminalId: string;
        sessionId: string;
        transcriptPath: string | null;
        cwd: string | null;
      }) => void,
    ) => () => void;
    onTurnComplete: (
      callback: (payload: {
        terminalId: string;
        sessionId: string | null;
      }) => void,
    ) => () => void;
    onStopFailure: (
      callback: (payload: {
        terminalId: string;
        sessionId: string | null;
        error: string | null;
        errorDetails: string | null;
      }) => void,
    ) => () => void;
  };
  sessions: {
    onListChanged: (
      callback: (
        sessions: import("../../shared/sessions").SessionInfo[],
      ) => void,
    ) => () => void;
    onHistoryChanged: (
      callback: (payload: SessionHistoryChangedEvent) => void,
    ) => () => void;
    loadReplay: (
      filePath: string,
    ) => Promise<import("../../shared/sessions").ReplayTimeline>;
    forkSession: (
      sourceFilePath: string,
      turnIndex: number,
      targetProvider?: "claude" | "codex",
    ) => Promise<{ newSessionId: string; newFilePath: string }>;
  };
  menu: {
    syncWorkdesks: (state: NativeMenuState) => Promise<boolean>;
    onCommand: (callback: (command: NativeMenuCommand) => void) => () => void;
    onOpenFolder: (callback: (dirPath: string) => void) => () => void;
    onSelectAll: (callback: () => void) => () => void;
    onReportProblem: (callback: () => void) => () => void;
  };
  /** Tasks (docs/architecture/task-board.md). Refusals come back as results, in words to show. */
  tasks: {
    list: () => Promise<TaskResult<Task[]>>;
    /** `attachmentIds`: files attached in its box (the chat's attachment ids), added once it's made. */
    create: (workdesk: string, input: import("../../shared/task-ops").NewTask, attachmentIds?: string[]) => Promise<TaskResult<Task>>;
    change: (workdesk: string, id: string, op: import("../../shared/task-ops").TaskOp, key?: string) => Promise<TaskResult<Task>>;
    remove: (workdesk: string, id: string) => Promise<TaskResult<void>>;
    handOver: (request: HandOverRequest) => Promise<TaskResult<{ task: Task; try: string; brief: string; queued: boolean }>>;
    sendNow: (workdesk: string, id: string, tryId: string) => Promise<TaskResult<Task>>;
    /** Another look by a second agent, at the files and lines as they are now. */
    verifyAgain: (workdesk: string, id: string) => Promise<TaskResult<Task>>;
    /** Marks its proof as outdated when the files it was taken on have changed. */
    checkProof: (workdesk: string, id: string) => Promise<TaskResult<Task | null>>;
    stop: (workdesk: string, id: string, tryId: string) => Promise<TaskResult<Task>>;
    answer: (workdesk: string, id: string, request: string, text: string) => Promise<TaskResult<Task>>;
    say: (workdesk: string, id: string, text: string, tryId?: string, attachmentIds?: string[]) => Promise<TaskResult<Task>>;
    /** Files attached in the window (the chat's attachment ids), added to the task. */
    addFiles: (workdesk: string, id: string, attachmentIds: string[]) => Promise<TaskResult<Task>>;
    /** Takes a file off the task; a copy Feynest kept is deleted, a picked file stays where it is. */
    removeFile: (workdesk: string, id: string, fileId: string) => Promise<TaskResult<Task>>;
    quickLookFile: (workdesk: string, id: string, fileId: string) => Promise<TaskResult<void>>;
    log: (workdesk: string, id: string, text: string, terminal: string, name: string) => Promise<TaskResult<Task>>;
    attach: (workdesk: string, id: string, fileName: string, data: ArrayBuffer) => Promise<TaskResult<{ relativePath: string; absolutePath: string }>>;
    attachments: (workdesk: string, id: string) => Promise<TaskResult<string>>;
    landed: (workdesk: string) => Promise<TaskResult<void>>;
    subscribe: (handler: (event: TaskEvent) => void) => () => void;
  };
  updater: {
    check: () => Promise<import("../../shared/updater-types").UpdateCheckOutcome>;
    install: () => void;
    getVersion: () => Promise<string>;
    getState: () => Promise<UpdaterSnapshot>;
    onUpdateAvailable: (
      callback: (info: UpdateEventInfo) => void,
    ) => () => void;
    onDownloadProgress: (
      callback: (progress: { percent: number }) => void,
    ) => () => void;
    onUpdateDownloaded: (
      callback: (info: UpdateEventInfo) => void,
    ) => () => void;
    onError: (callback: (error: { message: string }) => void) => () => void;
    onLocationWarning?: (
      callback: (info: { bundlePath: string }) => void,
    ) => () => void;
  };
  profiles?: {
    list: () => Promise<import("../../shared/harness-profiles").HarnessProfilesSnapshot>;
    saveConnection: (
      input: import("../../shared/harness-profiles").ModelConnectionInput,
    ) => Promise<
      | { ok: true; connection: import("../../shared/harness-profiles").ModelConnectionView }
      | { ok: false; error: string }
    >;
    deleteConnection: (id: string) => Promise<{ ok: boolean }>;
    saveProfile: (
      input: import("../../shared/harness-profiles").HarnessProfileInput,
    ) => Promise<
      | { ok: true; profile: import("../../shared/harness-profiles").HarnessProfile }
      | { ok: false; error: string }
    >;
    deleteProfile: (id: string) => Promise<{ ok: boolean }>;
    listModels: (
      request: import("../../shared/model-discovery").ModelDiscoveryRequest,
    ) => Promise<import("../../shared/model-discovery").ModelDiscoveryResult>;
    onChanged: (
      callback: (snapshot: import("../../shared/harness-profiles").HarnessProfilesSnapshot) => void,
    ) => () => void;
  };
  customAgents?: {
    list: () => Promise<import("../../shared/custom-agents").CustomAgentsSnapshot>;
    save: (
      input: import("../../shared/custom-agents").CustomAgentInput,
    ) => Promise<
      | { ok: true; agent: import("../../shared/custom-agents").CustomAgentRecord }
      | { ok: false; error: string }
    >;
    setEnabled: (
      id: string,
      enabled: boolean,
    ) => Promise<
      | { ok: true; agent: import("../../shared/custom-agents").CustomAgentRecord }
      | { ok: false; error: string }
    >;
    remove: (id: string) => Promise<{ ok: boolean }>;
    fetchRegistry: (options?: { forceRefresh?: boolean }) => Promise<
      | {
          ok: true;
          catalog: import("../../shared/custom-agents").AcpRegistryCatalog;
          runners: { npx: boolean; uvx: boolean };
        }
      | { ok: false; error: string }
    >;
    installFromRegistry: (agentId: string) => Promise<
      | { ok: true; agent: import("../../shared/custom-agents").CustomAgentRecord }
      | { ok: false; error: string }
    >;
    onChanged: (
      callback: (snapshot: import("../../shared/custom-agents").CustomAgentsSnapshot) => void,
    ) => () => void;
  };
  accounts?: {
    list: () => Promise<import("../../shared/accounts").AccountsSnapshot>;
    refresh: (options?: { forceQuota?: boolean }) => Promise<import("../../shared/accounts").AccountsSnapshot>;
    startLogin: (
      input: import("../../shared/accounts").StartAccountLoginInput,
    ) => Promise<import("../../shared/accounts").AccountLoginResult>;
    cancelLogin: () => Promise<{ ok: boolean }>;
    reauth: (accountId: string) => Promise<import("../../shared/accounts").AccountLoginResult>;
    setDefault: (
      accountId: string,
      source?: string,
    ) => Promise<import("../../shared/accounts").AccountMutationResult>;
    rename: (
      accountId: string,
      label: string,
    ) => Promise<import("../../shared/accounts").AccountMutationResult>;
    remove: (accountId: string) => Promise<import("../../shared/accounts").AccountMutationResult>;
    setFolderDefault: (
      folderPath: string,
      harness: import("../../shared/accounts").AccountHarnessId,
      accountId: string | null,
    ) => Promise<import("../../shared/accounts").AccountMutationResult>;
    listEvents: (options?: {
      limit?: number;
      accountId?: string | null;
    }) => Promise<import("../../shared/accounts").AccountEventRecord[]>;
    analytics: (input: {
      startDate: string;
      endDate: string;
      accountId?: string | null;
      projectPath?: string | null;
    }) => Promise<import("../../shared/accounts").AccountAnalyticsSummary>;
    exportReport: (
      input: import("../../shared/accounts").AccountReportExportInput,
    ) => Promise<import("../../shared/accounts").AccountReportExportResult>;
    onChanged: (
      callback: (snapshot: import("../../shared/accounts").AccountsSnapshot) => void,
    ) => () => void;
  };
  folderConfig?: {
    get: (
      folderPath: string,
    ) => Promise<import("../../shared/folder-config").EffectiveFolderConfig>;
    save: (
      folderPath: string,
      settings: import("../../shared/folder-config").LocalFolderSettings,
    ) => Promise<import("../../shared/folder-config").EffectiveFolderConfig>;
    reset: (
      folderPath: string,
    ) => Promise<import("../../shared/folder-config").EffectiveFolderConfig>;
    /** What the folder is missing for agents. Only reads. */
    check: (folderPath: string) => Promise<import("../../shared/folder-checkup").FolderCheck[]>;
    /** Makes exactly the fix `token` stands for, or nothing. */
    fix: (folderPath: string, id: string, token: string) => Promise<import("../../shared/folder-checkup").FolderFixResult>;
    trust: (
      folderPath: string,
      expectedHash: string,
    ) => Promise<
      | { ok: true; config: import("../../shared/folder-config").EffectiveFolderConfig }
      | { ok: false; error: string }
    >;
    exportRepo: (
      folderPath: string,
    ) => Promise<
      | {
          ok: true;
          filePath: string;
          config: import("../../shared/folder-config").EffectiveFolderConfig;
        }
      | { ok: false; error: string }
    >;
    runSetup: (input: {
      repoPath: string;
      worktreePath: string;
      branch: string;
      scriptId: string;
      runId?: string;
    }) => Promise<
      | {
          ok: true;
          result: {
            ok: boolean;
            exitCode: number | null;
            timedOut: boolean;
            cancelled?: boolean;
            stdoutTail: string;
            stderrTail: string;
            durationMs: number;
            env: import("../../shared/folder-config").WorktreeEnvVars;
          };
        }
      | { ok: false; requiresTrust?: boolean; error: string }
    >;
    cancelSetup?: (runId: string) => Promise<boolean>;
  };
  /** Feynest on the phone (electron/mobile-bridge). */
  mobile?: {
    status: () => Promise<MobileStatus | null>;
    setEnabled: (on: boolean) => Promise<MobileStatus | null>;
    setMacName?: (name: string) => Promise<MobileStatus | null>;
    startPairing: () => Promise<MobileStatus | null>;
    cancelPairing: () => Promise<MobileStatus | null>;
    removeDevice: (deviceId: string) => Promise<MobileStatus | null>;
    setGrants?: (deviceId: string, grants: HostGrant[]) => Promise<MobileStatus | null>;
    notifyWorkdesksChanged?: () => void;
    onChange: (callback: (status: MobileStatus) => void) => () => void;
  };
  /** Other Feynest hosts this one is connected to. Main keeps their keys and connections. */
  hosts?: {
    list: () => Promise<RemoteHost[]>;
    command: (hostId: string, cmd: RemoteCommand) => Promise<RemoteResult>;
    remove: (hostId: string) => Promise<MobileStatus | null>;
    onChange: (callback: (hosts: RemoteHost[]) => void) => () => void;
    onEvent: (callback: (hostId: string, event: RemoteEvent) => void) => () => void;
  };
  notch?: {
    configure: (
      prefs: Partial<import("../../shared/notch-island").NotchPrefs>,
    ) => Promise<import("../../shared/notch-island").NotchPrefs>;
    getPrefs: () => Promise<import("../../shared/notch-island").NotchPrefs>;
    preview: (open?: boolean) => Promise<boolean>;
    getSnapshot: () => Promise<import("../../shared/notch-island").NotchSnapshot | null>;
    getMiniChat: (
      terminalId: string,
    ) => Promise<import("../../shared/notch-island").NotchMiniChatThread | null>;
    setExpanded: (
      expanded: boolean,
      tab?: import("../../shared/notch-island").NotchDrawerTab,
    ) => Promise<void>;
    setTab: (tab: import("../../shared/notch-island").NotchDrawerTab) => Promise<void>;
    setMiniChat: (terminalId: string | null) => Promise<void>;
    setInteractiveFocus: (focused: boolean) => Promise<void>;
    dismissPeek: () => Promise<void>;
    refreshUsage: () => Promise<void>;
    switchAccount: (
      accountId: string,
    ) => Promise<import("../../shared/notch-island").NotchSwitchAccountResult>;
    resolveApproval: (
      payload: import("../../shared/notch-island").NotchResolveApprovalInput,
    ) => Promise<SettleAskResult>;
    answerQuestion: (
      payload: import("../../shared/notch-island").NotchAnswerQuestionInput,
    ) => Promise<SettleAskResult>;
    answerTerminal: (terminalId: string, text: string) => Promise<boolean>;
    answerBrowser: (
      payload: import("../../shared/notch-island").NotchAnswerBrowserAskInput,
    ) => Promise<boolean>;
    answerTask: (
      payload: import("../../shared/notch-island").NotchAnswerTaskAskInput,
    ) => Promise<import("../../shared/notch-island").NotchAnswerTaskResult>;
    sendReply: (terminalId: string, text: string) => Promise<boolean>;
    jump: (target: import("../../shared/notch-island").NotchJumpTarget) => Promise<void>;
    onState: (
      callback: (snapshot: import("../../shared/notch-island").NotchSnapshot) => void,
    ) => () => void;
    onJump: (
      callback: (target: import("../../shared/notch-island").NotchJumpTarget) => void,
    ) => () => void;
  };
  workdeskLinks?: {
    list: (
      workdeskId: string,
    ) => Promise<
      import("../../shared/workdesk-links").WorkdeskLinksResult<
        import("../../shared/workdesk-links").WorkdeskLinkView[]
      >
    >;
    targets: (
      workdeskId: string,
    ) => Promise<
      import("../../shared/workdesk-links").WorkdeskLinksResult<
        import("../../shared/workdesk-links").WorkdeskLinkTarget[]
      >
    >;
    create: (
      input: import("../../shared/workdesk-links").CreateWorkdeskLinkInput,
    ) => Promise<
      import("../../shared/workdesk-links").WorkdeskLinksResult<
        import("../../shared/workdesk-links").WorkdeskLinkView
      >
    >;
    update: (
      input: import("../../shared/workdesk-links").UpdateWorkdeskLinkInput,
    ) => Promise<
      import("../../shared/workdesk-links").WorkdeskLinksResult<
        import("../../shared/workdesk-links").WorkdeskLinkView
      >
    >;
    remove: (
      linkId: string,
      viewerWorkdeskId: string,
    ) => Promise<
      import("../../shared/workdesk-links").WorkdeskLinksResult<{ removed: boolean }>
    >;
    messages: (
      workdeskId: string,
    ) => Promise<
      import("../../shared/workdesk-links").WorkdeskLinksResult<
        import("../../shared/workdesk-links").WorkdeskMessageCard[]
      >
    >;
    send: (
      input: import("../../shared/workdesk-links").SendWorkdeskMessageInput,
    ) => Promise<
      import("../../shared/workdesk-links").WorkdeskLinksResult<
        import("../../shared/workdesk-links").WorkdeskMessageCard
      >
    >;
    resolveAsleep: (
      messageId: string,
      action: "wake" | "hold",
    ) => Promise<
      import("../../shared/workdesk-links").WorkdeskLinksResult<
        import("../../shared/workdesk-links").WorkdeskMessageCard
      >
    >;
    resolveThenClause: (
      workdeskId: string,
      taskId: string,
      clauseId: string,
      action: "approve" | "dismiss",
    ) => Promise<
      import("../../shared/workdesk-links").WorkdeskLinksResult<{ action: string; taskId?: string }>
    >;
    onChanged: (callback: () => void) => () => void;
    onMessageChanged: (
      callback: (card: import("../../shared/workdesk-links").WorkdeskMessageCard) => void,
    ) => () => void;
  };
  schedules?: {
    /** The person typed this into a chat: an offer once they've asked it often enough. */
    typed?: (workdeskId: string, text: string) => Promise<import("../../shared/repeat-requests").RepeatOffer | null>;
    /** That request isn't offered again. */
    settleRepeat?: (workdeskId: string, key: string) => Promise<boolean>;
    list: (
      workdeskId: string,
    ) => Promise<
      import("../../shared/schedules").SchedulesResult<
        import("../../shared/schedules").ScheduleDefinition[]
      >
    >;
    get: (
      workdeskId: string,
      scheduleId: string,
    ) => Promise<
      import("../../shared/schedules").SchedulesResult<
        import("../../shared/schedules").ScheduleDefinition | null
      >
    >;
    create: (
      input: import("../../shared/schedules").CreateScheduleInput,
    ) => Promise<
      import("../../shared/schedules").SchedulesResult<
        import("../../shared/schedules").ScheduleDefinition
      >
    >;
    update: (
      workdeskId: string,
      scheduleId: string,
      patch: import("../../shared/schedules").UpdateScheduleInput,
    ) => Promise<
      import("../../shared/schedules").SchedulesResult<
        import("../../shared/schedules").ScheduleDefinition
      >
    >;
    remove: (
      workdeskId: string,
      scheduleId: string,
    ) => Promise<
      import("../../shared/schedules").SchedulesResult<{ removed: boolean }>
    >;
    runs: (
      workdeskId: string,
      scheduleId: string,
      limit?: number,
    ) => Promise<
      import("../../shared/schedules").SchedulesResult<
        import("../../shared/schedules").ScheduleRun[]
      >
    >;
    readLog: (
      workdeskId: string,
      scheduleId: string,
      runId: string,
    ) => Promise<
      import("../../shared/schedules").SchedulesResult<{
        runId: string;
        log: string;
        truncated: boolean;
      }>
    >;
    runNow: (
      workdeskId: string,
      scheduleId: string,
    ) => Promise<
      import("../../shared/schedules").SchedulesResult<
        import("../../shared/schedules").ScheduleRun
      >
    >;
    discoverNative: () => Promise<
      import("../../shared/schedules").SchedulesResult<
        import("../../shared/schedules").DiscoveredNativeSchedule[]
      >
    >;
    moveNative: (
      workdeskId: string,
      nativeId: string,
    ) => Promise<
      import("../../shared/schedules").SchedulesResult<{
        schedule: import("../../shared/schedules").ScheduleDefinition;
        disableHint: string;
      }>
    >;
    onChanged: (callback: () => void) => () => void;
    onRunChanged: (
      callback: (run: import("../../shared/schedules").ScheduleRun) => void,
    ) => () => void;
  };
  wakes: {
    snapshot: (
      subscriberId?: string,
    ) => Promise<import("../../shared/wake-visibility").WakeVisibilitySnapshot>;
    deliverNow: (
      subscriberId: string,
      key?: string,
    ) => Promise<import("../../shared/wake-visibility").DeliverHeldWakesResult>;
    dismiss: (subscriberId: string, key: string) => Promise<{ ok: boolean }>;
    promoteToTask: (
      subscriberId: string,
      key: string,
    ) => Promise<import("../../shared/wake-visibility").PromoteWakeToTaskResult>;
    stats: () => Promise<import("../../shared/wake-visibility").WakeLatencyStats>;
    onChanged: (
      callback: (
        snapshot: import("../../shared/wake-visibility").WakeVisibilitySnapshot,
      ) => void,
    ) => () => void;
  };
  activity: {
    snapshot: () => Promise<import("../../shared/agent-activity").ActivitySnapshot>;
    onDelta: (callback: (delta: import("../../shared/agent-activity").ActivityDelta) => void) => () => void;
    onResumed: (callback: () => void) => () => void;
  };
  delegations: {
    list: (filter?: {
      subscriberId?: string;
      workdeskId?: string;
      activeOnly?: boolean;
    }) => Promise<import("../../shared/delegation").DelegationRecord[]>;
    cancel: (delegationId: string, reason?: string) => Promise<{ ok: boolean }>;
    onChanged: (callback: () => void) => () => void;
  };
  daemon: {
    status: () => Promise<
      import("../../shared/worker-daemon").WorkerDaemonStatus
    >;
    setEnabled: (enabled: boolean) => Promise<
      import("../../shared/worker-daemon").WorkerDaemonStatus
    >;
    stopSession: (terminalId: string, instanceId?: string) => Promise<{ ok: boolean }>;
    shutdown: () => Promise<{ ok: boolean }>;
  };
  featherweight: {
    getFlags: () => Promise<
      import("../../shared/featherweight-flags").FeatherweightFlagsSnapshot
    >;
  };
  surfaces?: {
    capturePaper: (args: {
      workdeskId: string;
      tileId: string;
      webContentsId: number;
      maxWidth?: number;
      maxHeight?: number;
      targetCssWidth?: number;
      targetCssHeight?: number;
      devicePixelRatio?: number;
      quality?: number;
      theme?: "dark" | "light";
    }) => Promise<{
      ok: boolean;
      blocked?: boolean;
      reasons?: string[];
      placeholder?: "redacted" | "live-busy";
      message?: string;
      url: string | null;
      width?: number;
      height?: number;
      bytes?: number;
      decodedRgbaBytes?: number;
      capturedAt?: number;
      version?: number;
    } | null>;
    setLifecycleState: (args: {
      tileId: string;
      webContentsId: number;
      state: "active" | "frozen";
    }) => Promise<{ ok: boolean; mode: string; reasons?: string[] }>;
    getGuardSignals: (args: { tileId: string; webContentsId?: number }) => Promise<unknown>;
    getPaper: (args: { workdeskId: string; tileId: string }) => Promise<{
      workdeskId: string;
      tileId: string;
      version: number;
      url: string;
      width: number;
      height: number;
      bytes: number;
      capturedAt: number;
    } | null>;
    deletePaper: (args: { workdeskId: string; tileId: string }) => Promise<boolean>;
    clearWorkdesk: (workdeskId: string) => Promise<number>;
    offscreenAcquire?: (args: {
      workdeskId: string;
      tileId: string;
      url: string;
      partition: string;
      width?: number;
      height?: number;
      driven?: boolean;
      theme?: "dark" | "light";
    }) => Promise<
      | { ok: true; tileId: string; workdeskId: string; webContentsId: number; partition: string; url: string; reused: boolean }
      | { ok: false; code: string; message: string }
    >;
    offscreenSetDriven?: (args: { tileId: string; driven: boolean }) => Promise<boolean>;
    offscreenHandoff?: (args: { tileId: string }) => Promise<{
      tileId: string;
      workdeskId: string;
      url: string;
      title: string;
      partition: string;
      scrollOffset: { x: number; y: number };
      paper: {
        workdeskId: string;
        tileId: string;
        version: number;
        url: string;
        width: number;
        height: number;
        bytes: number;
        capturedAt: number;
      } | null;
      paperBlocked: boolean;
    } | null>;
    offscreenClose?: (args: { tileId: string }) => Promise<boolean>;
    onPaperUpdated?: (
      callback: (payload: {
        workdeskId: string;
        tileId: string;
        url: string;
        capturedAt: number;
        width?: number;
        height?: number;
      }) => void,
    ) => () => void;
    ensureArtifactPartition: (workdeskId: string) => Promise<{ partition: string }>;
  };
  cloud: {
    getProfiles: () => Promise<
      Record<
        import("../../shared/execution-target").CloudVendor,
        import("../../shared/execution-target").VendorCloudProfile
      >
    >;
    getCapabilities: () => Promise<
      Record<string, import("../../shared/agent-capabilities").AgentCapabilitySnapshot>
    >;
    getExecution: (
      terminalId: string,
    ) => Promise<import("../../shared/execution-target").ExecutionTargetV1 | null>;
    listExecutions: () => Promise<
      Record<string, import("../../shared/execution-target").ExecutionTargetV1>
    >;
    registerExecution: (
      terminalId: string,
      request: import("../../shared/execution-target").CloudLaunchRequest,
    ) => Promise<import("../../shared/execution-target").ExecutionTargetV1>;
    updateExecution: (
      terminalId: string,
      patch: {
        cloudSessionId?: string;
        cloudUrl?: string;
        handoffBranch?: string;
        observation?: Partial<import("../../shared/execution-target").ObservationV1>;
        lifeV1?: import("../../shared/execution-target").AgentLifeV1;
      },
    ) => Promise<import("../../shared/execution-target").ExecutionTargetV1 | null>;
    sendClaudeFollowUp: (
      terminalId: string,
      text: string,
    ) => Promise<import("../../shared/execution-target").CloudFollowUpResult>;
    teleportClaude: (
      terminalId: string,
      cwd: string,
    ) => Promise<import("../../shared/execution-target").CloudTeleportResult>;
    openVendorUrl: (url: string) => Promise<{ ok: boolean; error?: string }>;
    onExecutionChanged: (
      callback: (event: {
        terminalId: string;
        execution: import("../../shared/execution-target").ExecutionTargetV1;
      }) => void,
    ) => () => void;
    onCapabilitiesChanged: (
      callback: (
        snapshot: import("../../shared/agent-capabilities").AgentCapabilitySnapshot,
      ) => void,
    ) => () => void;
  };
  cloudHandoff: {
    preflightMoveToCloud: (
      request: import("../../shared/handoff-contract").HandoffPreflightRequest,
    ) => Promise<import("../../shared/handoff-contract").HandoffPreflightReport>;
    startMoveToCloud: (
      request: import("../../shared/handoff-contract").MoveToCloudRequest,
    ) => Promise<import("../../shared/handoff-contract").MoveToCloudResult>;
    rollbackHandoff: (
      handoffId: string,
    ) => Promise<{
      ok: boolean;
      record?: import("../../shared/handoff-contract").HandoffRecordV1;
      error?: string;
    }>;
    preflightBringToMac: (
      request: import("../../shared/handoff-contract").BringToMacPreflightRequest,
    ) => Promise<import("../../shared/handoff-contract").BringToMacPreflightReport>;
    listRemoteBranches: (
      request: import("../../shared/handoff-contract").ListRemoteBranchesRequest,
    ) => Promise<import("../../shared/handoff-contract").ListRemoteBranchesResult>;
    executeBringToMac: (
      request: import("../../shared/handoff-contract").BringToMacRequest,
    ) => Promise<import("../../shared/handoff-contract").BringToMacResult>;
    listHandoffs: () => Promise<import("../../shared/handoff-contract").HandoffRecordV1[]>;
    getHandoff: (
      handoffId: string,
    ) => Promise<import("../../shared/handoff-contract").HandoffRecordV1 | null>;
    onHandoffChanged: (
      callback: (record: import("../../shared/handoff-contract").HandoffRecordV1) => void,
    ) => () => void;
  };
  /** The optional Feynest account and plan. Tokens and web addresses stay in the main process. */
  pro: import("../../shared/pro-account").ProApi;
  /** In-app GitHub bug reporter (Phase 1). Originals and report keys stay in the main process. */
  bugReports: import("../../shared/bug-report").BugReportsApi;
  alwaysOnHost: {
    getConfig: () => Promise<import("../../shared/host-contract").HostEndpointConfigV1>;
    getStatus: () => Promise<import("../../shared/host-contract").HostStatusV1>;
    startLocal: () => Promise<{ ok: boolean; status?: import("../../shared/host-contract").HostStatusV1; error?: string }>;
    stopLocal: () => Promise<{ ok: boolean; status?: import("../../shared/host-contract").HostStatusV1; error?: string }>;
    configureRemote: (
      request: import("../../shared/host-contract").HostConfigureRemoteRequest,
    ) => Promise<{ ok: boolean; config?: import("../../shared/host-contract").HostEndpointConfigV1; status?: import("../../shared/host-contract").HostStatusV1; error?: string }>;
    resetToLocal: () => Promise<{ ok: boolean; config?: import("../../shared/host-contract").HostEndpointConfigV1; status?: import("../../shared/host-contract").HostStatusV1; error?: string }>;
    listPullIntents: () => Promise<import("../../shared/host-contract").PullOnWakeIntentV1[]>;
    enqueuePullIntent: (request: {
      terminalId: string;
      cwd: string;
      remoteBranch?: string;
      commitOid?: string;
      mode: "isolated_worktree" | "artifacts_only";
      worktreeName?: string;
      importOutboxSlugs?: string[];
      expectedOwnershipEpoch?: number;
    }) => Promise<{ ok: boolean; intent?: import("../../shared/host-contract").PullOnWakeIntentV1; error?: string }>;
    cancelPullIntent: (
      intentId: string,
    ) => Promise<{ ok: boolean; intent?: import("../../shared/host-contract").PullOnWakeIntentV1; error?: string }>;
    getServiceTemplate: (
      platform?: "darwin" | "linux",
    ) => Promise<import("../../shared/host-contract").HostServiceTemplateV1>;
    listAgents: () => Promise<{
      agents: import("../../shared/host-contract").HostAgentSessionV1[];
      folders: string[];
    }>;
    startAgent: (
      request: import("../../shared/host-contract").HostStartAgentRequest,
    ) => Promise<{ ok: boolean; agent?: import("../../shared/host-contract").HostAgentSessionV1; error?: string }>;
    getAgentDetail: (
      sessionKey: string,
    ) => Promise<{ ok: boolean; detail?: import("../../shared/host-contract").HostAgentDetailV1; error?: string }>;
    sendAgentMessage: (
      sessionKey: string,
      text: string,
    ) => Promise<{ ok: boolean; agent?: import("../../shared/host-contract").HostAgentSessionV1; error?: string }>;
    stopAgent: (
      sessionKey: string,
    ) => Promise<{ ok: boolean; agent?: import("../../shared/host-contract").HostAgentSessionV1; error?: string }>;
    answerAgent: (
      sessionKey: string,
      request: import("../../shared/host-contract").HostAnswerAgentRequest,
    ) => Promise<{ ok: boolean; agent?: import("../../shared/host-contract").HostAgentSessionV1; error?: string }>;
    getMobileStatus: () => Promise<import("../../shared/host-contract").HostMobileStatusV1 | null>;
    setMobileEnabled: (
      enabled: boolean,
    ) => Promise<{ ok: boolean; mobile?: import("../../shared/host-contract").HostMobileStatusV1; error?: string }>;
    startMobilePairing: () => Promise<{ ok: boolean; mobile?: import("../../shared/host-contract").HostMobileStatusV1; error?: string }>;
    cancelMobilePairing: () => Promise<{ ok: boolean; mobile?: import("../../shared/host-contract").HostMobileStatusV1; error?: string }>;
  };
}

export interface UpdateEventInfo {
  version: string;
  releaseNotes: string;
  releaseDate: string;
}

declare global {
  interface Window {
    feynest: FeynestAPI;
  }
}

/** What is waiting for one agent along its wires (electron/wire-mailbox.ts). */
export interface WireMailboxChange {
  terminalId: string;
  waiting: Array<{ id: string; from: string; preview: string; at: number }>;
  /** Kept from before a restart: goes after the agent's next turn, or by hand. */
  held: boolean;
}

/** How a tracked hand-off along a wire is going (electron/tracked-handoff.ts). */
export interface TrackedHandoffStatus {
  senderId: string;
  targetId: string;
  status: "working" | "done" | "stuck" | "error" | "timed_out";
}

/** What wires were waiting on when the agents restarted (electron/api-server.ts). */
export interface WireRestartSummary {
  held: Array<{ terminalId: string; waiting: number }>;
  /** The saved state couldn't be used, in words for the user. */
  problem?: string;
}

export interface WireSendRequest {
  target: { terminalId: string; ptyId: number; terminalType: string; worktreePath: string };
  envelope: {
    from: { kind: "terminal" | "browser" | "note"; id: string; title: string; role: "agent" | "shell" | "browser" | "note" | "task" };
    payload: "text" | "command" | "url" | "page" | "selection" | "reply" | "step";
    body: string;
  };
}

export interface WireSendResult {
  ok: boolean;
  detail?: string;
  /** The agent was mid-turn; it gets this when the turn ends. */
  queued?: boolean;
  waiting?: number;
}

/** A tracked hand-off along a wire that came back stuck or failed. */
export interface TrackedHandoffFlag {
  senderTitle: string;
  targetTitle: string;
  outcome: "completed" | "stuck" | "error";
  reason: string | null;
  report: string;
}

/** Which Axiom assignment a worker terminal belongs to. */
export interface AxiomIdentity {
  workflowId: string;
  assignmentId: string;
  repoPath: string;
}

/** A Axiom worker's role and assignment status (electron/axiom-wire-status.ts). */
export interface AxiomWireStatus {
  terminalId: string;
  role: string;
  status: "pending" | "claimed" | "in_progress" | "completed" | "timed_out" | "failed";
  /** Waiting at a question in its terminal rather than working. */
  needsYou?: boolean;
}
