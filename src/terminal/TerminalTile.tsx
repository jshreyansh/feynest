import { agentNameOf } from "../tasks/agentNames";
import { JobOutputTile } from "../toolbar/chat/JobOutputTile";
import { CanvasAskStrip } from "../board/CanvasAskCard";
import { useCanvasRequests } from "../board/canvasRequests";
import { SecretAskStrip } from "../components/ask/SecretAskCard";
import { useSecretAsks } from "../stores/secretAskStore";
import { openFolderPlace } from "../actions/folderTools";
import { StartedWithMemory } from "../components/StartedWithMemory";
import { lazy, Suspense, useEffect, useRef, useCallback, useState } from "react";
import { createPortal } from "react-dom";
import { Maximize2, Undo2 } from "lucide-react";
import type { TerminalData } from "../types";
import { activateTerminalInScene } from "../actions/sceneSelectionActions";
import {
  closeTerminalInScene,
  stashTerminalInScene,
  toggleTerminalMinimizeInScene,
} from "../actions/terminalSceneActions";
import {
  useProjectStore,
  findTerminalById,
  getChildTerminals,
} from "../stores/projectStore";
import { ContextMenu } from "../components/ContextMenu";
import { useEditorItems } from "../editors/useEditorItems";
import { TagManager } from "./TagManager";
import { usePreferencesStore } from "../stores/preferencesStore";
import { useCanvasStore } from "../stores/canvasStore";
import { getTerminalHeaderContextLabel } from "../stores/terminalState";
import { useResolvedTerminalRuntimeState } from "../stores/terminalRuntimeStateStore";
import { useT } from "../i18n/useT";
import { getComposerAdapter } from "./cliConfig";
import { panToTerminal } from "../utils/panToTerminal";
import { openNodeFullScreen } from "../workdesk/workdeskModeSwitch";
import { panToWorktree } from "../utils/panToWorktree";
import { focusWorktreeInScene } from "../actions/sceneSelectionActions";
import { requestSummary, useIsSummarizing } from "./summaryScheduler";
import {
  attachTerminalContainer,
  blurTerminalRuntime,
  detachTerminalContainer,
  fitTerminalRuntime,
  focusTerminalRuntime,
  getTerminalPtyId,
  getTerminalRuntime,
  setTerminalRuntimeVisibility,
  touchTerminalRuntime,
  wakeTerminalRuntime,
  useTerminalRuntimeStore,
} from "./terminalRuntimeStore";
import type { TerminalMountMode } from "./terminalRuntimePolicy";
import { shellEscapePath } from "../utils/shellEscape";
import {
  cancelScheduledTerminalFocus,
  scheduleTerminalFocus,
} from "./focusScheduler";
import { useSidebarDragStore } from "../stores/sidebarDragStore";
import { useCanvasPageStore } from "../stores/canvasPageStore";
import { useWorkdeskViewStore } from "../stores/workdeskViewStore";
import { TerminalNameBox } from "./TerminalNameBox";
import { taskById, useTaskOfTerminal, useTaskStore } from "../tasks/taskStore";
import { handOver, openTask } from "../tasks/taskActions";
import { trackChat } from "../tasks/trackChat";
import { useAgentName } from "../tasks/useAgents";
import { findAgentAdapter, isAgentTerminalType } from "../../shared/agent-adapters";
import { useHandoffDragStore } from "../stores/handoffDragStore";
import { useNotificationStore } from "../stores/notificationStore";
import { useTurnUndo } from "./useTurnUndo";
import { BypassBadge } from "./BypassBadge";
import { TerminalContextChip } from "./TerminalContextChip";
import { hasBypassArgs } from "./cliConfig";
import { useViewportFocusStore } from "../stores/viewportFocusStore";
import { useManagerChatStore } from "../stores/managerChatStore";
import { useCanvasRegistryStore } from "../stores/canvasRegistryStore";
import { TERMINAL_TYPE_CONFIG } from "./terminalTypeConfig";
import { AgentRenderer } from "../components/agent/AgentRenderer";
import { ActivitySparkline } from "./ActivitySparkline";
import { TerminalFindOverlay } from "./TerminalFindOverlay";
import { useTerminalFindStore } from "../stores/terminalFindStore";
import { recordRenderDiagnostic } from "./renderDiagnostics";
import { resetWebGL } from "./webglContextPool";
import { refreshRegisteredTerminalViewports } from "./terminalRegistry";
import { AgentModeSwitch, PendingSwitchLine, useAgentBusy, usePendingSwitch } from "../components/AgentModeSwitch";
import { canSwitchAgentMode, requestManagerMove } from "../actions/managerChatMode";
import { openChatHandoff } from "../actions/chatHandoff";
import { openMoveToCloud } from "../actions/cloudHandoff";
import { canMoveToCloud } from "../stores/handoffStore";
import { CloudGlyph } from "../components/CloudGlyph";
import { reclaimTerminalView, useTerminalViewHolder } from "./terminalRuntimeStore";
import { CloudMark } from "../components/CloudGlyph";
import { CloudSessionBar, useHidesTokenUsage } from "../toolbar/chat/CloudSessionBar";
import { isClaudeCloudLinked, useCloudExecution, useCloudExecutionStore } from "../stores/cloudExecutionStore";

// Only a manager in chat mode needs this; loaded on demand, it keeps the
// tile's own module free of image imports (and testable in Node).
// Only when the wterm engine is chosen: it compiles WebAssembly as it loads.
const WtermTile = lazy(() => import("./WtermTile").then((m) => ({ default: m.WtermTile })));
const ChatModeBody = lazy(() => import("./ChatModeBody").then((m) => ({ default: m.ChatModeBody })));
const ClaudeCloudChat = lazy(() => import("../toolbar/chat/ClaudeCloudChat").then((m) => ({ default: m.ClaudeCloudChat })));

/** Files dropped on a terminal, for the record: main names them and decides if it counts. */

function recordFileDrop(terminalId: string, paths: string[], dataTransfer: DataTransfer | null): void {
  const fromFilesPanel = !!dataTransfer && Array.from(dataTransfer.types).includes("application/x-feynest-file");
  void window.feynest.handoff?.droppedFiles(terminalId, paths, fromFilesPanel);
}

interface Props {
  lodMode: TerminalMountMode;
  projectId: string;
  worktreeId: string;
  worktreeName: string;
  worktreePath: string;
  terminal: TerminalData;
  width: number;
  height: number;
}

const TYPE_CONFIG = TERMINAL_TYPE_CONFIG;

