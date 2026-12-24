import { useFileTileStore } from "../stores/fileTileStore";
import { useBrowserCardStore } from "../stores/browserCardStore";
import { SidebarGlyph } from "./ChatList";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";

import { AssignMenu } from "./AssignMenu";

import { TerminalConversation } from "./TerminalConversation";
import { SessionReader } from "./SessionReader";
import { findTerminal } from "../actions/terminalLookup";
import { removeManager, seatManager, startManager, useManagerSetupStore } from "../actions/managerSeat";
import { openChatHandoff } from "../actions/chatHandoff";
import { FailureCard } from "./chat/FailureCard";
import { RetryLine } from "./chat/RecoveryControls";
import { confirmAsync } from "../components/ui/confirmAsync";
import { useProjectStore } from "../stores/projectStore";
import { useTerminalRuntimeStore } from "../terminal/terminalRuntimeStore";
import {
  ConversationBody,
  PeekLine,
  useManagerConversation,
} from "./ProjectChatPanel";
import type { ManagerSessionRow } from "../../shared/manager-role";
import { useCanvasRegistryStore } from "../stores/canvasRegistryStore";
import { waitForTerminalReady } from "../actions/sceneConnectionActions";
import { getLivePtyId } from "../actions/terminalLookup";
import { useNotificationStore } from "../stores/notificationStore";
import { flyToBounds } from "../utils/panToTerminal";
import { PILL_GLASS, useComposerBottomOffset } from "./pillChrome";
import { useLiveTree } from "./LiveSessions";
import { useTaskOfTerminal } from "../tasks/taskStore";
import { LimitCard, PlanCard, UsageMeter, useQueue, useQueueSender } from "./chat/LongRunning";
import { ComposerDock, dockPlaceholder } from "./chat/ComposerDock";
import { NeedsYou } from "./chat/NeedsYou";
import { useDockAsks } from "./chat/useDockAsks";
import { OrchestrationBar } from "./chat/OrchestrationBar";
import { needsYouView } from "./chat/dockModel";
import { useAskStore } from "../stores/askStore";
import { ComposerBox, useAttachments } from "./chat/Composer";
import { useAutoGrow } from "../hooks/useAutoGrow";
import { PaperclipIcon } from "./chat/Attachments";
import { useContextNotices } from "./TaskControl";
import { previewLine } from "./sessionReaderModel";
import { terminalName } from "../actions/terminalLookup";
import { withMentions } from "../../shared/chat-attachments";
import type { ChatAttachmentInfo } from "../../shared/chat-events";
import { useManagerChatStore } from "../stores/managerChatStore";
import { useChatDraftStore, useChatDraftText } from "../stores/chatDraftStore";
import { useCanvasGuideStore } from "../board/canvasGuide";
import { ChatThread } from "./chat/ChatThread";
import { ComposerSettings } from "./chat/ComposerSettings";
import { useManagerTranscript, usePendingManagerMove, useTakeChatNote } from "../stores/managerChatStore";
import { isWorkspaceManagerBriefing } from "../../shared/manager-role";
import { agentSupportsMidTurnSteer } from "../../shared/agent-adapters";
import {
  ensureManagerChat,
  hasChatMode,
  canSwitchAgentMode,
  interruptManagerChat,
  sendNowToManagerChat,
  sendToManagerChat,
  setChatDraftState,
  runPendingMove,
} from "../actions/managerChatMode";
import { pickAgentMode, PendingSwitchLine } from "../components/AgentModeSwitch";
import { borrowTerminalView, fitTerminalRuntime, useTerminalViewHolder } from "../terminal/terminalRuntimeStore";
import { usePreferencesStore } from "../stores/preferencesStore";
import { starterPromptsForKind, useOnboardingStore } from "../stores/onboardingStore";
import { useCanvasStore } from "../stores/canvasStore";
import { WallpaperLayers } from "../canvas/WallpaperLayers";
import { ManagerMark } from "./ManagerMark";
import { TITLE_STRIP_CSS, titleStripHeight } from "./titleStripHeight";
import { CHROME_GAP, CHROME_INSET, LEFT_RAIL_WIDTH } from "../stores/canvasStore";
import { useCanvasPageStore } from "../stores/canvasPageStore";
import { useLeftChromeInset } from "../stores/chromeLayout";
import { CHAT_LIST_MIN_WINDOW, chatDockLeft, fittedChatWidth, useChatDockStore } from "../stores/chatDockStore";
import { usePanelPresence } from "../utils/usePanelPresence";
import { PANEL_REVEAL_TRANSITION, PANEL_SHIFT_TRANSITION, PANEL_TRANSITION_DURATION_MS, PANEL_TRANSITION_EASING_CSS, panelContentStyle } from "../utils/panelAnimation";
import { MOTION, prefersReducedMotion } from "../utils/motion";
import { clampFloatRect, defaultFloatRect, FLOAT_MIN } from "../stores/chatDockStore";
import { ChatFullScreenToggle, ChatPlacementMenu } from "./chat/ChatPlacementMenu";
import { chatFontStyle } from "./chat/ChatTextSize";
import { ManagerSettingsModal } from "../components/ManagerSettingsModal";
import { useWorkdeskViewStore } from "../stores/workdeskViewStore";
import { useWindowSize } from "../utils/useWindowSize";
import { useShortcutStore, formatShortcut } from "../stores/shortcutStore";
import { useT } from "../i18n/useT";
import { agentIcon } from "./agentIcons";
import { findAgentAdapter } from "../../shared/agent-adapters";
import type { TerminalType } from "../types";
import { openListedLiveChat, openPastSession } from "../actions/openSession";

/** Time for today's rows, date for older ones: a history list reads as "when". */
function formatWhen(iso: string): string {
  const d = new Date(iso);
  const sameDay = d.toDateString() === new Date().toDateString();
  return sameDay
    ? d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })
    : d.toLocaleDateString([], { month: "short", day: "numeric" });
}


// Any agent Feynest launches with its bridge tools can hold the role: the role
// is those tools plus the briefing, and every adapter in
// shared/agent-adapters.ts gets both. Shell and Lazygit terminals aren't
// agent loops, so they have no adapter and aren't offered.

function agentName(type: string): string {
  return findAgentAdapter(type)?.displayName ?? type;
}

/**
 * The lit edge along the top of the expanded seat is mixed with whoever holds
 * it. Each is the theme colour nearest the agent's own mark, so a
 * handover is visible without anything announcing it.
 */
const AGENT_HUE: Record<string, string> = {
  claude: "color-mix(in srgb, var(--status-warn) 45%, var(--status-err))",
  codex: "color-mix(in srgb, var(--link) 78%, var(--status-err))",
  antigravity: "var(--link)",
  opencode: "var(--accent)",
};


/**
 * "Project chat" pill: pinned, always-locatable affordance for the
 * workspace-manager role (see docs/workspace_project_manager.md's Form
 * Factor section). A sibling to BottomToolbar, not merged into it:
 * independent pills are lower risk than reworking a tested file's layout,
 * and this one specifically needs to float centered above the composer, not
 * share the zoom pill's row.
 *
 * Phase 1: no inline typing here, clicking the label flies to the assigned
 * terminal's real card instead: see the design doc for why.
 */

