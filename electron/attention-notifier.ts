import type { SecretAsk } from "../shared/secret-ask";
import { isLive, type LivenessView } from "../shared/agent-activity";
import { randomUUID } from "node:crypto";

import {
  DEFAULT_ATTENTION_PREFS,
  sanitizeAttentionPrefs,
  type AttentionKind,
  type AttentionNotice,
  type AttentionPrefs,
  type AttentionTarget,
} from "../shared/attention";
import type { CanvasRequest } from "../shared/canvas-ops";
import type { Task } from "../shared/task";
import { maskSecrets } from "../shared/secret-mask";
import type { NodeEventKind } from "./node-events";

/**
 * When to tell the person (T16): an agent is waiting for an approval,
 * finishes, or fails, or a task moves to Needs you. While Feynest isn't the
 * focused app that's a system notification; while it is, a toast, which the
 * window skips if they're already looking at that agent or task. Also keeps
 * the dock badge: how many things are waiting on the person, which the window
 * counts (src/attention/waitingCount.ts) so it's the number Feynest shows too.
 *
 * Main decides; the window writes the words, in the person's language,
 * for a notice main issued (`answer`), and main shows them. So the window
 * can't raise a notification of its own, and every line is masked for
 * secrets and kept short before it reaches the OS.
 */

export interface AttentionDeps {
  /** Feynest's window has focus: the person is looking, so no notification. */
  isFocused(): boolean;
  /**
   * Whether a live renderer window is currently open (Audit 2 Section 2.2).
   * When false (e.g. disposable-window mode), notifications NEVER drop waiting
   * for renderer text — they fire native macOS notifications immediately with
   * secret-masked fallback copy and wire click to `onOpenWindow`.
   * Defaults to `true` when omitted for backwards compatibility.
   */
  isWindowOpen?(): boolean;
  /** Called when a notification is clicked while the window is closed/hidden to recreate & focus it. */
  onOpenWindow?(target: AttentionTarget): void;
  /** Optional rich label lookup used when formatting windowless notifications directly in main. */
  describeTarget?(target: AttentionTarget): { agentName?: string; summary?: string } | null;
  /** The agent a terminal runs, or null for a plain shell or unknown. */
  harnessOf(terminalId: string): string | null;
  /** A manager or Axiom started it. */
  startedByAgent(terminalId: string): boolean;
  /**
   * True when an active workdesk manager watch covers this terminal (T-108 Phase 3):
   * suppresses routine "finished" OS/toast noise while still surfacing waiting/errored.
   */
  isWatchedByActiveManager?(terminalId: string): boolean;
  /** Asks the window for the notice's words; returns false when no window can answer. */
  requestText(notice: AttentionNotice): boolean | void;
  show(notification: { id: string; title: string; body: string; target: AttentionTarget; onClick?: () => void }): void;
  setBadge(count: number): void;
  now?(): number;
}

/** The telemetry fields this reads. */
export interface AttentionSnapshotView extends LivenessView {
  turn_state?: string;
  pty_alive: boolean;
}

const NOT_AGENTS = new Set(["shell", "terminal", "unknown"]);
/** A notice the window hasn't answered by now is dropped. */
const PENDING_MS = 30_000;
const TITLE_MAX = 80;
const BODY_MAX = 180;
const MAX_TASK_COUNT = 10_000;

function clean(value: unknown, max: number): string {
  if (typeof value !== "string") return "";
  const line = maskSecrets(value).replace(/\s+/g, " ").trim();
  return line.length > max ? `${line.slice(0, max - 1).trimEnd()}…` : line;
}

const KNOWN_AGENT_LABELS: Record<string, string> = {
  claude: "Claude",
  codex: "Codex",
  antigravity: "Antigravity",
  opencode: "OpenCode",
  custom: "Agent",
};

function formatAgentLabel(harness: string | null | undefined): string {
  if (!harness || NOT_AGENTS.has(harness)) return "Agent";
  const lower = harness.trim().toLowerCase();
  if (KNOWN_AGENT_LABELS[lower]) return KNOWN_AGENT_LABELS[lower];
  const trimmed = harness.trim();
  return trimmed ? trimmed[0].toUpperCase() + trimmed.slice(1) : "Agent";
}

const MAX_NOTIFIED_ASK_IDS = 500;

