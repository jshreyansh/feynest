import type { NativeMenuCommand, NativeMenuState } from "../shared/native-menu";
import type { FeynestAPI } from "../src/types";
import { contextBridge, ipcRenderer, webUtils } from "electron";
import type {
  DeliverHeldWakesResult,
  PromoteWakeToTaskResult,
  WakeLatencyStats,
  WakeVisibilitySnapshot,
} from "../shared/wake-visibility";

// Shared multiplexers so high-fan-out subscriptions (e.g. one per open chat) never trigger MaxListenersExceededWarning.
const memoryStoreChangedListeners = new Set<() => void>();
let memoryStoreChangedAttached = false;
function onMemoryStoreChanged(callback: () => void): () => void {
  if (!memoryStoreChangedAttached) {
    memoryStoreChangedAttached = true;
    ipcRenderer.on("memory:store-changed", () => {
      for (const fn of [...memoryStoreChangedListeners]) fn();
    });
  }
  memoryStoreChangedListeners.add(callback);
  return () => {
    memoryStoreChangedListeners.delete(callback);
  };
}

const wakesChangedListeners = new Set<(snapshot: WakeVisibilitySnapshot) => void>();
let wakesChangedAttached = false;
function onWakesChanged(callback: (snapshot: WakeVisibilitySnapshot) => void): () => void {
  if (!wakesChangedAttached) {
    wakesChangedAttached = true;
    ipcRenderer.on("wakes:changed", (_event, snapshot: WakeVisibilitySnapshot) => {
      for (const fn of [...wakesChangedListeners]) fn(snapshot);
    });
  }
  wakesChangedListeners.add(callback);
  return () => {
    wakesChangedListeners.delete(callback);
  };
}
import type {
  RenderDiagnosticEventInput,
  RenderDiagnosticsLogInfo,
} from "../shared/render-diagnostics";
import type {
  CaptureEntryView,
  CaptureEvent,
  CaptureHealth,
  RunChange,
  RunInfo,
} from "../shared/capture";
import type { ManagerSessionRow, ManagerTenure } from "../shared/manager-role";
import type { AgentDetection } from "../shared/agent-adapters";
import type { ChatEventItem } from "../shared/chat-event-batch";
import type { ApprovalDecision, ChatAttachResult, ChatEvent, SettleAskResult } from "../shared/chat-events";
import type { ChatReactionEmoji } from "../shared/chat-reactions";
import type { OpenAsk } from "../shared/chat-transcript";
import type { MobileStatus } from "../shared/mobile-protocol";
import type { HostGrant, RemoteCommand, RemoteEvent, RemoteHost, RemoteResult } from "../shared/host-protocol";
import type { SessionHistoryChangedEvent } from "../shared/sessions";
import type { TelemetryProvider } from "../shared/telemetry";
import type { TurnChangeResult, TurnListResult, TurnPreviewResult } from "../shared/turns";
import type { AttentionNotice, AttentionState, AttentionTarget } from "../shared/attention";
import type { EditorInfo, EditorOpenResult, EditorTarget } from "../shared/editors";
import type {
  ConnectedBrowserConnection,
  ConnectedTabBinding,
} from "../shared/browser-connection";
import type { BrowserActionName } from "../shared/browser-controller";
import type { WatchDirFailure, WatchDirResult } from "../shared/file-watch";
import type { FileTileInfo } from "../shared/file-tiles";
import type { TerminalAttachment } from "../shared/terminal-attach";
import type {
  AccountAnalyticsSummary,
  AccountEventRecord,
  AccountHarnessId,
  AccountLoginResult,
  AccountMutationResult,
  AccountReportExportInput,
  AccountReportExportResult,
  AccountsSnapshot,
  StartAccountLoginInput,
} from "../shared/accounts";
import type {
  HarnessProfile,
  HarnessProfileInput,
  HarnessProfilesSnapshot,
  ModelConnectionInput,
  ModelConnectionView,
} from "../shared/harness-profiles";
import type {
  ModelDiscoveryRequest,
  ModelDiscoveryResult,
} from "../shared/model-discovery";
import type {
  EffectiveFolderConfig,
  FolderScript,
  LocalFolderSettings,
  RepoConfigFormat,
  WorktreeEnvVars,
} from "../shared/folder-config";
import type {
  MergeWorktreeResult,
  RunWorktreeScriptResult,
  WorktreeSummary,
} from "./worktree-lifecycle";
import type {
  AcpRegistryCatalog,
  CustomAgentInput,
  CustomAgentRecord,
  CustomAgentsSnapshot,
} from "../shared/custom-agents";
import type {
  NotchAnswerBrowserAskInput,
  NotchAnswerQuestionInput,
  NotchAnswerTaskAskInput,
  NotchAnswerTaskResult,
  NotchDrawerTab,
  NotchJumpTarget,
  NotchMiniChatThread,
  NotchPrefs,
  NotchResolveApprovalInput,
  NotchSnapshot,
  NotchSwitchAccountResult,
} from "../shared/notch-island";

import type {
  CreateScheduleInput,
  DiscoveredNativeSchedule,
  ScheduleDefinition,
  ScheduleRun,
  SchedulesResult,
  UpdateScheduleInput,
} from "../shared/schedules";
import type {
  MultiDeviceHostInfo,
  MultiDeviceUsageQueryInput,
} from "./usage-relay";
import type { MergedDeviceUsageV1 } from "../shared/usage-relay";
import type {
  CreateWorkdeskLinkInput,
  SendWorkdeskMessageInput,
  UpdateWorkdeskLinkInput,
  WorkdeskLinkTarget,
  WorkdeskLinkView,
  WorkdeskLinksResult,
  WorkdeskMessageCard,
} from "../shared/workdesk-links";

type SessionTelemetryProvider = Exclude<TelemetryProvider, "unknown">;

