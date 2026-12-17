/**
 * Universal Notch Aggregator (T-103).
 *
 * Normalizes EVERY agent and workdesk surface into one uniform NotchSnapshot:
 * 1. Built-in Chat harnesses (Claude, Codex, OpenCode, Antigravity) via ChatEngine
 * 2. Generic ACP Registry & Custom ACP agents via ChatEngine (shared AcpDriver/AcpPolicy)
 * 3. Custom CLI & Terminal-mode agents via TelemetryService + PtyManager + CustomAgentStore
 * 4. Browser big-step permission asks via BrowserService.pendingAsks()
 * 5. Workdesk Task questions & approvals via TaskStore
 * 6. Unified UsageWindow[] quotas across ChatEngine limits & quota fetchers
 */

import { terminalFailureLabel } from "../../shared/terminal-failure";
import path from "node:path";
import type { ApprovalDecision, ChatAnswers, SettleAskResult, UsageWindow } from "../../shared/chat-events";
import type { BrowserAnswer, BrowserAsk } from "../../shared/browser-permission";
import type { Task } from "../../shared/task";
import type { TerminalTelemetrySnapshot } from "../../shared/telemetry";
import { findAgentAdapter } from "../../shared/agent-adapters";
import { maskSecrets } from "../../shared/secret-mask";
import {
  stripAnsiLines,
  summarizeApprovalHeadline,
  type NotchAgentStatus,
  type NotchAgentSummary,
  type NotchAnswerTaskResult,
  type NotchDrawerTab,
  type NotchDisplayGeometry,
  type NotchJumpTarget,
  type NotchMiniChatMessage,
  type NotchMiniChatThread,
  type NotchPendingItem,
  type NotchPrefs,
  type NotchSnapshot,
  type NotchSurfaceState,
  type NotchUsageRow,
} from "../../shared/notch-island";
import type { ChatEngine } from "../manager-chat/chat-engine";
import type { PtyManager } from "../pty-manager";
import type { TelemetryService } from "../telemetry-service";
import type { TaskStore } from "../task-store";
import type { TaskRunner } from "../task-runner";
import type { CustomAgentStore } from "../custom-agents";
import type { HarnessProfileStore } from "../harness-profiles";

export interface SavedTerminalMeta {
  id: string;
  title?: string;
  customTitle?: string;
  type?: string;
  profileId?: string;
  customAgentId?: string;
  cwd?: string;
}

export interface NotchAggregatorDeps {
  chatEngine: ChatEngine;
  telemetryService: TelemetryService;
  ptyManager: PtyManager;
  taskStore: TaskStore;
  taskRunner: TaskRunner;
  customAgentStore: CustomAgentStore;
  harnessProfileStore: HarnessProfileStore;
  getBrowserAsks: () => BrowserAsk[];
  answerBrowserAsk: (askId: string, answer: BrowserAnswer) => boolean;
  /** Reads persisted terminal metadata (custom titles, profiles, customAgentIds) from active workspace state. */
  listSavedTerminals: () => SavedTerminalMeta[];
  getActiveWorkdesk: () => { id: string | null; name: string | null };
  getManagerTerminalId: () => string | null;
  /** Brings Feynest forward and focuses a node/task/browser. */
  jumpToTarget: (target: NotchJumpTarget) => void;
  /** Optional lazy quota fetchers for Usage tab. */
  fetchExternalQuotas?: () => Promise<NotchUsageRow[]>;
  /** Optional account metadata lookup so live ChatEngine quota rows use `account:<id>` (T-105). */
  describeAccount?: (accountId: string) => {
    label: string;
    isDefault: boolean;
    canSwitchDefault: boolean;
  } | null;
  now?: () => number;
}

const NON_AGENT_TYPES = new Set(["shell", "terminal", "unknown", ""]);

function harnessDisplayName(
  harness: string,
  customAgentId: string | undefined,
  profileId: string | undefined,
  customAgentStore: CustomAgentStore,
  harnessProfileStore: HarnessProfileStore,
): string {
  if (profileId) {
    const profile = harnessProfileStore.getProfile(profileId);
    if (profile?.label) return profile.label;
  }
  if (customAgentId) {
    const custom = customAgentStore.get(customAgentId);
    if (custom?.name) return custom.name;
  }
  const adapter = findAgentAdapter(harness);
  if (adapter?.displayName) return adapter.displayName;
  if (!harness || harness === "custom") return "Custom Agent";
  return harness.charAt(0).toUpperCase() + harness.slice(1);
}

