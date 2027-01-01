/**
 * Opt-in "Next needs me" navigation action (Phase 2 §3.3B).
 *
 * Reuses the single shared waiting model in `src/attention/waitingCount.ts`
 * (zero second attention engine). Visits waiting asks oldest-first, remembers
 * your exact starting viewport and focused terminal, and returns you there
 * after the last ask has been visited.
 */

import { currentTries, isLive } from "../../shared/task";
import {
  agentsWaitingIds,
  waitingItems,
  type WaitingItem,
} from "../attention/waitingCount";
import { useCanvasRequestStore } from "../board/canvasRequests";
import { useSecretAskStore } from "../stores/secretAskStore";
import { useBrowserCardStore } from "../stores/browserCardStore";
import { useCanvasRegistryStore } from "../stores/canvasRegistryStore";
import { useCanvasStore } from "../stores/canvasStore";
import { useChatDockStore } from "../stores/chatDockStore";
import { useManagerChatStore } from "../stores/managerChatStore";
import { useProjectStore } from "../stores/projectStore";
import { useTaskStore } from "../tasks/taskStore";
import { useTerminalRuntimeStore } from "../terminal/terminalRuntimeStore";
import type { Viewport } from "../types";
import { panToTerminal, flyToBounds } from "../utils/panToTerminal";
import { openListedLiveChat } from "./openSession";
import { focusTerminalInScene } from "./terminalSceneActions";

export const NEXT_NEEDS_ME_EVENT = "feynest:next-needs-me";

export interface NeedsMeAnchor {
  viewport: Viewport;
  focusedTerminalId: string | null;
  activeCanvasId: string | null;
}

export interface NeedsMeWalkState {
  active: boolean;
  anchor: NeedsMeAnchor | null;
  visitedKeys: string[];
  currentKey: string | null;
}

export type NextNeedsMeResult =
  | { action: "visited"; item: WaitingItem; itemKey: string; index: number; total: number }
  | { action: "returned"; anchor: NeedsMeAnchor }
  | { action: "noop"; reason: "none_waiting" };

export interface NextNeedsMeDeps {
  collectWaitingItems?: () => WaitingItem[];
  captureAnchor?: () => NeedsMeAnchor;
  focusItem?: (item: WaitingItem) => void;
  restoreAnchor?: (anchor: NeedsMeAnchor) => void;
  emit?: (result: NextNeedsMeResult) => void;
}

let walkState: NeedsMeWalkState = {
  active: false,
  anchor: null,
  visitedKeys: [],
  currentKey: null,
};

export function waitingItemKey(item: WaitingItem): string {
  switch (item.kind) {
    case "task":
      return `task:${item.workdesk}:${item.task.id}`;
    case "request":
      return `request:${item.workdesk}:${item.request.id}`;
    case "agent":
      return `agent:${item.workdesk}:${item.terminalId}`;
    case "browser":
      return `browser:${item.workdesk}:${item.ask.id}`;
  }
}

function findFocusedTerminalId(): string | null {
  for (const project of useProjectStore.getState().projects) {
    for (const worktree of project.worktrees) {
      for (const terminal of worktree.terminals) {
        if (terminal.focused) return terminal.id;
      }
    }
  }
  return null;
}

function defaultCaptureAnchor(): NeedsMeAnchor {
  const viewport = useCanvasStore.getState().viewport;
  return {
    viewport: { x: viewport.x, y: viewport.y, scale: viewport.scale },
    focusedTerminalId: findFocusedTerminalId(),
    activeCanvasId: useCanvasRegistryStore.getState().activeCanvasId,
  };
}

function defaultRestoreAnchor(anchor: NeedsMeAnchor): void {
  useCanvasStore.getState().animateTo(
    anchor.viewport.x,
    anchor.viewport.y,
    anchor.viewport.scale,
    { duration: 240 },
  );
  if (anchor.focusedTerminalId) {
    focusTerminalInScene(anchor.focusedTerminalId);
  }
}

