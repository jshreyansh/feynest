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
export type NotchDisplayMode = "auto" | "builtin" | "primary" | "cursor";
export type NotchSurfaceState = "hidden" | "pill" | "peek" | "drawer";
export type NotchDrawerTab = "manager" | "agents" | "inbox" | "usage";

/** Shadow and layout metrics shared between main-process canvas sizing and renderer CSS. */
export const NOTCH_SHADOW_OFFSET_Y = 22;
export const NOTCH_SHADOW_BLUR = 42;
export const NOTCH_SHADOW_PAD_X = 48;
export const NOTCH_SHADOW_PAD_BOTTOM = NOTCH_SHADOW_OFFSET_Y + NOTCH_SHADOW_BLUR + 6;
/** Extra horizontal clearance around the physical camera housing (4pt each side). */
export const NOTCH_CAMERA_CLEARANCE = 8;
/** Minimum drawer wing width so Inbox + 2-digit badge + Usage + sep + 2 buttons never clip. */
export const NOTCH_WING_MIN_WIDTH = 236;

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
   * - `always-bar` (default): keep the collapsed notch bar visible whenever away.
   * - `running-only`: show the collapsed bar while agents are actively working,
   *   and tuck away when every agent is idle (still summonable via hotkey).
   */
  idleBehavior: NotchIdleBehavior;
  /**
   * Multi-display placement:
   * - `auto` (default): built-in display when it has a hardware notch, otherwise the main display (covers clamshell).
   * - `builtin`: built-in internal display when available, else main display.
   * - `primary`: macOS main display (the one with the active menu bar in Arrangement).
   * - `cursor`: follows the display under the mouse cursor when collapsed/resting.
   */
  displayMode: NotchDisplayMode;
  /** Auto-peek a compact non-focus-stealing action banner when an urgent ask arrives while away. */
  urgentPeek: boolean;
}

export const DEFAULT_NOTCH_PREFS: NotchPrefs = {
  enabled: true,
  presenceMode: "auto-silent",
  idleBehavior: "always-bar",
  displayMode: "auto",
  urgentPeek: true,
};

const PRESENCE_MODES = new Set<NotchPresenceMode>(["auto-silent", "urgent-only", "always"]);
const IDLE_BEHAVIORS = new Set<NotchIdleBehavior>(["running-only", "always-bar"]);
const DISPLAY_MODES = new Set<NotchDisplayMode>(["auto", "builtin", "primary", "cursor"]);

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
    displayMode:
      typeof obj.displayMode === "string" && DISPLAY_MODES.has(obj.displayMode as NotchDisplayMode)
        ? (obj.displayMode as NotchDisplayMode)
        : DEFAULT_NOTCH_PREFS.displayMode,
    urgentPeek: typeof obj.urgentPeek === "boolean" ? obj.urgentPeek : DEFAULT_NOTCH_PREFS.urgentPeek,
  };
}

export interface NotchDisplayGeometry {
  /** Electron Display.id (matches macOS NSScreenNumber). */
  displayId: number;
  /** True when the target display has a physical MacBook camera notch cutout. */
  hasNotch: boolean;
  /** Width of the physical hardware cutout in logical points (0 on notchless displays). */
  notchWidth: number;
  /** Height of the physical camera cutout in logical points (0 on notchless displays). */
  notchHeight: number;
  /** Horizontal offset of the camera cutout center relative to display center in logical points. */
  notchCenterOffset: number;
  /** Top menu bar height from workArea.y - bounds.y (0 when auto-hidden). */
  menuBarHeight: number;
  /** Resting top-flush bar height: exact notchHeight when notched, else clamped menu bar height. */
  barHeight: number;
  /** Whether hardware notch metrics came from native macOS NSScreen APIs or the fallback heuristic. */
  source: "native" | "heuristic";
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
  /** Top bezel band height inside the island (barHeight when resting; >= 34 when expanded/peeking). */
  bandHeight: number;
  /** Center cutout gap reserved for the physical camera housing (0 on notchless displays). */
  cutoutWidth: number;
  /** Available horizontal width per wing inside the band (for compact overflow handling). */
  wingWidth: number;
  /** Concave top ear flare size on each side. */
  earSize: number;
  /** Top offset inside the transparent canvas (0: flush top edge on notched & notchless displays). */
  topOffset: number;
  /** Horizontal pixel shift applied in the renderer when the canvas window is edge-clamped on narrow displays. */
  canvasOffsetX: number;
  /** Exact screen-space bounding rect of the visible island for global cursor hit-testing. */
  screenRect: NotchWindowBounds;
}