function cleanShort(text: string, max = 96): string {
  const s = maskSecrets(text).replace(/\s+/g, " ").trim();
  return s.length > max ? `${s.slice(0, max - 1).trimEnd()}…` : s;
}

function folderLabel(cwd?: string | null): string | undefined {
  if (!cwd) return undefined;
  const base = path.basename(cwd);
  return base || cwd;
}

function deriveChatStatusLine(
  transcriptRunning: boolean,
  failure: string | null,
  approvalsCount: number,
  questionsCount: number,
  transcript: ReturnType<ChatEngine["transcriptOf"]>,
): string {
  if (approvalsCount > 0) return "Waiting for tool approval";
  if (questionsCount > 0) return "Waiting for your answer";
  if (failure) return cleanShort(failure, 84);
  if (transcriptRunning && transcript?.retry) {
    const r = transcript.retry;
    const count = r.max !== undefined ? `${r.attempt}/${r.max}` : `#${r.attempt}`;
    return r.error ? `Reconnecting (${count}) — ${cleanShort(r.error, 56)}` : `Reconnecting (${count})…`;
  }
  if (transcript) {
    for (let i = transcript.messages.length - 1; i >= 0; i--) {
      const m = transcript.messages[i];
      if (m.role === "assistant") {
        for (let j = m.parts.length - 1; j >= 0; j--) {
          const p = m.parts[j];
          if (p.type === "tool" && p.status === "running") {
            return `Running ${p.name}…`;
          }
          if (p.type === "text" && p.text.trim()) {
            return cleanShort(p.text, 88);
          }
        }
      }
    }
  }
  return transcriptRunning ? "Working…" : "Ready";
}

function isTerminalSnapshotRunning(snapshot: TerminalTelemetrySnapshot | null | undefined): boolean {
  if (!snapshot || !snapshot.pty_alive) return false;
  if (snapshot.turn_state === "turn_complete" || snapshot.turn_state === "turn_aborted") {
    return false;
  }
  return (
    snapshot.active_tool_calls > 0 ||
    snapshot.turn_state === "in_turn" ||
    snapshot.turn_state === "tool_running" ||
    snapshot.turn_state === "tool_pending" ||
    snapshot.turn_state === "thinking" ||
    snapshot.task_status === "running" ||
    snapshot.derived_status === "progressing" ||
    snapshot.derived_status === "awaiting_contract"
  );
}

function deriveTerminalStatusLine(snapshot: TerminalTelemetrySnapshot, tailLines: string[]): string {
  if (snapshot.turn_state === "awaiting_input") {
    return tailLines[tailLines.length - 1] ? cleanShort(tailLines[tailLines.length - 1], 88) : "Waiting for input";
  }
  if (snapshot.derived_status === "error") return snapshot.output_failure ? `${terminalFailureLabel(snapshot.output_failure.kind)}: ${cleanShort(snapshot.output_failure.line, 60)}` : "Stopped with an error";
  if (isTerminalSnapshotRunning(snapshot)) {
    if (snapshot.active_tool_calls > 0) return `Running tool (${snapshot.active_tool_calls})…`;
    return tailLines[tailLines.length - 1] ? cleanShort(tailLines[tailLines.length - 1], 88) : "Working…";
  }
  return tailLines[tailLines.length - 1] ? cleanShort(tailLines[tailLines.length - 1], 88) : "Ready";
}

function statusSortRank(status: NotchAgentStatus): number {
  switch (status) {
    case "needs_you":
      return 0;
    case "running":
      return 1;
    case "error":
      return 2;
    case "idle":
      return 3;
  }
}

export class NotchAggregator {
  private readonly seenPendingIds = new Set<string>();
  private readonly pendingFirstSeen = new Map<string, number>();
  private externalUsageCache: NotchUsageRow[] = [];
  private externalUsageFetchedAt = 0;
  private fetchingUsage = false;

  constructor(private readonly deps: NotchAggregatorDeps) {}

  private now(): number {
    return this.deps.now?.() ?? Date.now();
  }

  private firstSeen(id: string): number {
    let at = this.pendingFirstSeen.get(id);
    if (at === undefined) {
      at = this.now();
      this.pendingFirstSeen.set(id, at);
    }
    return at;
  }