function HierarchyBadges({ terminal }: { terminal: TerminalData }) {
  const projects = useProjectStore((s) => s.projects);

  const parentInfo = terminal.parentTerminalId
    ? findTerminalById(projects, terminal.parentTerminalId)
    : null;
  const children = getChildTerminals(projects, terminal.id);

  if (!parentInfo && children.length === 0) return null;

  return (
    <>
      {parentInfo && (
        <button
          className="flex items-center gap-0.5 px-1 py-0.5 rounded text-[10px] text-[var(--text-muted)] hover:text-[var(--text-secondary)] hover:bg-[var(--border)] transition-colors duration-quick shrink-0"
          title={`Started by ${agentNameOf(parentInfo.terminal)}`}
          onMouseDown={(e) => e.stopPropagation()}
          onClick={(e) => {
            e.stopPropagation();
            panToTerminal(parentInfo.terminal.id);
          }}
          style={{ fontFamily: '"Geist Mono", monospace' }}
        >
          <svg width="8" height="8" viewBox="0 0 12 12" fill="none">
            <path
              d="M6 9V3M3 5l3-3 3 3"
              stroke="currentColor"
              strokeWidth="1.5"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          </svg>
          <span className="max-w-[120px] truncate">{agentNameOf(parentInfo.terminal)}</span>
        </button>
      )}
      {children.length > 0 && (
        <button
          className="flex items-center gap-0.5 px-1 py-0.5 rounded text-[10px] text-[var(--text-muted)] hover:text-[var(--text-secondary)] hover:bg-[var(--border)] transition-colors duration-quick shrink-0"
          title={children.map((c) => agentNameOf(c.terminal)).join(", ")}
          onMouseDown={(e) => e.stopPropagation()}
          onClick={(e) => {
            e.stopPropagation();
            panToTerminal(children[0].terminal.id);
          }}
          style={{ fontFamily: '"Geist Mono", monospace' }}
        >
          <svg width="8" height="8" viewBox="0 0 12 12" fill="none">
            <path
              d="M6 2v4M3 4v4M9 4v4"
              stroke="currentColor"
              strokeWidth="1.5"
              strokeLinecap="round"
            />
          </svg>
          {children.length}
        </button>
      )}
    </>
  );
}

function PreviewPane({
  lodMode,
  previewText,
}: {
  lodMode: TerminalMountMode;
  previewText: string;
}) {
  const label = lodMode === "evicted" ? "Fallback" : "Parked";
  const body =
    previewText.trim().length > 0
      ? previewText
      : lodMode === "evicted"
        ? "Live renderer evicted. Showing buffered fallback only."
        : "Live terminal parked offscreen. The real xterm resumes when this tile becomes visible again.";

  return (
    <div
      className="flex-1 min-h-0 overflow-hidden px-1 pb-1"
      style={{ pointerEvents: "none" }}
    >
      <div className="flex h-full min-h-0 flex-col rounded-sm border border-[var(--border)] bg-[color-mix(in_srgb,var(--surface)_78%,transparent)] px-3 py-2">
        <div className="mb-2 flex items-center justify-between gap-2 text-[10px] text-[var(--text-muted)]">
          <span
            className="rounded-full border border-[var(--border)] px-1.5 py-0.5 uppercase tracking-[0.18em]"
            style={{ fontFamily: '"Geist Mono", monospace' }}
          >
            {label}
          </span>
          <span style={{ fontFamily: '"Geist Mono", monospace' }}>
            {lodMode === "evicted"
              ? "preview fallback"
              : "live xterm preserved"}
          </span>
        </div>
        <pre
          className="min-h-0 flex-1 overflow-hidden whitespace-pre-wrap break-words text-[11px] leading-5 text-[var(--text-secondary)]"
          style={{ fontFamily: '"Geist Mono", monospace' }}
        >
          {body}
        </pre>
      </div>
    </div>
  );
}