export class AttentionNotifier {
  private prefs: AttentionPrefs = DEFAULT_ATTENTION_PREFS;
  /**
   * Everything waiting on the person, as the window counts it: agents, tasks
   * and drawing requests. Null while there's no window to count (closed,
   * reloading, or its tasks not loaded yet).
   */
  private needsYouTasks: number | null = null;
  /** Agents waiting on the person now (telemetry): combined with `pendingApprovals` for the badge. */
  private readonly waiting = new Set<string>();
  /** Chats with active pending approvals (separate from telemetry so `observeTerminal` cannot erase them). */
  private readonly pendingApprovals = new Set<string>();
  /** Kinds already notified in each terminal's current turn. */
  private readonly notified = new Map<string, Set<AttentionKind>>();
  /** The same for toasts, so one seen in Feynest doesn't use up the notification for when they've left. */
  private readonly toasted = new Map<string, Set<AttentionKind>>();
  /** Terminals whose current turn is one the person typed. */
  private readonly typedTurns = new Set<string>();
  /** Distinct askIds already notified so closed-window multi-ask turns never drop subsequent asks. */
  private readonly notifiedAskIds = new Set<string>();
  private readonly pending = new Map<string, { notice: AttentionNotice; at: number; agentHint?: string }>();
  private badge = 0;

  constructor(private readonly deps: AttentionDeps) {}

  private now(): number {
    return this.deps.now?.() ?? Date.now();
  }

  /** The window's settings and its count of what waits on the person. */
  configure(state: unknown): void {
    const input = state && typeof state === "object" ? (state as Record<string, unknown>) : {};
    this.prefs = sanitizeAttentionPrefs(input.prefs);
    const count = input.needsYouTasks;
    this.needsYouTasks =
      count === null ? null : typeof count === "number" && Number.isInteger(count) && count >= 0 ? Math.min(count, MAX_TASK_COUNT) : 0;
    this.updateBadge();
  }

  /** A terminal's telemetry changed; `events` is what the change meant (node-events.ts). */
  observeTerminal(
    terminalId: string,
    snapshot: AttentionSnapshotView,
    events: ReadonlyArray<{ kind: NodeEventKind; detail?: string }>,
  ): void {
    const isAgent = this.isAgent(terminalId);
    if (isAgent && isLive(snapshot) && snapshot.turn_state === "awaiting_input") this.waiting.add(terminalId);
    else this.waiting.delete(terminalId);
    this.updateBadge();

    for (const event of events) {
      if (event.kind === "turn_started") {
        this.notified.delete(terminalId);
        this.toasted.delete(terminalId);
      } else if (event.kind === "closed") {
        this.forget(terminalId);
      }
      if (isAgent) {
        if (event.kind === "waiting_for_human" && this.prefs.waiting) {
          this.raise(terminalId, "waiting");
        } else if (event.kind === "turn_completed" && event.detail !== "aborted" && this.wantsFinished(terminalId)) {
          this.raise(terminalId, "finished");
        } else if (event.kind === "errored" && this.prefs.failed) {
          this.raise(terminalId, "failed", event.detail);
        }
      }
      if (event.kind === "turn_completed" || event.kind === "errored") this.typedTurns.delete(terminalId);
    }
    this.updateBadge();
  }

  /**
   * The person typed this turn's prompt. Its end then notifies even on a
   * terminal a manager started; the manager's next turn there stays quiet.
   */
  promptTyped(terminalId: string): void {
    this.typedTurns.add(terminalId);
  }

  /**
   * A task changed: anything new waiting on the person is told once. A
   * permission isn't, since its terminal's own notice says it.
   */
  observeTask(task: Task, before: Task | null): void {
    if (!this.prefs.needsYou) return;
    for (const request of task.requests) {
      if (request.kind === "allow" || before?.requests.some((r) => r.id === request.id)) continue;
      this.issue({
        kind: "needs_you",
        surface: this.isWindowFocused() ? "toast" : "banner",
        target: { kind: "task", workdesk: task.workdesk, taskId: task.id },
        detail: clean(`T-${task.n} ${task.title}`, TITLE_MAX),
        question: clean(request.text, BODY_MAX),
      });
    }
  }

  /** An agent asked to change something on the canvas: told once, when it's asked. */
  observeCanvasRequest(request: Pick<CanvasRequest, "id" | "workdesk" | "titles">): void {
    if (!this.prefs.needsYou) return;
    this.issue({
      kind: "needs_you",
      surface: this.isWindowFocused() ? "toast" : "banner",
      target: { kind: "canvas", workdesk: request.workdesk, requestId: request.id },
      detail: clean(request.titles.join(", "), TITLE_MAX),
    });
  }