/**
 * Collects all currently waiting items from the canonical `waitingCount.ts`
 * model, ordered oldest-first (active workdesk first when timestamps tie).
 */
export function collectOldestWaitingItems(): WaitingItem[] {
  const canvases = useCanvasRegistryStore.getState().canvases;
  const active = useCanvasRegistryStore.getState().activeCanvasId ?? canvases[0]?.id ?? "";
  const tasks = Object.values(useTaskStore.getState().tasks);
  const requests = useCanvasRequestStore.getState().requests;
  const projects = useProjectStore.getState().projects;
  const runtimeTerminals = useTerminalRuntimeStore.getState().terminals;
  const telemetry = new Map(
    Object.entries(runtimeTerminals).map(([id, entry]) => [id, entry.telemetry]),
  );

  // Chats with a pending ask (permission or question), including earlyAsks.
  const chatsWaiting = new Set<string>();
  const { transcripts, earlyAsks } = useManagerChatStore.getState();
  for (const [terminalId, transcript] of Object.entries(transcripts)) {
    if (
      transcript &&
      (transcript.approvals.length > 0 || transcript.questions.length > 0)
    ) {
      chatsWaiting.add(terminalId);
    }
  }
  for (const [terminalId, early] of Object.entries(earlyAsks)) {
    if (early && (early.approvals.length > 0 || early.questions.length > 0)) {
      chatsWaiting.add(terminalId);
    }
  }

  const agents = agentsWaitingIds(
    projects.flatMap((p) => p.worktrees.flatMap((w) => w.terminals)),
    telemetry,
    chatsWaiting,
    new Set(useSecretAskStore.getState().asks.map((a) => a.terminalId)),
  );

  const byWorkdesk = waitingItems({
    workdesks: canvases.map((c) => c.id),
    active,
    tasks,
    requests,
    agents,
    browserAsks: [],
  });

  // Flatten all workdesks oldest-first, keeping active workdesk ahead on ties.
  const all: WaitingItem[] = [];
  for (const list of byWorkdesk.values()) {
    all.push(...list);
  }
  all.sort((a, b) => {
    if (a.since !== b.since) return a.since - b.since;
    if (a.workdesk === active && b.workdesk !== active) return -1;
    if (b.workdesk === active && a.workdesk !== active) return 1;
    return waitingItemKey(a).localeCompare(waitingItemKey(b));
  });
  return all;
}

function defaultFocusWaitingItem(item: WaitingItem): void {
  switch (item.kind) {
    case "agent": {
      const terminal = useProjectStore
        .getState()
        .projects.flatMap((p) => p.worktrees.flatMap((w) => w.terminals))
        .find((t) => t.id === item.terminalId);
      if (terminal?.chatMode) {
        openListedLiveChat(item.terminalId);
      } else {
        panToTerminal(item.terminalId, { preserveScale: true, duration: 240 });
      }
      return;
    }
    case "browser": {
      const card = useBrowserCardStore.getState().cards[item.ask.cardId];
      if (card) {
        flyToBounds(card.x, card.y, card.w, card.h, {
          preserveScale: true,
          duration: 240,
        });
      }
      return;
    }
    case "task": {
      // Focus the first live terminal on this task if available; otherwise open Needs you dock.
      const liveTerminalId = currentTries(item.task).find(
        (tr) => isLive(tr.state) || tr.state === "sending",
      )?.terminal;
      if (liveTerminalId) {
        panToTerminal(liveTerminalId, { preserveScale: true, duration: 240 });
      } else {
        useChatDockStore.getState().showFace("chat");
      }
      return;
    }
    case "request": {
      useChatDockStore.getState().showFace("chat");
      return;
    }
  }
}

function defaultEmit(result: NextNeedsMeResult): void {
  if (typeof window !== "undefined" && typeof window.dispatchEvent === "function") {
    window.dispatchEvent(new CustomEvent<NextNeedsMeResult>(NEXT_NEEDS_ME_EVENT, { detail: result }));
  }
}