  /**
   * Builds a complete NotchSnapshot and reports whether any brand-new urgent item
   * appeared since the previous build (so FocusController knows when to auto-peek).
   */
  buildSnapshot(state: {
    surface: NotchSurfaceState;
    geometry: NotchDisplayGeometry;
    prefs: NotchPrefs;
    activeTab: NotchDrawerTab;
    miniChatTerminalId: string | null;
  }): { snapshot: NotchSnapshot; hasNewUrgent: boolean } {
    const now = this.now();
    const savedMap = new Map<string, SavedTerminalMeta>();
    for (const meta of this.deps.listSavedTerminals()) {
      savedMap.set(meta.id, meta);
    }

    const managerTerminalId = this.deps.getManagerTerminalId();
    const agentsById = new Map<string, NotchAgentSummary>();
    const pending: NotchPendingItem[] = [];
    const terminalsWithDirectAsk = new Set<string>();
    const usageById = new Map<string, NotchUsageRow>();

    // 1. ChatEngine sessions (Built-in Claude/Codex/OpenCode/Antigravity + ALL Generic ACP agents!)
    for (const session of this.deps.chatEngine.listSessions()) {
      const saved = savedMap.get(session.terminalId);
      const harnessLabel = harnessDisplayName(
        session.agent,
        session.customAgentId ?? saved?.customAgentId,
        session.profileId ?? saved?.profileId,
        this.deps.customAgentStore,
        this.deps.harnessProfileStore,
      );
      const name =
        saved?.customTitle?.trim() ||
        saved?.title?.trim() ||
        harnessLabel;

      const transcript = this.deps.chatEngine.transcriptOf(session.terminalId);

      // Collect pending approvals (uniform across built-in & Generic ACP)
      for (const approval of session.approvals) {
        const id = `chat_approval:${session.terminalId}:${approval.requestId}`;
        const { headline, preview } = summarizeApprovalHeadline(approval.toolName, approval.input);
        pending.push({
          kind: "chat_approval",
          id,
          terminalId: session.terminalId,
          agentName: name,
          harness: session.agent,
          requestId: approval.requestId,
          toolName: approval.toolName,
          headline,
          ...(preview ? { preview } : {}),
          createdAt: this.firstSeen(id),
        });
        terminalsWithDirectAsk.add(session.terminalId);
      }

      // Collect pending multi-questions (Sikemux-style tabbed cards)
      for (const q of session.questions) {
        const id = `chat_question:${session.terminalId}:${q.requestId}`;
        pending.push({
          kind: "chat_question",
          id,
          terminalId: session.terminalId,
          agentName: name,
          harness: session.agent,
          requestId: q.requestId,
          questions: q.questions,
          createdAt: this.firstSeen(id),
        });
        terminalsWithDirectAsk.add(session.terminalId);
      }

      const pendingCount = session.approvals.length + session.questions.length;
      const status: NotchAgentStatus =
        pendingCount > 0
          ? "needs_you"
          : session.failure
            ? "error"
            : session.turnRunning
              ? "running"
              : "idle";

      agentsById.set(session.terminalId, {
        terminalId: session.terminalId,
        name,
        harness: session.agent,
        harnessLabel,
        mode: "chat",
        isManager: managerTerminalId === session.terminalId,
        folder: folderLabel(session.cwd || saved?.cwd),
        status,
        statusLine: deriveChatStatusLine(
          session.turnRunning,
          session.failure,
          session.approvals.length,
          session.questions.length,
          transcript,
        ),
        updatedAt: now,
        pendingCount,
      });

      // Collect live UsageWindow[] from session rate-limit events
      if (session.limit) {
        const windows: UsageWindow[] = session.limit.windows?.length
          ? session.limit.windows
          : [
              ...(session.limit.usedPercent !== undefined || session.limit.resetsAt
                ? [
                    {
                      kind: "session" as const,
                      window: session.limit.window ?? "five_hour",
                      usedPercent: session.limit.usedPercent,
                      resetsAt: session.limit.resetsAt,
                      modelGroup: session.limit.group,
                    },
                  ]
                : []),
              ...(session.limit.secondary
                ? [
                    {
                      kind: "weekly" as const,
                      window: session.limit.secondary.window ?? "seven_day",
                      usedPercent: session.limit.secondary.usedPercent,
                      resetsAt: session.limit.secondary.resetsAt,
                    },
                  ]
                : []),
            ];
        if (windows.length > 0) {
          const acctMeta = session.accountId ? this.deps.describeAccount?.(session.accountId) : null;
          const scopeId = session.accountId
            ? `account:${session.accountId}`
            : session.profileId
              ? `profile:${session.profileId}`
              : session.customAgentId
                ? `custom:${session.customAgentId}`
                : `harness:${session.agent}`;
          const rowLabel =
            acctMeta && acctMeta.canSwitchDefault
              ? `${harnessLabel} · ${acctMeta.label}`
              : harnessLabel;
          usageById.set(scopeId, {
            id: scopeId,
            label: rowLabel,
            harness: session.agent,
            status: session.limit.status,
            windows,
            ...(session.accountId
              ? {
                  accountId: session.accountId,
                  isDefault: acctMeta?.isDefault ?? false,
                  canSwitchDefault: acctMeta?.canSwitchDefault ?? false,
                }
              : {}),
          });
        }
      }
    }

    // 2. TelemetryService + PtyManager (Terminal-mode agents & ALL Custom CLIs!)
    for (const snap of this.deps.telemetryService.listTerminalSnapshots()) {
      if (agentsById.has(snap.terminal_id)) continue; // Already represented in chat mode
      if (!snap.pty_alive) continue;

      const saved = savedMap.get(snap.terminal_id);
      const rawHarness =
        (snap.provider && snap.provider !== "unknown" ? snap.provider : null) ||
        saved?.type ||
        "";
      const isCustomCli = Boolean(saved?.customAgentId) || rawHarness === "custom";
      if (!isCustomCli && NON_AGENT_TYPES.has(rawHarness)) continue;

      const harness = rawHarness || "custom";
      const harnessLabel = harnessDisplayName(
        harness,
        saved?.customAgentId,
        saved?.profileId,
        this.deps.customAgentStore,
        this.deps.harnessProfileStore,
      );
      const name = saved?.customTitle?.trim() || saved?.title?.trim() || harnessLabel;

      const ptyId = this.deps.ptyManager.findByTerminal(snap.terminal_id);
      const rawTail = ptyId !== undefined ? this.deps.ptyManager.getOutput(ptyId, 10) : [];
      const tailLines = stripAnsiLines(rawTail, 4);

      const awaitingInput = snap.turn_state === "awaiting_input";
      if (awaitingInput) {
        const id = `terminal_prompt:${snap.terminal_id}`;
        pending.push({
          kind: "terminal_prompt",
          id,
          terminalId: snap.terminal_id,
          agentName: name,
          harness,
          tailLines,
          createdAt: this.firstSeen(id),
        });
        terminalsWithDirectAsk.add(snap.terminal_id);
      }

      const status: NotchAgentStatus = awaitingInput
        ? "needs_you"
        : snap.derived_status === "error"
          ? "error"
          : isTerminalSnapshotRunning(snap)
            ? "running"
            : "idle";

      const latestIso =
        snap.last_output_at ||
        snap.last_session_event_at ||
        snap.last_meaningful_progress_at ||
        snap.last_tool_event_at ||
        "";

      agentsById.set(snap.terminal_id, {
        terminalId: snap.terminal_id,
        name,
        harness,
        harnessLabel,
        mode: "terminal",
        isManager: managerTerminalId === snap.terminal_id,
        folder: folderLabel(snap.worktree_path || saved?.cwd),
        status,
        statusLine: deriveTerminalStatusLine(snap, tailLines),
        updatedAt: (latestIso ? Date.parse(latestIso) : NaN) || now,
        pendingCount: awaitingInput ? 1 : 0,
        lastLines: tailLines,
      });
    }

    // 3. Browser big-step asks (BrowserService)
    for (const ask of this.deps.getBrowserAsks()) {
      const id = `browser_ask:${ask.id}`;
      const actorTerminalId = ask.actor.startsWith("terminal:") ? ask.actor.slice("terminal:".length) : null;
      const actorAgent = actorTerminalId ? agentsById.get(actorTerminalId) : null;
      const agentName = actorAgent?.name ?? (ask.actor === "user" ? "You" : ask.actor);
      pending.push({
        kind: "browser_ask",
        id,
        askId: ask.id,
        cardId: ask.cardId,
        actor: ask.actor,
        agentName,
        what: cleanShort(ask.what, 110),
        url: cleanShort(ask.url, 100),
        ...(ask.kind ? { riskKind: ask.kind } : {}),
        allowSite: ask.answers.includes("site"),
        allowTask: ask.answers.includes("task"),
        createdAt: this.firstSeen(id),
      });
    }

    const activeWorkdesk = this.deps.getActiveWorkdesk();
    // 4. Active-workdesk Task asks: ONLY actionable, unanswered decisions & approvals.
    // Non-answerable notices (`stuck`, `check`, `allow`), closed tasks, and other workdesks stay on their Task Board.
    const tasks: Task[] = activeWorkdesk.id
      ? typeof this.deps.taskStore.list === "function"
        ? this.deps.taskStore.list(activeWorkdesk.id)
        : this.deps.taskStore.all().filter((t) => t.workdesk === activeWorkdesk.id)
      : [];
    for (const task of tasks) {
      if (task.closed) continue;
      for (const req of task.requests) {
        if (req.answer) continue;
        if (req.kind !== "decide" && req.kind !== "approve") continue;
        const id = `task_ask:${task.workdesk}:${task.id}:${req.id}`;
        pending.push({
          kind: "task_ask",
          id,
          workdesk: task.workdesk,
          taskId: task.id,
          taskNumber: task.n,
          taskTitle: cleanShort(task.title, 72),
          requestId: req.id,
          requestKind: req.kind,
          text: cleanShort(req.text, 160),
          ...(req.why ? { why: cleanShort(req.why, 140) } : {}),
          ...(req.options?.length ? { options: req.options.map((o) => o.label) } : {}),
          createdAt: this.firstSeen(id),
        });
      }
    }

    // Merge cached external quota rows (without overwriting fresher live ChatEngine rows)
    for (const ext of this.externalUsageCache) {
      if (!usageById.has(ext.id)) usageById.set(ext.id, ext);
    }

    // Sort agents: Needs you → Running → Error → Idle, then Manager first, then name
    const agents = [...agentsById.values()].sort((a, b) => {
      const rankDiff = statusSortRank(a.status) - statusSortRank(b.status);
      if (rankDiff !== 0) return rankDiff;
      if (a.isManager !== b.isManager) return a.isManager ? -1 : 1;
      return a.name.localeCompare(b.name);
    });

    // Sort pending items oldest-first so queued approvals resolve in FIFO order
    pending.sort((a, b) => a.createdAt - b.createdAt);

    // Track newly arrived pending ids for auto-peek detection
    let hasNewUrgent = false;
    const currentIds = new Set<string>();
    for (const item of pending) {
      currentIds.add(item.id);
      if (!this.seenPendingIds.has(item.id)) {
        hasNewUrgent = true;
        this.seenPendingIds.add(item.id);
      }
    }
    // Prune resolved ids so future items with same key (like terminal_prompt) re-trigger cleanly
    for (const id of [...this.seenPendingIds]) {
      if (!currentIds.has(id)) {
        this.seenPendingIds.delete(id);
        this.pendingFirstSeen.delete(id);
      }
    }

    const runningCount = agents.filter((a) => a.status === "running").length;

    const snapshot: NotchSnapshot = {
      surface: state.surface,
      geometry: state.geometry,
      prefs: state.prefs,
      activeTab: state.activeTab,
      miniChatTerminalId: state.miniChatTerminalId,
      agents,
      pending,
      usage: [...usageById.values()],
      runningCount,
      urgentCount: pending.length,
      activeWorkdeskName: activeWorkdesk.name,
      managerTerminalId,
      updatedAt: now,
    };

    return { snapshot, hasNewUrgent };
  }