export function WorkspaceManagerPill() {
  const t = useT();
  const managerBackgroundImage = usePreferencesStore((s) => s.managerBackgroundImage);
  const managerWallpaperLook = usePreferencesStore((s) => s.managerWallpaperLook);
  const chatFontScale = usePreferencesStore((s) => s.chatFontScale);
  const starterContext = useOnboardingStore((s) => s.starterContext);
  // Context recording's controls are in Activity; what others do to it is said here.
  useContextNotices();
  const bottomOffset = useComposerBottomOffset();

  const projects = useProjectStore((s) => s.projects);
  const canvases = useCanvasRegistryStore((s) => s.canvases);
  const activeCanvasId = useCanvasRegistryStore((s) => s.activeCanvasId);
  const activeCanvas =
    canvases.find((c) => c.id === activeCanvasId) ?? canvases[0];
  const workspaceManagerTerminalId =
    activeCanvas?.workspaceManagerTerminalId ?? null;

  const managerTerminal = useMemo(() => {
    if (!workspaceManagerTerminalId) return null;
    for (const project of projects) {
      for (const worktree of project.worktrees) {
        const terminal = worktree.terminals.find(
          (term) => term.id === workspaceManagerTerminalId,
        );
        if (terminal) return terminal;
      }
    }
    return null;
  }, [projects, workspaceManagerTerminalId]);



  /**
   * Which face the seat is showing.
   *
   * Roster and history used to be popovers anchored inside the panel, which
   * put them off the bottom of the window: the panel is anchored to the
   * bottom of the screen, so anything hanging below it is clipped by
   * construction. They are faces now: one shell, contents swapped, a back
   * button to return. Nothing can be positioned off-screen because nothing is
   * positioned at all. Held in the dock's store, so other places can
   * open the chat on one.
   */
  const view = useChatDockStore((s) => s.face);
  const setView = useChatDockStore((s) => s.setFace);
  /**
   * Resting, it is the pill at the bottom; opened, it docks full height on
   * the left beside the bar (SHR-127). The old in-between heights grew a
   * box over the middle of the canvas, which is where your work is.
   */
  const dockOpen = useChatDockStore((s) => s.open);
  // The dock unfolds and folds like the panels beside it, so it stays in
  // the page while it closes.
  const { mounted: dockMounted, revealed: dockRevealed } = usePanelPresence(dockOpen);
  const dockWidth = useChatDockStore((s) => s.width);
  const setDockOpen = useChatDockStore((s) => s.setOpen);
  const pillHidden = useChatDockStore((s) => s.pillHidden);
  const setPillHidden = useChatDockStore((s) => s.setPillHidden);
  const tourActive = useCanvasGuideStore((s) => s.tour !== null);
  const [pillFocused, setPillFocused] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [dismissedReply, setDismissedReply] = useState<string | null>(null);
  const [minimizedAtReply, setMinimizedAtReply] = useState<string | null>(null);
  const managerDraftKey = managerTerminal?.id ?? null;
  const [draft, setDraft] = useChatDraftText(managerDraftKey);
  // The note left after undoing the manager's turn in chat mode.
  useTakeChatNote(managerTerminal?.chatMode ? managerTerminal.id : null, setDraft);
  const attachments = useAttachments(managerDraftKey);
  // Text sent here from elsewhere (a past session to ask about) joins the draft.
  const draftInsert = useChatDockStore((s) => s.draftInsert);
  useEffect(() => {
    if (draftInsert === null || !managerDraftKey) return;
    const text = useChatDockStore.getState().takeDraftInsert();
    if (!text) return;
    useChatDraftStore.getState().setText(managerDraftKey, (prev) => (prev.trim() ? `${prev.trimEnd()}\n\n${text}` : text));
    requestAnimationFrame(() => inputRef.current?.focus());
  }, [draftInsert, managerDraftKey]);
  const [sending, setSending] = useState(false);
  const [history, setHistory] = useState<ManagerSessionRow[]>([]);

  const [viewing, setViewing] = useState<ManagerSessionRow | null>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  // The pill's own box, which grows a few lines with the draft before it scrolls.
  const pillInputRef = useRef<HTMLTextAreaElement>(null);
  useAutoGrow(pillInputRef, draft);

  // Read from telemetry rather than the terminal record: the transcript path is
  // discovered after the agent starts, and telemetry is where that lands. Null
  // until then, which reads as "nothing said yet".
  const managerSessionFile = useTerminalRuntimeStore(
    (s) =>
      (managerTerminal
        ? s.terminals[managerTerminal.id]?.telemetry?.session_file
        : null) ?? null,
  );

  /** Drives the breathing ring on the avatar. A collapsed control that only
   *  sits there is wasted; this is the cheapest way to make it report. */
  const managerWorking = useTerminalRuntimeStore((s) => {
    if (!managerTerminal) return false;
    const turn = s.terminals[managerTerminal.id]?.telemetry?.turn_state;
    return (
      turn === "in_turn" ||
      turn === "thinking" ||
      turn === "tool_running" ||
      turn === "tool_pending"
    );
  });

  const isLive = viewing === null;

  /**
   * When the conversation on screen took the seat.
   *
   * Read from the tenure log rather than the transcript, so it is there the
   * moment a role is assigned: the transcript has nothing in it until the
   * agent takes its first turn, which is exactly the window where the panel
   * used to claim nothing had been said.
   */
  const handoverRow = viewing ?? history.find((row) => row.isCurrent) ?? null;

  /**
   * Whose conversation is on screen: the current holder, or the predecessor
   * whose session you opened from History.
   */
  const speakingCli = viewing
    ? viewing.cli
    : (managerTerminal?.type ?? null);
  const speakingHue = speakingCli ? AGENT_HUE[speakingCli] : undefined;
  const speakingIcon = agentIcon(speakingCli) ?? null;
  const conversation = useManagerConversation(
    managerTerminal?.id ?? "",
    isLive ? managerSessionFile : (viewing?.sessionFile ?? null),
    isLive,
  );

  /**
   * Terminal label that means something. `title` is the CLI name, so two
   * claude terminals both read "claude": the ambiguity that made the assign
   * menu unreadable. A renamed terminal uses its own name; an unrenamed one is
   * qualified by its worktree, exactly as connectionLabels does for the
   * disconnect dialog.
   */
  const labelFor = useCallback(
    (terminalId: string) => {
      for (const project of projects) {
        for (const worktree of project.worktrees) {
          const terminal = worktree.terminals.find((x) => x.id === terminalId);
          if (!terminal) continue;
          if (terminal.customTitle) return terminal.customTitle;
          // A title that is only the creation default ("Terminal" for a shell
          // that later started an agent, or the type id) says nothing the
          // row's agent name doesn't; the project does.
          const isDefaultTitle =
            !terminal.title ||
            terminal.title === "Terminal" ||
            terminal.title === terminal.type;
          const base = isDefaultTitle ? project.name : terminal.title;
          return worktree.name ? `${base} · ${worktree.name}` : base;
        }
      }
      return "";
    },
    [projects],
  );

  const managerLabel = managerTerminal ? labelFor(managerTerminal.id) : "";

  // A seat that empties while the chat is open shows who could take it.
  useEffect(() => {
    if (!managerTerminal && dockOpen && view === "chat") setView("roster");
  }, [managerTerminal, dockOpen, view, setView]);

  // Closing the chat leaves it on the conversation, live, for next time.
  useEffect(() => {
    if (!dockOpen) {
      setView("chat");
      setViewing(null);
    }
  }, [dockOpen]);

  // Focus the input as soon as the chat opens, so ⌘J and typing works
  // without an extra click.
  useEffect(() => {
    if (dockOpen && view === "chat") requestAnimationFrame(() => inputRef.current?.focus());
  }, [dockOpen, view]);

  /**
   * Report whoever currently holds the role, not just changes to it.
   *
   * The tenure log only ever learned about handovers, so a manager assigned
   * before the log existed had no tenure and never appeared in history, and it
   * never would have, because no SessionStart fires for an agent that is
   * already running. Sending the session we already know closes that gap.
   * `setRole` dedupes by terminal, so this is a no-op once a tenure is open.
   */
  useEffect(() => {
    if (!managerTerminal) return;
    window.feynest.managerRole?.set({
      terminalId: managerTerminal.id,
      cli: managerTerminal.type,
      canvasId: activeCanvas?.id ?? null,
      sessionId: managerTerminal.sessionId ?? null,
      sessionFile: managerSessionFile,
    });
  }, [
    managerTerminal?.id,
    managerTerminal?.type,
    managerTerminal?.sessionId,
    managerSessionFile,
    activeCanvas?.id,
  ]);

  useEffect(() => {
    let cancelled = false;
    void window.feynest.managerRole
      .listSessions()
      .then((rows) => {
        if (!cancelled) setHistory(rows);
      })
      .catch(() => {
        // An unreadable history is an empty menu, not a broken control.
      });
    return () => {
      cancelled = true;
    };
  }, [managerTerminal?.id, managerTerminal?.sessionId, managerSessionFile]);

  const send = useCallback(async () => {
    const text = draft.trim();
    const files = attachments.items;
    if ((!text && files.length === 0) || attachments.busy || sending || !managerTerminal) return;
    const sentTerminalId = managerTerminal.id;
    // Never while reading an archive. The composer is replaced in that state,
    // but the guard belongs here too: `send` targets whoever holds the seat
    // now, so a stray Enter would deliver your message to an agent that has
    // never seen the conversation on screen, and put its reply in a thread you
    // are not looking at.
    if (viewing) return;
    // Any user prompt sent to the Manager permanently ends any active first-run tour.
    useOnboardingStore.getState().markFirstPromptSent();
    if (managerTerminal.chatMode) {
      // Written while it works: queued, to go when the turn ends.
      const busy = useManagerChatStore.getState().transcripts[sentTerminalId]?.running ?? false;
      if (busy || (useManagerChatStore.getState().queues[sentTerminalId]?.length ?? 0) > 0) {
        useManagerChatStore.getState().enqueue(sentTerminalId, text, files);
        useChatDraftStore.getState().clearDraft(sentTerminalId);
        return;
      }
      setSending(true);
      try {
        if (await sendToManagerChat(sentTerminalId, text, files)) {
          useChatDraftStore.getState().clearDraft(sentTerminalId);
        } else useNotificationStore.getState().notify("warn", t.project_chat_send_not_ready);
      } catch (error) {
        useNotificationStore.getState().notify("warn", error instanceof Error ? error.message : String(error));
      } finally {
        setSending(false);
      }
      return;
    }
    const ptyId = getLivePtyId(sentTerminalId);
    const found = await waitForTerminalReady(sentTerminalId);
    if (!found || ptyId == null) {
      useNotificationStore.getState().notify("warn", t.project_chat_send_not_ready);
      return;
    }
    setSending(true);
    try {
      const result = await window.feynest.managerChat.send(
        {
          terminalId: sentTerminalId,
          ptyId,
          terminalType: found.terminal.type,
          worktreePath: found.worktree.path,
        },
        // The agent's own terminal reads `@path` as a file too.
        withMentions(text, files.map((f) => f.path)),
      );
      if (result.ok) {
        useChatDraftStore.getState().clearDraft(sentTerminalId);
      }
      else {
        useNotificationStore
          .getState()
          .notify("warn", result.detail ?? result.error ?? t.project_chat_send_failed);
      }
    } finally {
      setSending(false);
    }
  }, [draft, attachments, sending, managerTerminal, viewing, t]);

  /** Picking someone returns you to the conversation with them. */
  const returnToChat = useCallback(() => {
    setView("chat");
    // A handover ends any archive you were reading: the seat just changed
    // hands, and the conversation you land in should be the new holder's.
    setViewing(null);
  }, []);

  /**
   * The occupant is the control, so this is what clicking it does: the seat
   * expands into the roster. From the collapsed pill that means growing to
   * panel size and showing a face, which is the same gesture whether the seat
   * is currently filled or empty.
   */
  const openRoster = useCallback(() => {
    setDockOpen(true);
    setView(view === "roster" && managerTerminal ? "chat" : "roster");
  }, [setDockOpen, setView, view, managerTerminal]);


  const assignWorkspaceManager = useCallback(
    (terminalId: string | null) => {
      if (terminalId) seatManager(terminalId);
      else removeManager();
      returnToChat();
    },
    [returnToChat],
  );

  const spawnAndAssignManager = useCallback(
    (type: TerminalType) => {
      if (startManager(type)) returnToChat();
    },
    [returnToChat],
  );

  const flyToManager = useCallback(() => {
    if (!managerTerminal) return;
    flyToBounds(
      managerTerminal.x,
      managerTerminal.y,
      managerTerminal.width,
      managerTerminal.height,
    );
  }, [managerTerminal]);
  const toggleShortcut = useShortcutStore((s) => s.shortcuts.toggleManagerChat);
  const isMac = (window.feynest?.app.platform ?? "darwin") === "darwin";
  const shortcutLabel = formatShortcut(toggleShortcut, isMac);
  const [dragging, setDragging] = useState(false);

  /** Drag the chat's right edge; the width is kept when you let go. */
  const startResize = useCallback((e: React.PointerEvent<HTMLDivElement>) => {
    e.preventDefault();
    const target = e.currentTarget;
    const startX = e.clientX;
    const startWidth = useChatDockStore.getState().width;
    target.setPointerCapture(e.pointerId);
    setDragging(true);
    useChatDockStore.getState().setResizing(true);
    const move = (ev: PointerEvent) => useChatDockStore.getState().setWidth(startWidth + ev.clientX - startX);
    const up = () => {
      target.removeEventListener("pointermove", move);
      target.removeEventListener("pointerup", up);
      target.removeEventListener("pointercancel", up);
      useChatDockStore.getState().commitWidth();
      useChatDockStore.getState().setResizing(false);
      setDragging(false);
    };
    target.addEventListener("pointermove", move);
    target.addEventListener("pointerup", up);
    target.addEventListener("pointercancel", up);
  }, []);

  // ── Where the chat lives: docked, popped out or full screen ──
  const placement = useChatDockStore((s) => s.placement);
  const storedFloat = useChatDockStore((s) => s.floatRect);
  const viewSize = useWindowSize();
  const floatRect = clampFloatRect(storedFloat ?? defaultFloatRect(viewSize), viewSize);
  const [nearDock, setNearDock] = useState(false);
  const railEdge = CHROME_INSET + LEFT_RAIL_WIDTH + CHROME_GAP;

  /**
   * Dragging the header: a floating chat moves, and let go by the bar it
   * docks; a docked one dragged out pops out under the pointer.
   */
  const startMove = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      if (e.button !== 0 || (e.target as HTMLElement).closest("button, input, textarea, a")) return;
      if (placement !== "float" && placement !== "dock") return;
      const target = e.currentTarget;
      target.setPointerCapture(e.pointerId);
      const view = { width: window.innerWidth, height: window.innerHeight };
      const startX = e.clientX;
      const startY = e.clientY;
      let floating = placement === "float";
      let rect = floatRect;
      let offsetX = startX - rect.x;
      let offsetY = startY - rect.y;
      let moved = false;
      const move = (ev: PointerEvent) => {
        if (!moved && Math.hypot(ev.clientX - startX, ev.clientY - startY) < (floating ? 3 : 36)) return;
        moved = true;
        setDragging(true);
        const store = useChatDockStore.getState();
        if (!floating) {
          // Out of the dock: a window of its own, held where you grabbed it.
          const w = Math.min(Math.max(store.width, 380), 460);
          rect = { x: 0, y: 0, w, h: Math.min(640, view.height - 80) };
          offsetX = Math.min(startX - railEdge, w - 60);
          offsetY = Math.max(16, startY - (titleStripHeight() + CHROME_INSET));
          floating = true;
          store.setPlacement("float");
        }
        rect = clampFloatRect({ ...rect, x: ev.clientX - offsetX, y: ev.clientY - offsetY }, view);
        store.setFloatRect(rect);
        // The dock is after the navigator when that's docked.
        setNearDock(ev.clientX < chatDockLeft(railEdge, store, CHROME_GAP) + 40);
      };
      const up = (ev: PointerEvent) => {
        target.removeEventListener("pointermove", move);
        target.removeEventListener("pointerup", up);
        target.removeEventListener("pointercancel", up);
        setDragging(false);
        setNearDock(false);
        const store = useChatDockStore.getState();
        if (moved && floating && ev.clientX < chatDockLeft(railEdge, store, CHROME_GAP) + 40) store.setPlacement("dock");
        else if (moved) store.commitFloatRect();
      };
      target.addEventListener("pointermove", move);
      target.addEventListener("pointerup", up);
      target.addEventListener("pointercancel", up);
    },
    [placement, floatRect, railEdge],
  );

  /** A floating chat's edges and corners resize it. */
  const startFloatResize = useCallback(
    (edges: { l?: boolean; r?: boolean; t?: boolean; b?: boolean }) => (e: React.PointerEvent<HTMLDivElement>) => {
      e.preventDefault();
      e.stopPropagation();
      const target = e.currentTarget;
      target.setPointerCapture(e.pointerId);
      const view = { width: window.innerWidth, height: window.innerHeight };
      const start = floatRect;
      const sx = e.clientX;
      const sy = e.clientY;
      setDragging(true);
      const move = (ev: PointerEvent) => {
        const dx = ev.clientX - sx;
        const dy = ev.clientY - sy;
        let { x, y, w, h } = start;
        if (edges.r) w = start.w + dx;
        if (edges.b) h = start.h + dy;
        if (edges.l) {
          w = Math.max(FLOAT_MIN.w, start.w - dx);
          x = start.x + start.w - w;
        }
        if (edges.t) {
          h = Math.max(FLOAT_MIN.h, start.h - dy);
          y = start.y + start.h - h;
        }
        useChatDockStore.getState().setFloatRect(clampFloatRect({ x, y, w, h }, view));
      };
      const up = () => {
        target.removeEventListener("pointermove", move);
        target.removeEventListener("pointerup", up);
        target.removeEventListener("pointercancel", up);
        setDragging(false);
        useChatDockStore.getState().commitFloatRect();
      };
      target.addEventListener("pointermove", move);
      target.addEventListener("pointerup", up);
      target.addEventListener("pointercancel", up);
    },
    [floatRect],
  );

  /** Esc to the manager's terminal: how Claude and Codex stop a turn. */
  const stopTurn = useCallback(() => {
    if (!managerTerminal) return;
    const ptyId = getLivePtyId(managerTerminal.id);
    if (ptyId != null) window.feynest.terminal.input(ptyId, "\x1b");
  }, [managerTerminal]);


  // Chat mode (T6): the manager's agent runs in the engine, not its tile.
  const chatMode = !!managerTerminal?.chatMode;
  const transcript = useManagerTranscript(chatMode ? managerTerminal!.id : null);
  const chatTerminalId = chatMode ? managerTerminal!.id : null;
  const sendQueued = useCallback(
    async (text: string, files?: ChatAttachmentInfo[]) => {
      if (!chatTerminalId) return false;
      const ok = await sendToManagerChat(chatTerminalId, text, files);
      if (!ok) useNotificationStore.getState().notify("warn", t.project_chat_send_not_ready);
      return ok;
    },
    [chatTerminalId, t],
  );
  const sendNowQueued = useCallback(
    async (text: string, files?: ChatAttachmentInfo[]) => {
      if (!chatTerminalId) return false;
      const ok = await sendNowToManagerChat(chatTerminalId, text, files);
      if (!ok) useNotificationStore.getState().notify("warn", t.project_chat_send_not_ready);
      return ok;
    },
    [chatTerminalId, t],
  );
  const hasComposerDraft = chatMode && (draft.trim().length > 0 || attachments.items.length > 0);
  useEffect(() => {
    if (!chatTerminalId) return;
    void setChatDraftState(chatTerminalId, hasComposerDraft).catch(() => {});
  }, [chatTerminalId, hasComposerDraft]);
  useEffect(() => {
    if (!chatTerminalId) return;
    return () => {
      void setChatDraftState(chatTerminalId, false).catch(() => {});
    };
  }, [chatTerminalId]);
  const interruptsOnSendNow = chatMode && !agentSupportsMidTurnSteer(managerTerminal?.type);
  const sendTypedNow = useCallback(async () => {
    if (!chatTerminalId || sending) return;
    const sentTerminalId = chatTerminalId;
    const text = draft.trim();
    const files = attachments.items;
    if (!text && files.length === 0) return;
    setSending(true);
    try {
      const ok = await sendNowToManagerChat(sentTerminalId, text, files);
      if (ok) {
        useChatDraftStore.getState().clearDraft(sentTerminalId);
      } else {
        useNotificationStore.getState().notify("warn", t.project_chat_send_not_ready);
      }
    } catch (error) {
      useNotificationStore.getState().notify("warn", error instanceof Error ? error.message : String(error));
    } finally {
      setSending(false);
    }
  }, [chatTerminalId, sending, draft, attachments, t]);
  useQueueSender(chatTerminalId, transcript, sendQueued);
  const queuedCount = useQueue(chatTerminalId).length;
  useEffect(() => {
    if (chatMode && managerTerminal) void ensureManagerChat(managerTerminal.id);
  }, [chatMode, managerTerminal?.id]); // eslint-disable-line react-hooks/exhaustive-deps
  const chatMessages = useMemo(
    // The briefing sent on taking the seat shows as a line, not as a message from the person.
    () =>
      transcript.messages.map((m) =>
        m.role === "user" && isWorkspaceManagerBriefing(m.text) ? { role: "note" as const, id: m.id, kind: "briefing" as const, text: m.text } : m,
      ),
    [transcript.messages],
  );
  const lastChatReply = useMemo(() => {
    for (let i = transcript.messages.length - 1; i >= 0; i -= 1) {
      const m = transcript.messages[i];
      if (m.role !== "assistant") continue;
      const text = [...m.parts].reverse().find((p) => p.type === "text" && p.text.trim());
      // Terminal ids read as names, as in the chat.
      if (text && text.type === "text") return previewLine(text.text, terminalName);
    }
    return null;
  }, [transcript.messages]);

  const faceOpen = view !== "chat";
  const gridMode = useWorkdeskViewStore((s) => s.mode === "grid");
  const pageOpen = useCanvasPageStore((s) => s.page !== null);
  const fileOpen = useCanvasStore((s) => s.fileEditorPath !== null);
  const leftInset = useLeftChromeInset();

  // The manager's own task sits above the message box.
  const activeTask = useTaskOfTerminal(managerTerminal?.id ?? "");
  const running = chatMode ? transcript.running : conversation?.telemetry?.turn_state === "in_turn";
  // A move asked for mid-turn happens when the turn ends. One that no longer
  // applies (the manager already moved) is dropped.
  const pendingMove = usePendingManagerMove(managerTerminal?.id ?? null);
  useEffect(() => {
    if (managerTerminal && pendingMove) runPendingMove(managerTerminal.id, running, chatMode);
  }, [pendingMove, running, chatMode, managerTerminal?.id]); // eslint-disable-line react-hooks/exhaustive-deps
  // The manager in its terminal, with a chat mode: the panel shows the
  // terminal itself (the real one, typed into here), not a reading of it.
  const showsTerminal = !!managerTerminal && !chatMode && hasChatMode(managerTerminal.type, managerTerminal.customAgentId);

  const agentLabel = managerTerminal ? agentName(managerTerminal.type) : null;

  // The setup card asks who runs a new workdesk; the Assign control waits
  // until it's answered, and there's nothing to assign without a folder.
  const settingUp = useManagerSetupStore((s) => (activeCanvas ? !!s.asking[activeCanvas.id] : false));
  const showAssign = !managerTerminal && projects.length > 0 && !settingUp;
  const [assignOpen, setAssignOpen] = useState(false);
  const assignRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!assignOpen) return;
    const close = (e: MouseEvent) => {
      if (!assignRef.current?.contains(e.target as Node)) setAssignOpen(false);
    };
    window.addEventListener("mousedown", close, true);
    return () => window.removeEventListener("mousedown", close, true);
  }, [assignOpen]);
  useEffect(() => {
    if (!showAssign) setAssignOpen(false);
  }, [showAssign]);

  // The navigator is its own panel; docked, the chat starts after it.
  const listShown = useChatDockStore((s) => s.listShown);
  const listWidth = useChatDockStore((s) => s.listWidth);
  // An edge being dragged (the navigator's or the chat's): follow the pointer, no easing.
  const edgeDragging = useChatDockStore((s) => s.resizing);
  // Moving between docked, popped out and full screen, the box changes shape
  // while its contents re-lay out: they fade back in so the text never jumps.
  const innerRef = useRef<HTMLDivElement>(null);
  const lastPlacement = useRef(placement);
  useEffect(() => {
    if (lastPlacement.current === placement) return;
    lastPlacement.current = placement;
    innerRef.current?.animate([{ opacity: 0 }, { opacity: 1 }], { duration: prefersReducedMotion() ? MOTION.reduced.ms : MOTION.move.ms, easing: MOTION.enter.ease });
  }, [placement]);
  // On a small window it narrows toward its minimum, after the navigator has folded.
  const shownWidth = fittedChatWidth(dockWidth, viewSize.width - chatDockLeft(railEdge, { listShown, listWidth }, CHROME_GAP) - CHROME_INSET);
  useEffect(() => {
    useChatDockStore.getState().setShownWidth(shownWidth);
  }, [shownWidth]);
  // Something new on the workdesk (an agent, terminal, browser or file tile
  // added from a shortcut or the palette) while full screen: dock, so it shows.
  const nodeCount = useProjectStore((s) => s.projects.reduce((n, p) => n + p.worktrees.reduce((m, w) => m + w.terminals.length, 0), 0));
  const cardCount = useBrowserCardStore((s) => Object.keys(s.cards).length);
  const tileCount = useFileTileStore((s) => Object.keys(s.tiles).length);
  const lastCount = useRef(nodeCount + cardCount + tileCount);
  useEffect(() => {
    const total = nodeCount + cardCount + tileCount;
    const grew = total > lastCount.current;
    lastCount.current = total;
    if (grew && placement === "full" && dockOpen) useChatDockStore.getState().setPlacement("dock");
  }, [nodeCount, cardCount, tileCount, placement, dockOpen]);
  // Full screen is the chat alone: opening anything else (a page, a file, a
  // tab in the grid) brings the docked layout back.
  // Something asked for that's in a panel already (T-111) counts: it's behind the chat too.
  const gridOpenNode = useWorkdeskViewStore((s) => (s.mode === "grid" ? (s.focusedPanel ? s.reveal : null) ?? s.openNode : null));
  const lastGridNode = useRef(gridOpenNode);
  useEffect(() => {
    const changed = lastGridNode.current !== gridOpenNode;
    lastGridNode.current = gridOpenNode;
    if (placement === "full" && dockOpen && (pageOpen || fileOpen || (changed && gridOpenNode))) useChatDockStore.getState().setPlacement("dock");
  }, [placement, dockOpen, pageOpen, fileOpen, gridOpenNode]);
  // Tasks and other chats open on the canvas or in the grid, not in the
  // manager's place: on a window wide enough for the navigator, those faces
  // go back to the conversation.
  const wideWindow = viewSize.width >= CHAT_LIST_MIN_WINDOW;
  useEffect(() => {
    if (wideWindow && view === "sessions") setView("chat");
  }, [wideWindow, view, setView]);
  const readerTerminalId = useChatDockStore((s) => s.readerTerminalId);
  const { attention } = useLiveTree();
  const needsYouItem = attention.find((item) => item.terminalId !== managerTerminal?.id) ?? null;


  const iconButton =
    "tc-rail-btn inline-flex h-8 w-8 shrink-0 items-center justify-center text-[var(--text-muted)] hover:text-[var(--text-primary)] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--accent)]";

  // ── Resting: the compact pill at the bottom ───────────────────────────
  // Sits on a bare canvas only: not in grid, not while a page/file is open,
  // and automatically yields while a Guided Walkthrough Tour owns bottom-center.
  // Minimizing collapses it in-place to a whisper-quiet 30px restore chip so
  // it stays out of the way yet is always 1 click away. Urgent interactive asks
  // (questions/approvals) still surface so nothing is missed.
  const [scrolledUp, setScrolledUp] = useState(false);
  const managerDock = useDockAsks(managerTerminal?.id ?? "");
  const managerAskView = useAskStore((s) => s.views[managerTerminal?.id ?? ""]);
  const hasUrgentAsk = Boolean(
    managerTerminal && chatMode && managerDock.asks.length > 0,
  );
  const showRestingInput = !pillHidden && !tourActive;
  const showMinimizedChip = pillHidden && !tourActive && (Boolean(managerTerminal) || showAssign);
  const hasNewReplyWhileMinimized = Boolean(
    showMinimizedChip && !running && lastChatReply && lastChatReply !== minimizedAtReply && lastChatReply !== dismissedReply,
  );
  const minimizeFloatingPill = useCallback(() => {
    setMinimizedAtReply(lastChatReply ?? null);
    setPillHidden(true);
  }, [lastChatReply, setPillHidden]);
  const expandFloatingPill = useCallback(() => {
    setPillHidden(false);
    requestAnimationFrame(() => pillInputRef.current?.focus());
  }, [setPillHidden]);
  const showPreviewBubble =
    showRestingInput &&
    managerTerminal &&
    chatMode &&
    managerDock.asks.length === 0 &&
    (running || (Boolean(lastChatReply) && lastChatReply !== dismissedReply));

  const restingPill = !dockOpen && !gridMode && !pageOpen && !fileOpen && (showRestingInput || showMinimizedChip || hasUrgentAsk) && (
      <div
        // Centred on the canvas you can see, right of the docked panels.
        className="tc-enter-fade-up pointer-events-none fixed z-[calc(var(--z-chrome)+10)] flex -translate-x-1/2 items-end gap-2"
        style={{ bottom: bottomOffset, left: `calc(${leftInset}px + (100vw - ${leftInset}px) / 2)` }}
      >
        <div className="pointer-events-auto flex flex-col items-center gap-1.5">
          {/* A request waiting on you is answered right here, chat open or not. */}
          {managerTerminal && chatMode && managerDock.asks.length > 0 && (
            <NeedsYou
              terminalId={managerTerminal.id}
              agent={managerTerminal.type}
              asks={managerDock.asks}
              front={managerDock.front}
              names={managerDock.names}
              types={managerDock.types}
              floating
              glass={PILL_GLASS}
            />
          )}
          {showPreviewBubble && (
            <div
              className={`group/peek tc-pill flex max-w-[min(25rem,calc(100vw-24rem))] items-center gap-1.5 py-1 pl-2.5 pr-1.5 hover:border-[var(--border-hover)] ${PILL_GLASS}`}
              style={{ fontSize: "11.5px" }}
            >
              <button
                type="button"
                className="flex min-w-0 flex-1 items-center gap-1.5 text-left"
                onClick={() => setDockOpen(true)}
                title={t.chat_pill_open}
              >
                {running ? (
                  <>
                    <span className="tc-live-pip inline-block h-1.5 w-1.5 shrink-0 rounded-full" style={{ background: "var(--cyan)" }} />
                    <span style={{ color: "var(--cyan)" }}>{t.chat_working}</span>
                  </>
                ) : (
                  <span className="truncate text-[var(--text-muted)]">{lastChatReply}</span>
                )}
              </button>
              {!running && lastChatReply && (
                <button
                  type="button"
                  onClick={() => setDismissedReply(lastChatReply)}
                  aria-label="Dismiss preview"
                  title="Dismiss preview"
                  className="inline-flex h-4 w-4 shrink-0 items-center justify-center rounded-full text-[var(--text-muted)] opacity-55 transition-opacity hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)] hover:opacity-100"
                >
                  <svg width="9" height="9" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
                    <path d="M4 4l8 8M12 4l-8 8" />
                  </svg>
                </button>
              )}
            </div>
          )}
          {showRestingInput && managerTerminal && !chatMode && conversation && (running || conversation.lastReply) && (
            <div
              className={`tc-pill max-w-[min(25rem,calc(100vw-24rem))] px-2.5 py-1 ${PILL_GLASS}`}
              style={{ fontSize: "11.5px" }}
            >
              <PeekLine conversation={conversation} bare />
            </div>
          )}
          {showRestingInput && (managerTerminal ? (
            // Compact resting message bar: gently widens on focus/draft, and
            // can be tucked completely into the Left Rail anytime.
            <div
              className={`group/pill tc-pill flex min-h-[40px] items-center gap-1.5 py-1 pl-2 pr-1.5 transition-[width,border-color] duration-200 ${PILL_GLASS}`}
              style={{
                width: pillFocused || draft.length > 0
                  ? "min(29rem, calc(100vw - 24rem))"
                  : "min(23.5rem, calc(100vw - 26rem))",
                borderColor: running ? "color-mix(in srgb, var(--cyan) 40%, transparent)" : undefined,
              }}
              onDragOver={(e) => {
                if (!e.dataTransfer.types.includes("Files") && !e.dataTransfer.types.includes("application/x-feynest-file")) return;
                e.preventDefault();
                e.stopPropagation();
              }}
              onDrop={(e) => {
                const fromPanel = e.dataTransfer.getData("application/x-feynest-file");
                if (!fromPanel && e.dataTransfer.files.length === 0) return;
                e.preventDefault();
                e.stopPropagation();
                if (fromPanel) attachments.addPaths(fromPanel.split("\n").filter(Boolean));
                else attachments.addFiles(Array.from(e.dataTransfer.files));
              }}
            >
              <ManagerMark agent={managerTerminal.type} size={20} working={managerWorking} />
              <label className="min-w-0 flex-1">
                <span className="sr-only">{t.project_chat_placeholder}</span>
                <textarea
                  ref={pillInputRef}
                  rows={1}
                  value={draft}
                  disabled={sending}
                  onFocus={() => setPillFocused(true)}
                  onBlur={() => setPillFocused(false)}
                  onChange={(e) => setDraft(e.target.value)}
                  onPaste={(e) => {
                    const files = Array.from(e.clipboardData.files);
                    if (files.length === 0) return;
                    e.preventDefault();
                    attachments.addFiles(files);
                  }}
                  onKeyDown={(e) => {
                    // The canvas listens globally for single-key shortcuts.
                    e.stopPropagation();
                    if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
                      e.preventDefault();
                      void send();
                    }
                  }}
                  placeholder={running || queuedCount > 0 ? (chatMode ? t.chat_placeholder_queued : t.project_chat_placeholder_running) : t.project_chat_placeholder}
                  className="block max-h-20 w-full resize-none bg-transparent py-0.5 text-[12.5px] leading-snug text-[var(--text-primary)] outline-none placeholder:text-[var(--text-muted)]"
                />
              </label>
              {attachments.items.length > 0 && (
                <span className="flex shrink-0 items-center gap-1 text-[11px] text-[var(--text-muted)]" title={attachments.items.map((a) => a.name).join("\n")}>
                  <PaperclipIcon size={12} />
                  {attachments.items.length}
                </span>
              )}
              <button
                type="button"
                className="tc-rail-btn flex h-7 shrink-0 items-center gap-1 px-1.5 text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                onClick={() => setDockOpen(true)}
                title={`${t.chat_pill_open} (${shortcutLabel})`}
                aria-label={t.chat_pill_open}
              >
                <kbd className="tc-kbd">{shortcutLabel}</kbd>
                <svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <path d="M6 3.5h6.5V10M12.5 3.5L4 12" />
                </svg>
              </button>
              <span aria-hidden="true" className="h-3.5 w-px shrink-0 bg-[color-mix(in_srgb,var(--border)_70%,transparent)]" />
              <button
                type="button"
                className="tc-rail-btn flex h-7 w-7 shrink-0 items-center justify-center text-[var(--text-muted)] opacity-60 transition-opacity hover:text-[var(--text-primary)] hover:opacity-100"
                onClick={minimizeFloatingPill}
                title="Minimize floating bar"
                aria-label="Minimize floating manager bar"
              >
                <svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" aria-hidden="true">
                  <path d="M3.5 8h9" />
                </svg>
              </button>
            </div>
          ) : showAssign ? (
            // No manager: one quiet control where the manager's input would
            // be. Assign opens the list of who could take the seat.
            <div className="relative" ref={assignRef}>
              {assignOpen && (
                <div
                  className="tc-menu-pop bottom-[calc(100%+8px)] left-1/2 w-[320px] -translate-x-1/2"
                  style={{ position: "absolute" }}
                  onKeyDown={(e) => {
                    if (e.key === "Escape") setAssignOpen(false);
                  }}
                >
                  <AssignMenu managerId={null} onPicked={() => setAssignOpen(false)} />
                </div>
              )}
              <div className={`tc-pill flex h-9 items-center gap-2.5 pl-3.5 pr-1.5 text-[12.5px] text-[var(--text-secondary)] ${PILL_GLASS}`}>
                {t.assign_none}
                <button
                  type="button"
                  aria-expanded={assignOpen}
                  aria-haspopup="menu"
                  className="inline-flex h-6 items-center rounded-full bg-[var(--text-primary)] px-2.5 text-[11.5px] font-medium text-[var(--bg)] hover:opacity-90"
                  onClick={() => setAssignOpen((v) => !v)}
                >
                  {t.assign_action}
                </button>
                <button
                  type="button"
                  className="tc-rail-btn flex h-6 w-6 items-center justify-center text-[var(--text-muted)] opacity-60 hover:text-[var(--text-primary)] hover:opacity-100"
                  onClick={minimizeFloatingPill}
                  title="Minimize floating bar"
                  aria-label="Minimize floating manager bar"
                >
                  <svg width="11" height="11" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" aria-hidden="true">
                    <path d="M3.5 8h9" />
                  </svg>
                </button>
              </div>
            </div>
          ) : null)}
          {showMinimizedChip && (
            <button
              type="button"
              onClick={expandFloatingPill}
              title={`Expand manager bar (or ${shortcutLabel} for full chat)`}
              aria-label="Expand floating manager bar"
              className={`group/chip tc-pill flex h-[30px] items-center gap-1.5 pl-2 pr-2.5 text-[11.5px] text-[var(--text-secondary)] shadow-[0_6px_18px_rgba(0,0,0,0.34)] transition-[border-color,color,transform] duration-150 hover:border-[var(--border-hover)] hover:text-[var(--text-primary)] ${PILL_GLASS}`}
              style={{
                background: "color-mix(in srgb, var(--surface) 92%, transparent)",
                borderColor: running ? "color-mix(in srgb, var(--cyan) 42%, transparent)" : undefined,
              }}
            >
              {managerTerminal ? (
                <ManagerMark agent={managerTerminal.type} size={16} working={managerWorking} />
              ) : null}
              {running ? (
                <>
                  <span className="tc-live-pip inline-block h-1.5 w-1.5 shrink-0 rounded-full" style={{ background: "var(--cyan)" }} />
                  <span style={{ color: "var(--cyan)" }}>{t.chat_working}</span>
                </>
              ) : (
                <span className="font-medium tracking-[-0.005em]">
                  {managerTerminal ? t.project_chat_title : t.assign_action}
                </span>
              )}
              {hasNewReplyWhileMinimized && (
                <span
                  className="inline-block h-1.5 w-1.5 shrink-0 rounded-full"
                  style={{ background: "var(--cyan)" }}
                  aria-label="New manager reply"
                />
              )}
              <svg
                width="11"
                height="11"
                viewBox="0 0 16 16"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.7"
                strokeLinecap="round"
                strokeLinejoin="round"
                className="opacity-65 transition-transform duration-150 group-hover/chip:-translate-y-[1px] group-hover/chip:opacity-100"
                aria-hidden="true"
              >
                <path d="M4.5 9.75L8 6.25l3.5 3.5" />
              </svg>
            </button>
          )}
        </div>
      </div>
  );

  // ── Open: docked, popped out, full screen, or in the manager's tile ─────
  const ease = PANEL_TRANSITION_EASING_CSS;
  const shown = dockRevealed;
  let frameStyle: React.CSSProperties;
  // (innerRef and edgeDragging are set up with the other hooks above.)
  let innerClass = "absolute inset-0 flex flex-col";
  let innerStyle: React.CSSProperties = panelContentStyle(shown);
  if (placement === "dock") {
    // Unfolds from the rail like the panels do: the box opens while the
    // contents, laid out at full width, settle in behind its edge.
    frameStyle = {
      top: `calc(${TITLE_STRIP_CSS} + ${CHROME_INSET}px)`,
      bottom: CHROME_INSET,
      left: chatDockLeft(railEdge, { listShown, listWidth }, CHROME_GAP),
      width: shown ? shownWidth : 0,
      opacity: shown ? 1 : 0,
      pointerEvents: shown ? undefined : "none",
      // Its left edge moves with the navigator as that opens or folds, on the
      // same curve and the same frame, so the two read as one motion; while
      // an edge is dragged it follows the pointer 1:1.
      transition: dragging || edgeDragging ? undefined : `${PANEL_REVEAL_TRANSITION}, ${PANEL_SHIFT_TRANSITION}`,
      borderRadius: 20,
    };
    innerClass = "absolute inset-y-0 left-0 flex flex-col";
    innerStyle = { width: Math.max(0, shownWidth - 2), ...panelContentStyle(shown) };
  } else if (placement === "float") {
    // Rises into place from its corner.
    frameStyle = {
      left: floatRect.x,
      top: floatRect.y,
      width: floatRect.w,
      height: floatRect.h,
      opacity: shown ? 1 : 0,
      transform: shown ? "none" : "translateY(12px) scale(0.97)",
      transformOrigin: "bottom right",
      pointerEvents: shown ? undefined : "none",
      transition: dragging ? undefined : `opacity 200ms ${ease}, transform ${PANEL_TRANSITION_DURATION_MS}ms ${ease}`,
      borderRadius: 18,
      boxShadow: "0 24px 60px -12px rgba(0,0,0,0.55)",
    };
    innerStyle = {};
  } else if (placement === "full") {
    // The whole window (the rail steps aside), the conversation in one
    // readable column. Sized by left and width, as docked is, so going
    // between the two grows or shrinks the same box instead of swapping it.
    frameStyle = {
      top: `calc(${TITLE_STRIP_CSS} + ${CHROME_INSET}px)`,
      bottom: CHROME_INSET,
      left: CHROME_INSET,
      width: `calc(100vw - ${CHROME_INSET * 2}px)`,
      opacity: shown ? 1 : 0,
      pointerEvents: shown ? undefined : "none",
      transition: `${PANEL_REVEAL_TRANSITION}, ${PANEL_SHIFT_TRANSITION}`,
      borderRadius: 20,
    };
    innerClass = "absolute inset-0 flex w-full flex-col";
  } else {
    frameStyle = { opacity: shown ? 1 : 0, transition: `opacity 200ms ${ease}` };
    innerStyle = {};
  }


  return (
    <>
    {restingPill}
    {nearDock && (
      // Let go here and it docks.
      <div
        aria-hidden="true"
        className="pointer-events-none fixed z-[var(--z-chrome)] rounded-[20px] border-2 border-dashed"
        style={{ top: `calc(${TITLE_STRIP_CSS} + ${CHROME_INSET}px)`, bottom: CHROME_INSET, left: chatDockLeft(railEdge, { listShown, listWidth }, CHROME_GAP), width: dockWidth, borderColor: "color-mix(in srgb, var(--accent) 60%, transparent)", background: "color-mix(in srgb, var(--accent) 7%, transparent)" }}
      />
    )}
    {dockMounted && (
    <aside
      data-chat-surface=""
      className={`tc-pane tc-manager-panel fixed overflow-hidden ${placement === "float" ? "z-[calc(var(--z-chrome)+10)]" : placement === "full" ? "z-[var(--z-pane)]" : "z-[calc(var(--z-pane)+10)]"}`}
      data-placement={placement}
      aria-label={t.project_chat_title}
      aria-hidden={!dockOpen}
      style={
        {
          ...chatFontStyle(chatFontScale),
          ...frameStyle,
          isolation: "isolate",
          // Reading a predecessor shows their colour on the lit top edge.
          "--seat-hue": speakingHue,
        } as React.CSSProperties
      }
      onKeyDown={(e) => {
        if (e.key === "Escape" && faceOpen && managerTerminal) {
          e.stopPropagation();
          setView("chat");
        }
      }}
    >
      {managerBackgroundImage && <WallpaperLayers id="manager-wallpaper" image={managerBackgroundImage} look={managerWallpaperLook} />}
      <div ref={innerRef} className={innerClass} style={innerStyle}>
      <div className="flex min-h-0 flex-1">
      <div className="relative flex min-w-0 flex-1 flex-col">

      {/* Header: the mark, who runs this workdesk, and the controls. A chat
          opened from the list draws its own. */}
      {view !== "sessions" && (
      <div
        className="tc-manager-header flex h-[52px] shrink-0 items-center gap-2.5 pl-4 pr-3"
        style={{ cursor: placement === "float" ? (dragging ? "grabbing" : "grab") : undefined }}
        // Drag to move a floating chat, or to pop the docked one out;
        // double-click to swap between the two.
        onPointerDown={startMove}
        onDoubleClick={(e) => {
          if ((e.target as HTMLElement).closest("button")) return;
          if (placement === "dock" || placement === "float") useChatDockStore.getState().setPlacement(placement === "dock" ? "float" : "dock");
        }}
      >
        {/* Full screen has no rail: the way back to the list (and the docked layout) is here. */}
        {placement === "full" && (
          <button
            type="button"
            className={iconButton}
            onClick={() => useChatDockStore.getState().showList()}
            title={t.chat_full_show_list}
            aria-label={t.chat_full_show_list}
          >
            <SidebarGlyph />
          </button>
        )}
        <ManagerMark agent={speakingCli} size={28} working={managerWorking && isLive} />
        <button
          type="button"
          className="tc-rail-btn flex min-w-0 flex-col items-start px-1.5 py-0.5 text-left"
          onClick={openRoster}
          title={t.project_chat_assign}
          aria-haspopup="true"
        >
          <span className="text-[length:var(--text-md)] font-semibold leading-tight tracking-[-0.01em] text-[var(--text-primary)]">{t.project_chat_title}</span>
          <span className="flex max-w-full items-center gap-1 truncate text-[length:var(--text-xs)] leading-tight text-[var(--text-metadata)]">
            <span className="truncate">{agentLabel ? `${agentLabel} · ${managerLabel}` : t.project_chat_empty_seat}</span>
            <svg width="9" height="9" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d="M4 6l4 4 4-4" />
            </svg>
          </span>
        </button>
        <div className="flex-1" />
        {/* Full screen stays one click away; the rest is in ⋯: Terminal or
            Chat, where the chat lives, and going to the manager's tile. */}
        <ChatFullScreenToggle buttonClass={iconButton} />
        <ChatPlacementMenu
          buttonClass={iconButton}
          mode={
            managerTerminal && view === "chat" && !viewing && canSwitchAgentMode(managerTerminal.type, managerTerminal.customAgentId)
              ? {
                  current: chatMode ? "chat" : "terminal",
                  pending: pendingMove,
                  onPick: (to) => void pickAgentMode(managerTerminal.id, to, chatMode, running, pendingMove),
                }
              : null
          }
          extras={[
            ...(managerTerminal
              ? [
                  {
                    label: "Continue in another harness…",
                    icon: (
                      <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.35" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                        <path d="M3 5.5h10M10.5 3L13 5.5 10.5 8M13 10.5H3M5.5 8L3 10.5 5.5 13" />
                      </svg>
                    ),
                    onClick: () => openChatHandoff(managerTerminal.id, "manual"),
                  },
                  {
                    label: t.project_chat_go_to,
                    icon: (
                      <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.35" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                        <circle cx="8" cy="8" r="4.5" />
                        <path d="M8 1.75v2M8 12.25v2M1.75 8h2M12.25 8h2" />
                      </svg>
                    ),
                    onClick: flyToManager,
                  },
                ]
              : []),
            {
              label: pillHidden ? "Expand floating bar" : "Minimize floating bar",
              icon: (
                <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.35" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <rect x="2" y="2.5" width="12" height="11" rx="2" opacity="0.45" />
                  <path d="M5 10.5h6" />
                </svg>
              ),
              onClick: () => (pillHidden ? expandFloatingPill() : minimizeFloatingPill()),
            },
            {
              label: "Manager settings…",
              icon: (
                <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.35" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <path d="M2.5 4.5h6M11 4.5h2.5M2.5 8h2.5M7.5 8h6M2.5 11.5h7.5M12.5 11.5h1" />
                  <circle cx="9.75" cy="4.5" r="1.25" />
                  <circle cx="6.25" cy="8" r="1.25" />
                  <circle cx="11.25" cy="11.5" r="1.25" />
                </svg>
              ),
              onClick: () => setSettingsOpen(true),
            },
          ]}
        />
        <button
          type="button"
          className={iconButton}
          onClick={() => setDockOpen(false)}
          title={`${t.project_chat_collapse_dock} (${shortcutLabel})`}
          aria-label={t.project_chat_collapse_dock}
        >
          {/* Matches the minimize icon on the floating pill. */}
          <svg width="15" height="15" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" aria-hidden="true">
            <path d="M3.5 8h9" />
          </svg>
        </button>
      </div>

      )}

      {/* A face (choosing a manager, or past chats) gets a way back. */}
      {view === "roster" && managerTerminal && (
        <div className="flex shrink-0 items-center gap-2 px-2 pt-2">
          <button
            type="button"
            className="tc-rail-btn flex items-center gap-1.5 py-1 pl-1.5 pr-2.5 text-[12px] text-[var(--text-muted)] hover:text-[var(--text-primary)]"
            onClick={() => setView("chat")}
          >
            <svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d="M10 12L6 8l4-4" />
            </svg>
            {t.back}
          </button>
          <span className="text-[12px] text-[var(--text-muted)]">
            {t.project_chat_assign}
          </span>
        </div>
      )}

      {/* You are reading someone else's tenure. Said before the transcript,
          because the first line you read should not be mistaken for something
          the current manager told you. */}
      {view === "chat" && viewing && (
        <div className="tc-seat-archive tc-seat-face">
          {speakingIcon && <img src={speakingIcon} alt="" />}
          <span className="min-w-0 flex-1 truncate">
            {t.project_chat_reading_past}
            <b className="tc-mono"> {viewing.cli ?? "agent"}</b>
            <span className="tc-mono"> · {formatWhen(viewing.startedAt)}</span>
          </span>
          <button type="button" onClick={() => setViewing(null)}>
            {t.project_chat_back_to_live}
          </button>
        </div>
      )}

      {view === "chat" && chatMode && managerTerminal && (
        <ChatThread
          chatId={managerTerminal.id}
          transcript={{ ...transcript, messages: chatMessages }}
          agent={managerTerminal.type}
          onSend={async (text) => {
            await sendToManagerChat(managerTerminal.id, text);
          }}
          onCancel={() => interruptManagerChat(managerTerminal.id)}
          onScrolledUp={setScrolledUp}
        />
      )}

      {view === "chat" && chatMode && managerTerminal && !transcript.running && (transcript.failure || transcript.problem) && (
        <FailureCard terminalId={managerTerminal.id} agent={managerTerminal.type} transcript={transcript} />
      )}
      {view === "chat" && chatMode && managerTerminal && <RetryLine terminalId={managerTerminal.id} transcript={transcript} />}

      {view === "chat" && !viewing && managerTerminal && pendingMove && (
        <PendingSwitchLine terminalId={managerTerminal.id} className="mx-3 mt-2 shrink-0" />
      )}
      {view === "chat" && !viewing && showsTerminal && managerTerminal && <PanelTerminal terminalId={managerTerminal.id} />}

      {view === "chat" && !chatMode && conversation && !(showsTerminal && !viewing) && (
        <div className="flex min-h-0 flex-1 flex-col">
          <ConversationBody
            conversation={conversation}
            isLive={viewing === null}
            handover={
              handoverRow
                ? { cli: handoverRow.cli, at: handoverRow.startedAt, icon: agentIcon(handoverRow.cli) ?? null }
                : null
            }
          />
        </div>
      )}

      {/* A chat opened from the list: an agent in a terminal, read live; a
          chat-mode agent or a past session, in the session reader. */}
      {view === "sessions" && (
        <div className="flex min-h-0 flex-1 flex-col">
          {readerTerminalId ? <TerminalConversation terminalId={readerTerminalId} /> : <SessionReader />}
        </div>
      )}


      {view === "roster" && (
        <div className="min-h-0 flex-1 overflow-y-auto p-1.5">
          {!managerTerminal && (
            <div className="px-2.5 pb-2 pt-3">
              <div className="text-[16px] font-semibold text-[var(--text-primary)]">{t.assign_panel_title}</div>
              <div className="mt-1 text-[13px] leading-relaxed text-[var(--text-muted)]">{t.assign_panel_body}</div>
            </div>
          )}
          {managerTerminal && (
            <div className="tc-menu-option pointer-events-none">
              <img src={agentIcon(managerTerminal.type)} alt="" className="h-4 w-4 shrink-0 object-contain" />
              <span className="min-w-0 flex-1 truncate">{agentLabel} · {managerLabel}</span>
              <span className="tc-mono shrink-0 rounded border border-[var(--border)] px-1.5 py-0.5 text-[10px] text-[var(--text-muted)]">
                {t.project_chat_holding}
              </span>
            </div>
          )}
          {projects.length === 0 ? (
            <div className="px-2.5 py-2 text-[13px] text-[var(--text-muted)]">{t.manager_needs_folder}</div>
          ) : (
            <AssignMenu managerId={managerTerminal?.id ?? null} onPicked={returnToChat} />
          )}
          {managerTerminal && (
            <>
              <div className="mx-2 my-1.5 h-px bg-[var(--border)] opacity-60" />
              <button
                type="button"
                className="tc-menu-option"
                style={{ color: "var(--red)" }}
                onClick={() => {
                  // Asks first, and says what keeps running: removing the
                  // manager never stops its terminal or the workers it started.
                  void confirmAsync({
                    title: t.project_chat_remove_title,
                    body: t.project_chat_remove_body(agentLabel || t.project_chat_title),
                    confirmLabel: t.project_chat_remove_action,
                    confirmTone: "danger",
                    focusCancel: true,
                  }).then((ok) => {
                    if (ok) assignWorkspaceManager(null);
                  });
                }}
              >
                {t.project_chat_remove}
              </button>
            </>
          )}
        </div>
      )}

      {/* A past holder cannot be messaged, so the composer is replaced rather
          than disabled: typing here used to send to whoever holds the seat
          now, an agent that has never seen the conversation on screen. */}
      {view === "chat" && viewing && (
        <div className="flex shrink-0 items-center justify-between gap-2 border-t border-[var(--border)] px-3 py-2.5">
          <span className="tc-mono truncate text-[var(--text-muted)]" style={{ fontSize: "var(--text-xs)" }}>
            {t.project_chat_archive_readonly}
          </span>
          <button
            type="button"
            className="tc-rail-btn shrink-0 px-2 py-1 text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
            style={{ fontSize: "var(--text-xs)" }}
            onClick={() => setViewing(null)}
          >
            {t.project_chat_back_to_live}
          </button>
        </div>
      )}

      {/* The task, plan and limit lines; questions, approvals and queued
          messages wait behind the message box. */}
      {view === "chat" && !viewing && chatMode && managerTerminal && (
        <div className="shrink-0 pt-1">
          {/* Its task is in the tray behind the message box; the plan shows when there's none. */}
          {!activeTask && <PlanCard transcript={transcript} />}
          <LimitCard
            terminalId={managerTerminal.id}
            transcript={transcript}
            agentName={agentName(managerTerminal.type)}
            handOver={
              managerTerminal.type === "claude" || managerTerminal.type === "codex"
                ? (() => {
                    const other = managerTerminal.type === "claude" ? "codex" : "claude";
                    return { label: t.chat_limit_hand_to(agentName(other)), run: () => spawnAndAssignManager(other as TerminalType) };
                  })()
                : undefined
            }
          />
        </div>
      )}

      {view === "chat" && !viewing && managerTerminal && !showsTerminal && (
        <div className="tc-manager-composer shrink-0 px-3 pb-3" data-manager-composer="">
          {/* Folder-aware Magic First Prompts after onboarding (clears automatically on first send). */}
          {starterContext && !running && !chatMessages.some((m) => m.role === "user") && (
            <div className="tc-starter-prompts" aria-label="Suggested first prompts">
              <div className="tc-starter-prompts-head">
                Try a first prompt for {starterContext.folderName}
              </div>
              <div className="tc-starter-prompts-list">
                {starterPromptsForKind(starterContext.kind, starterContext.folderName).map((promptText, idx) => (
                  <button
                    key={promptText}
                    type="button"
                    className="tc-starter-prompt-btn"
                    onClick={() => {
                      useOnboardingStore.getState().markFirstPromptSent();
                      if (managerTerminal.chatMode) {
                        void sendToManagerChat(managerTerminal.id, promptText);
                      } else {
                        setDraft(promptText);
                      }
                    }}
                  >
                    <span className="tc-starter-prompt-num">0{idx + 1}</span>
                    <span className="tc-starter-prompt-text">{promptText}</span>
                  </button>
                ))}
              </div>
            </div>
          )}
          {/* Folded away, the list still says when a chat needs you. */}
          {!listShown && needsYouItem && (
            <button
              type="button"
              className="mb-1.5 flex w-full items-center gap-2 rounded-lg border border-[var(--border)] px-2.5 py-1.5 text-left hover:border-[var(--border-hover)]"
              style={{ fontSize: "var(--text-xs)" }}
              // Live things are tiles: it flies there (or opens its tab in the
              // grid); the panel stays the manager's.
              onClick={() => openListedLiveChat(needsYouItem.terminalId)}
            >
              <span aria-hidden="true" className="h-1.5 w-1.5 shrink-0 rounded-full bg-[var(--amber)]" />
              <span className="min-w-0 flex-1 truncate text-[var(--text-secondary)]">{t.chat_list_needs_you(needsYouItem.title)}</span>
              <span className="shrink-0 text-[var(--text-primary)]">{t.chat_list_open}</span>
            </button>
          )}
          {running && !chatMode && conversation && (
            <div className="flex items-center gap-2 px-1 py-1.5" style={{ fontSize: "var(--text-xs)" }}>
              <PeekLine conversation={conversation} bare />
              <button
                type="button"
                className="tc-rail-btn ml-auto flex h-6 items-center gap-1.5 border border-[var(--border)] px-2 text-[12px] text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                onClick={stopTurn}
                title={t.project_chat_stop_hint}
              >
                <svg width="8" height="8" viewBox="0 0 10 10" aria-hidden="true">
                  <rect width="10" height="10" rx="2" fill="currentColor" />
                </svg>
                {t.project_chat_stop}
              </button>
            </div>
          )}
          {chatMode && managerTerminal && (
            <OrchestrationBar
              terminalId={managerTerminal.id}
              className="mb-2"
              needsYouOpen={managerDock.asks.length > 0 && needsYouView(managerAskView, { typing: draft.trim().length > 0, scrolledUp }) === "open"}
              onMakeRoom={() => useAskStore.getState().setView(managerTerminal.id, "folded")}
            />
          )}
          <ComposerBox
            agent={managerTerminal?.type}
            inputRef={inputRef}
            value={draft}
            onChange={setDraft}
            onSubmit={() => void send()}
            disabled={sending}
            placeholder={
              chatMode && managerTerminal
                ? dockPlaceholder(
                    managerTerminal.id,
                    managerDock.asks,
                    running || queuedCount > 0 ? t.chat_placeholder_queued : t.project_chat_placeholder,
                    t,
                  )
                : running || queuedCount > 0
                  ? t.project_chat_placeholder_running
                  : t.project_chat_placeholder
            }
            attachments={attachments}
            settings={chatMode ? <ComposerSettings terminalId={managerTerminal.id} transcript={transcript} agent={managerTerminal.type} /> : undefined}
            meter={chatMode ? <UsageMeter transcript={transcript} agent={managerTerminal.type} terminalId={managerTerminal.id} /> : undefined}
            canSend={(!!draft.trim() || attachments.items.length > 0) && !attachments.busy && !sending}
            running={running && chatMode && pendingMove !== "terminal"}
            onStop={() => void interruptManagerChat(managerTerminal.id)}
            onSendNow={interruptsOnSendNow ? () => void sendTypedNow() : undefined}
            behind={
              chatMode ? (
                <ComposerDock
                  terminalId={managerTerminal.id}
                  agent={managerTerminal.type}
                  holder={t.project_chat_title}
                  typing={draft.trim().length > 0}
                  scrolledUp={scrolledUp}
                  interruptsOnSendNow={interruptsOnSendNow}
                  onSendNow={(text, files) =>
                    void sendNowQueued(text, files).catch((error: unknown) =>
                      useNotificationStore.getState().notify("warn", error instanceof Error ? error.message : String(error)),
                    )
                  }
                />
              ) : undefined
            }
          />
        </div>
      )}

      </div>
      </div>

      {/* A floating chat resizes from its edges and corners. */}
      {placement === "float" && (
        <>
          <div aria-hidden="true" className="absolute inset-y-3 left-0 z-10 w-1.5 cursor-ew-resize" onPointerDown={startFloatResize({ l: true })} />
          <div aria-hidden="true" className="absolute inset-y-3 right-0 z-10 w-1.5 cursor-ew-resize" onPointerDown={startFloatResize({ r: true })} />
          <div aria-hidden="true" className="absolute inset-x-3 top-0 z-10 h-1.5 cursor-ns-resize" onPointerDown={startFloatResize({ t: true })} />
          <div aria-hidden="true" className="absolute inset-x-3 bottom-0 z-10 h-1.5 cursor-ns-resize" onPointerDown={startFloatResize({ b: true })} />
          <div aria-hidden="true" className="absolute bottom-0 right-0 z-10 h-3.5 w-3.5 cursor-nwse-resize" onPointerDown={startFloatResize({ r: true, b: true })} />
          <div aria-hidden="true" className="absolute bottom-0 left-0 z-10 h-3.5 w-3.5 cursor-nesw-resize" onPointerDown={startFloatResize({ l: true, b: true })} />
        </>
      )}
      {/* The right edge: drag to resize; double-click for the default width. */}
      {placement === "dock" && (
      <div
        role="separator"
        aria-orientation="vertical"
        aria-label={t.project_chat_resize}
        title={t.project_chat_resize}
        className="group/resize absolute bottom-0 right-0 top-0 z-10 w-2 cursor-col-resize"
        onPointerDown={startResize}
        onDoubleClick={() => {
          useChatDockStore.getState().setWidth(440);
          useChatDockStore.getState().commitWidth();
        }}
      >
        {/* The whole edge lights up on hover and while dragging, as the side
            panel's does. A short grip in the middle read as a scrollbar. */}
        <span
          className={`absolute bottom-0 right-0 top-0 w-px transition-colors duration-quick ${dragging ? "" : "bg-transparent group-hover/resize:bg-[var(--accent)]"}`}
          style={dragging ? { background: "var(--cyan)" } : undefined}
        />
      </div>
      )}
      </div>
    </aside>
    )}
    <ManagerSettingsModal open={settingsOpen} onClose={() => setSettingsOpen(false)} />
    </>
  );
}