/**
 * Fixed transparent canvas bounds for the Notch panel BrowserWindow.
 * Sized dynamically from the largest island shape plus full drop-shadow padding so
 * outer shadows never clip on any display resolution (including 16" MBP More Space),
 * while clamping safely to narrow or short screens and preserving negative coordinates.
 */
/**
 * Computes exact liquid-black island shape dimensions and screen hit-rect for any surface state.
 * Shared by both main-process cursor hit-testing and renderer CSS spring transitions.
 */
function computeShapeMetricsInner(
  geometry: NotchDisplayGeometry,
  surface: NotchSurfaceState,
  hasActivity = false,
): Omit<NotchShapeMetrics, "canvasOffsetX"> {
  const { displayBounds, hasNotch, notchWidth, notchHeight, notchCenterOffset } = geometry;
  const centerX = Math.round(displayBounds.x + displayBounds.width / 2 + (hasNotch ? notchCenterOffset : 0));
  const barH = Math.max(20, Math.round(geometry.barHeight || notchHeight || 24));
  const expandedBandH = Math.max(barH, 34);
  const cutoutWidth = hasNotch ? Math.max(0, Math.round(notchWidth)) + NOTCH_CAMERA_CLEARANCE : 0;
  const clampScreenX = (totalW: number) => {
    const minX = displayBounds.x;
    const maxX = Math.max(minX, displayBounds.x + displayBounds.width - totalW);
    return Math.max(minX, Math.min(maxX, Math.round(centerX - totalW / 2)));
  };

  if (surface === "drawer") {
    const earSize = 16;
    const bandPadX = 24; // 12px each side
    const maxFit = Math.max(360, displayBounds.width - earSize * 2 - 32);
    const desired = hasNotch
      ? Math.max(672, cutoutWidth + NOTCH_WING_MIN_WIDTH * 2 + bandPadX)
      : 612;
    const bodyWidth = Math.min(desired, maxFit);
    const height = Math.min(expandedBandH + 432, Math.max(240, displayBounds.height - 24));
    const wingWidth = hasNotch
      ? Math.max(0, Math.floor((bodyWidth - bandPadX - cutoutWidth) / 2))
      : Math.max(0, Math.floor((bodyWidth - bandPadX) / 2));
    const totalW = bodyWidth + earSize * 2;
    return {
      bodyWidth,
      height,
      bandHeight: expandedBandH,
      cutoutWidth,
      wingWidth,
      earSize,
      topOffset: 0,
      screenRect: {
        x: clampScreenX(totalW),
        y: displayBounds.y,
        width: totalW,
        height,
      },
    };
  }

  if (surface === "peek") {
    const earSize = 14;
    const bandPadX = 20;
    const maxFit = Math.max(340, displayBounds.width - earSize * 2 - 32);
    const desired = hasNotch ? Math.max(488, cutoutWidth + 320) : 488;
    const bodyWidth = Math.min(desired, maxFit);
    const height = Math.min(expandedBandH + 210, Math.max(180, displayBounds.height - 24));
    const wingWidth = hasNotch
      ? Math.max(0, Math.floor((bodyWidth - bandPadX - cutoutWidth) / 2))
      : Math.max(0, Math.floor((bodyWidth - bandPadX) / 2));
    const totalW = bodyWidth + earSize * 2;
    return {
      bodyWidth,
      height,
      bandHeight: expandedBandH,
      cutoutWidth,
      wingWidth,
      earSize,
      topOffset: 0,
      screenRect: {
        x: clampScreenX(totalW),
        y: displayBounds.y,
        width: totalW,
        height,
      },
    };
  }

  // Collapsed resting bar: top-flush at y = displayBounds.y on BOTH notched and notchless displays.
  const earSize = Math.min(10, Math.max(6, Math.round(barH * 0.3)));
  const bandPadX = 20;
  if (hasNotch) {
    const wings = hasActivity ? 156 : 76;
    const desired = cutoutWidth + wings;
    const maxFit = Math.max(cutoutWidth + 40, displayBounds.width - earSize * 2 - 32);
    const bodyWidth = Math.min(desired, maxFit);
    const wingWidth = Math.max(0, Math.floor((bodyWidth - bandPadX - cutoutWidth) / 2));
    const totalW = bodyWidth + earSize * 2;
    return {
      bodyWidth,
      height: barH,
      bandHeight: barH,
      cutoutWidth,
      wingWidth,
      earSize,
      topOffset: 0,
      screenRect: {
        x: clampScreenX(totalW),
        y: displayBounds.y,
        width: totalW,
        height: barH,
      },
    };
  }

  // External / notchless display: sleek top-edge docked bar sitting inside the empty menu bar center.
  const desired = hasActivity ? 208 : 132;
  const maxFit = Math.max(120, displayBounds.width - earSize * 2 - 32);
  const bodyWidth = Math.min(desired, maxFit);
  const wingWidth = Math.max(0, Math.floor((bodyWidth - bandPadX) / 2));
  const totalW = bodyWidth + earSize * 2;
  return {
    bodyWidth,
    height: barH,
    bandHeight: barH,
    cutoutWidth: 0,
    wingWidth,
    earSize,
    topOffset: 0,
    screenRect: {
      x: clampScreenX(totalW),
      y: displayBounds.y,
      width: totalW,
      height: barH,
    },
  };
}