  /** Lazily refreshes external subscription quotas (Claude, Codex, Antigravity) for Usage tab. */
  async refreshExternalUsage(force = false): Promise<void> {
    if (!this.deps.fetchExternalQuotas || this.fetchingUsage) return;
    if (!force && this.now() - this.externalUsageFetchedAt < 60_000) return;
    this.fetchingUsage = true;
    try {
      this.externalUsageCache = await this.deps.fetchExternalQuotas();
      this.externalUsageFetchedAt = this.now();
    } catch {
      // Non-fatal: keep last cached rows.
    } finally {
      this.fetchingUsage = false;
    }
  }

  /** Returns compact recent transcript (chat mode) or terminal tail (Custom CLI / terminal mode). */
  getMiniChat(terminalId: string): NotchMiniChatThread | null {
    const saved = this.deps.listSavedTerminals().find((m) => m.id === terminalId);
    const chatTranscript = this.deps.chatEngine.transcriptOf(terminalId);

    if (chatTranscript) {
      const agent = this.deps.chatEngine.agentOf(terminalId) ?? "custom";
      const agentName =
        saved?.customTitle?.trim() ||
        saved?.title?.trim() ||
        harnessDisplayName(
          agent,
          saved?.customAgentId,
          saved?.profileId,
          this.deps.customAgentStore,
          this.deps.harnessProfileStore,
        );

      const messages: NotchMiniChatMessage[] = [];
      for (const msg of chatTranscript.messages.slice(-12)) {
        if (msg.role === "user") {
          messages.push({ id: msg.id, role: "user", text: maskSecrets(msg.text) });
        } else if (msg.role === "note" && msg.text) {
          messages.push({ id: msg.id, role: "note", text: cleanShort(msg.text, 120) });
        } else if (msg.role === "assistant") {
          for (const part of msg.parts) {
            if (part.type === "text" && part.text.trim()) {
              messages.push({
                id: `${msg.id}:${part.key}`,
                role: "assistant",
                text: maskSecrets(part.text).slice(0, 1200),
              });
            } else if (part.type === "tool") {
              messages.push({
                id: `${msg.id}:${part.key}`,
                role: "tool",
                text: part.name,
                toolName: part.name,
                toolStatus: part.status,
              });
            }
          }
        }
      }

      return {
        terminalId,
        agentName,
        harness: agent,
        mode: "chat",
        running: chatTranscript.running,
        messages: messages.slice(-14),
        tailLines: [],
      };
    }

    const snap = this.deps.telemetryService.getTerminalSnapshot(terminalId);
    const ptyId = this.deps.ptyManager.findByTerminal(terminalId);
    if (!snap && ptyId === undefined) return null;

    const harness = (snap?.provider && snap.provider !== "unknown" ? snap.provider : saved?.type) ?? "custom";
    const agentName =
      saved?.customTitle?.trim() ||
      saved?.title?.trim() ||
      harnessDisplayName(
        harness,
        saved?.customAgentId,
        saved?.profileId,
        this.deps.customAgentStore,
        this.deps.harnessProfileStore,
      );
    const tailLines = ptyId !== undefined ? stripAnsiLines(this.deps.ptyManager.getOutput(ptyId, 24), 16) : [];

    return {
      terminalId,
      agentName,
      harness,
      mode: "terminal",
      running: isTerminalSnapshotRunning(snap),
      messages: [],
      tailLines,
    };
  }