  /** A commit or push was stopped for a secret: told once, when it's stopped. */
  observeSecret(ask: Pick<SecretAsk, "terminalId" | "operation">): void {
    if (!this.prefs.waiting) return;
    this.issue({ kind: "waiting", surface: this.isWindowFocused() ? "toast" : "banner", target: { kind: "terminal", terminalId: ask.terminalId }, secret: ask.operation });
  }

  /**
   * Direct fail-closed approval alert from ChatEngine (Audit 2 Section 2.2):
   * guarantees a native macOS notification fires when `!isWindowOpen()` even if
   * telemetry hasn't polled yet or multiple distinct asks occur in one turn.
   */
  notifyPendingApproval(opts: {
    terminalId: string;
    askId?: string;
    agent?: string;
    toolName?: string;
    summary?: string;
  }): boolean {
    this.pendingApprovals.add(opts.terminalId);
    this.updateBadge();
    if (!this.prefs.waiting) return false;
    if (opts.askId) {
      if (this.notifiedAskIds.has(opts.askId)) return false;
      this.notifiedAskIds.add(opts.askId);
      if (this.notifiedAskIds.size > MAX_NOTIFIED_ASK_IDS) {
        const oldest = this.notifiedAskIds.values().next().value;
        if (oldest !== undefined) this.notifiedAskIds.delete(oldest);
      }
    }
    // Suppress duplicate telemetry `waiting_for_human` banner on this first ask of the turn.
    let kinds = this.notified.get(opts.terminalId);
    if (!kinds) this.notified.set(opts.terminalId, (kinds = new Set()));
    kinds.add("waiting");

    const rawDetail =
      opts.summary && opts.toolName
        ? `${opts.toolName}: ${opts.summary}`
        : opts.summary ?? opts.toolName ?? "";
    const detail = clean(rawDetail, BODY_MAX);
    const surface = this.isWindowFocused() ? "toast" : "banner";
    this.issue(
      {
        kind: "waiting",
        surface,
        target: { kind: "terminal", terminalId: opts.terminalId },
        ...(detail ? { detail } : {}),
      },
      opts.agent,
    );
    return true;
  }

  /** Updates waiting badge when a pending approval settles (e.g. answered from phone). */
  clearPendingApproval(terminalId: string, remainingOpenCount = 0): void {
    if (remainingOpenCount <= 0) {
      this.pendingApprovals.delete(terminalId);
    }
    this.updateBadge();
  }

  /** Handles a native notification click, reopening the window when closed and focusing target. */
  handleNotificationClick(target: AttentionTarget): void {
    this.deps.onOpenWindow?.(target);
  }

  /**
   * The window's words for a notice. False when the id isn't one main
   * issued and is still waiting, or the title is empty.
   */
  answer(id: unknown, text: unknown): boolean {
    if (typeof id !== "string") return false;
    this.dropExpired();
    const entry = this.pending.get(id);
    if (!entry) return false;
    const input = text && typeof text === "object" ? (text as Record<string, unknown>) : {};
    const title = clean(input.title, TITLE_MAX);
    if (!title) return false;
    this.pending.delete(id);
    this.deps.show({
      id,
      title,
      body: clean(input.body, BODY_MAX),
      target: entry.notice.target,
      onClick: () => this.handleNotificationClick(entry.notice.target),
    });
    return true;
  }

  badgeCount(): number {
    let mainCount = this.waiting.size;
    for (const id of this.pendingApprovals) {
      if (!this.waiting.has(id)) mainCount += 1;
    }
    // B6: When no window is open, ignore stale renderer `needsYouTasks` count.
    if (!this.isWindowOpen()) return mainCount;
    return this.needsYouTasks ?? mainCount;
  }

  /**
   * The window closed or is reloading: flush any unanswered pending notices via
   * windowless fallback so none are silently dropped, and switch badge to main counts.
   */
  windowGone(): void {
    this.dropExpired();
    const stranded = [...this.pending.values()];
    this.pending.clear();
    for (const entry of stranded) {
      this.showWindowlessFallback({ ...entry.notice, surface: "banner" }, entry.agentHint);
    }
    this.needsYouTasks = null;
    this.updateBadge();
  }

  private isWindowOpen(): boolean {
    return this.deps.isWindowOpen ? this.deps.isWindowOpen() : true;
  }

  private isWindowFocused(): boolean {
    return this.isWindowOpen() && this.deps.isFocused();
  }