export function TerminalTile({
  lodMode,
  projectId,
  worktreeId,
  worktreeName,
  worktreePath,
  terminal,
  width,
  height,
}: Props) {
  const [contextMenu, setContextMenu] = useState<{
    x: number;
    y: number;
  } | null>(null);
  const [tagManager, setTagManager] = useState<{
    x: number;
    y: number;
  } | null>(null);
  const [showCopiedToast, setShowCopiedToast] = useState(false);
  // Undoing this agent's turns (T10).
  const turnUndo = useTurnUndo(terminal.id, !!terminal.chatMode);
  // Terminal or Chat: the agent's own, switched here, in its Grid tab or
  // in the manager panel. Cloud sessions stay on their vendor surface.
  const cloudExecution = useCloudExecution(terminal.id);
  const inCloud = cloudExecution !== null;
  const showTerminalLog = useCloudExecutionStore((s) => Boolean(s.showTerminalLog[terminal.id]));
  const showClaudeCloudChat = !terminal.chatMode && isClaudeCloudLinked(cloudExecution) && !showTerminalLog;
  const movesToCloud =
    !terminal.jobSource &&
    canMoveToCloud({
      type: terminal.type,
      inCloud,
      hasCustomAgent: !!terminal.customAgentId,
      hasProfile: !!terminal.profileId,
    });
  const hidesTokenUsage = useHidesTokenUsage(terminal.id);
  const switchable = !inCloud && canSwitchAgentMode(terminal.type, terminal.customAgentId);
  const agentBusy = useAgentBusy(terminal.id, !!terminal.chatMode);
  const pendingSwitch = usePendingSwitch(terminal.id, !!terminal.chatMode, agentBusy);
  // The manager's terminal, shown in the manager panel for now.
  const viewHolder = useTerminalViewHolder(terminal.chatMode || terminal.jobSource ? null : terminal.id);
  const undoState = turnUndo.undoState;
  const editorItems = useEditorItems();
  // Whether agents started for you here may skip approvals (T15.1).
  const projectPath = useProjectStore((s) => s.projects.find((p) => p.id === projectId)?.path ?? null);
  const approvalChoice = usePreferencesStore((s) => (projectPath ? s.agentApprovals[projectPath] : undefined));
  const copiedTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const tileRef = useRef<HTMLDivElement>(null);
  const settledFitTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [containerEl, setContainerEl] = useState<HTMLDivElement | null>(null);
  const containerRef = useCallback((node: HTMLDivElement | null) => {
    setContainerEl(node);
  }, []);
  const pendingFocusFrameRef = useRef<number | null>(null);
  const customTitleInputRef = useRef<HTMLInputElement>(null);
  const copiedNonce = useTerminalRuntimeStore(
    (s) => s.terminals[terminal.id]?.copiedNonce ?? 0,
  );
  const runtimeEpoch = useTerminalRuntimeStore(
    (s) => s.terminals[terminal.id]?.epoch ?? 0,
  );
  const mountNonceRef = useRef(copiedNonce);
  const previewText = useTerminalRuntimeStore(
    (s) => s.terminals[terminal.id]?.previewText ?? "",
  );
  const asleep = useTerminalRuntimeStore(
    (s) => !!s.terminals[terminal.id]?.asleep,
  );
  const [dragOver, setDragOver] = useState(false);
  const agentBodyRef = useRef<HTMLDivElement>(null);
  const [agentBodySize, setAgentBodySize] = useState<{
    width: number;
    height: number;
  } | null>(null);

  const isAgent = terminal.type === "claude" || terminal.type === "codex";
  const useAgentRenderer = false; // TODO: re-enable when agent renderer is ready
  const latestLodModeRef = useRef(lodMode);
  const latestContainerElRef = useRef<HTMLDivElement | null>(containerEl);
  latestLodModeRef.current = lodMode;
  latestContainerElRef.current = containerEl;
  const isSummarizing = useIsSummarizing(terminal.id);
  const sidebarDragActive = useSidebarDragStore((s) => s.active);
  const taskDragActive = useTaskStore((s) => s.dragging !== null);
  const handoffActive = useHandoffDragStore((s) => s.active);
  const handoffSourceId = useHandoffDragStore((s) => s.payload?.sourceTerminalId ?? null);
  const handoffHoveredTerminalId = useHandoffDragStore(
    (s) => s.hoveredTerminalId,
  );
  const isHandoffSource = handoffActive && handoffSourceId === terminal.id;
  const isHandoffTarget =
    handoffActive && handoffHoveredTerminalId === terminal.id;
  const onTask = useTaskOfTerminal(terminal.id);
  // As tasks call it, so two of a kind can be told apart.
  const agentName = useAgentName(terminal.id);
  const gridMode = useWorkdeskViewStore((s) => s.mode === "grid");
  const [taskFlash, setTaskFlash] = useState(false);
  const taskFlashTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const composerAdapter = getComposerAdapter(terminal.type);
  const acceptsTaskDrop = isAgentTerminalType(terminal.type);
  // A past session continued in chat: the tile is the chat (the manager's
  // own chat lives in the panel instead).
  const isManagerTile = useCanvasRegistryStore((s) => s.canvases.some((c) => c.workspaceManagerTerminalId === terminal.id));
  const chatSession = !!terminal.chatMode && !isManagerTile;
  const stopped = useSecretAsks(terminal.id).length > 0;
  const asksYou = useCanvasRequests(terminal.id).length > 0 || stopped;
  const chatNeedsYou = useManagerChatStore((s) => {
    if (!terminal.chatMode) return false;
    const transcript = s.transcripts[terminal.id];
    return !!transcript && (transcript.approvals.length > 0 || transcript.questions.length > 0);
  });
  const zoomedOutTerminalId = useViewportFocusStore(
    (s) => s.zoomedOutTerminalId,
  );
  const fitAllScale = useViewportFocusStore((s) => s.fitAllScale);
  // The answer, not the zoom: the zoom would re-render every tile on every frame of it.
  const isOverviewMode = useCanvasStore(
    (s) =>
      fitAllScale !== null &&
      zoomedOutTerminalId !== null &&
      s.viewport.scale <= fitAllScale * 1.2,
  );
  const liveRuntimeState = useResolvedTerminalRuntimeState(terminal);
  const liveTerminal = {
    ...terminal,
    ...liveRuntimeState,
  };

  const [frozenDims, setFrozenDims] = useState<{
    width: number;
    height: number;
    bgColor: string;
  } | null>(null);

  const t = useT();
  const config = TYPE_CONFIG[terminal.type] ?? {
    color: "#888",
    label: terminal.type,
  };
  const headerContextLabel = getTerminalHeaderContextLabel(
    worktreeName,
    terminal.title,
  );
  const displayedTileName = terminal.customTitle?.trim() || agentName || terminal.title;
  const showHeaderContextLabel =
    worktreeName.trim().length > 0 &&
    Boolean(headerContextLabel) &&
    headerContextLabel.trim().toLowerCase() !== displayedTileName.trim().toLowerCase();
  const openFullScreen = useCallback(() => {
    useViewportFocusStore.getState().setZoomedOutTerminalId(null);
    openNodeFullScreen({ kind: "terminal", id: terminal.id, projectId, worktreeId });
  }, [projectId, terminal.id, worktreeId]);

  const zoomIntoTerminalFromOverview = useCallback(() => {
    openFullScreen();
  }, [openFullScreen]);

  const focusTerminalInOverview = useCallback(() => {
    activateTerminalInScene(projectId, worktreeId, terminal.id);
    useViewportFocusStore.getState().setZoomedOutTerminalId(terminal.id);
  }, [projectId, terminal.id, worktreeId]);

  useEffect(() => {
    // Skip the initial mount — only show the toast when the nonce actually
    // increments after the component is alive.  Without this guard, terminals
    // re-mounted by React Flow's onlyRenderVisibleElements (e.g. after
    // cmd+e zoom-to-fit) would re-flash the "Copied" toast for every
    // terminal that was copied in the past.
    if (copiedNonce === 0 || copiedNonce === mountNonceRef.current) {
      mountNonceRef.current = copiedNonce;
      return;
    }
    mountNonceRef.current = copiedNonce;

    if (copiedTimerRef.current) {
      clearTimeout(copiedTimerRef.current);
    }
    setShowCopiedToast(true);
    copiedTimerRef.current = setTimeout(() => {
      setShowCopiedToast(false);
      copiedTimerRef.current = null;
    }, 1_500);
  }, [copiedNonce]);

  useEffect(
    () => () => {
      if (settledFitTimerRef.current) {
        clearTimeout(settledFitTimerRef.current);
      }
      if (copiedTimerRef.current) {
        clearTimeout(copiedTimerRef.current);
      }
      if (taskFlashTimerRef.current) {
        clearTimeout(taskFlashTimerRef.current);
      }
    },
    [],
  );

  useEffect(
    () => () => {
      recordRenderDiagnostic({
        kind: "terminal_tile_unmount",
        terminalId: terminal.id,
        data: {
          had_container: latestContainerElRef.current !== null,
          lod_mode: latestLodModeRef.current,
          use_agent_renderer: useAgentRenderer,
        },
      });
    },
    [terminal.id, useAgentRenderer],
  );

  // runtimeEpoch is in the deps on purpose. Only attachTerminalContainer
  // ever builds the xterm surface, and paths like applyCanvasSceneToLive
  // (canvasSceneIO.ts) tear every runtime down via destroyAllTerminalRuntimes
  // and build fresh ones — which happens during the boot snapshot restore,
  // right after tiles have already mounted and attached. Without watching
  // the epoch, none of this effect's other deps change, so the tile never
  // re-attaches, no xterm is ever recreated, and the tile stays blank for
  // the rest of the session even though the PTY and scrollback are fine.
  useEffect(() => {
    if (lodMode !== "live" || !containerEl || useAgentRenderer || terminal.minimized) {
      return;
    }

    attachTerminalContainer(terminal.id, containerEl);
    return () => {
      detachTerminalContainer(terminal.id, {
        caller: "TerminalTile.liveEffect",
        detail: {
          container_present: !!containerEl,
          lod_mode: lodMode,
          minimized: !!terminal.minimized,
          use_agent_renderer: useAgentRenderer,
        },
        reason: terminal.minimized
          ? "terminal_tile_minimized"
          : "terminal_tile_live_effect_cleanup",
      });
    };
  }, [lodMode, terminal.id, terminal.minimized, useAgentRenderer, containerEl, runtimeEpoch]);

  // Release WebGL context when a mounted tile scrolls off-viewport or sits
  // inside a hidden layer (e.g. Canvas hidden behind Grid), and reacquire when
  // it becomes visible again.
  useEffect(() => {
    if (
      lodMode !== "live" ||
      !containerEl ||
      useAgentRenderer ||
      terminal.minimized ||
      typeof IntersectionObserver !== "function"
    ) {
      return;
    }

    const observer = new IntersectionObserver(
      (entries) => {
        const entry = entries[entries.length - 1];
        if (!entry) return;
        setTerminalRuntimeVisibility(terminal.id, entry.isIntersecting);
      },
      { threshold: 0 },
    );
    observer.observe(containerEl);
    return () => {
      observer.disconnect();
    };
  }, [lodMode, terminal.id, terminal.minimized, useAgentRenderer, containerEl, runtimeEpoch]);

  useEffect(() => {
    if (!useAgentRenderer) return;
    const el = agentBodyRef.current;
    if (!el) return;
    let rafId = 0;
    const observer = new ResizeObserver(([entry]) => {
      if (!entry) return;
      cancelAnimationFrame(rafId);
      rafId = requestAnimationFrame(() => {
        setAgentBodySize({
          width: entry.contentRect.width,
          height: entry.contentRect.height,
        });
      });
    });
    observer.observe(el);
    return () => {
      cancelAnimationFrame(rafId);
      observer.disconnect();
    };
  }, [useAgentRenderer]);

  useEffect(() => {
    if (terminal.minimized || lodMode !== "live") return;
    if (useAgentRenderer) return;
    if (isAgent && sidebarDragActive) return;

    const frame = requestAnimationFrame(() => {
      fitTerminalRuntime(terminal.id);
    });

    return () => cancelAnimationFrame(frame);
  }, [
    height,
    isAgent,
    lodMode,
    sidebarDragActive,
    terminal.id,
    terminal.minimized,
    useAgentRenderer,
    width,
  ]);

  useEffect(() => {
    const tile = tileRef.current;
    if (!tile) return;

    const handleTransitionEnd = (event: TransitionEvent) => {
      if (event.target !== tile) return;
      if (event.propertyName !== "width" && event.propertyName !== "height") {
        return;
      }
      if (terminal.minimized || lodMode !== "live") return;
      if (useAgentRenderer) return;
      if (isAgent && useSidebarDragStore.getState().active) return;

      requestAnimationFrame(() => {
        fitTerminalRuntime(terminal.id);
      });
    };

    tile.addEventListener("transitionend", handleTransitionEnd);
    return () => {
      tile.removeEventListener("transitionend", handleTransitionEnd);
    };
  }, [isAgent, lodMode, terminal.id, terminal.minimized, useAgentRenderer]);

  useEffect(() => {
    if (!containerEl) return;

    const scheduleSettledFit = () => {
      if (settledFitTimerRef.current) {
        clearTimeout(settledFitTimerRef.current);
      }

      settledFitTimerRef.current = setTimeout(() => {
        settledFitTimerRef.current = null;
        if (terminal.minimized || lodMode !== "live") return;
        if (useAgentRenderer) return;
        if (isAgent && useSidebarDragStore.getState().active) return;

        requestAnimationFrame(() => {
          fitTerminalRuntime(terminal.id);
        });
      }, 120);
    };

    const observer = new ResizeObserver(() => {
      scheduleSettledFit();
    });

    observer.observe(containerEl);
    return () => {
      observer.disconnect();
      if (settledFitTimerRef.current) {
        clearTimeout(settledFitTimerRef.current);
        settledFitTimerRef.current = null;
      }
    };
  }, [
    containerEl,
    isAgent,
    lodMode,
    terminal.id,
    terminal.minimized,
    useAgentRenderer,
  ]);

  useEffect(() => {
    if (!isAgent || !sidebarDragActive) {
      setFrozenDims(null);
      return;
    }
    if (!containerEl) return;

    const bgColor =
      getTerminalRuntime(terminal.id)?.xterm?.options.theme?.background ??
      "#1e1e1e";

    setFrozenDims({
      width: containerEl.offsetWidth,
      height: containerEl.offsetHeight,
      bgColor,
    });
  }, [isAgent, sidebarDragActive, terminal.id, containerEl]);

  const composerEnabled = usePreferencesStore((s) => s.composerEnabled);
  const activityHeatmapEnabled = usePreferencesStore(
    (s) => s.activityHeatmapEnabled,
  );
  const terminalRenderer = usePreferencesStore((s) => s.terminalRenderer);
  const terminalEngine = usePreferencesStore((s) => s.terminalEngine);
  const focusLiveTerminal = useCallback(() => {
    const tile = tileRef.current;
    if (!tile || tile.getClientRects().length === 0) {
      return false;
    }

    if (!focusTerminalRuntime(terminal.id)) {
      return false;
    }

    return tile.contains(document.activeElement);
  }, [terminal.id]);

  const scheduleXtermFocus = useCallback(() => {
    scheduleTerminalFocus(focusLiveTerminal, pendingFocusFrameRef);
  }, [focusLiveTerminal]);

  useEffect(() => {
    const adapter = getComposerAdapter(terminal.type);
    const shouldFocusXterm =
      lodMode === "live" && terminal.focused && (!adapter || !composerEnabled);

    if (terminal.focused && lodMode === "live") {
      touchTerminalRuntime(terminal.id);
    }
    // A sleeping agent starts as its tile is focused, so it's up by the time
    // the person types (what they type meanwhile is kept for it).
    if (terminal.focused && asleep) wakeTerminalRuntime(terminal.id);

    if (shouldFocusXterm) {
      scheduleXtermFocus();
    } else {
      cancelScheduledTerminalFocus(pendingFocusFrameRef);
      blurTerminalRuntime(terminal.id);
    }
  }, [
    asleep,
    composerEnabled,
    lodMode,
    scheduleXtermFocus,
    terminal.focused,
    terminal.id,
    terminal.type,
  ]);

  useEffect(() => {
    const handler = (e: Event) => {
      const detail = (e as CustomEvent).detail;
      if (detail === terminal.id) {
        scheduleXtermFocus();
      }
    };
    window.addEventListener("feynest:focus-xterm", handler);
    return () => window.removeEventListener("feynest:focus-xterm", handler);
  }, [scheduleXtermFocus, terminal.id]);

  useEffect(
    () => () => {
      cancelScheduledTerminalFocus(pendingFocusFrameRef);
    },
    [],
  );

  useEffect(() => {
    if (!containerEl || lodMode !== "live") return;

    // Overview-mode click handling: tile clicks focus, double-click zooms
    // back into normal mode. Bypasses xterm entirely.
    const overview = (e: MouseEvent) => {
      if (!isOverviewMode) return;
      if (
        e.type !== "mousedown" &&
        e.type !== "mouseup" &&
        e.type !== "click" &&
        e.type !== "dblclick"
      ) return;
      e.stopPropagation();
      e.preventDefault();
      if (e.type === "click" && e.detail === 1) focusTerminalInOverview();
      else if (e.type === "dblclick") zoomIntoTerminalFromOverview();
    };

    // Stop mousedown from bubbling past containerEl so it never starts a
    // canvas pan — every click inside terminal content would otherwise
    // fight xterm's selection.
    const stopMouseDownBubble = (e: MouseEvent) => e.stopPropagation();

    const overviewTypes = ["mousedown", "mouseup", "click", "dblclick"] as const;
    for (const type of overviewTypes) {
      containerEl.addEventListener(type, overview, true);
    }
    containerEl.addEventListener("mousedown", stopMouseDownBubble);

    return () => {
      for (const type of overviewTypes) {
        containerEl.removeEventListener(type, overview, true);
      }
      containerEl.removeEventListener("mousedown", stopMouseDownBubble);
    };
  }, [
    containerEl,
    focusTerminalInOverview,
    isOverviewMode,
    lodMode,
    zoomIntoTerminalFromOverview,
  ]);

  const flashTaskAccept = useCallback(() => {
    setTaskFlash(true);
    if (taskFlashTimerRef.current) clearTimeout(taskFlashTimerRef.current);
    taskFlashTimerRef.current = setTimeout(() => {
      setTaskFlash(false);
      taskFlashTimerRef.current = null;
    }, 350);
  }, []);

  const handleTaskDropPayload = useCallback(
    async (id: string) => {
      const task = taskById(id);
      if (!task) return;
      activateTerminalInScene(projectId, worktreeId, terminal.id);
      const given = await handOver(task, terminal.id);
      if (given === "done") flashTaskAccept();
      // It's doing something else: queue it, or stop that.
      else if (given === "busy") {
        useNotificationStore.getState().notify("info", t.tb.busy(agentName ?? terminal.title), undefined, undefined, {
          sticky: true,
          actions: [
            { label: t.tb.queue, run: () => void handOver(task, terminal.id, { how: "queue" }) },
            { label: t.tb.interrupt, run: () => void handOver(task, terminal.id, { how: "interrupt" }) },
          ],
        });
      }
    },
    [flashTaskAccept, projectId, t, terminal.id, agentName, terminal.title, worktreeId],
  );

  // Intercept drag events on the xterm container in the capture phase so they
  // are not swallowed by xterm's own handlers.
  useEffect(() => {
    const container = containerEl;
    if (!container || lodMode !== "live") return;

    const isTaskDrag = (e: DragEvent) =>
      !!e.dataTransfer &&
      Array.from(e.dataTransfer.types).includes(
        "application/x-feynest-task",
      );

    const onDragOver = (e: DragEvent) => {
      if (isTaskDrag(e) && !acceptsTaskDrop) return;
      e.preventDefault();
      e.stopPropagation();
      if (e.dataTransfer) e.dataTransfer.dropEffect = "copy";
      setDragOver(true);
    };

    const onDragLeave = (e: DragEvent) => {
      e.stopPropagation();
      setDragOver(false);
    };

    const onDrop = (e: DragEvent) => {
      if (isTaskDrag(e)) {
        if (!acceptsTaskDrop) return;
        e.preventDefault();
        e.stopPropagation();
        setDragOver(false);
        const raw = e.dataTransfer?.getData("application/x-feynest-task");
        if (raw) void handleTaskDropPayload(raw);
        return;
      }

      e.preventDefault();
      e.stopPropagation();
      setDragOver(false);

      const rawPath = e.dataTransfer?.getData("text/plain");
      if (!rawPath) return;

      const ptyId = getTerminalPtyId(terminal.id);
      if (ptyId === null) return;

      const paths = rawPath.split("\n").filter(Boolean);
      const escaped = paths.map(shellEscapePath).join(" ");
      window.feynest.terminal.input(ptyId, " " + escaped);
      recordFileDrop(terminal.id, paths, e.dataTransfer);
      activateTerminalInScene(projectId, worktreeId, terminal.id);
    };

    container.addEventListener("dragover", onDragOver, true);
    container.addEventListener("dragleave", onDragLeave, true);
    container.addEventListener("drop", onDrop, true);

    return () => {
      container.removeEventListener("dragover", onDragOver, true);
      container.removeEventListener("dragleave", onDragLeave, true);
      container.removeEventListener("drop", onDrop, true);
    };
  }, [
    containerEl,
    lodMode,
    projectId,
    terminal.id,
    worktreeId,
    acceptsTaskDrop,
    handleTaskDropPayload,
  ]);

  // Handoffs (SHR-62): a paste into the terminal itself, not its find box;
  // main reads the clipboard and records it only for an agent terminal.
  const handleTerminalPaste = useCallback(
    (e: React.ClipboardEvent) => {
      if (!(e.target instanceof Element) || !e.target.closest(".tc-xterm-host, .tc-wterm-host")) return;
      void window.feynest.handoff?.pasted(terminal.id);
    },
    [terminal.id],
  );
  const handleTerminalCopy = useCallback(
    (e: React.ClipboardEvent) => {
      if (!(e.target instanceof Element) || !e.target.closest(".tc-xterm-host, .tc-wterm-host")) return;
      // The terminal writes the clipboard while this event is handled.
      setTimeout(() => void window.feynest.handoff?.copied(`terminal:${terminal.id}`), 50);
    },
    [terminal.id],
  );

  const handleClose = useCallback(() => {
    closeTerminalInScene(projectId, worktreeId, terminal.id);
  }, [projectId, terminal.id, worktreeId]);

  const handleOpenFind = useCallback(() => {
    // Capture the xterm selection BEFORE activation — focus changes
    // triggered by activateTerminalInScene can drop the selection, which
    // would break "select text → click magnifier → search box prefilled".
    const selection = getTerminalRuntime(terminal.id)?.xterm?.getSelection() ?? "";
    activateTerminalInScene(projectId, worktreeId, terminal.id, {
      focusInput: false,
    });
    useTerminalFindStore.getState().openFor(terminal.id, selection);
  }, [projectId, terminal.id, worktreeId]);

  const isTaskDragEvent = (e: React.DragEvent) =>
    Array.from(e.dataTransfer.types).includes("application/x-feynest-task");

  const handleTileDragOver = useCallback(
    (e: React.DragEvent) => {
      if (isTaskDragEvent(e) && !acceptsTaskDrop) return;
      e.preventDefault();
      e.stopPropagation();
      e.dataTransfer.dropEffect = "copy";
      setDragOver(true);
    },
    [acceptsTaskDrop],
  );

  const handleTileDragLeave = useCallback((e: React.DragEvent) => {
    e.stopPropagation();
    setDragOver(false);
  }, []);

  const handleTileDrop = useCallback(
    (e: React.DragEvent) => {
      if (isTaskDragEvent(e)) {
        if (!acceptsTaskDrop) return;
        e.preventDefault();
        e.stopPropagation();
        setDragOver(false);
        const raw = e.dataTransfer.getData("application/x-feynest-task");
        if (raw) void handleTaskDropPayload(raw);
        return;
      }

      e.preventDefault();
      e.stopPropagation();
      setDragOver(false);

      const rawPath = e.dataTransfer.getData("text/plain");
      if (!rawPath) return;

      const ptyId = getTerminalPtyId(terminal.id);
      if (ptyId === null) return;

      const paths = rawPath.split("\n").filter(Boolean);
      const escaped = paths.map(shellEscapePath).join(" ");
      window.feynest.terminal.input(ptyId, " " + escaped);
      recordFileDrop(terminal.id, paths, e.dataTransfer);
      activateTerminalInScene(projectId, worktreeId, terminal.id);
    },
    [
      acceptsTaskDrop,
      handleTaskDropPayload,
      projectId,
      terminal.id,
      worktreeId,
    ],
  );

  return (
    <div
      ref={tileRef}
      data-focused={terminal.focused ? "true" : undefined}
      data-drag-over={dragOver ? "true" : undefined}
      data-task-flash={taskFlash ? "true" : undefined}
      data-receptive={
        taskDragActive && acceptsTaskDrop && !dragOver && !taskFlash
          ? "true"
          : undefined
      }
      data-overview={isOverviewMode ? "true" : undefined}
      data-needs-you={chatNeedsYou || asksYou ? "true" : undefined}
      data-handoff-terminal-id={terminal.id}
      data-handoff-source={isHandoffSource ? "true" : undefined}
      data-handoff-target={isHandoffTarget ? "true" : undefined}
      data-record-node={`terminal:${terminal.id}`}
      onPasteCapture={handleTerminalPaste}
      onCopyCapture={handleTerminalCopy}
      onDragOver={handleTileDragOver}
      onDragLeave={handleTileDragLeave}
      onDrop={handleTileDrop}
      className="terminal-tile border border-[var(--divider-strong)] bg-[var(--surface-pane)] overflow-hidden flex flex-col h-full w-full"
      style={{
        width: width,
        height: terminal.minimized ? "auto" : height,
        borderRadius: "var(--radius-tile)",
        cornerShape: "squircle",
        boxShadow: "var(--shadow-elev-1)",
        outline: "none",
      } as React.CSSProperties}
      onClick={(e) => {
        e.stopPropagation();
        if (isOverviewMode) {
          focusTerminalInOverview();
          return;
        }
        activateTerminalInScene(projectId, worktreeId, terminal.id, {
          focusInput: false,
        });
      }}
      onDoubleClick={(e) => {
        e.stopPropagation();
        if (!isOverviewMode) return;
        zoomIntoTerminalFromOverview();
      }}
      onMouseEnter={() => {
        window.dispatchEvent(
          new CustomEvent("feynest:terminal-hover", { detail: terminal.id }),
        );
      }}
      onMouseLeave={() => {
        window.dispatchEvent(
          new CustomEvent("feynest:terminal-hover", { detail: null }),
        );
      }}
      onWheel={(e) => e.stopPropagation()}
    >
      <div
        className="tc-tile-header @container relative flex h-[var(--tile-header-height)] items-center gap-1.5 px-3 select-none shrink-0"
        onContextMenu={(e) => {
          e.preventDefault();
          e.stopPropagation();
          setContextMenu({ x: e.clientX, y: e.clientY });
        }}
        onDoubleClick={(e) => {
          e.stopPropagation();
          openFullScreen();
        }}
      >
        {terminal.origin !== "agent" && (
          <div
            className="w-[3px] h-3 rounded-full shrink-0"
            style={{ background: "var(--amber)", opacity: 0.7 }}
          />
        )}
        <span
          className="shrink-0 whitespace-nowrap text-[11px] font-medium"
          style={{ color: config.color, fontFamily: '"Geist Mono", monospace' }}
        >
          {config.label}
        </span>
        <CloudMark terminalId={terminal.id} />
        <HierarchyBadges terminal={terminal} />
        <BypassBadge terminal={terminal} />
        {!hidesTokenUsage && <TerminalContextChip terminal={terminal} projectId={projectId} worktreeId={worktreeId} responsive="tile" />}
        {showHeaderContextLabel && (
          <span
            className="min-w-0 max-w-[140px] truncate text-[11px] text-[var(--text-muted)] hover:text-[var(--text-secondary)] hover:bg-[var(--border)] rounded px-1 py-0.5 transition-colors duration-quick cursor-pointer @max-[480px]:hidden"
            style={{ fontFamily: '"Geist Mono", monospace' }}
            title={headerContextLabel}
            onMouseDown={(e) => e.stopPropagation()}
            onClick={(e) => {
              e.stopPropagation();
              focusWorktreeInScene(projectId, worktreeId);
              panToWorktree(projectId, worktreeId, { enterOverview: true });
              // Its folder's files, unfolded in the navigator.
              openFolderPlace("files", worktreePath);
            }}
          >
            {headerContextLabel}
          </span>
        )}
        <TerminalNameBox
          terminal={terminal}
          projectId={projectId}
          worktreeId={worktreeId}
          name={agentName}
          summarizing={isSummarizing}
          // In Grid the tab's own name box takes the rename shortcut.
          listenForRename={!gridMode}
          className="min-w-[60px]"
          beforeEdit={() => {
            if (!isOverviewMode) return false;
            zoomIntoTerminalFromOverview();
            return true;
          }}
        />
        {activityHeatmapEnabled && (
          <span className="shrink-0 @max-[480px]:hidden">
            <ActivitySparkline terminalId={terminal.id} />
          </span>
        )}
        <div className="ml-auto flex shrink-0 items-center gap-0.5">
          {!terminal.chatMode && !terminal.jobSource && !terminal.minimized && (
            <span className="shrink-0 @max-[450px]:hidden">
              <StartedWithMemory terminalId={terminal.id} variant="tile" />
            </span>
          )}
          {switchable && !terminal.minimized && (
            <AgentModeSwitch terminalId={terminal.id} type={terminal.type} customAgentId={terminal.customAgentId} chatMode={!!terminal.chatMode} busy={agentBusy} size="tile" />
          )}
          {movesToCloud && !terminal.minimized && (
            <button
              type="button"
              className="tc-tile-action text-[var(--text-muted)] hover:text-[var(--text-primary)] p-1 rounded-md hover:bg-[var(--border)] @max-[450px]:hidden"
              title={t.handoff_move}
              aria-label={t.handoff_move}
              onMouseDown={(e) => e.stopPropagation()}
              onClick={(e) => {
                e.stopPropagation();
                openMoveToCloud(terminal.id, agentName ?? terminal.title);
              }}
            >
              <CloudGlyph size={12} />
            </button>
          )}
          {(undoState.kind === "ready" || undoState.kind === "running") && !terminal.minimized && (
            <button
              type="button"
              className="tc-tile-action text-[var(--text-muted)] hover:text-[var(--text-primary)] p-1 rounded-md hover:bg-[var(--border)] disabled:opacity-40 disabled:hover:bg-transparent"
              title={undoState.kind === "running" ? t["turnUndo.buttonRunning"] : t["turnUndo.button"]}
              aria-label={t["turnUndo.button"]}
              disabled={undoState.kind === "running"}
              data-visible={undoState.kind === "ready" ? "always" : undefined}
              onMouseDown={(e) => e.stopPropagation()}
              onClick={(e) => {
                e.stopPropagation();
                turnUndo.undoLast();
              }}
            >
              <Undo2 size={10} strokeWidth={1.6} aria-hidden="true" />
            </button>
          )}
          {terminal.minimized && (
            <button
              type="button"
              className="tc-tile-action text-[var(--text-muted)] hover:text-[var(--text-primary)] p-1 rounded-md hover:bg-[var(--border)]"
              data-pinned="true"
              title={t.tile_restore}
              aria-label={t.tile_restore}
              onMouseDown={(e) => e.stopPropagation()}
              onClick={(e) => {
                e.stopPropagation();
                toggleTerminalMinimizeInScene(projectId, worktreeId, terminal.id);
              }}
            >
              <svg width="10" height="10" viewBox="0 0 10 10" fill="none" aria-hidden="true">
                <rect x="2" y="2" width="6" height="6" stroke="currentColor" strokeWidth="1.2" rx="0.5" />
              </svg>
            </button>
          )}
          <button
            type="button"
            className="tc-tile-action text-[var(--text-muted)] hover:text-[var(--text-primary)] p-1 rounded-md hover:bg-[var(--border)]"
            data-visible="always"
            data-tile-fullscreen=""
            aria-label={t.tile_open_full_screen}
            title={t.tile_open_full_screen_hint}
            onMouseDown={(e) => e.stopPropagation()}
            onDoubleClick={(e) => e.stopPropagation()}
            onClick={(e) => {
              e.stopPropagation();
              openFullScreen();
            }}
          >
            <Maximize2 size={10} strokeWidth={1.8} aria-hidden="true" />
          </button>
          <button
            type="button"
            className="tc-tile-action text-[var(--text-muted)] hover:text-[var(--text-primary)] p-1 rounded-md hover:bg-[var(--border)]"
            data-visible="always"
            data-tile-menu=""
            title={t.chat_tile_more}
            aria-label={t.chat_tile_more}
            aria-haspopup="menu"
            onMouseDown={(e) => e.stopPropagation()}
            onDoubleClick={(e) => e.stopPropagation()}
            onClick={(e) => {
              e.stopPropagation();
              const rect = e.currentTarget.getBoundingClientRect();
              setContextMenu({ x: rect.left, y: rect.bottom + 4 });
            }}
          >
            <svg width="10" height="10" viewBox="0 0 10 10" fill="currentColor" aria-hidden="true">
              <circle cx="5" cy="1.8" r="0.95" />
              <circle cx="5" cy="5" r="0.95" />
              <circle cx="5" cy="8.2" r="0.95" />
            </svg>
          </button>
          <button
            type="button"
            className="tc-tile-action text-[var(--text-muted)] hover:text-[var(--red)] p-1 rounded-md hover:bg-[var(--border)]"
            data-visible="always"
            data-tile-close=""
            title={t.close}
            aria-label={t.close}
            onMouseDown={(e) => e.stopPropagation()}
            onDoubleClick={(e) => e.stopPropagation()}
            onClick={(e) => {
              e.stopPropagation();
              handleClose();
            }}
          >
            <svg width="10" height="10" viewBox="0 0 10 10" fill="none" aria-hidden="true">
              <path
                d="M2.5 2.5L7.5 7.5M7.5 2.5L2.5 7.5"
                stroke="currentColor"
                strokeWidth="1.2"
                strokeLinecap="round"
              />
            </svg>
          </button>
        </div>
      </div>

      {onTask && (
        <div className="shrink-0 flex items-center px-3 pb-1.5 -mt-1">
          <button
            type="button"
            className="group/badge inline-flex items-center gap-1 max-w-[220px] px-1.5 py-0.5 rounded-sm text-[11px] leading-none cursor-pointer bg-[var(--accent)]/10 text-[var(--text-primary)] border border-[var(--accent)]/25 hover:border-[var(--accent)]/45 transition-colors duration-quick"
            title={onTask.title}
            onMouseDown={(e) => e.stopPropagation()}
            onClick={(e) => {
              e.stopPropagation();
              openTask(onTask.id);
            }}
          >
            <span className="shrink-0">{`T-${onTask.n}`}</span>
            <span className="truncate">{onTask.title}</span>
          </button>
        </div>
      )}

      {/* In a chat it's a card above the message box. */}
      {!terminal.chatMode && !showClaudeCloudChat && !terminal.minimized && <CanvasAskStrip terminalId={terminal.id} />}
      {!terminal.chatMode && !showClaudeCloudChat && !terminal.minimized && <SecretAskStrip terminalId={terminal.id} />}
      {!terminal.chatMode && !showClaudeCloudChat && !terminal.minimized && <CloudSessionBar terminalId={terminal.id} />}

      {pendingSwitch && !terminal.minimized && (
        <PendingSwitchLine terminalId={terminal.id} className="shrink-0 border-b border-[var(--border)] px-2.5 py-1 nopan" />
      )}

      {terminal.jobSource ? (
        !terminal.minimized && <JobOutputTile source={terminal.jobSource} />
      ) : showClaudeCloudChat ? (
        !terminal.minimized && (
          <Suspense fallback={null}>
            <ClaudeCloudChat terminalId={terminal.id} compact />
          </Suspense>
        )
      ) : terminal.chatMode ? (
        // Chat mode starts no process: the manager's tile points to the
        // docked chat; a continued session's tile is the chat itself.
        !terminal.minimized && (
          <Suspense fallback={null}>
            <ChatModeBody terminalId={terminal.id} agent={terminal.type} title={terminal.customTitle?.trim() || terminal.title} place={headerContextLabel} />
          </Suspense>
        )
      ) : useAgentRenderer ? (
        <div
          ref={agentBodyRef}
          className={
            terminal.minimized
              ? "relative nopan nodrag nowheel"
              : "flex-1 min-h-0 relative nopan nodrag nowheel"
          }
          style={{
            height: terminal.minimized ? 0 : undefined,
            overflow: "hidden",
          }}
        >
          {!terminal.minimized && agentBodySize && (
            <AgentRenderer
              terminalId={terminal.id}
              sessionId={terminal.id}
              resumeSessionId={liveTerminal.sessionId}
              projectId={projectId}
              worktreeId={worktreeId}
              cwd={worktreePath}
              width={agentBodySize.width}
              height={agentBodySize.height}
            />
          )}
        </div>
      ) : lodMode === "live" ? (
        terminalEngine === "wterm" ? (
          <div
            className={
              terminal.minimized
                ? "relative nopan nodrag nowheel"
                : "flex-1 min-h-0 relative nopan nodrag nowheel"
            }
            style={{
              height: terminal.minimized ? 0 : undefined,
              overflow: "hidden",
            }}
          >
            <Suspense fallback={null}>
              <WtermTile terminal={liveTerminal} />
            </Suspense>
          </div>
        ) : (
        <div
          className={
            terminal.minimized
              ? "relative nopan nodrag nowheel"
              : "flex-1 min-h-0 relative nopan nodrag nowheel"
          }
          style={{
            height: terminal.minimized ? 0 : undefined,
            overflow: "hidden",
            backgroundColor: frozenDims?.bgColor,
          }}
        >
          <div
            ref={containerRef}
            className={
              frozenDims
                ? "absolute tc-xterm-host nopan nodrag nowheel"
                : "absolute inset-0 tc-xterm-host nopan nodrag nowheel"
            }
            style={{
              padding: 0,
              overflow: "hidden",
              ...(frozenDims
                ? {
                    top: 0,
                    left: 0,
                    width: frozenDims.width,
                    height: frozenDims.height,
                  }
                : undefined),
            }}
            onClick={(e) => {
              if (isOverviewMode) {
                e.stopPropagation();
                focusTerminalInOverview();
                return;
              }
              const adapter = getComposerAdapter(terminal.type);
              if (
                !adapter ||
                adapter.inputMode === "type" ||
                !composerEnabled
              ) {
                scheduleXtermFocus();
              } else {
                window.dispatchEvent(
                  new CustomEvent("feynest:focus-composer"),
                );
              }
            }}
          />
          <TerminalFindOverlay terminalId={terminal.id} />
          {asleep && !terminal.minimized && (
            <button
              type="button"
              className="tc-asleep-chip nodrag absolute right-2 bottom-2 z-[5]"
              title={t.terminal_asleep_hint}
              aria-label={`${t.terminal_asleep}. ${t.terminal_asleep_hint}`}
              onMouseDown={(e) => e.stopPropagation()}
              onClick={(e) => {
                e.stopPropagation();
                wakeTerminalRuntime(terminal.id);
              }}
            >
              <svg width="11" height="11" viewBox="0 0 16 16" aria-hidden="true">
                <path d="M13.5 10.2A5.8 5.8 0 0 1 5.8 2.5a5.8 5.8 0 1 0 7.7 7.7Z" fill="currentColor" />
              </svg>
              {t.terminal_asleep}
            </button>
          )}
          {viewHolder === "panel" && !terminal.minimized && (
            // Its live terminal is in the manager panel; one place draws it at a time.
            <div className="absolute inset-0 z-10 flex flex-col items-center justify-center gap-2.5 bg-[var(--bg)] px-6 text-center">
              <div className="text-[13px] text-[var(--text-primary)]">{t.term_shown_in_panel}</div>
              <button
                type="button"
                className="nodrag tc-rail-btn h-7 border border-[var(--border)] px-2.5 text-[12px] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                onMouseDown={(e) => e.stopPropagation()}
                onClick={(e) => {
                  e.stopPropagation();
                  reclaimTerminalView(terminal.id);
                }}
              >
                {t.term_show_here}
              </button>
            </div>
          )}
        </div>
        )
      ) : (
        <div
          className={terminal.minimized ? "" : "flex-1 min-h-0"}
          style={{
            height: terminal.minimized ? 0 : undefined,
            overflow: "hidden",
          }}
        >
          {!terminal.minimized && (
            <PreviewPane lodMode={lodMode} previewText={previewText} />
          )}
        </div>
      )}

      {showCopiedToast && (
        <div className="tc-enter-pop absolute left-1/2 bottom-3 -translate-x-1/2 px-3 py-1 rounded-md bg-[var(--surface)] text-[var(--text-primary)] text-xs font-medium shadow-lg border border-[var(--border)] pointer-events-none z-10">
          {t.terminal_copied}
        </div>
      )}

      {contextMenu &&
        createPortal(
          <ContextMenu
            x={contextMenu.x}
            y={contextMenu.y}
            items={[
              ...(switchable
                ? [
                    terminal.chatMode
                      ? { label: t.agent_switch_to_terminal, onClick: () => requestManagerMove(terminal.id, "terminal", agentBusy) }
                      : { label: t.agent_switch_to_chat, onClick: () => requestManagerMove(terminal.id, "chat", agentBusy) },
                    ...(chatSession ? [] : [{ type: "separator" as const }]),
                  ]
                : []),
              {
                label: t.tile_open_full_screen,
                onClick: openFullScreen,
              },
              {
                label: terminal.minimized ? t.tile_restore : t.tile_minimize,
                onClick: () =>
                  toggleTerminalMinimizeInScene(projectId, worktreeId, terminal.id),
              },
              ...(!useAgentRenderer && lodMode === "live" && !terminal.minimized && !terminal.chatMode
                ? [
                    {
                      label: t.shortcut_open_terminal_find,
                      onClick: handleOpenFind,
                    },
                  ]
                : []),
              ...(chatSession
                ? [
                    { type: "separator" as const },
                    {
                      label: `Increase text size (${usePreferencesStore.getState().chatFontScale}%)`,
                      onClick: () => usePreferencesStore.getState().stepChatFontScale("in"),
                    },
                    {
                      label: "Decrease text size",
                      onClick: () => usePreferencesStore.getState().stepChatFontScale("out"),
                    },
                    ...(usePreferencesStore.getState().chatFontScale !== 100
                      ? [
                          {
                            label: "Reset text size (100%)",
                            onClick: () => usePreferencesStore.getState().resetChatFontScale(),
                          },
                        ]
                      : []),
                    { type: "separator" as const },
                  ]
                : []),
              ...(isAgentTerminalType(terminal.type)
                ? [
                    {
                      label: "Continue in another harness…",
                      onClick: () => openChatHandoff(terminal.id, "manual"),
                    },
                  ]
                : []),
              ...(movesToCloud
                ? [{ label: t.handoff_move, onClick: () => openMoveToCloud(terminal.id, agentName ?? terminal.title) }]
                : []),
              ...(acceptsTaskDrop && !onTask ? [{ label: t.tb.trackChat, onClick: () => trackChat(terminal.id) }] : []),
              {
                label: t.stash_terminal,
                onClick: () =>
                  stashTerminalInScene(projectId, worktreeId, terminal.id),
              },
              {
                label: "Tags…",
                onClick: () =>
                  setTagManager({ x: contextMenu.x, y: contextMenu.y }),
              },
              ...turnUndo.menuItems,
              ...(projectPath && approvalChoice && hasBypassArgs(terminal.type)
                ? [
                    {
                      label: approvalChoice === "bypass" ? t["agentApproval.menuAsk"] : t["agentApproval.menuAllow"],
                      onClick: () => {
                        const next = approvalChoice === "bypass" ? "ask" : "bypass";
                        usePreferencesStore.getState().setAgentApproval(projectPath, next);
                        useNotificationStore
                          .getState()
                          .notify("info", next === "bypass" ? t["agentApproval.nowAllowed"] : t["agentApproval.nowAsk"]);
                      },
                    },
                  ]
                : []),
              ...(() => {
                const items = editorItems({ path: worktreePath });
                return items.length ? [{ type: "separator" as const }, ...items] : [];
              })(),
              ...(terminalRenderer === "webgl"
                ? [
                    { type: "separator" as const },
                    {
                      label: t["palette.cmd.refresh_terminal_rendering"],
                      onClick: () => {
                        resetWebGL(
                          terminal.id,
                          "terminal_context_menu_refresh_rendering",
                        );
                        refreshRegisteredTerminalViewports(terminal.id);
                      },
                    },
                  ]
                : []),
              ...((terminal.type === "claude" || terminal.type === "codex") &&
              liveTerminal.sessionId
                ? [
                    {
                      label: t.summarize_terminal,
                      onClick: () =>
                        requestSummary(
                          projectId,
                          worktreeId,
                          worktreePath,
                          liveTerminal,
                          usePreferencesStore.getState().summaryCli,
                        ),
                    },
                  ]
                : []),
            ]}
            onClose={() => setContextMenu(null)}
          />,
          document.body,
        )}

      {turnUndo.dialog}

      {tagManager &&
        createPortal(
          <TagManager
            projectId={projectId}
            worktreeId={worktreeId}
            terminalId={terminal.id}
            clientX={tagManager.x}
            clientY={tagManager.y}
            onClose={() => setTagManager(null)}
          />,
          document.body,
        )}
    </div>
  );
}