/**
 * Peeks at the oldest waiting item without mutating the walk session.
 * Used by Decision Lens to bring the oldest ask forward while keeping the
 * canvas anchored.
 */
export function peekOldestWaitingItem(
  deps: Pick<NextNeedsMeDeps, "collectWaitingItems"> = {},
): WaitingItem | null {
  const items = (deps.collectWaitingItems ?? collectOldestWaitingItems)();
  return items[0] ?? null;
}

/**
 * Visits the next waiting item oldest-first. After visiting the last waiting
 * item, returns the user to their exact saved starting camera & terminal.
 */
export function visitNextNeedsMe(deps: NextNeedsMeDeps = {}): NextNeedsMeResult {
  const collect = deps.collectWaitingItems ?? collectOldestWaitingItems;
  const captureAnchor = deps.captureAnchor ?? defaultCaptureAnchor;
  const focusItem = deps.focusItem ?? defaultFocusWaitingItem;
  const restoreAnchor = deps.restoreAnchor ?? defaultRestoreAnchor;
  const emit = deps.emit ?? defaultEmit;

  const items = collect();

  // If a walk is active and no unvisited waiting items remain, return to starting anchor.
  if (walkState.active && walkState.anchor) {
    const visited = new Set(walkState.visitedKeys);
    const nextIdx = items.findIndex((item) => !visited.has(waitingItemKey(item)));
    if (nextIdx === -1) {
      const anchor = walkState.anchor;
      walkState = {
        active: false,
        anchor: null,
        visitedKeys: [],
        currentKey: null,
      };
      restoreAnchor(anchor);
      const result: NextNeedsMeResult = { action: "returned", anchor };
      emit(result);
      return result;
    }

    const item = items[nextIdx];
    const key = waitingItemKey(item);
    walkState = {
      ...walkState,
      visitedKeys: [...walkState.visitedKeys, key],
      currentKey: key,
    };
    focusItem(item);
    const result: NextNeedsMeResult = {
      action: "visited",
      item,
      itemKey: key,
      index: walkState.visitedKeys.length - 1,
      total: items.length,
    };
    emit(result);
    return result;
  }

  // Starting a fresh walk.
  if (items.length === 0) {
    const result: NextNeedsMeResult = { action: "noop", reason: "none_waiting" };
    emit(result);
    return result;
  }

  const anchor = captureAnchor();
  const first = items[0];
  const firstKey = waitingItemKey(first);
  walkState = {
    active: true,
    anchor,
    visitedKeys: [firstKey],
    currentKey: firstKey,
  };
  focusItem(first);
  const result: NextNeedsMeResult = {
    action: "visited",
    item: first,
    itemKey: firstKey,
    index: 0,
    total: items.length,
  };
  emit(result);
  return result;
}

/** Explicitly returns to the saved starting position before finishing all asks. */
export function returnFromNeedsMe(
  deps: Pick<NextNeedsMeDeps, "restoreAnchor" | "emit"> = {},
): NextNeedsMeResult {
  if (!walkState.active || !walkState.anchor) {
    return { action: "noop", reason: "none_waiting" };
  }
  const anchor = walkState.anchor;
  walkState = {
    active: false,
    anchor: null,
    visitedKeys: [],
    currentKey: null,
  };
  (deps.restoreAnchor ?? defaultRestoreAnchor)(anchor);
  const result: NextNeedsMeResult = { action: "returned", anchor };
  (deps.emit ?? defaultEmit)(result);
  return result;
}

export function getNextNeedsMeState(): NeedsMeWalkState {
  return {
    active: walkState.active,
    anchor: walkState.anchor
      ? {
          ...walkState.anchor,
          viewport: { ...walkState.anchor.viewport },
        }
      : null,
    visitedKeys: [...walkState.visitedKeys],
    currentKey: walkState.currentKey,
  };
}

export function resetNextNeedsMeForTesting(): void {
  walkState = {
    active: false,
    anchor: null,
    visitedKeys: [],
    currentKey: null,
  };
}