  private isAgent(terminalId: string): boolean {
    const harness = this.deps.harnessOf(terminalId);
    return !!harness && !NOT_AGENTS.has(harness);
  }

  private wantsFinished(terminalId: string): boolean {
    if (!this.prefs.finished) return false;
    if (this.deps.isWatchedByActiveManager?.(terminalId) && !this.typedTurns.has(terminalId)) return false;
    return !this.deps.startedByAgent(terminalId) || this.prefs.workersFinished || this.typedTurns.has(terminalId);
  }

  /** One of each kind per turn: a toast while Feynest is focused, otherwise a notification. */
  private raise(terminalId: string, kind: AttentionKind, detail?: string): void {
    const surface = this.isWindowFocused() ? "toast" : "banner";
    const seen = surface === "toast" ? this.toasted : this.notified;
    let kinds = seen.get(terminalId);
    if (kinds?.has(kind)) return;
    if (!kinds) seen.set(terminalId, (kinds = new Set()));
    kinds.add(kind);
    const message = clean(detail, BODY_MAX);
    this.issue({ kind, surface, target: { kind: "terminal", terminalId }, ...(message ? { detail: message } : {}) });
  }

  private formatWindowlessNotification(
    notice: AttentionNotice,
    agentHint?: string,
  ): { title: string; body: string } {
    const described = this.deps.describeTarget?.(notice.target) ?? null;
    const harness =
      described?.agentName ??
      agentHint ??
      (notice.target.kind === "terminal" ? this.deps.harnessOf(notice.target.terminalId) : null);
    const agent = formatAgentLabel(harness);
    const summary = described?.summary;

    if (notice.kind === "waiting") {
      return {
        title: clean(`${agent} needs approval`, TITLE_MAX),
        body: clean(notice.detail || summary || "Waiting for your approval in Feynest", BODY_MAX),
      };
    }
    if (notice.kind === "failed") {
      return {
        title: clean(`${agent} stopped with an error`, TITLE_MAX),
        body: clean(notice.detail || summary || "Open Feynest to review the error", BODY_MAX),
      };
    }
    if (notice.kind === "finished") {
      return {
        title: clean(`${agent} finished`, TITLE_MAX),
        body: clean(notice.detail || summary || "Ready to review in Feynest", BODY_MAX),
      };
    }
    return {
      title: clean(notice.detail ? `Needs you: ${notice.detail}` : "Feynest needs you", TITLE_MAX),
      body: clean(notice.question || summary || "Open Feynest to respond", BODY_MAX),
    };
  }

  private showWindowlessFallback(notice: AttentionNotice, agentHint?: string): void {
    const { title, body } = this.formatWindowlessNotification(notice, agentHint);
    this.deps.show({
      id: notice.id,
      title: title || "Feynest needs you",
      body,
      target: notice.target,
      onClick: () => this.handleNotificationClick(notice.target),
    });
  }

  private issue(notice: Omit<AttentionNotice, "id">, agentHint?: string): void {
    this.dropExpired();
    const windowOpen = this.isWindowOpen();
    const full: AttentionNotice = {
      id: randomUUID(),
      ...notice,
      surface: windowOpen ? notice.surface : "banner",
    };
    // Audit 2 Section 2.2 Bug 1: when no window is open, NEVER silently drop
    // waiting for renderer `attention:answer` — fire the native notification directly.
    if (!windowOpen) {
      this.showWindowlessFallback(full, agentHint);
      return;
    }
    // A toast never reaches the OS, so there's nothing for the window to answer.
    if (full.surface === "banner") this.pending.set(full.id, { notice: full, at: this.now(), agentHint });
    const delivered = this.deps.requestText(full);
    // B6: If `requestText` failed (`delivered === false`) regardless of surface, fall back immediately!
    if (delivered === false) {
      this.pending.delete(full.id);
      this.showWindowlessFallback({ ...full, surface: "banner" }, agentHint);
    }
  }

  private dropExpired(): void {
    const cutoff = this.now() - PENDING_MS;
    for (const [id, entry] of this.pending) {
      if (entry.at < cutoff) this.pending.delete(id);
    }
  }

  private forget(terminalId: string): void {
    this.waiting.delete(terminalId);
    this.pendingApprovals.delete(terminalId);
    this.notified.delete(terminalId);
    this.toasted.delete(terminalId);
    this.typedTurns.delete(terminalId);
  }

  private updateBadge(): void {
    const count = this.badgeCount();
    if (count === this.badge) return;
    this.badge = count;
    this.deps.setBadge(count);
  }
}
