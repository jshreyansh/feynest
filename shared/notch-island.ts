/**
 * Feynest Notch Island — shared contracts and pure state-machine helpers (T-103).
 *
 * Pure TypeScript (zero Electron/Node imports) so main process, Notch renderer,
 * main renderer Settings, and unit tests all share one exact contract.
 */

import type { ApprovalDecision, ChatAnswers, ChatQuestion, UsageWindow } from "./chat-events";
import type { BrowserAnswer } from "./browser-permission";
import type { RequestKind } from "./task";
import { maskSecrets } from "./secret-mask";

export type NotchPresenceMode = "auto-silent" | "urgent-only" | "always";
export type NotchIdleBehavior = "running-only" | "always-bar";
export type NotchSurfaceState = "hidden" | "pill" | "peek" | "drawer";
export type NotchDrawerTab = "manager" | "agents" | "inbox" | "usage";

export interface NotchPrefs {
  /** Master on/off toggle for the macOS Notch Island companion. */
  enabled: boolean;
  /**
   * - `auto-silent` (default): completely hidden while Feynest's main window is focused;
   *   surfaces automatically when switching to another app or Space.
   * - `urgent-only`: stays hidden even when away unless an agent needs approval/answer.
   * - `always`: stays docked in the notch at all times, including over Feynest.
   */
  presenceMode: NotchPresenceMode;
  /**
   * When Feynest is unfocused and nothing needs attention:
   * - `running-only` (default): show the collapsed bar while agents are actively working,
   *   and tuck away when every agent is idle (still summonable via hotkey).
   * - `always-bar`: keep the collapsed notch bar visible whenever away (TopDawg-style).
   */
  idleBehavior: NotchIdleBehavior;
  /** Auto-peek a compact non-focus-stealing action banner when an urgent ask arrives while away. */
  urgentPeek: boolean;
}

export const DEFAULT_NOTCH_PREFS: NotchPrefs = {
  enabled: true,
  presenceMode: "auto-silent",
  idleBehavior: "always-bar",
  urgentPeek: true,
};

const PRESENCE_MODES = new Set<NotchPresenceMode>(["auto-silent", "urgent-only", "always"]);
const IDLE_BEHAVIORS = new Set<NotchIdleBehavior>(["running-only", "always-bar"]);

export function sanitizeNotchPrefs(raw: unknown): NotchPrefs {
  const obj = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
  return {
    enabled: typeof obj.enabled === "boolean" ? obj.enabled : DEFAULT_NOTCH_PREFS.enabled,
    presenceMode:
      typeof obj.presenceMode === "string" && PRESENCE_MODES.has(obj.presenceMode as NotchPresenceMode)
        ? (obj.presenceMode as NotchPresenceMode)
        : DEFAULT_NOTCH_PREFS.presenceMode,
    idleBehavior:
      typeof obj.idleBehavior === "string" && IDLE_BEHAVIORS.has(obj.idleBehavior as NotchIdleBehavior)
        ? (obj.idleBehavior as NotchIdleBehavior)
        : DEFAULT_NOTCH_PREFS.idleBehavior,
    urgentPeek: typeof obj.urgentPeek === "boolean" ? obj.urgentPeek : DEFAULT_NOTCH_PREFS.urgentPeek,
  };
}

export interface NotchDisplayGeometry {
  /** True when the target display has a physical MacBook camera notch cutout. */
  hasNotch: boolean;
  /** Width of the physical hardware cutout in logical points (0 on notchless displays). */
  notchWidth: number;
  /** Height of the hardware notch / menu bar strip in logical points. */
  notchHeight: number;
  displayBounds: { x: number; y: number; width: number; height: number };
  scaleFactor: number;
}