export function computeNotchCanvasBounds(geometry: NotchDisplayGeometry): NotchWindowBounds {
  const { displayBounds, hasNotch, notchCenterOffset } = geometry;
  const drawer = computeShapeMetricsInner(geometry, "drawer", true);
  const maxTotalW = drawer.bodyWidth + drawer.earSize * 2;
  const width = Math.min(displayBounds.width, maxTotalW + NOTCH_SHADOW_PAD_X * 2);
  const height = Math.min(displayBounds.height, drawer.height + NOTCH_SHADOW_PAD_BOTTOM);
  const centerX = Math.round(displayBounds.x + displayBounds.width / 2 + (hasNotch ? notchCenterOffset : 0));
  const minX = displayBounds.x;
  const maxX = displayBounds.x + displayBounds.width - width;
  const x = Math.max(minX, Math.min(maxX, Math.round(centerX - width / 2)));
  return {
    x,
    y: displayBounds.y,
    width,
    height,
  };
}

export function computeNotchShapeMetrics(
  geometry: NotchDisplayGeometry,
  surface: NotchSurfaceState,
  hasActivity = false,
): NotchShapeMetrics {
  const inner = computeShapeMetricsInner(geometry, surface, hasActivity);
  const canvas = computeNotchCanvasBounds(geometry);
  const canvasCenterX = canvas.x + canvas.width / 2;
  const shapeCenterX = inner.screenRect.x + inner.screenRect.width / 2;
  const canvasOffsetX = Math.round(shapeCenterX - canvasCenterX);
  return {
    ...inner,
    canvasOffsetX,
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
      why?: string;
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
  /** Bound subscription sign-in ID when this row represents a Claude/Codex account (T-105). */
  accountId?: string;
  /** True when this account is currently the harness default for new launches. */
  isDefault?: boolean;
  /** True when the harness has >= 2 accounts so "Use next" switching is offered. */
  canSwitchDefault?: boolean;
  /** True when live fetch failed and the displayed numbers come from cached quota. */
  stale?: boolean;
}

export interface NotchAnswerTaskResult {
  ok: boolean;
  error?: string;
}

export interface NotchSwitchAccountResult {
  ok: boolean;
  previousDefaultId?: string;
  previousLabel?: string;
  newLabel?: string;
  harness?: string;
  error?: string;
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