contextBridge.exposeInMainWorld("feynest", {
  terminal: {
    create: (options: {
      cwd: string;
      shell?: string;
      args?: string[];
      terminalId?: string;
      terminalType?: string;
      origin?: string;
      theme?: "dark" | "light";
      cols?: number;
      rows?: number;
      workflowId?: string;
      assignmentId?: string;
      repoPath?: string;
      autoCompactAt?: number | null;
      /** Restore an agent asleep: it starts when something is sent to it, or on wake. */
      asleep?: boolean;
      /** Optional Named Harness Profile id (T-98) resolved in the main process. */
      profileId?: string;
      /** Optional Custom CLI / ACP Registry agent id (T-99) resolved in the main process. */
      customAgentId?: string;
      /** Optional bound Subscription Sign-in account id (T-105). */
      accountId?: string;
      /** Optional Step B folder script reference resolved & trust-checked in main. */
      folderScript?: {
        repoPath: string;
        scriptId: string;
        branch?: string;
        isPrimary?: boolean;
      };
    }) => ipcRenderer.invoke("terminal:create", options),
    /** Starts a sleeping agent now (its tile was focused); false when it isn't asleep. */
    wake: (ptyId: number) => ipcRenderer.invoke("terminal:wake", ptyId) as Promise<boolean>,
    onWoke: (callback: (ptyId: number, pid: number) => void) => {
      const listener = (_event: Electron.IpcRendererEvent, ptyId: number, pid: number) => callback(ptyId, pid);
      ipcRenderer.on("terminal:woke", listener);
      return () => ipcRenderer.removeListener("terminal:woke", listener);
    },
    onSlept: (callback: (ptyId: number) => void) => {
      const listener = (_event: Electron.IpcRendererEvent, ptyId: number) => callback(ptyId);
      ipcRenderer.on("terminal:slept", listener);
      return () => ipcRenderer.removeListener("terminal:slept", listener);
    },
    onWakeFailed: (callback: (ptyId: number, error: string) => void) => {
      const listener = (_event: Electron.IpcRendererEvent, ptyId: number, error: string) => callback(ptyId, error);
      ipcRenderer.on("terminal:wake-failed", listener);
      return () => ipcRenderer.removeListener("terminal:wake-failed", listener);
    },
    attach: (terminalId: string) =>
      ipcRenderer.invoke("terminal:attach", terminalId) as Promise<TerminalAttachment | null>,
    destroyByTerminal: (terminalId: string) =>
      ipcRenderer.invoke("terminal:destroy-by-terminal", terminalId) as Promise<void>,
    destroy: (ptyId: number) => ipcRenderer.invoke("terminal:destroy", ptyId),
    getPid: (ptyId: number) =>
      ipcRenderer.invoke("terminal:get-pid", ptyId) as Promise<number | null>,
    input: (ptyId: number, data: string) =>
      ipcRenderer.send("terminal:input", ptyId, data),
    resize: (ptyId: number, cols: number, rows: number) =>
      ipcRenderer.send("terminal:resize", ptyId, cols, rows),
    notifyThemeChanged: (ptyId: number) =>
      ipcRenderer.send("terminal:theme-changed", ptyId),
    onOutput: (callback: (ptyId: number, data: string) => void) => {
      const listener = (
        _event: Electron.IpcRendererEvent,
        ptyId: number,
        data: string,
      ) => callback(ptyId, data);
      ipcRenderer.on("terminal:output", listener);
      return () => ipcRenderer.removeListener("terminal:output", listener);
    },
    onExit: (callback: (ptyId: number, exitCode: number) => void) => {
      const listener = (
        _event: Electron.IpcRendererEvent,
        ptyId: number,
        exitCode: number,
      ) => callback(ptyId, exitCode);
      ipcRenderer.on("terminal:exit", listener);
      return () => ipcRenderer.removeListener("terminal:exit", listener);
    },
    onCompactionUnavailable: (callback: (notice: { terminalId: string; reason: string }) => void) => {
      const listener = (_event: Electron.IpcRendererEvent, notice: { terminalId: string; reason: string }) => callback(notice);
      ipcRenderer.on("terminal:compaction-unavailable", listener);
      return () => ipcRenderer.removeListener("terminal:compaction-unavailable", listener);
    },
    onToolsUnavailable: (
      callback: (notice: {
        terminalId: string;
        terminalType?: string;
        reason: string;
      }) => void,
    ) => {
      const listener = (
        _event: Electron.IpcRendererEvent,
        notice: { terminalId: string; terminalType?: string; reason: string },
      ) => callback(notice);
      ipcRenderer.on("terminal:tools-unavailable", listener);
      return () =>
        ipcRenderer.removeListener("terminal:tools-unavailable", listener);
    },
    waitForCliDetection: () => ipcRenderer.invoke("terminal:wait-cli-detection") as Promise<void>,
    detectCli: (ptyId: number) =>
      ipcRenderer.invoke("terminal:detect-cli", ptyId),
  },
  session: {
    waitForDiscoveryPoll: (provider: string) => ipcRenderer.invoke("session:wait-discovery-poll", provider) as Promise<void>,
    getCodexLatest: () =>
      ipcRenderer.invoke("session:get-codex-latest") as Promise<string | null>,
    findCodex: (cwd: string, startedAt?: string, createdSince?: string) =>
      ipcRenderer.invoke("session:find-codex", cwd, startedAt, createdSince) as Promise<{
        sessionId: string;
        filePath: string;
        confidence: "medium" | "weak";
      } | null>,
    findClaude: (cwd: string, startedAt?: string, pid?: number | null, terminalId?: string) =>
      ipcRenderer.invoke(
        "session:find-claude",
        cwd,
        startedAt,
        pid,
        terminalId,
      ) as Promise<{
        sessionId: string;
        filePath: string;
        confidence: "strong" | "medium" | "weak";
      } | null>,
    findWuu: (cwd: string, startedAt?: string) =>
      ipcRenderer.invoke("session:find-wuu", cwd, startedAt) as Promise<{
        sessionId: string;
        filePath: string;
        confidence: "medium" | "weak";
      } | null>,
    getPermissionMode: (sessionId: string, cwd: string) =>
      ipcRenderer.invoke(
        "session:get-permission-mode",
        sessionId,
        cwd,
      ) as Promise<string | null>,
    getBypassState: (type: string, sessionId: string, cwd: string) =>
      ipcRenderer.invoke(
        "session:get-bypass-state",
        type,
        sessionId,
        cwd,
      ) as Promise<boolean | null>,
    getClaudeByPid: (pid: number) =>
      ipcRenderer.invoke("session:get-claude-by-pid", pid) as Promise<
        string | null
      >,
    findKimi: (cwd: string, startedAt?: string) =>
      ipcRenderer.invoke("session:find-kimi", cwd, startedAt) as Promise<{
        sessionId: string;
        filePath: string;
        confidence: "medium" | "weak";
      } | null>,
    findAntigravity: (terminalId: string) =>
      ipcRenderer.invoke("session:find-antigravity", terminalId) as Promise<{
        sessionId: string;
        confidence: "strong";
      } | null>,
    findOpenCode: (cwd: string, startedAt?: string, terminalId?: string) =>
      ipcRenderer.invoke("session:find-opencode", cwd, startedAt, terminalId) as Promise<{
        sessionId: string;
        filePath: string;
        confidence: "medium" | "weak";
      } | null>,
    waitForOpenCodeWrite: () =>
      ipcRenderer.invoke("session:wait-opencode-write") as Promise<void>,
    watch: (type: string, sessionId: string, cwd: string) =>
      ipcRenderer.invoke("session:watch", type, sessionId, cwd) as Promise<{
        ok: boolean;
        reason?: string;
      }>,
    unwatch: (sessionId: string) =>
      ipcRenderer.invoke("session:unwatch", sessionId),
    finalReply: (input: {
      sessionId: string;
      provider: string;
      cwd: string;
    }) =>
      ipcRenderer.invoke("session:final-reply", input) as Promise<
        | { status: "ready"; text: string; turn?: string }
        | { status: "mid-task" }
        | { status: "no-reply" }
        | { status: "unavailable"; reason: string }
      >,
    onTurnComplete: (callback: (sessionId: string) => void) => {
      const listener = (_event: Electron.IpcRendererEvent, sessionId: string) =>
        callback(sessionId);
      ipcRenderer.on("session:turn-complete", listener);
      return () =>
        ipcRenderer.removeListener("session:turn-complete", listener);
    },
  },
  telemetry: {
    attachSession: (input: {
      terminalId: string;
      provider: SessionTelemetryProvider;
      sessionId: string;
      cwd: string;
      confidence: "strong" | "medium" | "weak";
    }) =>
      ipcRenderer.invoke("telemetry:attach-session", input) as Promise<{
        ok: boolean;
        sessionFile: string | null;
      }>,
    detachSession: (terminalId: string) =>
      ipcRenderer.invoke(
        "telemetry:detach-session",
        terminalId,
      ) as Promise<void>,
    updateTerminal: (input: {
      terminalId: string;
      worktreePath?: string;
      provider?: TelemetryProvider;
      ptyId?: number | null;
      shellPid?: number | null;
    }) => ipcRenderer.invoke("telemetry:update-terminal", input),
    getTerminal: (terminalId: string) =>
      ipcRenderer.invoke("telemetry:get-terminal", terminalId),
    getWorkflow: (workflowId: string, repoPath: string) =>
      ipcRenderer.invoke("telemetry:get-workflow", workflowId, repoPath),
    listEvents: (input: {
      terminalId: string;
      limit?: number;
      cursor?: string;
    }) => ipcRenderer.invoke("telemetry:list-events", input),
    onSnapshotChanged: (
      callback: (payload: {
        terminalId: string;
        snapshot: Record<string, unknown>;
      }) => void,
    ) => {
      const listener = (
        _event: Electron.IpcRendererEvent,
        payload: { terminalId: string; snapshot: Record<string, unknown> },
      ) => callback(payload);
      ipcRenderer.on("telemetry:snapshot-changed", listener);
      return () =>
        ipcRenderer.removeListener("telemetry:snapshot-changed", listener);
    },
  },
  /** Undoing an agent's turn (T10): by terminal and turn, never by path. */
  turns: {
    list: (terminalId: string) => ipcRenderer.invoke("turns:list", terminalId) as Promise<TurnListResult | null>,
    preview: (terminalId: string, seq: number) =>
      ipcRenderer.invoke("turns:preview", terminalId, seq) as Promise<TurnPreviewResult | null>,
    undo: (terminalId: string, seq: number) =>
      ipcRenderer.invoke("turns:undo", terminalId, seq) as Promise<TurnChangeResult | null>,
    redo: (terminalId: string) => ipcRenderer.invoke("turns:redo", terminalId) as Promise<TurnChangeResult | null>,
    onChanged: (callback: (payload: { terminalId: string }) => void) => {
      const listener = (_event: Electron.IpcRendererEvent, payload: { terminalId: string }) => callback(payload);
      ipcRenderer.on("turns:changed", listener);
      return () => ipcRenderer.removeListener("turns:changed", listener);
    },
  },
  /**
   * Open in your editor (T20). Main finds the editors and refuses a path
   * outside the open projects.
   */
  editor: {
    list: () => ipcRenderer.invoke("editor:list") as Promise<EditorInfo[]>,
    open: (editorId: string, target: EditorTarget) =>
      ipcRenderer.invoke("editor:open", editorId, target) as Promise<EditorOpenResult>,
  },
  /**
   * System notifications (T16). Main decides when; the window gives the
   * words for each notice and opens what a clicked one was about.
   */
  attention: {
    configure: (state: AttentionState) => ipcRenderer.invoke("attention:configure", state) as Promise<void>,
    answer: (id: string, text: { title: string; body: string }) =>
      ipcRenderer.invoke("attention:answer", id, text) as Promise<boolean>,
    onNotice: (callback: (notice: AttentionNotice) => void) => {
      const listener = (_event: Electron.IpcRendererEvent, notice: AttentionNotice) => callback(notice);
      ipcRenderer.on("attention:notice", listener);
      return () => ipcRenderer.removeListener("attention:notice", listener);
    },
    onOpen: (callback: (target: AttentionTarget) => void) => {
      const listener = (_event: Electron.IpcRendererEvent, target: AttentionTarget) => callback(target);
      ipcRenderer.on("attention:open", listener);
      return () => ipcRenderer.removeListener("attention:open", listener);
    },
  },
  capture: {
    /** Deliberately `send`, not `invoke` — nothing awaits the record. */
    record: (entry: CaptureEvent) => ipcRenderer.send("capture:record", entry),
    setCanvas: (canvasId: string | null) =>
      ipcRenderer.send("capture:set-canvas", canvasId),
    getHealth: () =>
      ipcRenderer.invoke("capture:get-health") as Promise<CaptureHealth>,
  },
  run: {
    current: () => ipcRenderer.invoke("run:current") as Promise<RunInfo | null>,
    start: (goal: string | null) =>
      ipcRenderer.invoke("run:start", goal) as Promise<RunInfo | null>,
    end: () => ipcRenderer.invoke("run:end") as Promise<boolean>,
    rename: (goal: string) =>
      ipcRenderer.invoke("run:rename", goal) as Promise<RunInfo | null>,
    onChanged: (callback: (update: { run: RunInfo | null; change: RunChange | null }) => void) => {
      const listener = (
        _event: Electron.IpcRendererEvent,
        update: { run: RunInfo | null; change: RunChange | null },
      ) => callback(update);
      ipcRenderer.on("run:changed", listener);
      return () => ipcRenderer.removeListener("run:changed", listener);
    },
  },
  handoff: {
    focus: (node: string | null) => ipcRenderer.invoke("handoff:focus", node) as Promise<void>,
    copied: (node: string) => ipcRenderer.invoke("handoff:copied", node) as Promise<void>,
    pasted: (terminalId: string) => ipcRenderer.invoke("handoff:pasted", terminalId) as Promise<void>,
    droppedFiles: (terminalId: string, paths: string[], fromFilesPanel: boolean) =>
      ipcRenderer.invoke("handoff:dropped-files", terminalId, paths, fromFilesPanel) as Promise<void>,
    onGuestCopied: (callback: (payload: { sourceWebContentsId: number }) => void) => {
      const listener = (_event: Electron.IpcRendererEvent, payload: { sourceWebContentsId: number }) => callback(payload);
      ipcRenderer.on("handoff:guest-copied", listener);
      return () => ipcRenderer.removeListener("handoff:guest-copied", listener);
    },
  },
  /** The workdesk manager in chat mode (T6.2). */
  chat: {
    configureContext: (terminalId: string, policy: import("../shared/chat-context").ContextPolicy) => ipcRenderer.invoke("chat:context-policy", terminalId, policy) as Promise<{ ok: boolean; reason?: string }>,
    compact: (terminalId: string) => ipcRenderer.invoke("chat:compact", terminalId) as Promise<{ ok: boolean; reason?: string }>,
    start: (request: { terminalId: string; agent: "claude" | "codex" | "opencode" | "antigravity" | "custom"; cwd: string; sessionId: string | null; fullAccess?: boolean; profileId?: string; customAgentId?: string; accountId?: string }) =>
      ipcRenderer.invoke("chat:start", request) as Promise<{ ok: boolean; error?: string; accountId?: string }>,
    send: (terminalId: string, text: string, attachmentIds?: string[]) =>
      ipcRenderer.invoke("chat:send", terminalId, text, attachmentIds ?? []) as Promise<boolean>,
    pickAttachments: (terminalId: string) => ipcRenderer.invoke("chat:attach-pick", terminalId) as Promise<ChatAttachResult>,
    attachPaths: (paths: string[]) => ipcRenderer.invoke("chat:attach-paths", paths) as Promise<ChatAttachResult>,
    /** Part of Feynest's own window, as an image for the message (CSS px). */
    attachScreenshot: (rect: { x: number; y: number; width: number; height: number }) =>
      ipcRenderer.invoke("chat:attach-screenshot", rect) as Promise<ChatAttachResult>,
    quickLook: (attachmentId: string) => ipcRenderer.invoke("chat:quick-look", attachmentId) as Promise<void>,
    viewedImage: (terminalId: string, toolCallId: string) =>
      ipcRenderer.invoke("chat:viewed-image", terminalId, toolCallId) as Promise<import("../shared/viewed-image").ViewedImage | null>,
    quickLookViewedImage: (id: string) => ipcRenderer.invoke("chat:viewed-image-quick-look", id) as Promise<void>,
    // A dropped file goes by its path; a pasted image has none, so its bytes go.
    attachFiles: async (files: File[]): Promise<ChatAttachResult> => {
      const results: ChatAttachResult[] = [];
      const paths = files.map((file) => webUtils.getPathForFile(file));
      const withPath = paths.filter(Boolean);
      if (withPath.length) results.push((await ipcRenderer.invoke("chat:attach-paths", withPath)) as ChatAttachResult);
      for (const [i, file] of files.entries()) {
        if (paths[i]) continue;
        const bytes = new Uint8Array(await file.arrayBuffer());
        results.push((await ipcRenderer.invoke("chat:attach-image", file.name, bytes)) as ChatAttachResult);
      }
      return { attachments: results.flatMap((r) => r.attachments), errors: results.flatMap((r) => r.errors) };
    },
    interrupt: (terminalId: string) => ipcRenderer.invoke("chat:interrupt", terminalId) as Promise<void>,
    sendNow: (terminalId: string, text: string, attachmentIds: string[] = []) =>
      ipcRenderer.invoke("chat:send-now", terminalId, text, attachmentIds) as Promise<boolean>,
    queue: (terminalId: string, text: string, attachmentIds: string[] = []) =>
      ipcRenderer.invoke("chat:queue", terminalId, text, attachmentIds) as Promise<boolean>,
    sendQueued: (terminalId: string, id: string) => ipcRenderer.invoke("chat:queue-send", terminalId, id) as Promise<boolean>,
    editQueued: (terminalId: string, id: string, text: string) =>
      ipcRenderer.invoke("chat:queue-edit", terminalId, id, text) as Promise<boolean>,
    removeQueued: (terminalId: string, id: string) => ipcRenderer.invoke("chat:queue-remove", terminalId, id) as Promise<boolean>,
    waitForLimit: (terminalId: string, until: string | null) =>
      ipcRenderer.invoke("chat:queue-wait", terminalId, until) as Promise<boolean>,
    react: (terminalId: string, messageId: string, emoji: ChatReactionEmoji | null) =>
      ipcRenderer.invoke("chat:react", terminalId, messageId, emoji) as Promise<boolean>,
    fork: (terminalId: string, options?: { turnIndex?: number; targetProvider?: "claude" | "codex" }) =>
      ipcRenderer.invoke("chat:fork", terminalId, options) as Promise<
        | { ok: true; sessionId: string; agent: "claude" | "codex" | "opencode" | "antigravity" | "custom"; customAgentId?: string; accountId?: string; profileId?: string }
        | { ok: false; error: string }
      >,
    setDraftState: (terminalId: string, hasDraft: boolean) =>
      ipcRenderer.invoke("chat:set-draft", terminalId, hasDraft) as Promise<void>,
    answer: (terminalId: string, requestId: string, decision: ApprovalDecision, note?: string) =>
      ipcRenderer.invoke("chat:answer", terminalId, requestId, decision, note) as Promise<SettleAskResult>,
    answerQuestion: (terminalId: string, requestId: string, answers: Record<string, string[]> | null) =>
      ipcRenderer.invoke("chat:answer-question", terminalId, requestId, answers) as Promise<SettleAskResult>,
    openAsks: () => ipcRenderer.invoke("chat:open-asks") as Promise<OpenAsk[]>,
    configure: (terminalId: string, settings: { model?: string | null; effort?: string | null; mode?: string | null }) =>
      ipcRenderer.invoke("chat:configure", terminalId, settings) as Promise<void>,
    setFallbackModel: (terminalId: string, model: string | null) =>
      ipcRenderer.invoke("chat:fallback-model", terminalId, model) as Promise<{ ok: boolean; reason?: string }>,
    stop: (terminalId: string) => ipcRenderer.invoke("chat:stop", terminalId) as Promise<void>,
    /** The terminal's agent is about to be stopped for its chat to take over: it's moving, not closing. */
    expectMove: (terminalId: string) => ipcRenderer.invoke("chat:expect-move", terminalId) as Promise<void>,
    /** Stops one of the chat agent's background jobs (T-3); false when it can't be stopped. */
    subagentRuns: (terminalId: string) => ipcRenderer.invoke("chat:subagent-runs", terminalId) as Promise<import("../shared/chat-subagents").SubagentRun[]>,
    subagentTrace: (request: { terminalId: string; runId: string; cursor?: string | null; limit?: number }) => ipcRenderer.invoke("chat:subagent-trace", request) as Promise<import("../shared/chat-subagents").SubagentTracePage>,
    stopSubagent: (request: { terminalId: string; runId: string }) => ipcRenderer.invoke("chat:stop-subagent", request) as Promise<{ ok: boolean; reason?: string }>,
    stopJob: (terminalId: string, jobId: string) => ipcRenderer.invoke("chat:stop-job", terminalId, jobId) as Promise<boolean>,
    /** The latest output of one of the chat agent's background jobs, or null. */
    jobOutput: (terminalId: string, jobId: string) => ipcRenderer.invoke("chat:job-output", terminalId, jobId) as Promise<string | null>,
    /** Opens (or finds) a terminal tile on the canvas that follows one job's output; its id, or not ok. */
    openJobTile: (terminalId: string, jobId: string) =>
      ipcRenderer.invoke("chat:open-job-tile", terminalId, jobId) as Promise<{ ok: boolean; id?: string; reason?: string }>,
    forget: (terminalId: string) => ipcRenderer.invoke("chat:forget", terminalId) as Promise<void>,
    snapshot: (terminalId: string) =>
      ipcRenderer.invoke("chat:snapshot", terminalId) as Promise<{ running: boolean; sessionId: string | null; events: ChatEvent[]; seq?: number }>,
    onEvent: (callback: (payload: { terminalId: string; event: ChatEvent }) => void) => {
      const listener = (_event: Electron.IpcRendererEvent, items: ChatEventItem[]) => items.forEach((item) => callback(item));
      ipcRenderer.on("chat:events", listener);
      return () => ipcRenderer.removeListener("chat:events", listener);
    },
    /** The same events as they're sent, several at a time: for drawing them in one go. */
    onEvents: (callback: (items: ChatEventItem[]) => void) => {
      const listener = (_event: Electron.IpcRendererEvent, items: ChatEventItem[]) => callback(items);
      ipcRenderer.on("chat:events", listener);
      return () => ipcRenderer.removeListener("chat:events", listener);
    },
  },
  browserConnection: {
    beginPairing: () => ipcRenderer.invoke("browser-connect:begin-pairing") as Promise<{
      endpoint: string;
      code: string;
      expiresAt: string;
    }>,
    listTabs: () => ipcRenderer.invoke("browser-connect:list-tabs") as Promise<Array<{
      binding: ConnectedTabBinding;
      connection: ConnectedBrowserConnection;
    }>>,
    openExtensionFolder: () =>
      ipcRenderer.invoke("browser-connect:open-extension-folder") as Promise<string>,
    execute: (input: {
      bindingId: string;
      action: BrowserActionName;
      params: Record<string, unknown>;
    }) => ipcRenderer.invoke("browser-connect:execute", input) as Promise<unknown>,
  },
  managerRole: {
    /** Fire-and-forget, like capture — assignment must not wait on a disk write. */
    set: (
      input: {
        terminalId: string;
        cli: string | null;
        canvasId: string | null;
        sessionId?: string | null;
        sessionFile?: string | null;
      } | null,
    ) => ipcRenderer.send("manager-role:set", input),
    listSessions: () =>
      ipcRenderer.invoke("manager-role:list-sessions") as Promise<
        ManagerSessionRow[]
      >,
    getCurrent: () =>
      ipcRenderer.invoke("manager-role:get-current") as Promise<ManagerTenure | null>,
  },
  managerChat: {
    /** A message the user typed and sent — submits, unlike injected notices. */
    send: (
      target: {
        terminalId: string;
        ptyId: number;
        terminalType: string;
        worktreePath: string;
      },
      message: string,
    ) =>
      ipcRenderer.invoke("manager-chat:send", target, message) as Promise<{
        ok: boolean;
        error?: string;
        detail?: string;
      }>,
  },
  diagnostics: {
    recordRenderEvent: (input: RenderDiagnosticEventInput) =>
      ipcRenderer.invoke(
        "diagnostics:record-render-event",
        input,
      ) as Promise<void>,
    getRenderLogInfo: () =>
      ipcRenderer.invoke(
        "diagnostics:get-render-log-info",
      ) as Promise<RenderDiagnosticsLogInfo>,
  },
  lifecycle: {
    onVisible: (
      callback: (payload: { reason: string; timestamp: number }) => void,
    ) => {
      const listener = (
        _event: Electron.IpcRendererEvent,
        payload: { reason: string; timestamp: number },
      ) => callback(payload);
      ipcRenderer.on("tc:lifecycle:visible", listener);
      return () => ipcRenderer.removeListener("tc:lifecycle:visible", listener);
    },
  },
  project: {
    selectDirectory: () => ipcRenderer.invoke("project:select-directory"),
    missingFolders: (paths: string[]) =>
      ipcRenderer.invoke("project:missing-folders", paths) as Promise<string[]>,
    selectDirectories: () => ipcRenderer.invoke("project:select-directories"),
    createDirectory: () =>
      ipcRenderer.invoke("project:create-directory") as Promise<string | null>,
    scan: (dirPath: string) => ipcRenderer.invoke("project:scan", dirPath),
    listChildGitRepos: (dirPath: string) =>
      ipcRenderer.invoke("project:list-child-git-repos", dirPath) as Promise<
        { name: string; path: string }[]
      >,
    rescanWorktrees: (dirPath: string) =>
      ipcRenderer.invoke("project:rescan-worktrees", dirPath),
    verifyWorktreeMerge: (input: {
      repoPath: string;
      worktreePath: string;
      targetBranch?: string;
      verifyCommand?: string;
      timeoutMs?: number;
    }) => ipcRenderer.invoke("project:verify-worktree-merge", input),
    createWorktree: (
      repoPath: string,
      branch: string,
      options?: { baseBranch?: string | null; copyFiles?: boolean },
    ) =>
      ipcRenderer.invoke(
        "project:create-worktree",
        repoPath,
        branch,
        options,
      ) as Promise<
        | {
            ok: true;
            path: string;
            branch: string;
            port: number;
            worktrees: { path: string; branch: string; isPrimary: boolean }[];
            copiedFiles: string[];
            copyWarnings: string[];
            setupScripts: FolderScript[];
            setupRequiresTrust: boolean;
            repoScriptsHash: string | null;
            repoConfigFormat: RepoConfigFormat | null;
          }
        | { ok: false; error: string }
      >,
    removeWorktree: (
      repoPath: string,
      worktreePath: string,
      force?: boolean,
      options?: { runArchive?: boolean; deleteBranch?: boolean },
    ) =>
      ipcRenderer.invoke(
        "project:remove-worktree",
        repoPath,
        worktreePath,
        force,
        options,
      ) as Promise<
        | {
            ok: true;
            worktrees: { path: string; branch: string; isPrimary: boolean }[];
            archiveRan?: boolean;
            archiveWarnings?: string[];
            branchDeleted?: boolean;
            branchDeleteWarning?: string;
          }
        | { ok: false; error: string }
      >,
    worktreeSummary: (repoPath: string, worktreePath: string) =>
      ipcRenderer.invoke(
        "project:worktree-summary",
        repoPath,
        worktreePath,
      ) as Promise<WorktreeSummary>,
    mergeWorktree: (repoPath: string, worktreePath: string, expectedTargetBranch?: string) =>
      ipcRenderer.invoke(
        "project:merge-worktree",
        repoPath,
        worktreePath,
        expectedTargetBranch,
      ) as Promise<MergeWorktreeResult>,
    deleteFolder: (projectPath: string) =>
      ipcRenderer.invoke("project:delete-folder", projectPath) as Promise<
        { ok: true } | { ok: false; error: string }
      >,
    instructionsStatus: (dirPath: string) =>
      ipcRenderer.invoke("project:instructions-status", dirPath) as Promise<
        import("../shared/project-instructions").ProjectInstructionsStatus
      >,
    setUpInstructions: (dirPath: string) =>
      ipcRenderer.invoke("project:set-up-instructions", dirPath) as Promise<
        import("../shared/project-instructions").SetUpProjectInstructionsResult
      >,
    readThrough: (folder: string) =>
      ipcRenderer.invoke("project:read-through", folder) as Promise<import("../shared/change-walkthrough").WalkthroughResult>,
    readThroughCurrent: (folder: string, key: string) => ipcRenderer.invoke("project:read-through-current", folder, key) as Promise<boolean>,
    diff: (worktreePath: string) =>
      ipcRenderer.invoke("project:diff", worktreePath) as Promise<{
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
      }>,
  },
  git: {
    watch: (worktreePath: string) =>
      ipcRenderer.invoke("git:watch", worktreePath),
    unwatch: (worktreePath: string) =>
      ipcRenderer.invoke("git:unwatch", worktreePath),
    branches: (worktreePath: string) =>
      ipcRenderer.invoke("git:branches", worktreePath),
    log: (worktreePath: string, count = 200) =>
      ipcRenderer.invoke("git:log", worktreePath, count),
    isRepo: (dirPath: string) =>
      ipcRenderer.invoke("git:is-repo", dirPath) as Promise<boolean>,
    commitDetail: (worktreePath: string, hash: string) =>
      ipcRenderer.invoke("git:commit-detail", worktreePath, hash),
    checkout: (worktreePath: string, ref: string) =>
      ipcRenderer.invoke("git:checkout", worktreePath, ref),
    init: (worktreePath: string) =>
      ipcRenderer.invoke("git:init", worktreePath),
    status: (worktreePath: string) =>
      ipcRenderer.invoke("git:status", worktreePath) as Promise<
        import("../src/types").GitStatusEntry[]
      >,
    stage: (worktreePath: string, paths: string[]) =>
      ipcRenderer.invoke("git:stage", worktreePath, paths) as Promise<void>,
    unstage: (worktreePath: string, paths: string[]) =>
      ipcRenderer.invoke("git:unstage", worktreePath, paths) as Promise<void>,
    discard: (
      worktreePath: string,
      trackedPaths: string[],
      untrackedPaths: string[],
    ) =>
      ipcRenderer.invoke(
        "git:discard",
        worktreePath,
        trackedPaths,
        untrackedPaths,
      ) as Promise<void>,
    commit: (worktreePath: string, message: string) =>
      ipcRenderer.invoke(
        "git:commit",
        worktreePath,
        message,
      ) as Promise<string>,
    push: (worktreePath: string) =>
      ipcRenderer.invoke("git:push", worktreePath) as Promise<string>,
    pull: (worktreePath: string) =>
      ipcRenderer.invoke("git:pull", worktreePath) as Promise<string>,
    amend: (worktreePath: string, message: string) =>
      ipcRenderer.invoke("git:amend", worktreePath, message) as Promise<string>,
    fetch: (worktreePath: string, remote?: string) =>
      ipcRenderer.invoke("git:fetch", worktreePath, remote) as Promise<string>,
    // Stash
    stashList: (worktreePath: string) =>
      ipcRenderer.invoke("git:stash-list", worktreePath) as Promise<
        import("../src/types").GitStashEntry[]
      >,
    stashCreate: (
      worktreePath: string,
      message: string,
      includeUntracked: boolean,
    ) =>
      ipcRenderer.invoke(
        "git:stash-create",
        worktreePath,
        message,
        includeUntracked,
      ) as Promise<void>,
    stashApply: (worktreePath: string, index: number) =>
      ipcRenderer.invoke(
        "git:stash-apply",
        worktreePath,
        index,
      ) as Promise<void>,
    stashPop: (worktreePath: string, index: number) =>
      ipcRenderer.invoke("git:stash-pop", worktreePath, index) as Promise<void>,
    stashDrop: (worktreePath: string, index: number) =>
      ipcRenderer.invoke(
        "git:stash-drop",
        worktreePath,
        index,
      ) as Promise<void>,
    // Branch management
    branchCreate: (worktreePath: string, name: string, startPoint?: string) =>
      ipcRenderer.invoke(
        "git:branch-create",
        worktreePath,
        name,
        startPoint,
      ) as Promise<void>,
    branchDelete: (worktreePath: string, name: string, force: boolean) =>
      ipcRenderer.invoke(
        "git:branch-delete",
        worktreePath,
        name,
        force,
      ) as Promise<void>,
    branchRename: (worktreePath: string, oldName: string, newName: string) =>
      ipcRenderer.invoke(
        "git:branch-rename",
        worktreePath,
        oldName,
        newName,
      ) as Promise<void>,
    // Tags
    tagList: (worktreePath: string) =>
      ipcRenderer.invoke("git:tag-list", worktreePath) as Promise<
        import("../src/types").GitTagInfo[]
      >,
    tagCreate: (
      worktreePath: string,
      name: string,
      ref: string,
      message?: string,
    ) =>
      ipcRenderer.invoke(
        "git:tag-create",
        worktreePath,
        name,
        ref,
        message,
      ) as Promise<void>,
    tagDelete: (worktreePath: string, name: string) =>
      ipcRenderer.invoke("git:tag-delete", worktreePath, name) as Promise<void>,
    // Remotes
    remoteList: (worktreePath: string) =>
      ipcRenderer.invoke("git:remote-list", worktreePath) as Promise<
        import("../src/types").GitRemoteInfo[]
      >,
    remoteAdd: (worktreePath: string, name: string, url: string) =>
      ipcRenderer.invoke(
        "git:remote-add",
        worktreePath,
        name,
        url,
      ) as Promise<void>,
    remoteRemove: (worktreePath: string, name: string) =>
      ipcRenderer.invoke(
        "git:remote-remove",
        worktreePath,
        name,
      ) as Promise<void>,
    remoteRename: (worktreePath: string, oldName: string, newName: string) =>
      ipcRenderer.invoke(
        "git:remote-rename",
        worktreePath,
        oldName,
        newName,
      ) as Promise<void>,
    // Merge / Rebase / Cherry-pick
    merge: (worktreePath: string, ref: string) =>
      ipcRenderer.invoke("git:merge", worktreePath, ref) as Promise<string>,
    mergeAbort: (worktreePath: string) =>
      ipcRenderer.invoke("git:merge-abort", worktreePath) as Promise<void>,
    rebase: (worktreePath: string, ref: string) =>
      ipcRenderer.invoke("git:rebase", worktreePath, ref) as Promise<string>,
    rebaseAbort: (worktreePath: string) =>
      ipcRenderer.invoke("git:rebase-abort", worktreePath) as Promise<void>,
    rebaseContinue: (worktreePath: string) =>
      ipcRenderer.invoke(
        "git:rebase-continue",
        worktreePath,
      ) as Promise<string>,
    cherryPick: (worktreePath: string, hash: string) =>
      ipcRenderer.invoke(
        "git:cherry-pick",
        worktreePath,
        hash,
      ) as Promise<string>,
    cherryPickAbort: (worktreePath: string) =>
      ipcRenderer.invoke(
        "git:cherry-pick-abort",
        worktreePath,
      ) as Promise<void>,
    mergeState: (worktreePath: string) =>
      ipcRenderer.invoke("git:merge-state", worktreePath) as Promise<
        import("../src/types").GitMergeState
      >,
    // File diff & partial staging
    fileDiff: (worktreePath: string, filePath: string, staged: boolean) =>
      ipcRenderer.invoke(
        "git:file-diff",
        worktreePath,
        filePath,
        staged,
      ) as Promise<import("../src/types").GitFileDiff>,
    stageHunk: (worktreePath: string, filePath: string, hunkHeader: string) =>
      ipcRenderer.invoke(
        "git:stage-hunk",
        worktreePath,
        filePath,
        hunkHeader,
      ) as Promise<void>,
    unstageHunk: (worktreePath: string, filePath: string, hunkHeader: string) =>
      ipcRenderer.invoke(
        "git:unstage-hunk",
        worktreePath,
        filePath,
        hunkHeader,
      ) as Promise<void>,
    // Blame
    blame: (worktreePath: string, filePath: string) =>
      ipcRenderer.invoke("git:blame", worktreePath, filePath) as Promise<
        import("../src/types").GitBlameEntry[]
      >,
    onChanged: (callback: (worktreePath: string) => void) => {
      const listener = (
        _event: Electron.IpcRendererEvent,
        worktreePath: string,
      ) => callback(worktreePath);
      ipcRenderer.on("git:changed", listener);
      return () => ipcRenderer.removeListener("git:changed", listener);
    },
    onLogChanged: (callback: (worktreePath: string) => void) => {
      const listener = (
        _event: Electron.IpcRendererEvent,
        worktreePath: string,
      ) => callback(worktreePath);
      ipcRenderer.on("git:log-changed", listener);
      return () => ipcRenderer.removeListener("git:log-changed", listener);
    },
    onPresenceChanged: (
      callback: (worktreePath: string, payload: { isGitRepo: boolean }) => void,
    ) => {
      const listener = (
        _event: Electron.IpcRendererEvent,
        worktreePath: string,
        payload: { isGitRepo: boolean },
      ) => callback(worktreePath, payload);
      ipcRenderer.on("git:presence-changed", listener);
      return () => ipcRenderer.removeListener("git:presence-changed", listener);
    },
  },
  search: {
    fileContents: (query: string, worktreePath?: string) =>
      ipcRenderer.invoke(
        "search:file-contents",
        query,
        worktreePath,
      ) as Promise<Array<{ filePath: string; line: number; preview: string }>>,
    sessionContents: (query: string) =>
      ipcRenderer.invoke("search:session-contents", query) as Promise<
        Array<{
          sessionId: string;
          filePath: string;
          lineNumber: number;
          preview: string;
        }>
      >,
    /**
     * List past sessions belonging to any of the given project
     * directories. Backed by an mtime-keyed cache on the main
     * process, so repeated calls for the same project paths only
     * re-parse files that actually changed.
     */
    listSessions: (projectDirs: string[]) =>
      ipcRenderer.invoke("search:sessions:list", projectDirs) as Promise<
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
      >,
    /**
     * Paginated variant — only parses the slice the caller is about
     * to render, which is what the history browse UI wants. Cmd+K
     * still uses `listSessions` because fuzzy matching needs every
     * title at once.
     */
    listSessionsPage: (
      projectDirs: string[],
      options: { limit: number; offset?: number; excludeSessionIds?: string[] },
    ) =>
      ipcRenderer.invoke(
        "search:sessions:list-page",
        projectDirs,
        options,
      ) as Promise<{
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
      }>,
  },
  state: {
    load: () => ipcRenderer.invoke("state:load"),
    opened: () => ipcRenderer.invoke("state:opened"),
    replace: () => ipcRenderer.invoke("state:replace"),
    save: (state: unknown) => ipcRenderer.invoke("state:save", state),
    // Backs the final-flush-before-quit fix in electron/main.ts's
    // "will-quit" handler: normal autosave is debounced (5s) or a 60s
    // backstop, so quitting shortly after a change could otherwise lose it
    // even on a clean quit, not just a forceful kill. Main pushes this
    // right before destroying any PTYs; the renderer does one last
    // synchronous save and acks so main knows it's safe to proceed.
    onFlushBeforeQuit: (callback: () => void) => {
      const listener = () => callback();
      ipcRenderer.on("app:flush-before-quit", listener);
      return () => ipcRenderer.removeListener("app:flush-before-quit", listener);
    },
    notifyFlushComplete: () => ipcRenderer.send("app:flush-before-quit-done"),
  },
  snapshots: {
    list: () => ipcRenderer.invoke("snapshots:list"),
    read: (id: string) => ipcRenderer.invoke("snapshots:read", id),
    append: (args: {
      savedAt: number;
      terminalCount: number;
      projectCount: number;
      label?: string;
      body: unknown;
    }) => ipcRenderer.invoke("snapshots:append", args),
  },
  workspace: {
    save: (data: string) =>
      ipcRenderer.invoke("workspace:save", data) as Promise<string | null>,
    open: () => ipcRenderer.invoke("workspace:open") as Promise<string | null>,
    saveToPath: (filePath: string, data: string) =>
      ipcRenderer.invoke(
        "workspace:save-to-path",
        filePath,
        data,
      ) as Promise<void>,
    setTitle: (title: string) =>
      ipcRenderer.invoke("workspace:set-title", title) as Promise<void>,
  },
  canvas: {
    pickBackgroundImage: () =>
      ipcRenderer.invoke("canvas:pick-background-image") as Promise<
        string | null
      >,
  },
  browserIdentity: {
    clearData: (identityId: string) =>
      ipcRenderer.invoke(
        "browser-identity:clear-data",
        identityId,
      ) as Promise<
        import("../shared/browser-partition-registry").BrowserPartitionEraseResult
      >,
    listOrphanPartitions: (identityIds: string[]) =>
      ipcRenderer.invoke("browser-partition:list-orphans", {
        identityIds,
      }) as Promise<
        import("../shared/browser-partition-registry").OrphanPartitionSummary[]
      >,
    eraseOrphanPartition: (input: {
      identityId: string;
      identityIds: string[];
    }) =>
      ipcRenderer.invoke("browser-partition:erase", input) as Promise<
        import("../shared/browser-partition-registry").BrowserPartitionEraseResult
      >,
    listImportProfiles: () =>
      ipcRenderer.invoke("browser-profile-import:list") as Promise<
        import("../shared/browser-profile-import").ImportableBrowserProfile[]
      >,
    importChromeProfiles: (input: {
      profileIds: string[];
      existingIdentityNames: string[];
    }) =>
      ipcRenderer.invoke("browser-profile-import:chrome", input) as Promise<
        import("../shared/browser-profile-import").BrowserProfileImportBatchResult
      >,
    syncFromChrome: (input: {
      profiles: import("../shared/browser-profile-sync").ChromeSyncRequest[];
    }) =>
      ipcRenderer.invoke("browser-profile-sync:chrome", input) as Promise<
        import("../shared/browser-profile-sync").ChromeSyncBatch
      >,
    setSyncSources: (input: {
      profiles: import("../shared/browser-profile-sync").ChromeSyncRequest[];
    }) => ipcRenderer.invoke("browser-profile-sync:sources", input) as Promise<void>,
    onSyncDue: (callback: (due: import("../shared/browser-profile-sync").ChromeSyncDue) => void) => {
      const listener = (_event: Electron.IpcRendererEvent, due: import("../shared/browser-profile-sync").ChromeSyncDue) => callback(due);
      ipcRenderer.on("browser-profile-sync:due", listener);
      return () => ipcRenderer.removeListener("browser-profile-sync:due", listener);
    },
    listLocalSignIns: () =>
      ipcRenderer.invoke("browser-profile-sync:local-signins") as Promise<
        Record<string, import("../shared/browser-local-signins").LocalSignInEntry[]>
      >,
    useChromeLogin: (input: { identityId: string; site: string }) =>
      ipcRenderer.invoke("browser-profile-sync:use-chrome-login", input) as Promise<{
        cleared: boolean;
        synced: boolean;
      }>,
  },
  fs: {
    listDir: (dirPath: string) =>
      ipcRenderer.invoke("fs:list-dir", dirPath) as Promise<
        { entries: { name: string; isDirectory: boolean; size: number; mtimeMs: number; isSymlink: boolean }[] } | { error: string }
      >,
    thumbnail: (filePath: string, maxSize?: number) => ipcRenderer.invoke("fs:thumbnail", filePath, maxSize) as Promise<import("../shared/fs-thumbnail").ThumbnailResult>,
    listAllFiles: (dirPath: string) =>
      ipcRenderer.invoke("fs:list-all-files", dirPath) as Promise<
        | { type: "git"; paths: string[] }
        | { type: "lazy"; reason: "not-git" | "large" }
      >,
    listIgnoredFiles: (dirPath: string, options?: { collapsed?: boolean }) =>
      ipcRenderer.invoke("fs:list-ignored-files", dirPath, options?.collapsed === true) as Promise<
        string[]
      >,
    readFile: (filePath: string) =>
      ipcRenderer.invoke("fs:read-file", filePath) as Promise<
        { type: string; content: string } | { error: string; size?: string }
      >,
    writeFile: (filePath: string, content: string) =>
      ipcRenderer.invoke("fs:write-file", filePath, content) as Promise<{
        changed: boolean;
      }>,
    copy: (sources: string[], destDir: string) =>
      ipcRenderer.invoke("fs:copy", sources, destDir) as Promise<{
        copied: string[];
        skipped: string[];
      }>,
    getFilePath: (file: File) => webUtils.getPathForFile(file),
    rename: (oldPath: string, newName: string) =>
      ipcRenderer.invoke("fs:rename", oldPath, newName) as Promise<void>,
    move: (oldPath: string, newPath: string) =>
      ipcRenderer.invoke("fs:move", oldPath, newPath) as Promise<void>,
    delete: (targetPath: string) =>
      ipcRenderer.invoke("fs:delete", targetPath) as Promise<void>,
    mkdir: (dirPath: string, name: string) =>
      ipcRenderer.invoke("fs:mkdir", dirPath, name) as Promise<void>,
    createFile: (dirPath: string, name: string) =>
      ipcRenderer.invoke("fs:create-file", dirPath, name) as Promise<void>,
    reveal: (targetPath: string) =>
      ipcRenderer.invoke("fs:reveal", targetPath) as Promise<void>,
    watchDir: (dirPath: string, recursive: boolean) =>
      ipcRenderer.invoke("fs:watch-dir", dirPath, recursive) as Promise<WatchDirResult>,
    unwatchDir: (dirPath: string, recursive: boolean) =>
      ipcRenderer.invoke("fs:unwatch-dir", dirPath, recursive) as Promise<void>,
    unwatchAllDirs: () =>
      ipcRenderer.invoke("fs:unwatch-all-dirs") as Promise<void>,
    onDirChanged: (callback: (dirPath: string) => void) => {
      const listener = (_event: Electron.IpcRendererEvent, dirPath: string) =>
        callback(dirPath);
      ipcRenderer.on("fs:dir-changed", listener);
      return () => ipcRenderer.removeListener("fs:dir-changed", listener);
    },
    onWatchFailed: (callback: (failures: WatchDirFailure[]) => void) => {
      const listener = (_event: Electron.IpcRendererEvent, failures: WatchDirFailure[]) =>
        callback(failures);
      ipcRenderer.on("fs:watch-failed", listener);
      return () => ipcRenderer.removeListener("fs:watch-failed", listener);
    },
  },
  fileTiles: {
    inspect: (filePath: string) =>
      ipcRenderer.invoke("file-tile:inspect", filePath) as Promise<FileTileInfo>,
    openInApp: (filePath: string) =>
      ipcRenderer.invoke("file-tile:open-in-app", filePath) as Promise<void>,
    quickLook: (filePath: string) =>
      ipcRenderer.invoke("file-tile:quick-look", filePath) as Promise<void>,
    saveMedia: (folder: string, bytes: Uint8Array, name: string) =>
      ipcRenderer.invoke("file-tile:save-media", folder, bytes, name) as Promise<
        | { ok: true; path: string }
        | { ok: false; reason: "not_a_folder" | "empty" | "unsupported" | "too_large" }
      >,
  },
  memory: {
    /** Feynest's memory for a workdesk or a folder (shared/memory.ts). */
    view: (request: import("../shared/memory").MemoryViewRequest) =>
      ipcRenderer.invoke("memory:view", request) as Promise<import("../shared/memory").MemoryViewData | null>,
    /** A saved note's status now, or null when it's gone. */
    noteStatus: (filePath: string) =>
      ipcRenderer.invoke("memory:note-status", filePath) as Promise<import("../shared/memory").MemoryNote["status"] | null>,
    /** The person's approve, edit, forget or new note. */
    act: (action: import("../shared/memory").MemoryAction) =>
      ipcRenderer.invoke("memory:act", action) as Promise<{ ok: boolean; reason?: string; version?: number }>,
    /** One note in full: earlier versions, what happened to it, and the curator's reason. */
    detail: (filePath: string) =>
      ipcRenderer.invoke("memory:detail", filePath) as Promise<import("../shared/memory").MemoryNoteDetail | null>,
    /** What an agent was told at its latest launch. */
    launchBrief: (terminalId: string) =>
      ipcRenderer.invoke("memory:launch-brief", terminalId) as Promise<import("../shared/memory").LaunchBrief | null>,
    onLaunchBrief: (callback: (terminalId: string) => void) => {
      const listener = (_event: unknown, terminalId: string) => callback(terminalId);
      ipcRenderer.on("memory:launch-brief-changed", listener);
      return () => ipcRenderer.removeListener("memory:launch-brief-changed", listener);
    },
    /** Anything in Feynest's memory changed. */
    onStoreChanged: (callback: () => void) => onMemoryStoreChanged(callback),
  },
  artifacts: {
    /** A workdesk's artifacts, by folder and worktree (docs/architecture/artifacts.md). */
    list: (workdeskId: string) =>
      ipcRenderer.invoke("artifacts:list", workdeskId) as Promise<import("../shared/artifacts").ArtifactSummary[]>,
    /** The artifact a tile's manifest path names, when it is one of a workdesk's. */
    inspect: (manifestPath: string, workdeskId?: string) =>
      ipcRenderer.invoke("artifacts:inspect", manifestPath, workdeskId) as Promise<import("../shared/artifacts").ArtifactSummary | null>,
    get: (key: string) => ipcRenderer.invoke("artifacts:get", key) as Promise<import("../shared/artifacts").ArtifactSummary | null>,
    versions: (key: string) => ipcRenderer.invoke("artifacts:versions", key) as Promise<import("../shared/artifacts").ArtifactVersion[]>,
    saveVersion: (key: string, note?: string) =>
      ipcRenderer.invoke("artifacts:save-version", key, note) as Promise<import("../shared/artifacts").ArtifactVersion>,
    restore: (key: string, n: number) =>
      ipcRenderer.invoke("artifacts:restore", key, n) as Promise<import("../shared/artifacts").ArtifactVersion>,
    setAllowInternet: (key: string, on: boolean) =>
      ipcRenderer.invoke("artifacts:set-allow-internet", key, on) as Promise<import("../shared/artifacts").ArtifactSummary | null>,
    reveal: (key: string) => ipcRenderer.invoke("artifacts:reveal", key) as Promise<void>,
    trash: (key: string) => ipcRenderer.invoke("artifacts:trash", key) as Promise<boolean>,
    thumbnail: (key: string) => ipcRenderer.invoke("artifacts:thumbnail", key) as Promise<string | null>,
    lastCheck: (key: string) =>
      ipcRenderer.invoke("artifacts:last-check", key) as Promise<import("../shared/artifact-check").ArtifactCheckReport | null>,
    check: (key: string, opts?: import("../shared/artifact-check").ArtifactCheckOptions) =>
      ipcRenderer.invoke("artifacts:check", key, opts) as Promise<import("../shared/artifact-check").ArtifactCheckReport>,
    export: (key: string, format: import("../shared/artifact-export").ArtifactExportFormat) =>
      ipcRenderer.invoke("artifacts:export", key, format) as Promise<import("../shared/artifact-export").ArtifactExportResult>,
    onChanged: (callback: (change: import("../shared/artifacts").ArtifactsChanged) => void) => {
      const listener = (_event: unknown, change: import("../shared/artifacts").ArtifactsChanged) => callback(change);
      ipcRenderer.on("artifacts:changed", listener);
      return () => ipcRenderer.removeListener("artifacts:changed", listener);
    },
  },
  history: {
    list: (workdeskId: string) => ipcRenderer.invoke('history:list', workdeskId),
    detail: (workdeskId: string, id: string) => ipcRenderer.invoke('history:detail', workdeskId, id),
    you: () => ipcRenderer.invoke('history:you'),
    setPaused: (workdeskId: string, paused: boolean) => ipcRenderer.invoke('history:set-paused', workdeskId, paused),
    forget: (workdeskId: string, id: string) => ipcRenderer.invoke('history:forget', workdeskId, id),
    onChanged: (callback: () => void) => {
      const listener = () => callback(); ipcRenderer.on('history:changed', listener);
      return () => ipcRenderer.removeListener('history:changed', listener);
    },
  } satisfies import('../shared/history').HistoryApi,
  /** The memory curator: which runner, its model, status, and its proposals. Confirm-only. */
  curator: {
    status: () => ipcRenderer.invoke("curator:status") as Promise<import("../shared/curator").CuratorSetupStatus | null>,
    /** Its proposals for a workdesk, for the Memory view. */
    reviews: (workdeskId: string) => ipcRenderer.invoke("curator:reviews", workdeskId) as Promise<import("../shared/curator").CuratorReviews | null>,
    /** The person's Save, Reject or Undo on a proposal. */
    review: (act: import("../shared/curator").CuratorReviewAct) => ipcRenderer.invoke("curator:review", act) as Promise<{ ok: boolean; reason?: string }>,
    /** none, local, or { runner: "agent", terminal, cli: "claude" | "opencode" }. */
    choose: (choice: import("../shared/curator").CuratorChoice) =>
      ipcRenderer.invoke("curator:choose", choice) as Promise<{ ok: boolean; reason?: string; status: import("../shared/curator").CuratorSetupStatus } | null>,
    /** Starts or resumes the pinned model download; only on the person's click. */
    downloadModel: () => ipcRenderer.invoke("curator:download-model") as Promise<import("../shared/curator").CuratorSetupStatus | null>,
    cancelDownload: () => ipcRenderer.invoke("curator:cancel-download") as Promise<import("../shared/curator").CuratorSetupStatus | null>,
    removeModel: () => ipcRenderer.invoke("curator:remove-model") as Promise<import("../shared/curator").CuratorSetupStatus | null>,
    cancelRun: () => ipcRenderer.invoke("curator:cancel-run") as Promise<import("../shared/curator").CuratorSetupStatus | null>,
    /** Nightly consolidation settings and pending/recent tidy diffs (inside Memory only). */
    nightlyStatus: (workdeskId?: string | null) =>
      ipcRenderer.invoke("curator:nightly-status", workdeskId ?? null) as Promise<import("../shared/curator").CuratorNightlyState | null>,
    setNightlyConfig: (patch: { enabled?: boolean; hour?: number }) =>
      ipcRenderer.invoke("curator:nightly-config", patch) as Promise<{ ok: boolean; config?: import("../shared/curator").CuratorNightlyConfig; reason?: string }>,
    runNightlyTidyNow: (workdeskId?: string | null) =>
      ipcRenderer.invoke("curator:nightly-run", workdeskId ?? null) as Promise<{ ok: boolean; created: number; summary: string; diffs: import("../shared/curator").CuratorTidyDiff[]; reason?: string }>,
    /** Has the curator map a folder; only on the person's click. */
    mapFolder: (workdeskId: string, folder: string) =>
      ipcRenderer.invoke("curator:map-folder", workdeskId, folder) as Promise<import("../shared/architecture-map").FolderMapResult>,
    resolveTidyDiff: (id: string, act: "keep" | "undo") =>
      ipcRenderer.invoke("curator:nightly-resolve", { id, act }) as Promise<{ ok: boolean; reason?: string }>,
    onChanged: (callback: () => void) => {
      const listener = () => callback();
      ipcRenderer.on("curator:changed", listener);
      return () => ipcRenderer.removeListener("curator:changed", listener);
    },
  },
  agents: {
    /** Which agent CLIs are installed, and their versions. */
    detect: (options?: {
      commandOverrides?: Record<string, string>;
      refresh?: boolean;
    }) =>
      ipcRenderer.invoke("agents:detect", options ?? {}) as Promise<
        AgentDetection[]
      >,
  },
  onboarding: {
    checkAuth: (options?: {
      agents?: string[];
      commandOverrides?: Record<string, string>;
    }) =>
      ipcRenderer.invoke("onboarding:check-auth", options ?? {}) as Promise<
        Record<
          string,
          {
            status: "ready" | "needs_signin" | "unknown";
            email?: string;
            detail?: string;
          }
        >
      >,
    signIn: (input: {
      harness: "claude" | "codex" | "antigravity";
      commandOverrides?: Record<string, string>;
    }) =>
      ipcRenderer.invoke("onboarding:sign-in", input) as Promise<{
        ok: boolean;
        email?: string;
        error?: string;
      }>,
    createStarter: () =>
      ipcRenderer.invoke("onboarding:create-starter") as Promise<{
        path: string;
        name: string;
        created: boolean;
      }>,
    inspectFolder: (dirPath: string) =>
      ipcRenderer.invoke("onboarding:inspect-folder", dirPath) as Promise<{
        kind: "starter" | "code" | "general";
        hasGit: boolean;
        hasPackageJson: boolean;
        fileCount: number;
      }>,
    trustFolder: (input: { folder: string; agents: Array<"claude" | "codex" | "antigravity"> }) =>
      ipcRenderer.invoke("onboarding:trust-folder", input) as Promise<
        Array<{
          agent: "claude" | "codex" | "antigravity";
          status: "trusted" | "already" | "left_alone" | "failed";
          detail?: string;
        }>
      >,
  },
  record: {
    /** Newest-first slice of the decision record. */
    list: (options?: { limit?: number; canvasId?: string | null }) =>
      ipcRenderer.invoke("record:list", options ?? {}) as Promise<
        CaptureEntryView[]
      >,
  },
  cli: {
    isRegistered: () =>
      ipcRenderer.invoke("cli:is-registered") as Promise<boolean>,
    register: () =>
      ipcRenderer.invoke("cli:register") as Promise<{
        ok: boolean;
        skillInstalled: boolean;
      }>,
    unregister: () => ipcRenderer.invoke("cli:unregister") as Promise<boolean>,
    validateCommand: (command: string, args?: string[]) =>
      ipcRenderer.invoke("cli:validate-command", command, args) as Promise<
        | { ok: true; resolvedPath: string; version: string | null }
        | { ok: false; error: string }
      >,
  },
  fonts: {
    listDownloaded: () =>
      ipcRenderer.invoke("font:list-downloaded") as Promise<string[]>,
    read: (fileName: string) =>
      ipcRenderer.invoke("font:read", fileName) as Promise<ArrayBuffer>,
    download: (fileName: string) =>
      ipcRenderer.invoke("font:download", fileName) as Promise<{
        ok: boolean;
        error?: string;
      }>,
  },
  composer: {
    submit: (request: unknown) =>
      ipcRenderer.invoke("composer:submit", request),
    /** T-16: the agent's own /compact, typed only while it is idle and nothing unsent is there. */
    compactAgent: (terminalId: string, ptyId: number) =>
      ipcRenderer.invoke("terminal:compact-agent", terminalId, ptyId),
  },
  usage: {
    query: (dateStr: string) => ipcRenderer.invoke("usage:query", dateStr),
    queryRange: (startDate: string, endDate: string) =>
      ipcRenderer.invoke("usage:query-range", startDate, endDate),
    heatmap: () => ipcRenderer.invoke("usage:heatmap"),
    workdeskActivity: () => ipcRenderer.invoke("usage:workdesk-activity"),
    weekShareCard: (days?: number) =>
      ipcRenderer.invoke("usage:week-share-card", days),
    queryCloud: (dateStr: string) =>
      ipcRenderer.invoke("usage:query-cloud", dateStr),
    queryRangeCloud: (startDate: string, endDate: string) =>
      ipcRenderer.invoke("usage:query-range-cloud", startDate, endDate),
    heatmapCloud: () => ipcRenderer.invoke("usage:heatmap-cloud"),
    listDevices: () =>
      ipcRenderer.invoke("usage:multi-device-list") as Promise<MultiDeviceHostInfo[]>,
    queryMultiDevice: (input?: MultiDeviceUsageQueryInput) =>
      ipcRenderer.invoke("usage:multi-device-query", input) as Promise<MergedDeviceUsageV1>,
  },
  quota: {
    fetch: () => ipcRenderer.invoke("quota:fetch"),
  },
  codexQuota: {
    fetch: () => ipcRenderer.invoke("codex-quota:fetch"),
  },
  antigravityQuota: {
    fetch: () => ipcRenderer.invoke("antigravity-quota:fetch"),
  },
  summary: {
    generate: (input: {
      terminalId: string;
      sessionId: string;
      sessionType: "claude" | "codex";
      cwd: string;
      summaryCli: "claude" | "codex";
    }) =>
      ipcRenderer.invoke("summary:generate", input) as Promise<{
        ok: boolean;
        summary?: string;
        error?: string;
      }>,
  },
  insights: {
    generate: (cliTool: "claude" | "codex", jobId: string) =>
      ipcRenderer.invoke("insights:generate", cliTool, jobId) as Promise<
        | { ok: true; jobId: string; reportPath: string }
        | {
            ok: false;
            jobId: string;
            error: { code: string; message: string; detail?: string };
          }
      >,
    onProgress: (
      callback: (progress: {
        jobId: string;
        stage: string;
        current: number;
        total: number;
        message: string;
      }) => void,
    ) => {
      const listener = (
        _event: Electron.IpcRendererEvent,
        progress: {
          jobId: string;
          stage: string;
          current: number;
          total: number;
          message: string;
        },
      ) => callback(progress);
      ipcRenderer.on("insights:progress", listener);
      return () => ipcRenderer.removeListener("insights:progress", listener);
    },
    openReport: (filePath: string) =>
      ipcRenderer.invoke("insights:open-report", filePath),
    getLastReport: () =>
      ipcRenderer.invoke("insights:get-last-report") as Promise<string | null>,
  },
  auth: {
    login: () => ipcRenderer.invoke("auth:login"),
    logout: () => ipcRenderer.invoke("auth:logout"),
    getUser: () =>
      ipcRenderer.invoke("auth:get-user") as Promise<{
        id: string;
        username: string;
        avatarUrl: string;
        email: string;
      } | null>,
    getDeviceId: () =>
      ipcRenderer.invoke("auth:get-device-id") as Promise<string>,
    onAuthStateChange: (
      callback: (
        user: {
          id: string;
          username: string;
          avatarUrl: string;
          email: string;
        } | null,
      ) => void,
    ) => {
      const listener = (
        _event: Electron.IpcRendererEvent,
        user: {
          id: string;
          username: string;
          avatarUrl: string;
          email: string;
        } | null,
      ) => callback(user);
      ipcRenderer.on("auth:state-changed", listener);
      return () => ipcRenderer.removeListener("auth:state-changed", listener);
    },
  },
  // Feynest on the phone (electron/mobile-bridge).
  mobile: {
    status: () => ipcRenderer.invoke("mobile:status") as Promise<MobileStatus | null>,
    setEnabled: (on: boolean) => ipcRenderer.invoke("mobile:set-enabled", on) as Promise<MobileStatus | null>,
    setMacName: (name: string) => ipcRenderer.invoke("mobile:set-mac-name", name) as Promise<MobileStatus | null>,
    startPairing: () => ipcRenderer.invoke("mobile:start-pairing") as Promise<MobileStatus | null>,
    cancelPairing: () => ipcRenderer.invoke("mobile:cancel-pairing") as Promise<MobileStatus | null>,
    removeDevice: (deviceId: string) => ipcRenderer.invoke("mobile:remove-device", deviceId) as Promise<MobileStatus | null>,
    setGrants: (deviceId: string, grants: HostGrant[]) => ipcRenderer.invoke("mobile:set-grants", deviceId, grants) as Promise<MobileStatus | null>,
    notifyWorkdesksChanged: () => ipcRenderer.send("mobile:workdesks-changed"),
    onChange: (callback: (status: MobileStatus) => void) => {
      const listener = (_event: Electron.IpcRendererEvent, status: MobileStatus) => callback(status);
      ipcRenderer.on("mobile:changed", listener);
      return () => ipcRenderer.removeListener("mobile:changed", listener);
    },
  },
  // Other Feynest hosts this one is connected to (electron/mobile-bridge/feynest-host-client.ts).
  hosts: {
    list: () => ipcRenderer.invoke("hosts:list") as Promise<RemoteHost[]>,
    command: (hostId: string, cmd: RemoteCommand) => ipcRenderer.invoke("hosts:command", hostId, cmd) as Promise<RemoteResult>,
    remove: (hostId: string) => ipcRenderer.invoke("hosts:remove", hostId) as Promise<MobileStatus | null>,
    onChange: (callback: (hosts: RemoteHost[]) => void) => {
      const listener = (_event: Electron.IpcRendererEvent, hosts: RemoteHost[]) => callback(hosts);
      ipcRenderer.on("hosts:changed", listener);
      return () => ipcRenderer.removeListener("hosts:changed", listener);
    },
    onEvent: (callback: (hostId: string, event: RemoteEvent) => void) => {
      const listener = (_event: Electron.IpcRendererEvent, hostId: string, remote: RemoteEvent) => callback(hostId, remote);
      ipcRenderer.on("hosts:event", listener);
      return () => ipcRenderer.removeListener("hosts:event", listener);
    },
  },
  agentKey: {
    status: (): Promise<{ available: boolean; hasKey: boolean; maskedHint: string | null }> =>
      ipcRenderer.invoke("agent-key:status"),
    set: (apiKey: string): Promise<{ available: boolean; hasKey: boolean; maskedHint: string | null }> =>
      ipcRenderer.invoke("agent-key:set", apiKey),
    migrateLegacy: (rawValue: string): Promise<{ available: boolean; hasKey: boolean; maskedHint: string | null }> =>
      ipcRenderer.invoke("agent-key:migrate-legacy", rawValue),
  },
  browserLogins: {
    status: (): Promise<{ available: boolean; touchIdAvailable: boolean }> =>
      ipcRenderer.invoke("browser-logins:status"),
    list: (filter?: { identityId?: string; site?: string }): Promise<import("../shared/browser-logins").BrowserLoginSummary[]> =>
      ipcRenderer.invoke("browser-logins:list", filter),
    save: (input: import("../shared/browser-logins").SaveBrowserLoginInput): Promise<import("../shared/browser-logins").BrowserLoginSummary> =>
      ipcRenderer.invoke("browser-logins:save", input),
    delete: (id: string): Promise<boolean> =>
      ipcRenderer.invoke("browser-logins:delete", id),
    copyPassword: (id: string): Promise<{ copied: boolean; clearAfterSec: number }> =>
      ipcRenderer.invoke("browser-logins:copy-password", id),
    listNeverSave: (identityId: string): Promise<string[]> =>
      ipcRenderer.invoke("browser-logins:list-never-save", identityId),
    removeNeverSave: (identityId: string, site: string): Promise<boolean> =>
      ipcRenderer.invoke("browser-logins:remove-never-save", identityId, site),
    previewChrome: (chromeProfileId: string): Promise<import("../shared/browser-logins").ChromeImportableLoginPreview[]> =>
      ipcRenderer.invoke("browser-logins:preview-chrome", chromeProfileId),
    importChrome: (input: { chromeProfileId: string; targetIdentityId: string; selectedKeys: string[] }): Promise<import("../shared/browser-logins").ChromeLoginImportResult> =>
      ipcRenderer.invoke("browser-logins:import-chrome", input),
    matchesForPage: (cardId: string): Promise<import("../shared/browser-logins").BrowserAutofillMatch | null> =>
      ipcRenderer.invoke("browser-logins:matches-for-page", cardId),
    fillForPerson: (cardId: string, loginId: string): Promise<{ ok: boolean; error?: string }> =>
      ipcRenderer.invoke("browser-logins:fill-for-person", cardId, loginId),
    acceptSaveOffer: (offerId: string): Promise<import("../shared/browser-logins").BrowserLoginSummary | null> =>
      ipcRenderer.invoke("browser-logins:accept-save-offer", offerId),
    dismissSaveOffer: (offerId: string): Promise<boolean> =>
      ipcRenderer.invoke("browser-logins:dismiss-save-offer", offerId),
    neverSaveOffer: (offerId: string): Promise<boolean> =>
      ipcRenderer.invoke("browser-logins:never-save-offer", offerId),
    onSaveOffer: (callback: (offer: import("../shared/browser-logins").PendingSaveLoginOffer) => void) => {
      const listener = (_e: Electron.IpcRendererEvent, offer: import("../shared/browser-logins").PendingSaveLoginOffer) => callback(offer);
      ipcRenderer.on("browser-logins:save-offer", listener);
      return () => ipcRenderer.removeListener("browser-logins:save-offer", listener);
    },
  },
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
    ): Promise<{ slashCommands: string[] }> =>
      ipcRenderer.invoke("agent:start", sessionId, config),
    send: (
      sessionId: string,
      text: string,
      config: {
        type: "anthropic" | "openai" | "claude-code";
        baseURL: string;
        apiKey: string;
        model: string;
      },
    ) => ipcRenderer.invoke("agent:send", sessionId, text, config),
    abort: (sessionId: string) => ipcRenderer.invoke("agent:abort", sessionId),
    clear: (sessionId: string) => ipcRenderer.invoke("agent:clear", sessionId),
    delete: (sessionId: string) =>
      ipcRenderer.invoke("agent:delete", sessionId),
    approve: (sessionId: string, requestId: string) =>
      ipcRenderer.invoke("agent:approve", sessionId, requestId),
    deny: (sessionId: string, requestId: string, reason?: string) =>
      ipcRenderer.invoke("agent:deny", sessionId, requestId, reason),
    onEvent: (callback: (sessionId: string, event: unknown) => void) => {
      const listener = (
        _event: Electron.IpcRendererEvent,
        sessionId: string,
        agentEvent: unknown,
      ) => callback(sessionId, agentEvent);
      ipcRenderer.on("agent:event", listener);
      return () => ipcRenderer.removeListener("agent:event", listener);
    },
  },
  wires: {
    /** Something along a wire is waiting for an agent mid-turn, or stopped waiting. */
    onMailboxChanged: (
      callback: (payload: import("../src/types").WireMailboxChange) => void,
    ) => {
      const listener = (
        _event: Electron.IpcRendererEvent,
        payload: import("../src/types").WireMailboxChange,
      ) => callback(payload);
      ipcRenderer.on("wire-mailbox:changed", listener);
      return () => ipcRenderer.removeListener("wire-mailbox:changed", listener);
    },
    /** A tracked hand-off came back stuck or failed (electron/tracked-handoff.ts). */
    onTrackedFlag: (
      callback: (payload: import("../src/types").TrackedHandoffFlag) => void,
    ) => {
      const listener = (
        _event: Electron.IpcRendererEvent,
        payload: import("../src/types").TrackedHandoffFlag,
      ) => callback(payload);
      ipcRenderer.on("wire:tracked-flag", listener);
      return () => ipcRenderer.removeListener("wire:tracked-flag", listener);
    },
    /** Role and status of a Axiom worker, for the label on its wire. */
    onAxiomStatus: (
      callback: (payload: import("../src/types").AxiomWireStatus) => void,
    ) => {
      const listener = (
        _event: Electron.IpcRendererEvent,
        payload: import("../src/types").AxiomWireStatus,
      ) => callback(payload);
      ipcRenderer.on("wire:axiom-status", listener);
      return () => ipcRenderer.removeListener("wire:axiom-status", listener);
    },
    onRestartSummary: (
      callback: (payload: import("../src/types").WireRestartSummary) => void,
    ) => {
      const listener = (
        _event: Electron.IpcRendererEvent,
        payload: import("../src/types").WireRestartSummary,
      ) => callback(payload);
      ipcRenderer.on("wire:restart-summary", listener);
      return () => ipcRenderer.removeListener("wire:restart-summary", listener);
    },
    onHandoffStatus: (
      callback: (payload: import("../src/types").TrackedHandoffStatus) => void,
    ) => {
      const listener = (
        _event: Electron.IpcRendererEvent,
        payload: import("../src/types").TrackedHandoffStatus,
      ) => callback(payload);
      ipcRenderer.on("wire:handoff-status", listener);
      return () => ipcRenderer.removeListener("wire:handoff-status", listener);
    },
    onNotice: (callback: (payload: { message: string }) => void) => {
      const listener = (_event: Electron.IpcRendererEvent, payload: { message: string }) => callback(payload);
      ipcRenderer.on("wire:notice", listener);
      return () => ipcRenderer.removeListener("wire:notice", listener);
    },
    windowReady: () => ipcRenderer.invoke("wires:window-ready") as Promise<void>,
    flushWaiting: (terminalId: string) =>
      ipcRenderer.invoke("wire-mailbox:flush", terminalId) as Promise<{ delivered: number; failed: number }>,
    discardWaiting: (terminalId: string) =>
      ipcRenderer.invoke("wire-mailbox:discard", terminalId) as Promise<{ discarded: number }>,
    sendToTerminal: (request: import("../src/types").WireSendRequest) =>
      ipcRenderer.invoke("wire:send-to-terminal", request) as Promise<import("../src/types").WireSendResult>,
    replyAnswered: (input: { from: string; to: string; key: string }) =>
      ipcRenderer.invoke("wire:reply-answered", input) as Promise<boolean>,
  },
  browser: {
    /** A browser action the person starts from the window (Send on a wire), done in main (electron/browser-service.ts). */
    drive: (cardId: string, action: string, params: Record<string, unknown> = {}) =>
      ipcRenderer.invoke("browser:drive", cardId, action, params) as Promise<unknown>,
    /** Who is driving a tile now, as main changes it (electron/browser-service.ts DriverState). */
    onDriver: (callback: (state: { cardId: string; driver: string | null; held: "user" | "stopped" | null; asks: import("../shared/browser-permission").BrowserAsk[] }) => void) => {
      const listener = (_e: Electron.IpcRendererEvent, state: { cardId: string; driver: string | null; held: "user" | "stopped" | null; asks: import("../shared/browser-permission").BrowserAsk[] }) => callback(state);
      ipcRenderer.on("browser:driver", listener);
      return () => ipcRenderer.removeListener("browser:driver", listener);
    },
    /** Stop on a driven tile: agents kept off it a while; Resume lets them back. */
    stopDriver: (cardId: string) => ipcRenderer.invoke("browser:stop-driver", cardId) as Promise<void>,
    resumeDriver: (cardId: string) => ipcRenderer.invoke("browser:resume-driver", cardId) as Promise<void>,
    /** The person's answer to an agent asking before a risky step: true if the ask was still open. */
    answerAsk: (askId: string, answer: import("../shared/browser-permission").BrowserAnswer) => ipcRenderer.invoke("browser:answer-ask", askId, answer) as Promise<boolean>,
    /** A tile's record of what agents did on it, newest first (shared/browser-action-log.ts). */
    actions: (cardId: string) =>
      ipcRenderer.invoke("browser:actions", cardId) as Promise<import("../shared/browser-action-log").BrowserActionEntry[]>,
    /** One entry's picture of the page before or after, as a data URL; null when it isn't kept. */
    actionPicture: (cardId: string, entryId: string, which: "before" | "after") =>
      ipcRenderer.invoke("browser:action-picture", cardId, entryId, which) as Promise<{ url: string; width: number; height: number } | null>,
    clearActions: (cardId: string) => ipcRenderer.invoke("browser:clear-actions", cardId) as Promise<void>,
    /** What's at a spot on a page this computer serves, for a comment pinned there (electron/browser-pin.ts). */
    pinContext: (cardId: string, point: import("../shared/browser-pin").PinPoint) =>
      ipcRenderer.invoke("browser:pin-context", cardId, point) as Promise<import("../shared/browser-pin").PinResult>,
    /** An entry of a tile's record, as it's added or changes. */
    onAction: (callback: (entry: import("../shared/browser-action-log").BrowserActionEntry) => void) => {
      const listener = (_e: Electron.IpcRendererEvent, entry: import("../shared/browser-action-log").BrowserActionEntry) => callback(entry);
      ipcRenderer.on("browser:action", listener);
      return () => ipcRenderer.removeListener("browser:action", listener);
    },
    notifyWired: (
      target: {
        terminalId: string;
        ptyId: number;
        terminalType: string;
        worktreePath: string;
      },
      message: string,
    ) =>
      ipcRenderer.invoke(
        "browser:notify-wired",
        target,
        message,
      ) as Promise<import("../src/types").ComposerSubmitResult>,
    onBridgeCall: (
      callback: (
        payload: import("../src/types").BrowserBridgeCallEvent,
      ) => void,
    ) => {
      const listener = (
        _event: Electron.IpcRendererEvent,
        payload: import("../src/types").BrowserBridgeCallEvent,
      ) => callback(payload);
      ipcRenderer.on("browser-bridge:call", listener);
      return () => ipcRenderer.removeListener("browser-bridge:call", listener);
    },
    onCanvasBridgeEvent: (
      callback: (
        payload: import("../src/types").CanvasBridgeEvent,
      ) => void,
    ) => {
      const listener = (
        _event: Electron.IpcRendererEvent,
        payload: import("../src/types").CanvasBridgeEvent,
      ) => callback(payload);
      ipcRenderer.on("canvas-bridge:event", listener);
      return () => ipcRenderer.removeListener("canvas-bridge:event", listener);
    },
    onExternalAuthRedirect: (
      callback: (payload: { url: string; identityId?: string }) => void,
    ) => {
      const listener = (
        _event: Electron.IpcRendererEvent,
        payload: { url: string; identityId?: string },
      ) => callback(payload);
      ipcRenderer.on("browser:external-auth-redirect", listener);
      return () =>
        ipcRenderer.removeListener("browser:external-auth-redirect", listener);
    },
    /**
     * A page in a browser node asked to open a window. Main has already
     * decided it belongs on the canvas rather than in the real browser; the
     * renderer's job is to place it and give it the same profile.
     */
    onPopupRequested: (
      callback: (payload: {
        url: string;
        profileId: string;
        sourceWebContentsId: number;
      }) => void,
    ) => {
      const listener = (
        _event: Electron.IpcRendererEvent,
        payload: { url: string; profileId: string; sourceWebContentsId: number },
      ) => callback(payload);
      ipcRenderer.on("browser:popup-requested", listener);
      return () =>
        ipcRenderer.removeListener("browser:popup-requested", listener);
    },
    /**
     * A chord the page swallowed before the renderer could see it. Main has
     * already resolved which one it was; only the name crosses.
     */
    onGuestShortcut: (
      callback: (payload: {
        shortcut: import("../src/types").BrowserGuestShortcut;
        sourceWebContentsId: number;
      }) => void,
    ) => {
      const listener = (
        _event: Electron.IpcRendererEvent,
        payload: {
          shortcut: import("../src/types").BrowserGuestShortcut;
          sourceWebContentsId: number;
        },
      ) => callback(payload);
      ipcRenderer.on("browser:guest-shortcut", listener);
      return () =>
        ipcRenderer.removeListener("browser:guest-shortcut", listener);
    },
    /**
     * A download in a browser node started or ended. Main owns the file and
     * its location; the renderer is told a name so it can say something true
     * about it, and never a path.
     */
    onDownloadEvent: (
      callback: (payload: import("../src/types").BrowserDownloadEvent) => void,
    ) => {
      const listener = (
        _event: Electron.IpcRendererEvent,
        payload: import("../src/types").BrowserDownloadEvent,
      ) => callback(payload);
      ipcRenderer.on("browser:download-event", listener);
      return () =>
        ipcRenderer.removeListener("browser:download-event", listener);
    },
    /** Reveal a finished download. The token resolves to a path in main only. */
    openInDefaultBrowser: (url: string) =>
      ipcRenderer.invoke("browser:open-in-default-browser", url) as Promise<boolean>,
    revealDownload: (token: string) =>
      ipcRenderer.invoke("browser:reveal-download", token) as Promise<boolean>,
    /**
     * What the browser sensor has recorded. Counts and bytes; the entries
     * themselves never cross into a renderer.
     */
    observationSummary: () =>
      ipcRenderer.invoke(
        "browser-observations:summary",
      ) as Promise<import("../shared/browser-observation").BrowserObservationSummary>,
    /** Erase recorded activity, for one profile or for every profile. */
    clearObservations: (identityId?: string) =>
      ipcRenderer.invoke("browser-observations:clear", {
        identityId: identityId ?? null,
      }) as Promise<{ cleared: number }>,
  },
  app: {
    getMemoryInfo: () => ipcRenderer.invoke("app:memory-info") as Promise<{ totalBytes: number; availableBytes: number }>,
    homePath: process.env.HOME ?? process.env.USERPROFILE ?? "",
    platform: process.platform as "darwin" | "win32" | "linux",
    requestClose: () => ipcRenderer.send("app:request-close"),
    setQuitOnLastWindowClosed: (value: boolean) =>
      ipcRenderer.send("app:set-quit-on-last-window-closed", value),
    isFullScreen: () => ipcRenderer.invoke("window:is-full-screen") as Promise<boolean>,
    onFullScreenChange: (callback: (fullScreen: boolean) => void) => {
      const listener = (_event: Electron.IpcRendererEvent, fullScreen: boolean) => callback(fullScreen === true);
      ipcRenderer.on("window:full-screen", listener);
      return () => ipcRenderer.removeListener("window:full-screen", listener);
    },
  },
  secretShield: {
    list: () => ipcRenderer.invoke("secret-shield:list"),
    answer: (id: string, decision: "once" | "keep") => ipcRenderer.invoke("secret-shield:answer", id, decision),
    status: () => ipcRenderer.invoke("secret-shield:status"),
    setEnabled: (enabled: boolean) => ipcRenderer.invoke("secret-shield:set-enabled", enabled),
    onChanged: (callback: (asks: unknown[]) => void) => {
      const listener = (_event: unknown, asks: unknown[]) => callback(asks);
      ipcRenderer.on("secret-shield:changed", listener);
      return () => ipcRenderer.removeListener("secret-shield:changed", listener);
    },
  },
  analytics: {
    getStatus: () =>
      ipcRenderer.invoke("analytics:get-status") as Promise<{
        enabled: boolean;
        envDisabled: boolean;
        saveError?: string;
      }>,
    setEnabled: (enabled: boolean) =>
      ipcRenderer.invoke("analytics:set-enabled", enabled) as Promise<{
        enabled: boolean;
        envDisabled: boolean;
        saveError?: string;
      }>,
  },
  updater: {
    check: () => ipcRenderer.invoke("updater:check"),
    install: () => ipcRenderer.send("updater:install"),
    getVersion: () =>
      ipcRenderer.invoke("updater:get-version") as Promise<string>,
    getState: () =>
      ipcRenderer.invoke("updater:get-state") as Promise<
        import("./updater-state").UpdaterSnapshot
      >,
    onUpdateAvailable: (
      callback: (info: {
        version: string;
        releaseNotes: string;
        releaseDate: string;
      }) => void,
    ) => {
      const listener = (
        _e: Electron.IpcRendererEvent,
        info: { version: string; releaseNotes: string; releaseDate: string },
      ) => callback(info);
      ipcRenderer.on("updater:update-available", listener);
      return () =>
        ipcRenderer.removeListener("updater:update-available", listener);
    },
    onDownloadProgress: (callback: (progress: { percent: number }) => void) => {
      const listener = (
        _e: Electron.IpcRendererEvent,
        progress: { percent: number },
      ) => callback(progress);
      ipcRenderer.on("updater:download-progress", listener);
      return () =>
        ipcRenderer.removeListener("updater:download-progress", listener);
    },
    onUpdateDownloaded: (
      callback: (info: {
        version: string;
        releaseNotes: string;
        releaseDate: string;
      }) => void,
    ) => {
      const listener = (
        _e: Electron.IpcRendererEvent,
        info: { version: string; releaseNotes: string; releaseDate: string },
      ) => callback(info);
      ipcRenderer.on("updater:update-downloaded", listener);
      return () =>
        ipcRenderer.removeListener("updater:update-downloaded", listener);
    },
    onError: (callback: (error: { message: string }) => void) => {
      const listener = (
        _e: Electron.IpcRendererEvent,
        error: { message: string },
      ) => callback(error);
      ipcRenderer.on("updater:error", listener);
      return () => ipcRenderer.removeListener("updater:error", listener);
    },
    onLocationWarning: (callback: (info: { bundlePath: string }) => void) => {
      const listener = (
        _e: Electron.IpcRendererEvent,
        info: { bundlePath: string },
      ) => callback(info);
      ipcRenderer.on("updater:location-warning", listener);
      return () =>
        ipcRenderer.removeListener("updater:location-warning", listener);
    },
  },
  hooks: {
    getSocketPath: () =>
      ipcRenderer.invoke("hook:get-socket-path") as Promise<string | null>,
    getHealth: () =>
      ipcRenderer.invoke("hook:get-health") as Promise<{
        socketPath: string | null;
        lastEventAt: string | null;
        eventsReceived: number;
        parseErrors: number;
      }>,
    onSessionStarted: (
      callback: (payload: {
        terminalId: string;
        sessionId: string;
        transcriptPath: string | null;
        cwd: string | null;
      }) => void,
    ) => {
      const listener = (
        _event: Electron.IpcRendererEvent,
        payload: {
          terminalId: string;
          sessionId: string;
          transcriptPath: string | null;
          cwd: string | null;
        },
      ) => callback(payload);
      ipcRenderer.on("hook:session-started", listener);
      return () => ipcRenderer.removeListener("hook:session-started", listener);
    },
    onTurnComplete: (
      callback: (payload: {
        terminalId: string;
        sessionId: string | null;
      }) => void,
    ) => {
      const listener = (
        _event: Electron.IpcRendererEvent,
        payload: { terminalId: string; sessionId: string | null },
      ) => callback(payload);
      ipcRenderer.on("hook:turn-complete", listener);
      return () => ipcRenderer.removeListener("hook:turn-complete", listener);
    },
    onStopFailure: (
      callback: (payload: {
        terminalId: string;
        sessionId: string | null;
        error: string | null;
        errorDetails: string | null;
      }) => void,
    ) => {
      const listener = (
        _event: Electron.IpcRendererEvent,
        payload: {
          terminalId: string;
          sessionId: string | null;
          error: string | null;
          errorDetails: string | null;
        },
      ) => callback(payload);
      ipcRenderer.on("hook:stop-failure", listener);
      return () => ipcRenderer.removeListener("hook:stop-failure", listener);
    },
  },
  sessions: {
    onListChanged: (callback: (sessions: unknown[]) => void) => {
      const listener = (
        _event: Electron.IpcRendererEvent,
        sessions: unknown[],
      ) => callback(sessions);
      ipcRenderer.on("sessions:list-changed", listener);
      // Subscribing after a load/reload must receive the current list even
      // when history is unchanged and no periodic broadcast is needed.
      ipcRenderer.send("sessions:subscribe");
      return () =>
        ipcRenderer.removeListener("sessions:list-changed", listener);
    },
    onHistoryChanged: (
      callback: (payload: SessionHistoryChangedEvent) => void,
    ) => {
      const listener = (
        _event: Electron.IpcRendererEvent,
        payload: SessionHistoryChangedEvent,
      ) => callback(payload);
      ipcRenderer.on("session-history:changed", listener);
      return () =>
        ipcRenderer.removeListener("session-history:changed", listener);
    },
    loadReplay: (filePath: string) =>
      ipcRenderer.invoke("sessions:load-replay", filePath),
    forkSession: (
      sourceFilePath: string,
      turnIndex: number,
      targetProvider?: "claude" | "codex",
    ) =>
      ipcRenderer.invoke(
        "sessions:fork",
        sourceFilePath,
        turnIndex,
        targetProvider,
      ),
  },
  menu: {
    syncWorkdesks: (state: NativeMenuState) => ipcRenderer.invoke("menu:sync-workdesks", state),
    onCommand: (callback: (command: NativeMenuCommand) => void) => {
      const listener = (_e: Electron.IpcRendererEvent, command: NativeMenuCommand) => callback(command);
      ipcRenderer.on("menu:command", listener);
      return () => ipcRenderer.removeListener("menu:command", listener);
    },
    onOpenFolder: (callback: (dirPath: string) => void) => {
      const listener = (_e: Electron.IpcRendererEvent, dirPath: string) =>
        callback(dirPath);
      ipcRenderer.on("menu:open-folder", listener);
      return () => ipcRenderer.removeListener("menu:open-folder", listener);
    },
    onSelectAll: (callback: () => void) => {
      const listener = () => callback();
      ipcRenderer.on("menu:select-all", listener);
      return () => ipcRenderer.removeListener("menu:select-all", listener);
    },
    onReportProblem: (callback: () => void) => {
      const listener = (_e: Electron.IpcRendererEvent, payload?: { nonce?: string }) => {
        ipcRenderer.send("bug-report:open-ack", payload?.nonce ?? "");
        callback();
      };
      ipcRenderer.on("bug-report:open", listener);
      return () => ipcRenderer.removeListener("bug-report:open", listener);
    },
  },
  canvasRequests: {
    list: () => ipcRenderer.invoke("canvas-requests:list"),
    unread: () => ipcRenderer.invoke("canvas-requests:unread"),
    answer: (id: string, decision: "once" | "always" | "deny", note?: string) => ipcRenderer.invoke("canvas-requests:answer", id, decision, note),
    drop: (id: string) => ipcRenderer.invoke("canvas-requests:drop", id),
    onChanged: (callback: (list: unknown[]) => void) => {
      const listener = (_event: unknown, list: unknown[]) => callback(list);
      ipcRenderer.on("canvas-requests:changed", listener);
      return () => ipcRenderer.removeListener("canvas-requests:changed", listener);
    },
  },
  tasks: {
    list: () => ipcRenderer.invoke("tasks:list"),
    create: (workdesk: string, input: unknown, attachmentIds?: string[]) => ipcRenderer.invoke("tasks:create", workdesk, input, attachmentIds ?? []),
    change: (workdesk: string, id: string, op: unknown, key?: string) => ipcRenderer.invoke("tasks:change", workdesk, id, op, key),
    remove: (workdesk: string, id: string) => ipcRenderer.invoke("tasks:remove", workdesk, id),
    handOver: (request: unknown) => ipcRenderer.invoke("tasks:hand-over", request),
    sendNow: (workdesk: string, id: string, tryId: string) => ipcRenderer.invoke("tasks:send-now", workdesk, id, tryId),
    verifyAgain: (workdesk: string, id: string) => ipcRenderer.invoke("tasks:verify-again", workdesk, id),
    checkProof: (workdesk: string, id: string) => ipcRenderer.invoke("tasks:check-proof", workdesk, id),
    stop: (workdesk: string, id: string, tryId: string) => ipcRenderer.invoke("tasks:stop", workdesk, id, tryId),
    answer: (workdesk: string, id: string, request: string, text: string) => ipcRenderer.invoke("tasks:answer", workdesk, id, request, text),
    say: (workdesk: string, id: string, text: string, tryId?: string, attachmentIds?: string[]) => ipcRenderer.invoke("tasks:say", workdesk, id, text, tryId, attachmentIds ?? []),
    addFiles: (workdesk: string, id: string, attachmentIds: string[]) => ipcRenderer.invoke("tasks:add-files", workdesk, id, attachmentIds),
    removeFile: (workdesk: string, id: string, fileId: string) => ipcRenderer.invoke("tasks:remove-file", workdesk, id, fileId),
    quickLookFile: (workdesk: string, id: string, fileId: string) => ipcRenderer.invoke("tasks:quick-look-file", workdesk, id, fileId),
    log: (workdesk: string, id: string, text: string, terminal: string, name: string) => ipcRenderer.invoke("tasks:log", workdesk, id, text, terminal, name),
    attach: (workdesk: string, id: string, fileName: string, data: ArrayBuffer) => ipcRenderer.invoke("tasks:attach", workdesk, id, fileName, data),
    attachments: (workdesk: string, id: string) => ipcRenderer.invoke("tasks:attachments", workdesk, id),
    landed: (workdesk: string) => ipcRenderer.invoke("tasks:landed", workdesk),
    subscribe: (handler: (event: import("../src/types").TaskEvent) => void) => {
      const listener = (_event: Electron.IpcRendererEvent, payload: import("../src/types").TaskEvent) => handler(payload);
      ipcRenderer.on("tasks:event", listener);
      return () => {
        ipcRenderer.removeListener("tasks:event", listener);
      };
    },
  },
  accounts: {
    list: () =>
      ipcRenderer.invoke("accounts:list") as Promise<AccountsSnapshot>,
    refresh: (options?: { forceQuota?: boolean }) =>
      ipcRenderer.invoke("accounts:refresh", options) as Promise<AccountsSnapshot>,
    startLogin: (input: StartAccountLoginInput) =>
      ipcRenderer.invoke("accounts:start-login", input) as Promise<AccountLoginResult>,
    cancelLogin: () =>
      ipcRenderer.invoke("accounts:cancel-login") as Promise<{ ok: boolean }>,
    reauth: (accountId: string) =>
      ipcRenderer.invoke("accounts:reauth", accountId) as Promise<AccountLoginResult>,
    setDefault: (accountId: string, source?: string) =>
      ipcRenderer.invoke("accounts:set-default", accountId, source) as Promise<AccountMutationResult>,
    rename: (accountId: string, label: string) =>
      ipcRenderer.invoke("accounts:rename", accountId, label) as Promise<AccountMutationResult>,
    remove: (accountId: string) =>
      ipcRenderer.invoke("accounts:remove", accountId) as Promise<AccountMutationResult>,
    setFolderDefault: (folderPath: string, harness: AccountHarnessId, accountId: string | null) =>
      ipcRenderer.invoke("accounts:set-folder-default", folderPath, harness, accountId) as Promise<AccountMutationResult>,
    listEvents: (options?: { limit?: number; accountId?: string | null }) =>
      ipcRenderer.invoke("accounts:events", options) as Promise<AccountEventRecord[]>,
    analytics: (input: {
      startDate: string;
      endDate: string;
      accountId?: string | null;
      projectPath?: string | null;
    }) => ipcRenderer.invoke("accounts:analytics", input) as Promise<AccountAnalyticsSummary>,
    exportReport: (input: AccountReportExportInput) =>
      ipcRenderer.invoke("accounts:export-report", input) as Promise<AccountReportExportResult>,
    onChanged: (callback: (snapshot: AccountsSnapshot) => void) => {
      const listener = (
        _event: Electron.IpcRendererEvent,
        snapshot: AccountsSnapshot,
      ) => callback(snapshot);
      ipcRenderer.on("accounts:changed", listener);
      return () => ipcRenderer.removeListener("accounts:changed", listener);
    },
  },
  folderConfig: {
    get: (folderPath: string) =>
      ipcRenderer.invoke("folder-config:get", folderPath) as Promise<EffectiveFolderConfig>,
    save: (folderPath: string, settings: LocalFolderSettings) =>
      ipcRenderer.invoke("folder-config:save", folderPath, settings) as Promise<EffectiveFolderConfig>,
    reset: (folderPath: string) =>
      ipcRenderer.invoke("folder-config:reset", folderPath) as Promise<EffectiveFolderConfig>,
    check: (folderPath: string) =>
      ipcRenderer.invoke("folder-config:check", folderPath) as Promise<import("../shared/folder-checkup").FolderCheck[]>,
    fix: (folderPath: string, id: string, token: string) =>
      ipcRenderer.invoke("folder-config:fix", folderPath, id, token) as Promise<import("../shared/folder-checkup").FolderFixResult>,
    trust: (folderPath: string, expectedHash: string) =>
      ipcRenderer.invoke("folder-config:trust", folderPath, expectedHash) as Promise<
        { ok: true; config: EffectiveFolderConfig } | { ok: false; error: string }
      >,
    exportRepo: (folderPath: string) =>
      ipcRenderer.invoke("folder-config:export-repo", folderPath) as Promise<
        { ok: true; filePath: string; config: EffectiveFolderConfig } | { ok: false; error: string }
      >,
    runSetup: (input: {
      repoPath: string;
      worktreePath: string;
      branch: string;
      scriptId: string;
      runId?: string;
    }) =>
      ipcRenderer.invoke("folder-config:run-setup", input) as Promise<
        | { ok: true; result: RunWorktreeScriptResult & { env: WorktreeEnvVars } }
        | { ok: false; requiresTrust?: boolean; error: string }
      >,
    cancelSetup: (runId: string) =>
      ipcRenderer.invoke("folder-config:cancel-setup", runId) as Promise<boolean>,
  },
  profiles: {
    list: () =>
      ipcRenderer.invoke("profiles:list") as Promise<HarnessProfilesSnapshot>,
    saveConnection: (input: ModelConnectionInput) =>
      ipcRenderer.invoke("profiles:save-connection", input) as Promise<
        { ok: true; connection: ModelConnectionView } | { ok: false; error: string }
      >,
    deleteConnection: (id: string) =>
      ipcRenderer.invoke("profiles:delete-connection", id) as Promise<{ ok: boolean }>,
    saveProfile: (input: HarnessProfileInput) =>
      ipcRenderer.invoke("profiles:save-profile", input) as Promise<
        { ok: true; profile: HarnessProfile } | { ok: false; error: string }
      >,
    deleteProfile: (id: string) =>
      ipcRenderer.invoke("profiles:delete-profile", id) as Promise<{ ok: boolean }>,
    listModels: (request: ModelDiscoveryRequest) =>
      ipcRenderer.invoke("profiles:list-models", request) as Promise<ModelDiscoveryResult>,
    onChanged: (callback: (snapshot: HarnessProfilesSnapshot) => void) => {
      const listener = (
        _event: Electron.IpcRendererEvent,
        snapshot: HarnessProfilesSnapshot,
      ) => callback(snapshot);
      ipcRenderer.on("profiles:changed", listener);
      return () => ipcRenderer.removeListener("profiles:changed", listener);
    },
  },
  customAgents: {
    list: () =>
      ipcRenderer.invoke("custom-agents:list") as Promise<CustomAgentsSnapshot>,
    save: (input: CustomAgentInput) =>
      ipcRenderer.invoke("custom-agents:save", input) as Promise<
        { ok: true; agent: CustomAgentRecord } | { ok: false; error: string }
      >,
    setEnabled: (id: string, enabled: boolean) =>
      ipcRenderer.invoke("custom-agents:set-enabled", id, enabled) as Promise<
        { ok: true; agent: CustomAgentRecord } | { ok: false; error: string }
      >,
    remove: (id: string) =>
      ipcRenderer.invoke("custom-agents:delete", id) as Promise<{ ok: boolean }>,
    fetchRegistry: (options?: { forceRefresh?: boolean }) =>
      ipcRenderer.invoke("acp-registry:fetch", options) as Promise<
        | { ok: true; catalog: AcpRegistryCatalog; runners: { npx: boolean; uvx: boolean } }
        | { ok: false; error: string }
      >,
    installFromRegistry: (agentId: string) =>
      ipcRenderer.invoke("acp-registry:install", agentId) as Promise<
        { ok: true; agent: CustomAgentRecord } | { ok: false; error: string }
      >,
    onChanged: (callback: (snapshot: CustomAgentsSnapshot) => void) => {
      const listener = (
        _event: Electron.IpcRendererEvent,
        snapshot: CustomAgentsSnapshot,
      ) => callback(snapshot);
      ipcRenderer.on("custom-agents:changed", listener);
      return () => ipcRenderer.removeListener("custom-agents:changed", listener);
    },
  },
  notch: {
    configure: (prefs: Partial<NotchPrefs>) =>
      ipcRenderer.invoke("notch:configure", prefs) as Promise<NotchPrefs>,
    getPrefs: () =>
      ipcRenderer.invoke("notch:get-prefs") as Promise<NotchPrefs>,
    preview: (open?: boolean) =>
      ipcRenderer.invoke("notch:preview", open) as Promise<boolean>,
    getSnapshot: () =>
      ipcRenderer.invoke("notch:get-snapshot") as Promise<NotchSnapshot | null>,
    getMiniChat: (terminalId: string) =>
      ipcRenderer.invoke("notch:get-mini-chat", terminalId) as Promise<NotchMiniChatThread | null>,
    setExpanded: (expanded: boolean, tab?: NotchDrawerTab) =>
      ipcRenderer.invoke("notch:set-expanded", expanded, tab) as Promise<void>,
    setTab: (tab: NotchDrawerTab) =>
      ipcRenderer.invoke("notch:set-tab", tab) as Promise<void>,
    setMiniChat: (terminalId: string | null) =>
      ipcRenderer.invoke("notch:set-mini-chat", terminalId) as Promise<void>,
    setInteractiveFocus: (focused: boolean) =>
      ipcRenderer.invoke("notch:set-interactive-focus", focused) as Promise<void>,
    dismissPeek: () =>
      ipcRenderer.invoke("notch:dismiss-peek") as Promise<void>,
    refreshUsage: () =>
      ipcRenderer.invoke("notch:refresh-usage") as Promise<void>,
    switchAccount: (accountId: string) =>
      ipcRenderer.invoke("notch:switch-account", accountId) as Promise<NotchSwitchAccountResult>,
    resolveApproval: (payload: NotchResolveApprovalInput) =>
      ipcRenderer.invoke("notch:resolve-approval", payload) as Promise<SettleAskResult>,
    answerQuestion: (payload: NotchAnswerQuestionInput) =>
      ipcRenderer.invoke("notch:answer-question", payload) as Promise<SettleAskResult>,
    answerTerminal: (terminalId: string, text: string) =>
      ipcRenderer.invoke("notch:answer-terminal", terminalId, text) as Promise<boolean>,
    answerBrowser: (payload: NotchAnswerBrowserAskInput) =>
      ipcRenderer.invoke("notch:answer-browser", payload) as Promise<boolean>,
    answerTask: (payload: NotchAnswerTaskAskInput) =>
      ipcRenderer.invoke("notch:answer-task", payload) as Promise<NotchAnswerTaskResult>,
    sendReply: (terminalId: string, text: string) =>
      ipcRenderer.invoke("notch:send-reply", terminalId, text) as Promise<boolean>,
    jump: (target: NotchJumpTarget) =>
      ipcRenderer.invoke("notch:jump", target) as Promise<void>,
    onState: (callback: (snapshot: NotchSnapshot) => void) => {
      const listener = (_event: Electron.IpcRendererEvent, snapshot: NotchSnapshot) =>
        callback(snapshot);
      ipcRenderer.on("notch:state", listener);
      return () => ipcRenderer.removeListener("notch:state", listener);
    },
    onJump: (callback: (target: NotchJumpTarget) => void) => {
      const listener = (_event: Electron.IpcRendererEvent, target: NotchJumpTarget) =>
        callback(target);
      ipcRenderer.on("notch:jump", listener);
      return () => ipcRenderer.removeListener("notch:jump", listener);
    },
  },
  workdeskLinks: {
    list: (workdeskId: string) =>
      ipcRenderer.invoke("workdesk-links:list", workdeskId) as Promise<WorkdeskLinksResult<WorkdeskLinkView[]>>,
    targets: (workdeskId: string) =>
      ipcRenderer.invoke("workdesk-links:targets", workdeskId) as Promise<WorkdeskLinksResult<WorkdeskLinkTarget[]>>,
    create: (input: CreateWorkdeskLinkInput) =>
      ipcRenderer.invoke("workdesk-links:create", input) as Promise<WorkdeskLinksResult<WorkdeskLinkView>>,
    update: (input: UpdateWorkdeskLinkInput) =>
      ipcRenderer.invoke("workdesk-links:update", input) as Promise<WorkdeskLinksResult<WorkdeskLinkView>>,
    remove: (linkId: string, viewerWorkdeskId: string) =>
      ipcRenderer.invoke("workdesk-links:remove", linkId, viewerWorkdeskId) as Promise<WorkdeskLinksResult<{ removed: boolean }>>,
    messages: (workdeskId: string) =>
      ipcRenderer.invoke("workdesk-links:messages", workdeskId) as Promise<WorkdeskLinksResult<WorkdeskMessageCard[]>>,
    send: (input: SendWorkdeskMessageInput) =>
      ipcRenderer.invoke("workdesk-links:send", input) as Promise<WorkdeskLinksResult<WorkdeskMessageCard>>,
    resolveAsleep: (messageId: string, action: "wake" | "hold") =>
      ipcRenderer.invoke("workdesk-links:resolve-asleep", messageId, action) as Promise<WorkdeskLinksResult<WorkdeskMessageCard>>,
    resolveThenClause: (workdeskId: string, taskId: string, clauseId: string, action: "approve" | "dismiss") =>
      ipcRenderer.invoke("workdesk-links:resolve-then", workdeskId, taskId, clauseId, action) as Promise<
        WorkdeskLinksResult<{ action: string; taskId?: string }>
      >,
    onChanged: (callback: () => void) => {
      const listener = () => callback();
      ipcRenderer.on("workdesk-links:changed", listener);
      return () => ipcRenderer.removeListener("workdesk-links:changed", listener);
    },
    onMessageChanged: (callback: (card: WorkdeskMessageCard) => void) => {
      const listener = (_event: Electron.IpcRendererEvent, card: WorkdeskMessageCard) => callback(card);
      ipcRenderer.on("workdesk-links:message-changed", listener);
      return () => ipcRenderer.removeListener("workdesk-links:message-changed", listener);
    },
  },
  schedules: {
    /** The person typed this into a chat: an offer once they've asked it often enough. */
    typed: (workdeskId: string, text: string) =>
      ipcRenderer.invoke("schedules:typed", workdeskId, text) as Promise<import("../shared/repeat-requests").RepeatOffer | null>,
    /** That request isn't offered again. */
    settleRepeat: (workdeskId: string, key: string) => ipcRenderer.invoke("schedules:settle-repeat", workdeskId, key) as Promise<boolean>,
    list: (workdeskId: string) =>
      ipcRenderer.invoke("schedules:list", workdeskId) as Promise<SchedulesResult<ScheduleDefinition[]>>,
    get: (workdeskId: string, scheduleId: string) =>
      ipcRenderer.invoke("schedules:get", workdeskId, scheduleId) as Promise<SchedulesResult<ScheduleDefinition | null>>,
    create: (input: CreateScheduleInput) =>
      ipcRenderer.invoke("schedules:create", input) as Promise<SchedulesResult<ScheduleDefinition>>,
    update: (workdeskId: string, scheduleId: string, patch: UpdateScheduleInput) =>
      ipcRenderer.invoke("schedules:update", workdeskId, scheduleId, patch) as Promise<SchedulesResult<ScheduleDefinition>>,
    remove: (workdeskId: string, scheduleId: string) =>
      ipcRenderer.invoke("schedules:remove", workdeskId, scheduleId) as Promise<SchedulesResult<{ removed: boolean }>>,
    runs: (workdeskId: string, scheduleId: string, limit?: number) =>
      ipcRenderer.invoke("schedules:runs", workdeskId, scheduleId, limit) as Promise<SchedulesResult<ScheduleRun[]>>,
    readLog: (workdeskId: string, scheduleId: string, runId: string) =>
      ipcRenderer.invoke("schedules:read-log", workdeskId, scheduleId, runId) as Promise<
        SchedulesResult<{ runId: string; log: string; truncated: boolean }>
      >,
    runNow: (workdeskId: string, scheduleId: string) =>
      ipcRenderer.invoke("schedules:run-now", workdeskId, scheduleId) as Promise<SchedulesResult<ScheduleRun>>,
    discoverNative: () =>
      ipcRenderer.invoke("schedules:discover-native") as Promise<SchedulesResult<DiscoveredNativeSchedule[]>>,
    moveNative: (workdeskId: string, nativeId: string) =>
      ipcRenderer.invoke("schedules:move-native", workdeskId, nativeId) as Promise<
        SchedulesResult<{ schedule: ScheduleDefinition; disableHint: string }>
      >,
    onChanged: (callback: () => void) => {
      const listener = () => callback();
      ipcRenderer.on("schedules:changed", listener);
      return () => ipcRenderer.removeListener("schedules:changed", listener);
    },
    onRunChanged: (callback: (run: ScheduleRun) => void) => {
      const listener = (_event: Electron.IpcRendererEvent, run: ScheduleRun) => callback(run);
      ipcRenderer.on("schedules:run-changed", listener);
      return () => ipcRenderer.removeListener("schedules:run-changed", listener);
    },
  },
  wakes: {
    snapshot: (subscriberId?: string) =>
      ipcRenderer.invoke("wakes:snapshot", subscriberId) as Promise<WakeVisibilitySnapshot>,
    deliverNow: (subscriberId: string, key?: string) =>
      ipcRenderer.invoke("wakes:deliver-now", subscriberId, key) as Promise<DeliverHeldWakesResult>,
    dismiss: (subscriberId: string, key: string) =>
      ipcRenderer.invoke("wakes:dismiss", subscriberId, key) as Promise<{ ok: boolean }>,
    promoteToTask: (subscriberId: string, key: string) =>
      ipcRenderer.invoke("wakes:promote-to-task", subscriberId, key) as Promise<PromoteWakeToTaskResult>,
    stats: () =>
      ipcRenderer.invoke("wakes:stats") as Promise<WakeLatencyStats>,
    onChanged: onWakesChanged,
  },
  activity: {
    /** What every agent is doing now, on every workdesk. */
    snapshot: () =>
      ipcRenderer.invoke("activity:snapshot") as Promise<import("../shared/agent-activity").ActivitySnapshot>,
    onDelta: (callback: (delta: import("../shared/agent-activity").ActivityDelta) => void) => {
      const listener = (_event: Electron.IpcRendererEvent, delta: import("../shared/agent-activity").ActivityDelta) => callback(delta);
      ipcRenderer.on("activity:delta", listener);
      return () => ipcRenderer.removeListener("activity:delta", listener);
    },
    /** The computer woke: what was sent while it slept may not have arrived. */
    onResumed: (callback: () => void) => {
      const listener = () => callback();
      ipcRenderer.on("activity:resumed", listener);
      return () => ipcRenderer.removeListener("activity:resumed", listener);
    },
  },
  delegations: {
    list: (filter?: { subscriberId?: string; workdeskId?: string; activeOnly?: boolean }) =>
      ipcRenderer.invoke("delegations:list", filter),
    cancel: (delegationId: string, reason?: string) =>
      ipcRenderer.invoke("delegations:cancel", delegationId, reason) as Promise<{ ok: boolean }>,
    onChanged: (callback: () => void) => {
      const listener = () => callback();
      ipcRenderer.on("delegations:changed", listener);
      return () => ipcRenderer.removeListener("delegations:changed", listener);
    },
  },
  cloudHandoff: {
    preflightMoveToCloud: (request: Parameters<FeynestAPI["cloudHandoff"]["preflightMoveToCloud"]>[0]) => ipcRenderer.invoke("cloudHandoff:preflightMoveToCloud", request),
    startMoveToCloud: (request: Parameters<FeynestAPI["cloudHandoff"]["startMoveToCloud"]>[0]) => ipcRenderer.invoke("cloudHandoff:startMoveToCloud", request),
    rollbackHandoff: (id: string) => ipcRenderer.invoke("cloudHandoff:rollbackHandoff", id),
    preflightBringToMac: (request: Parameters<FeynestAPI["cloudHandoff"]["preflightBringToMac"]>[0]) => ipcRenderer.invoke("cloudHandoff:preflightBringToMac", request),
    listRemoteBranches: (request: Parameters<FeynestAPI["cloudHandoff"]["listRemoteBranches"]>[0]) => ipcRenderer.invoke("cloudHandoff:listRemoteBranches", request),
    executeBringToMac: (request: Parameters<FeynestAPI["cloudHandoff"]["executeBringToMac"]>[0]) => ipcRenderer.invoke("cloudHandoff:executeBringToMac", request),
    listHandoffs: () => ipcRenderer.invoke("cloudHandoff:listHandoffs"),
    getHandoff: (id: string) => ipcRenderer.invoke("cloudHandoff:getHandoff", id),
    onHandoffChanged: (callback: Parameters<FeynestAPI["cloudHandoff"]["onHandoffChanged"]>[0]) => {
      const listener = (_event: Electron.IpcRendererEvent, record: Parameters<typeof callback>[0]) => callback(record);
      ipcRenderer.on("cloudHandoff:changed", listener);
      return () => ipcRenderer.removeListener("cloudHandoff:changed", listener);
    },
  } satisfies FeynestAPI["cloudHandoff"],
  alwaysOnHost: {
    getConfig: () => ipcRenderer.invoke("alwaysOnHost:getConfig"),
    getStatus: () => ipcRenderer.invoke("alwaysOnHost:getStatus"),
    startLocal: () => ipcRenderer.invoke("alwaysOnHost:startLocal"),
    stopLocal: () => ipcRenderer.invoke("alwaysOnHost:stopLocal"),
    configureRemote: (request: Parameters<FeynestAPI["alwaysOnHost"]["configureRemote"]>[0]) => ipcRenderer.invoke("alwaysOnHost:configureRemote", request),
    resetToLocal: () => ipcRenderer.invoke("alwaysOnHost:resetToLocal"),
    listPullIntents: () => ipcRenderer.invoke("alwaysOnHost:listPullIntents"),
    enqueuePullIntent: (request: Parameters<FeynestAPI["alwaysOnHost"]["enqueuePullIntent"]>[0]) => ipcRenderer.invoke("alwaysOnHost:enqueuePullIntent", request),
    cancelPullIntent: (intentId: string) => ipcRenderer.invoke("alwaysOnHost:cancelPullIntent", intentId),
    getServiceTemplate: (platform?: "darwin" | "linux") => ipcRenderer.invoke("alwaysOnHost:getServiceTemplate", platform),
    listAgents: () => ipcRenderer.invoke("alwaysOnHost:listAgents"),
    startAgent: (request: Parameters<FeynestAPI["alwaysOnHost"]["startAgent"]>[0]) => ipcRenderer.invoke("alwaysOnHost:startAgent", request),
    getAgentDetail: (sessionKey: string) => ipcRenderer.invoke("alwaysOnHost:getAgentDetail", sessionKey),
    sendAgentMessage: (sessionKey: string, text: string) => ipcRenderer.invoke("alwaysOnHost:sendAgentMessage", sessionKey, text),
    stopAgent: (sessionKey: string) => ipcRenderer.invoke("alwaysOnHost:stopAgent", sessionKey),
    answerAgent: (sessionKey: string, request: Parameters<FeynestAPI["alwaysOnHost"]["answerAgent"]>[1]) => ipcRenderer.invoke("alwaysOnHost:answerAgent", sessionKey, request),
    getMobileStatus: () => ipcRenderer.invoke("alwaysOnHost:getMobileStatus"),
    setMobileEnabled: (enabled: boolean) => ipcRenderer.invoke("alwaysOnHost:setMobileEnabled", enabled),
    startMobilePairing: () => ipcRenderer.invoke("alwaysOnHost:startMobilePairing"),
    cancelMobilePairing: () => ipcRenderer.invoke("alwaysOnHost:cancelMobilePairing"),
  } satisfies FeynestAPI["alwaysOnHost"],
  pro: {
    getState: async () => {
      const reply: Awaited<ReturnType<FeynestAPI["pro"]["refresh"]>> = await ipcRenderer.invoke("pro:get-state");
      if (!reply.ok) throw new Error(reply.error.message);
      return reply.value;
    },
    refresh: () => ipcRenderer.invoke("pro:refresh"),
    signIn: (provider: Parameters<FeynestAPI["pro"]["signIn"]>[0]) => ipcRenderer.invoke("pro:sign-in", provider),
    reauth: (provider: Parameters<FeynestAPI["pro"]["reauth"]>[0]) => ipcRenderer.invoke("pro:reauth", provider),
    linkIdentity: (provider: Parameters<FeynestAPI["pro"]["linkIdentity"]>[0]) => ipcRenderer.invoke("pro:link-identity", provider),
    cancelSignIn: () => ipcRenderer.invoke("pro:cancel-sign-in"),
    unlinkIdentity: (provider: Parameters<FeynestAPI["pro"]["unlinkIdentity"]>[0], subjectRef: string) => ipcRenderer.invoke("pro:unlink-identity", provider, subjectRef),
    signOut: () => ipcRenderer.invoke("pro:sign-out"),
    startCheckout: () => ipcRenderer.invoke("pro:start-checkout"),
    cancelCheckout: () => ipcRenderer.invoke("pro:cancel-checkout"),
    openBilling: (page: Parameters<FeynestAPI["pro"]["openBilling"]>[0]) => ipcRenderer.invoke("pro:open-billing", page),
    openAppStoreSubscriptions: () => ipcRenderer.invoke("pro:open-app-store-subscriptions"),
    listHistory: (cursor?: string) => ipcRenderer.invoke("pro:list-history", cursor),
    openReceipt: (chargeId: string) => ipcRenderer.invoke("pro:open-receipt", chargeId),
    approveDevice: (deviceId: string) => ipcRenderer.invoke("pro:approve-device", deviceId),
    revokeDevice: (deviceId: string) => ipcRenderer.invoke("pro:revoke-device", deviceId),
    previewDeletion: () => ipcRenderer.invoke("pro:preview-deletion"),
    deleteAccount: (losesOnlyInCloud: number) => ipcRenderer.invoke("pro:delete-account", losesOnlyInCloud),
    dismissDeletion: () => ipcRenderer.invoke("pro:dismiss-deletion"),
    onChanged: (callback: Parameters<FeynestAPI["pro"]["onChanged"]>[0]) => {
      const listener = (_event: Electron.IpcRendererEvent, state: Parameters<typeof callback>[0]) => callback(state);
      ipcRenderer.on("pro:changed", listener);
      return () => ipcRenderer.removeListener("pro:changed", listener);
    },
  } satisfies FeynestAPI["pro"],
  bugReports: {
    open: (input?: Parameters<FeynestAPI["bugReports"]["open"]>[0]) =>
      ipcRenderer.invoke("bug-reports:open", input),
    list: () => ipcRenderer.invoke("bug-reports:list"),
    edit: (
      id: string,
      rev: number,
      patch: Parameters<FeynestAPI["bugReports"]["edit"]>[2],
    ) => ipcRenderer.invoke("bug-reports:edit", id, rev, patch),
    capture: (
      id: string,
      area: Parameters<FeynestAPI["bugReports"]["capture"]>[1],
      covers: Parameters<FeynestAPI["bugReports"]["capture"]>[2],
    ) => ipcRenderer.invoke("bug-reports:capture", id, area, covers),
    applyMarks: (
      id: string,
      rev: number,
      marks: Parameters<FeynestAPI["bugReports"]["applyMarks"]>[2],
    ) => ipcRenderer.invoke("bug-reports:apply-marks", id, rev, marks),
    removeCapture: (id: string) => ipcRenderer.invoke("bug-reports:remove-capture", id),
    related: (id: string) => ipcRenderer.invoke("bug-reports:related", id),
    review: (id: string, rev: number) => ipcRenderer.invoke("bug-reports:review", id, rev),
    publish: (id: string, approvalHash: string) =>
      ipcRenderer.invoke("bug-reports:publish", id, approvalHash),
    openInGitHub: (id: string, approvalHash: string) =>
      ipcRenderer.invoke("bug-reports:open-in-github", id, approvalHash),
    removePicture: (id: string) => ipcRenderer.invoke("bug-reports:remove-picture", id),
    discard: (id: string) => ipcRenderer.invoke("bug-reports:discard", id),
    onChanged: (callback: Parameters<FeynestAPI["bugReports"]["onChanged"]>[0]) => {
      const listener = (
        _event: Electron.IpcRendererEvent,
        reports: Parameters<typeof callback>[0],
      ) => callback(reports);
      ipcRenderer.on("bug-reports:changed", listener);
      return () => ipcRenderer.removeListener("bug-reports:changed", listener);
    },
  } satisfies FeynestAPI["bugReports"],
  cloud: {
    getProfiles: () => ipcRenderer.invoke("cloud:getProfiles"),
    getCapabilities: () => ipcRenderer.invoke("cloud:getCapabilities"),
    getExecution: (id: string) => ipcRenderer.invoke("cloud:getExecution", id),
    listExecutions: () => ipcRenderer.invoke("cloud:listExecutions"),
    registerExecution: (id: string, request: Parameters<FeynestAPI["cloud"]["registerExecution"]>[1]) => ipcRenderer.invoke("cloud:registerExecution", id, request),
    updateExecution: (id: string, patch: Parameters<FeynestAPI["cloud"]["updateExecution"]>[1]) => ipcRenderer.invoke("cloud:updateExecution", id, patch),
    sendClaudeFollowUp: (id: string, text: string) => ipcRenderer.invoke("cloud:sendClaudeFollowUp", id, text),
    teleportClaude: (id: string, cwd: string) => ipcRenderer.invoke("cloud:teleportClaude", id, cwd),
    openVendorUrl: (url: string) => ipcRenderer.invoke("cloud:openVendorUrl", url),
    onExecutionChanged: (callback: Parameters<FeynestAPI["cloud"]["onExecutionChanged"]>[0]) => {
      const listener = (_event: Electron.IpcRendererEvent, event: Parameters<typeof callback>[0]) => callback(event);
      ipcRenderer.on("cloud:executionChanged", listener);
      return () => ipcRenderer.removeListener("cloud:executionChanged", listener);
    },
    onCapabilitiesChanged: (callback: Parameters<FeynestAPI["cloud"]["onCapabilitiesChanged"]>[0]) => {
      const listener = (_event: Electron.IpcRendererEvent, event: Parameters<typeof callback>[0]) => callback(event);
      ipcRenderer.on("cloud:capabilitiesChanged", listener);
      return () => ipcRenderer.removeListener("cloud:capabilitiesChanged", listener);
    },
  } satisfies FeynestAPI["cloud"],
  daemon: {
    status: () =>
      ipcRenderer.invoke("daemon:status") as Promise<import("../shared/worker-daemon").WorkerDaemonStatus>,
    setEnabled: (enabled: boolean) =>
      ipcRenderer.invoke("daemon:set-enabled", enabled) as Promise<import("../shared/worker-daemon").WorkerDaemonStatus>,
    stopSession: (terminalId: string, instanceId?: string) =>
      ipcRenderer.invoke("daemon:stop-session", terminalId, instanceId) as Promise<{ ok: boolean }>,
    shutdown: () =>
      ipcRenderer.invoke("daemon:shutdown") as Promise<{ ok: boolean }>,
  },
  featherweight: {
    getFlags: () =>
      ipcRenderer.invoke("featherweight:get-flags") as Promise<
        import("../shared/featherweight-flags").FeatherweightFlagsSnapshot
      >,
  },
  surfaces: {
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
    }) => ipcRenderer.invoke("surface:capture-paper", args),
    setLifecycleState: (args: {
      tileId: string;
      webContentsId: number;
      state: "active" | "frozen";
    }) => ipcRenderer.invoke("surface:set-lifecycle-state", args),
    getGuardSignals: (args: { tileId: string; webContentsId?: number }) =>
      ipcRenderer.invoke("surface:get-guard-signals", args),
    getPaper: (args: { workdeskId: string; tileId: string }) =>
      ipcRenderer.invoke("surface:get-paper", args),
    deletePaper: (args: { workdeskId: string; tileId: string }) =>
      ipcRenderer.invoke("surface:delete-paper", args) as Promise<boolean>,
    clearWorkdesk: (workdeskId: string) =>
      ipcRenderer.invoke("surface:clear-workdesk", workdeskId) as Promise<number>,
    ensureArtifactPartition: (workdeskId: string) =>
      ipcRenderer.invoke("surface:ensure-artifact-partition", workdeskId) as Promise<{
        partition: string;
      }>,
    offscreenAcquire: (args: {
      workdeskId: string;
      tileId: string;
      url: string;
      partition: string;
      width?: number;
      height?: number;
      driven?: boolean;
      theme?: "dark" | "light";
    }) => ipcRenderer.invoke("surface:offscreen-acquire", args),
    offscreenSetDriven: (args: { tileId: string; driven: boolean }) =>
      ipcRenderer.invoke("surface:offscreen-set-driven", args) as Promise<boolean>,
    offscreenHandoff: (args: { tileId: string }) =>
      ipcRenderer.invoke("surface:offscreen-handoff", args),
    offscreenClose: (args: { tileId: string }) =>
      ipcRenderer.invoke("surface:offscreen-close", args) as Promise<boolean>,
    onPaperUpdated: (
      callback: (payload: {
        workdeskId: string;
        tileId: string;
        url: string;
        capturedAt: number;
        width?: number;
        height?: number;
      }) => void,
    ) => {
      const handler = (
        _event: Electron.IpcRendererEvent,
        payload: {
          workdeskId: string;
          tileId: string;
          url: string;
          capturedAt: number;
          width?: number;
          height?: number;
        },
      ) => callback(payload);
      ipcRenderer.on("surface:paper-updated", handler);
      return () => ipcRenderer.removeListener("surface:paper-updated", handler);
    },
  },
});