/**
 * The manager's live terminal in the panel: the same one its tile and Grid
 * tab show, drawn here while the panel is open. One place draws it at a
 * time; where it isn't, a line says where it is, with Show here.
 */
function PanelTerminal({ terminalId }: { terminalId: string }) {
  const t = useT();
  const [container, setContainer] = useState<HTMLDivElement | null>(null);
  const [borrowed, setBorrowed] = useState(true);
  const [reborrow, setReborrow] = useState(0);
  const holder = useTerminalViewHolder(terminalId);
  const runtimeEpoch = useTerminalRuntimeStore((s) => s.terminals[terminalId]?.epoch ?? 0);
  useLayoutEffect(() => {
    if (!container) return;
    const preferred = usePreferencesStore.getState().terminalFontSize;
    const giveBack = borrowTerminalView(terminalId, container, Math.min(preferred, 12), "panel");
    setBorrowed(giveBack !== null);
    if (!giveBack) return;
    const observer = new ResizeObserver(() => fitTerminalRuntime(terminalId));
    observer.observe(container);
    return () => {
      observer.disconnect();
      giveBack();
    };
  }, [container, terminalId, runtimeEpoch, reborrow]);
  return (
    <div className="relative mx-2 mb-2 mt-2 min-h-0 flex-1 overflow-hidden rounded-lg border border-[var(--border)] bg-[var(--bg)]" style={{ cornerShape: "round" } as React.CSSProperties}>
      <div ref={setContainer} className="absolute inset-0 m-1.5" />
      {(!borrowed || holder !== "panel") && (
        <div className="absolute inset-0 flex flex-col items-center justify-center gap-2.5 bg-[var(--bg)] px-6 text-center">
          <div className="text-[13px] text-[var(--text-primary)]">{borrowed ? t.term_shown_elsewhere : t.workdesk_terminal_canvas_only}</div>
          {borrowed && (
            <button
              type="button"
              className="tc-rail-btn h-7 border border-[var(--border)] px-2.5 text-[12px] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
              onClick={() => setReborrow((n) => n + 1)}
            >
              {t.term_show_here}
            </button>
          )}
        </div>
      )}
    </div>
  );
}