  // --- Action executors ---

  resolveChatApproval(terminalId: string, requestId: string, decision: ApprovalDecision, note?: string): SettleAskResult {
    if (!this.deps.chatEngine.isRunning(terminalId)) return { ok: false, reason: "gone" };
    return this.deps.chatEngine.answer(terminalId, requestId, decision, note);
  }

  answerChatQuestion(terminalId: string, requestId: string, answers: ChatAnswers | null): SettleAskResult {
    if (!this.deps.chatEngine.isRunning(terminalId)) return { ok: false, reason: "gone" };
    return this.deps.chatEngine.answerQuestion(terminalId, requestId, answers);
  }

  answerTerminalPrompt(terminalId: string, text: string): boolean {
    const ptyId = this.deps.ptyManager.findByTerminal(terminalId);
    if (ptyId === undefined) return false;
    const payload = text.endsWith("\r") || text.endsWith("\n") ? text : `${text}\r`;
    this.deps.ptyManager.write(ptyId, payload);
    return true;
  }

  answerBrowserAsk(askId: string, answer: BrowserAnswer): boolean {
    return this.deps.answerBrowserAsk(askId, answer);
  }

  async answerTaskAsk(
    workdesk: string,
    taskId: string,
    requestId: string,
    text: string,
  ): Promise<NotchAnswerTaskResult> {
    try {
      await this.deps.taskRunner.answer(workdesk, taskId, requestId, text, "user");
      return { ok: true };
    } catch (err) {
      const message = err instanceof Error && err.message ? err.message : "Couldn't submit reply.";
      return { ok: false, error: message };
    }
  }

  /** Sends a quick-reply message to ANY agent: ChatEngine (built-in + Generic ACP) or PTY (Custom CLI). */
  sendReply(terminalId: string, text: string): boolean {
    const clean = text.trim();
    if (!clean) return false;
    if (this.deps.chatEngine.isRunning(terminalId)) {
      return this.deps.chatEngine.send(terminalId, clean, []);
    }
    return this.answerTerminalPrompt(terminalId, clean);
  }

  jumpToTarget(target: NotchJumpTarget): void {
    this.deps.jumpToTarget(target);
  }
}