export interface NotchWindowBounds {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface NotchVisibilityInput {
  prefs: NotchPrefs;
  mainWindowFocused: boolean;
  hasRunningAgents: boolean;
  urgentCount: number;
  expanded: boolean;
  peeking: boolean;
  /** True when explicitly summoned by global hotkey or Settings Preview even while Feynest is focused. */
  forceVisible: boolean;
}

/**
 * Pure Focus-Aware Silence state machine.
 * Core invariant: when `mainWindowFocused` is true and `presenceMode !== "always"` and not
 * explicitly force-summoned by hotkey/preview, the island stays completely `"hidden"`.
 */
export function computeNotchVisibility(input: NotchVisibilityInput): NotchSurfaceState {
  const { prefs, mainWindowFocused, hasRunningAgents, urgentCount, expanded, peeking, forceVisible } = input;
  if (!prefs.enabled) return "hidden";

  const silentInFeynest = mainWindowFocused && prefs.presenceMode !== "always" && !forceVisible;
  if (silentInFeynest) return "hidden";

  if (expanded) return "drawer";
  if (peeking && urgentCount > 0 && prefs.urgentPeek) return "peek";
  if (forceVisible) return "pill";

  if (prefs.presenceMode === "urgent-only") {
    return urgentCount > 0 ? "pill" : "hidden";
  }

  if (prefs.idleBehavior === "running-only" && prefs.presenceMode !== "always") {
    return hasRunningAgents || urgentCount > 0 ? "pill" : "hidden";
  }

  return "pill";
}

export interface NotchShapeMetrics {
  /** Visible liquid-black island body width (excluding concave top ears). */
  bodyWidth: number;
  /** Visible island height in logical points. */
  height: number;
  /** Concave top ear flare size on each side (0 on notchless displays). */
  earSize: number;
  /** Top offset inside the transparent canvas (0 for notched displays, 8 for floating external pill). */
  topOffset: number;
  /** Exact screen-space bounding rect of the visible island for global cursor hit-testing. */
  screenRect: NotchWindowBounds;
}

/**
 * Fixed transparent canvas bounds for the Notch panel BrowserWindow (Sikemux-style).
 * Keeping the OS window at a fixed centered canvas (`y = displayBounds.y`) eliminates
 * macOS window-resize flicker and lets the single black island shape spring-morph smoothly
 * with unclipped soft shadows while remaining click-through everywhere outside the shape.
 */
export function computeNotchCanvasBounds(geometry: NotchDisplayGeometry): NotchWindowBounds {
  const { displayBounds } = geometry;
  const width = Math.min(748, Math.max(420, displayBounds.width - 16));
  const height = Math.min(540, Math.max(460, displayBounds.height - 40));
  const centerX = Math.round(displayBounds.x + displayBounds.width / 2);
  return {
    x: Math.round(centerX - width / 2),
    y: displayBounds.y,
    width,
    height,
  };
}

/**
 * Computes exact liquid-black island shape dimensions and screen hit-rect for any surface state.
 * Shared by both main-process cursor hit-testing and renderer CSS spring transitions.
 */
export function computeNotchShapeMetrics(
  geometry: NotchDisplayGeometry,
  surface: NotchSurfaceState,
  hasActivity = false,
): NotchShapeMetrics {
  const { displayBounds, hasNotch, notchWidth, notchHeight } = geometry;
  const centerX = Math.round(displayBounds.x + displayBounds.width / 2);
  const bezelH = Math.max(notchHeight, 32);

  if (surface === "drawer") {
    const earSize = hasNotch ? 16 : 0;
    const bodyWidth = hasNotch
      ? Math.min(672, Math.max(500, displayBounds.width - 64))
      : Math.min(590, Math.max(380, displayBounds.width - 40));
    const topOffset = hasNotch ? 0 : 8;
    const height = hasNotch ? bezelH + 432 : 458;
    const totalW = bodyWidth + earSize * 2;
    return {
      bodyWidth,
      height,
      earSize,
      topOffset,
      screenRect: {
        x: Math.round(centerX - totalW / 2),
        y: displayBounds.y + topOffset,
        width: totalW,
        height,
      },
    };
  }

  if (surface === "peek") {
    const earSize = hasNotch ? 14 : 0;
    const bodyWidth = Math.min(488, Math.max(360, displayBounds.width - 56));
    const topOffset = hasNotch ? 0 : 8;
    const height = hasNotch ? bezelH + 210 : 238;
    const totalW = bodyWidth + earSize * 2;
    return {
      bodyWidth,
      height,
      earSize,
      topOffset,
      screenRect: {
        x: Math.round(centerX - totalW / 2),
        y: displayBounds.y + topOffset,
        width: totalW,
        height,
      },
    };
  }

  // Collapsed resting bar (flush with hardware notch) or external floating pill.
  if (hasNotch) {
    const earSize = 10;
    // Whisper-quiet tight hug when idle; sleek compact logo wings when active.
    const wings = hasActivity ? 148 : 78;
    const bodyWidth = Math.min(displayBounds.width - 64, Math.max(notchWidth + wings, 258));
    const totalW = bodyWidth + earSize * 2;
    return {
      bodyWidth,
      height: bezelH,
      earSize,
      topOffset: 0,
      screenRect: {
        x: Math.round(centerX - totalW / 2),
        y: displayBounds.y,
        width: totalW,
        height: bezelH,
      },
    };
  }

  // Floating dynamic pill on notchless MacBooks and external monitors.
  const bodyWidth = hasActivity ? 220 : 148;
  const height = 30;
  return {
    bodyWidth,
    height,
    earSize: 0,
    topOffset: 8,
    screenRect: {
      x: Math.round(centerX - bodyWidth / 2),
      y: displayBounds.y + 8,
      width: bodyWidth,
      height,
    },
  };
}

/**
 * Computes exact logical window bounds centered on the target display's top edge.
 */
export function computeNotchWindowBounds(
  geometry: NotchDisplayGeometry,
  surface: NotchSurfaceState,
): NotchWindowBounds {
  return computeNotchShapeMetrics(geometry, surface, true).screenRect;
}

export type NotchAgentStatus = "needs_you" | "running" | "idle" | "error";

export interface NotchAgentSummary {
  terminalId: string;
  name: string;
  /** Built-in harness id ("claude", "codex", "opencode", "antigravity") or "custom" / CLI name. */
  harness: string;
  harnessLabel: string;
  mode: "chat" | "terminal";
  isManager: boolean;
  folder?: string;
  status: NotchAgentStatus;
  statusLine: string;
  updatedAt: number;
  pendingCount: number;
  lastLines?: string[];
}

export type NotchPendingItem =
  | {
      kind: "chat_approval";
      id: string;
      terminalId: string;
      agentName: string;
      harness: string;
      requestId: string;
      toolName: string;
      headline: string;
      preview?: string;
      createdAt: number;
    }
  | {
      kind: "chat_question";
      id: string;
      terminalId: string;
      agentName: string;
      harness: string;
      requestId: string;
      questions: ChatQuestion[];
      createdAt: number;
    }
  | {
      kind: "terminal_prompt";
      id: string;
      terminalId: string;
      agentName: string;
      harness: string;
      tailLines: string[];
      createdAt: number;
    }
  | {
      kind: "browser_ask";
      id: string;
      askId: string;
      cardId: string;
      actor: string;
      agentName: string;
      what: string;
      url: string;
      riskKind?: string;
      allowSite: boolean;
      allowTask: boolean;
      createdAt: number;
    }
  | {
      kind: "task_ask";
      id: string;
      workdesk: string;
      taskId: string;
      taskNumber: number;
      taskTitle: string;
      requestId: string;
      requestKind: RequestKind;
      text: string;
      options?: string[];
      createdAt: number;
    };

export interface NotchMiniChatMessage {
  id: string;
  role: "user" | "assistant" | "tool" | "note";
  text: string;
  toolName?: string;
  toolStatus?: "running" | "done" | "error";
}

export interface NotchMiniChatThread {
  terminalId: string;
  agentName: string;
  harness: string;
  mode: "chat" | "terminal";
  running: boolean;
  messages: NotchMiniChatMessage[];
  tailLines: string[];
}

export interface NotchUsageRow {
  id: string;
  label: string;
  harness: string;
  status: "ok" | "warning" | "limited";
  windows: UsageWindow[];
}

export interface NotchSnapshot {
  surface: NotchSurfaceState;
  geometry: NotchDisplayGeometry;
  prefs: NotchPrefs;
  activeTab: NotchDrawerTab;
  miniChatTerminalId: string | null;
  agents: NotchAgentSummary[];
  pending: NotchPendingItem[];
  usage: NotchUsageRow[];
  runningCount: number;
  urgentCount: number;
  activeWorkdeskName: string | null;
  managerTerminalId: string | null;
  updatedAt: number;
}

export type NotchJumpTarget =
  | { kind: "terminal"; terminalId: string }
  | { kind: "browser"; cardId: string }
  | { kind: "task"; workdesk: string; taskId: string }
  | { kind: "workdesk" };

export interface NotchResolveApprovalInput {
  terminalId: string;
  requestId: string;
  decision: ApprovalDecision;
  note?: string;
}

export interface NotchAnswerQuestionInput {
  terminalId: string;
  requestId: string;
  answers: ChatAnswers | null;
}

export interface NotchAnswerBrowserAskInput {
  askId: string;
  answer: BrowserAnswer;
}

export interface NotchAnswerTaskAskInput {
  workdesk: string;
  taskId: string;
  requestId: string;
  text: string;
}

const ANSI_ESCAPE_RE =
  // eslint-disable-next-line no-control-regex
  /\x1B(?:\][^\x07\x1B]*(?:\x07|\x1B\\)?|\([A-Z0-9]|\[[0-?]*[ -/]*[@-~]|[@-Z\\-_])/g;

/** Strips terminal ANSI/OSC escape sequences and returns the last non-empty masked lines. */
export function stripAnsiLines(lines: readonly string[], maxLines = 4): string[] {
  const cleaned: string[] = [];
  for (const raw of lines) {
    const plain = maskSecrets(
      raw
        .replace(ANSI_ESCAPE_RE, "")
        // eslint-disable-next-line no-control-regex
        .replace(/[\x00-\x08\x0B-\x1F\x7F]/g, ""),
    ).trimEnd();
    if (plain.trim().length === 0) continue;
    cleaned.push(plain.length > 180 ? `${plain.slice(0, 179)}…` : plain);
  }
  return cleaned.slice(-Math.max(1, maxLines));
}

function truncateClean(value: string, max: number): string {
  const compact = maskSecrets(value).replace(/\s+/g, " ").trim();
  return compact.length > max ? `${compact.slice(0, max - 1).trimEnd()}…` : compact;
}

/**
 * Turns any agent tool approval payload (Claude, Codex, OpenCode, Antigravity,
 * or Generic ACP) into a scannable 1-line headline + optional detail preview.
 */
export function summarizeApprovalHeadline(
  toolName: string,
  input: unknown,
): { headline: string; preview?: string } {
  const obj = input && typeof input === "object" && !Array.isArray(input)
    ? (input as Record<string, unknown>)
    : null;

  if (obj) {
    const command =
      (typeof obj.command === "string" && obj.command) ||
      (typeof obj.cmd === "string" && obj.cmd) ||
      (typeof obj.CommandLine === "string" && obj.CommandLine) ||
      null;
    if (command) {
      const desc =
        (typeof obj.description === "string" && obj.description) ||
        (typeof obj.cwd === "string" && `cwd: ${obj.cwd}`) ||
        undefined;
      return {
        headline: truncateClean(command, 110),
        ...(desc ? { preview: truncateClean(desc, 160) } : {}),
      };
    }

    const filePath =
      (typeof obj.file_path === "string" && obj.file_path) ||
      (typeof obj.path === "string" && obj.path) ||
      (typeof obj.Path === "string" && obj.Path) ||
      (typeof obj.target_file === "string" && obj.target_file) ||
      null;
    if (filePath) {
      const snippet =
        (typeof obj.new_string === "string" && obj.new_string) ||
        (typeof obj.Replacement === "string" && obj.Replacement) ||
        (typeof obj.content === "string" && obj.content) ||
        undefined;
      return {
        headline: truncateClean(filePath, 110),
        ...(snippet ? { preview: truncateClean(snippet, 160) } : {}),
      };
    }

    const url = typeof obj.url === "string" ? obj.url : null;
    if (url) {
      return { headline: truncateClean(url, 110) };
    }

    const rawJson = (() => {
      try {
        return JSON.stringify(obj);
      } catch {
        return "";
      }
    })();
    if (rawJson && rawJson !== "{}") {
      return {
        headline: truncateClean(toolName, 80),
        preview: truncateClean(rawJson, 160),
      };
    }
  }

  if (typeof input === "string" && input.trim()) {
    return { headline: truncateClean(input, 110) };
  }

  return { headline: truncateClean(`Use ${toolName}`, 110) };
}
