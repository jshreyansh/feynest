import { JobOutputTile } from "../toolbar/chat/JobOutputTile";
import { CanvasAskStrip } from "../board/CanvasAskCard";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { StartedWithMemory } from "../components/StartedWithMemory";
import { findAgentAdapter, isAgentTerminalType } from "../../shared/agent-adapters";
import { NotePage } from "../tasks/NotePage";
import { Archive, ArrowRightLeft, Globe, Minimize2, Play, Settings2, Undo2, X } from "lucide-react";
import {
  allocateWorktreePort,
  normalizeFolderKey,
  scriptSupportsPreviewPort,
} from "../../shared/folder-config";
import { useFolderConfigStore } from "../stores/folderConfigStore";
import { openWorktreePreviewBrowser, runFolderScript } from "../actions/folderLifecycle";
import { stashTerminalInScene } from "../actions/terminalSceneActions";
import { openChatHandoff } from "../actions/chatHandoff";
import { showOpenNodeOnCanvas } from "./workdeskModeSwitch";
import { ChatTextSizeControl } from "../toolbar/chat/ChatTextSize";
import { useT } from "../i18n/useT";
import { FolderToolView } from "../components/FolderToolView";
import { parseFolderToolId } from "../actions/folderTools";
import { PebbleIcon } from "../icons/pebbles/PebbleIcon";
import { tabPebble } from "./TabIcon";
import { borrowTerminalView, fitTerminalRuntime, useTerminalRuntimeStore, useTerminalViewHolder, wakeTerminalRuntime } from "../terminal/terminalRuntimeStore";
import { AgentModeSwitch, PendingSwitchLine, usePendingSwitch } from "../components/AgentModeSwitch";
import { usePreferencesStore } from "../stores/preferencesStore";
import { useChatDockStore } from "../stores/chatDockStore";
import { fitToPanel, useWorkdeskViewStore } from "../stores/workdeskViewStore";
import { canSwitchAgentMode } from "../actions/managerChatMode";
import type { BrowserCard, TabCard, TerminalCard } from "./workdeskModel";
import { PanelMinimise } from "./panels/PanelMinimise";
import { isCarrying, onGridFrame, useGridMotion } from "./panels/gridMotion";
import { PastSessionTab } from "../toolbar/SessionReader";
import { TerminalContextChip, useLargeContext } from "../terminal/TerminalContextChip";
import { TasksView } from "../tasks/TasksView";
import { UsageView } from "../components/UsageOverlay";
import { FileEditorDrawer } from "../components/FileEditorDrawer";
import { SessionChatBody } from "../toolbar/chat/SessionChat";
import { useManagerTranscript, usePendingManagerMove } from "../stores/managerChatStore";
import { useTurnUndo } from "../terminal/useTurnUndo";
import { BypassBadge } from "../terminal/BypassBadge";
import { TerminalNameBox } from "../terminal/TerminalNameBox";
import { findTerminalById, useProjectStore } from "../stores/projectStore";
import { useAgentName } from "../tasks/useAgents";

/**
 * One node full size in the workdesk view's tabs (T7, G2). A terminal's
 * live view moves in from its tile, to read and type in, and goes back when
 * the tab closes; a browser shows a live picture of its page; a note opens
 * to edit.
 */

type Dict = ReturnType<typeof useT>;

/** The app's own text size: a terminal in a tab reads like the chat beside it. */
const TAB_FONT_SIZE = 13;

const footButton =
  "tc-rail-btn h-7 shrink-0 border border-[var(--border)] px-2.5 text-[12px] text-[var(--text-secondary)] hover:text-[var(--text-primary)]";

/** Compact ▶ Actions menu in Grid tab header for the active folder/worktree's scripts. */
function TabFolderActionsMenu({ card }: { card: TerminalCard }) {
  const [open, setOpen] = useState(false);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const project = useProjectStore((s) => s.projects.find((p) => p.id === card.projectId) ?? null);
  const worktree = project?.worktrees.find((w) => w.id === card.worktreeId) ?? null;
  const loadFolderConfig = useFolderConfigStore((s) => s.load);
  const folderConfig = useFolderConfigStore((s) =>
    project ? s.configs[normalizeFolderKey(project.path)] : undefined,
  );
  const openFolderSettings = useFolderConfigStore((s) => s.openModal);

  useEffect(() => {
    if (project) void loadFolderConfig(project.path);
  }, [project, loadFolderConfig]);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      const target = e.target as Node;
      if (!buttonRef.current?.contains(target) && !menuRef.current?.contains(target)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.stopPropagation();
        setOpen(false);
      }
    };
    window.addEventListener("mousedown", onDown);
    window.addEventListener("keydown", onKey, true);
    return () => {
      window.removeEventListener("mousedown", onDown);
      window.removeEventListener("keydown", onKey, true);
    };
  }, [open]);

  if (!project || !worktree) return null;
  const runnable = (folderConfig?.scripts ?? []).filter((s) => !s.runOnWorktreeArchive);
  if (runnable.length === 0) return null;

  const port = allocateWorktreePort(project.path, worktree.path, worktree.isPrimary);
  const devScript = runnable.find((s) => scriptSupportsPreviewPort(s));
  const rect = open ? buttonRef.current?.getBoundingClientRect() : undefined;

  return (
    <>
      <button
        ref={buttonRef}
        type="button"
        className="tc-rail-btn inline-flex h-7 shrink-0 items-center gap-1.5 border border-[var(--border)] px-2 text-[12px] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
        data-on={open ? "" : undefined}
        aria-haspopup="menu"
        aria-expanded={open}
        title={`Run actions in ${worktree.isPrimary ? project.name : `${project.name} · ${worktree.name}`}`}
        onClick={() => setOpen((v) => !v)}
      >
        <Play size={11} className="text-[var(--green)]" aria-hidden="true" />
        <span className="@max-[520px]:hidden">Run</span>
      </button>
      {open &&
        rect &&
        createPortal(
          <div
            ref={menuRef}
            role="menu"
            aria-label="Folder actions"
            className="tc-float tc-enter-fade-down fixed z-[var(--z-menu)] w-[264px] p-1.5"
            style={{
              top: rect.bottom + 6,
              left: Math.max(8, Math.min(rect.right - 264, window.innerWidth - 272)),
              borderRadius: 12,
            }}
          >
            <div className="tc-eyebrow flex items-center justify-between px-2.5 pb-1 pt-1">
              <span>{worktree.isPrimary ? project.name : worktree.name}</span>
              <span className="tc-mono text-[10px] font-normal text-[var(--text-muted)]">:{port}</span>
            </div>
            {runnable.map((script) => (
              <button
                key={script.id}
                type="button"
                role="menuitem"
                title={script.command}
                className="tc-rail-btn flex h-8 w-full items-center gap-2 px-2.5 text-left text-[12.5px] text-[var(--text-primary)]"
                onClick={() => {
                  setOpen(false);
                  void runFolderScript({ project, worktree, script });
                }}
              >
                <Play size={11} className="shrink-0 text-[var(--green)]" aria-hidden="true" />
                <span className="shrink-0 font-medium">{script.name}</span>
                <span className="tc-mono min-w-0 flex-1 truncate text-[11px] text-[var(--text-muted)]">
                  {script.command}
                </span>
              </button>
            ))}
            {devScript && (
              <>
                <div className="mx-2 my-1 h-px bg-[var(--border)]" />
                <button
                  type="button"
                  role="menuitem"
                  className="tc-rail-btn flex h-8 w-full items-center gap-2 px-2.5 text-left text-[12.5px] text-[var(--text-primary)]"
                  onClick={() => {
                    setOpen(false);
                    openWorktreePreviewBrowser({
                      project,
                      worktree,
                      urlTemplate: devScript.openBrowserUrl,
                    });
                  }}
                >
                  <Globe size={12} className="shrink-0 text-[var(--amber)]" aria-hidden="true" />
                  <span className="truncate">Open Preview (:{port}) in Browser</span>
                </button>
              </>
            )}
            <div className="mx-2 my-1 h-px bg-[var(--border)]" />
            <button
              type="button"
              role="menuitem"
              className="tc-rail-btn flex h-8 w-full items-center gap-2 px-2.5 text-left text-[12.5px] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
              onClick={() => {
                setOpen(false);
                void window.feynest?.git
                  ?.isRepo(project.path)
                  .catch(() => false)
                  .then((isGit) => {
                    openFolderSettings({
                      folderPath: project.path,
                      projectName: project.name,
                      isGit: Boolean(isGit),
                      tab: "scripts",
                    });
                  });
              }}
            >
              <Settings2 size={12} className="shrink-0" aria-hidden="true" />
              <span>Folder settings…</span>
            </button>
          </div>,
          document.body,
        )}
    </>
  );
}

/** Compact ⋮ menu on agent & terminal tabs in Grid mode (secondary actions off the bar). */
function TerminalTabMoreMenu({ card, t }: { card: TerminalCard; t: Dict }) {
  const [open, setOpen] = useState(false);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const showTextSize = card.chatMode && !card.isManager;
  const showHandoff = isAgentTerminalType(card.type);
  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      const target = e.target as Node;
      if (!buttonRef.current?.contains(target) && !menuRef.current?.contains(target)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.stopPropagation();
        setOpen(false);
      }
    };
    window.addEventListener("mousedown", onDown);
    window.addEventListener("keydown", onKey, true);
    return () => {
      window.removeEventListener("mousedown", onDown);
      window.removeEventListener("keydown", onKey, true);
    };
  }, [open]);

  const rect = open ? buttonRef.current?.getBoundingClientRect() : undefined;
  return (
    <>
      <button
        ref={buttonRef}
        type="button"
        className="tc-rail-btn inline-flex h-7 w-7 shrink-0 items-center justify-center text-[var(--text-muted)] hover:text-[var(--text-primary)]"
        data-on={open ? "" : undefined}
        data-tab-menu=""
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={t.chat_more}
        title={t.chat_more}
        onClick={() => setOpen((v) => !v)}
      >
        <svg width="15" height="15" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true">
          <circle cx="8" cy="3.5" r="1.25" />
          <circle cx="8" cy="8" r="1.25" />
          <circle cx="8" cy="12.5" r="1.25" />
        </svg>
      </button>
      {open &&
        rect &&
        createPortal(
          <div
            ref={menuRef}
            role="menu"
            aria-label={t.chat_more}
            className="tc-float tc-enter-fade-down fixed z-[var(--z-menu)] w-[252px] p-1.5"
            style={{ top: rect.bottom + 6, left: Math.max(8, Math.min(rect.right - 252, window.innerWidth - 260)), borderRadius: 12 }}
          >
            {showTextSize && (
              <>
                <ChatTextSizeControl />
                <div className="mx-2 my-1 h-px bg-[var(--border)]" />
              </>
            )}
            {showHandoff && (
              <button
                type="button"
                role="menuitem"
                className="tc-rail-btn flex h-8 w-full items-center gap-2.5 px-2.5 text-left text-[13px] text-[var(--text-primary)]"
                onClick={() => {
                  setOpen(false);
                  openChatHandoff(card.id, "manual");
                }}
              >
                <span className="flex w-4 shrink-0 justify-center text-[var(--text-muted)]">
                  <ArrowRightLeft size={14} strokeWidth={1.5} aria-hidden="true" />
                </span>
                <span className="truncate whitespace-nowrap">Continue in another harness…</span>
              </button>
            )}
            <button
              type="button"
              role="menuitem"
              className="tc-rail-btn flex h-8 w-full items-center gap-2.5 px-2.5 text-left text-[13px] text-[var(--text-primary)]"
              onClick={() => {
                setOpen(false);
                stashTerminalInScene(card.projectId, card.worktreeId, card.id);
              }}
            >
              <span className="flex w-4 shrink-0 justify-center text-[var(--text-muted)]">
                <Archive size={14} strokeWidth={1.5} aria-hidden="true" />
              </span>
              <span className="truncate whitespace-nowrap">{t.stash_terminal}</span>
            </button>
          </div>,
          document.body,
        )}
    </>
  );
}

/**
 * The tab's top line: the agent's Terminal | Chat (its own, the same as on
 * its canvas tile), and a switch waiting for the turn to end.
 */
function ViewSwitch({ card, busy, extra, onClose }: { card: TerminalCard; busy: boolean; extra?: React.ReactNode; onClose?: () => void }) {
  const pending = usePendingManagerMove(card.id);
  const openChat = useChatDockStore((s) => s.setOpen);
  return (
    <TabNameRow card={card} pending={pending} onClose={onClose}>
      <BypassBadge terminal={card.launch} />
      <TerminalContextChip terminal={{ id: card.id, type: card.launch.type, chatMode: card.chatMode, customTitle: card.label }} projectId={card.projectId} worktreeId={card.worktreeId} responsive="tile" />
      {extra}
      <AgentModeSwitch
        terminalId={card.id}
        type={card.type}
        customAgentId={card.launch.customAgentId}
        chatMode={card.chatMode}
        busy={busy}
        // The manager's chat lives in the panel.
        onPicked={(to) => {
          if (to === "chat" && card.isManager) openChat(true);
        }}
      />
    </TabNameRow>
  );
}

/**
 * The tab's top line: its name box, as on its canvas tile (star, name,
 * rename; T-87), then what it's working on, then the tab's own controls
 * synced with Browser's trailing rhythm: [primary] [↙] [⋮] [×].
 */
function TabNameRow({ card, pending = null, onClose, children }: { card: TerminalCard; pending?: ReturnType<typeof usePendingManagerMove>; onClose?: () => void; children?: React.ReactNode }) {
  const t = useT();
  const terminal = useProjectStore((s) => findTerminalById(s.projects, card.id)?.terminal ?? null);
  const name = useAgentName(card.id);
  return (
    <div className="tc-grid-name-row @container flex shrink-0 items-center gap-2 border-b border-[var(--border)] px-3 py-1.5">
      {terminal && (
        <TerminalNameBox
          terminal={terminal}
          projectId={card.projectId}
          worktreeId={card.worktreeId}
          name={name ?? card.label}
          listenForRename
          className="min-w-[96px] max-w-[280px] shrink"
        />
      )}
      {pending ? (
        <PendingSwitchLine terminalId={card.id} className="min-w-0 flex-1" />
      ) : (
        <span className="min-w-0 flex-1 truncate text-[12px] text-[var(--text-muted)] @max-[720px]:hidden">{card.subtitle !== card.label ? card.subtitle : ""}</span>
      )}
      <div className="ml-auto flex shrink-0 items-center gap-1">
        {children}
        <TabFolderActionsMenu card={card} />
        <button
          type="button"
          className="tc-rail-btn inline-flex h-7 w-7 shrink-0 items-center justify-center text-[var(--text-muted)] hover:text-[var(--text-primary)]"
          data-grid-back-canvas=""
          title={t.grid_back_to_canvas_hint}
          aria-label={t.grid_back_to_canvas_hint}
          onClick={() => void showOpenNodeOnCanvas()}
        >
          <Minimize2 size={14} strokeWidth={1.7} aria-hidden="true" />
        </button>
        <TerminalTabMoreMenu card={card} t={t} />
        <PanelMinimise />
        {onClose && (
          <button
            type="button"
            className="tc-rail-btn inline-flex h-7 w-7 shrink-0 items-center justify-center text-[var(--text-muted)] hover:text-[var(--red)]"
            data-tab-close=""
            title={t.close}
            aria-label={t.workdesk_close_title(name ?? card.label)}
            onClick={onClose}
          >
            <X size={15} strokeWidth={1.7} aria-hidden="true" />
          </button>
        )}
      </div>
    </div>
  );
}

function TerminalTab({ card, t, onClose }: { card: TerminalCard; t: Dict; onClose?: () => void }) {
  const [container, setContainer] = useState<HTMLDivElement | null>(null);
  const [borrowed, setBorrowed] = useState(true);
  const openChat = useChatDockStore((s) => s.setOpen);
  const transcript = useManagerTranscript(card.chatMode ? card.id : null);
  const switchable = canSwitchAgentMode(card.type, card.launch.customAgentId);
  const largeContext = useLargeContext(card.id, card.chatMode);
  const busy = card.chatMode ? transcript.running : card.state === "active";
  // Undo, as on the tile (T10).
  const turnUndo = useTurnUndo(card.id, card.chatMode);
  const { undoState, unavailable } = turnUndo;
  const undoButton = unavailable ? (
    // Why there's no undo, where the button would be.
    <span className="min-w-0 shrink truncate text-[12px] text-[var(--text-muted)]" title={unavailable.hint}>
      {unavailable.line}
    </span>
  ) : (undoState.kind === "ready" || undoState.kind === "running") && (
    <button
      type="button"
      className={`${footButton} flex items-center gap-1.5 disabled:opacity-40`}
      title={undoState.kind === "running" ? t["turnUndo.buttonRunning"] : undefined}
      disabled={undoState.kind === "running"}
      onClick={turnUndo.undoLast}
    >
      <Undo2 size={12} strokeWidth={1.8} aria-hidden="true" />
      {t["turnUndo.button"]}
    </button>
  );
  // A switch asked for mid-turn happens when the turn ends.
  usePendingSwitch(card.id, card.chatMode, busy);
  // The manager's terminal, shown in the manager panel for now.
  const holder = useTerminalViewHolder(card.chatMode || card.jobSource ? null : card.id);
  const [reborrow, setReborrow] = useState(0);

  // A runtime built after the tab opened (a terminal just added), or rebuilt
  // under it, is borrowed again, as the tile re-attaches (TerminalTile).
  const runtimeEpoch = useTerminalRuntimeStore((s) => s.terminals[card.id]?.epoch ?? 0);
  const asleep = useTerminalRuntimeStore((s) => !!s.terminals[card.id]?.asleep);
  useLayoutEffect(() => {
    if (!container || card.chatMode || card.jobSource) return;
    const preferred = usePreferencesStore.getState().terminalFontSize;
    const giveBack = borrowTerminalView(card.id, container, Math.min(preferred, TAB_FONT_SIZE), "tab");
    setBorrowed(giveBack !== null);
    if (!giveBack) return;
    // Making room for a panel that's only held over it isn't a new size yet.
    let waiting = false;
    const fit = () => {
      waiting = isCarrying();
      if (!waiting) fitTerminalRuntime(card.id);
    };
    const observer = new ResizeObserver(fit);
    observer.observe(container);
    const stopWaiting = useGridMotion.subscribe(() => {
      if (waiting) fit();
    });
    return () => {
      observer.disconnect();
      stopWaiting();
      giveBack();
    };
  }, [container, card.id, card.chatMode, card.jobSource, runtimeEpoch, reborrow]);

  // Opening a sleeping terminal in a tab wakes it automatically (parity with focusing a canvas tile).
  useEffect(() => {
    if (!card.chatMode && !card.jobSource && borrowed && asleep) {
      wakeTerminalRuntime(card.id);
    }
  }, [card.id, card.chatMode, card.jobSource, borrowed, asleep]);

  return (
    <>
      {switchable ? (
        <ViewSwitch
          card={card}
          busy={busy}
          onClose={onClose}
          extra={
            <>
              {!card.chatMode && <StartedWithMemory terminalId={card.id} variant="tile" />}
              {undoButton}
            </>
          }
        />
      ) : (
        <TabNameRow card={card} onClose={onClose}>
          {(findAgentAdapter(card.type) || largeContext) && (
            <TerminalContextChip terminal={{ id: card.id, type: card.launch.type, chatMode: card.chatMode, customTitle: card.label }} projectId={card.projectId} worktreeId={card.worktreeId} responsive="tile" />
          )}
          {findAgentAdapter(card.type) && (
            <span className="shrink-0 @max-[600px]:hidden">
              <StartedWithMemory terminalId={card.id} variant="tile" />
            </span>
          )}
          {undoButton}
        </TabNameRow>
      )}
      {turnUndo.dialog}
      {!card.chatMode && <CanvasAskStrip terminalId={card.id} />}
      {card.jobSource ? (
        <JobOutputTile source={card.jobSource} />
      ) : card.chatMode ? (
        card.isManager ? (
          // The manager's chat is the docked one.
          <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-3 text-center">
            <div className="text-[13px] text-[var(--text-primary)]">{t.workdesk_in_chat}</div>
            <button type="button" className={footButton} onClick={() => openChat(true)}>
              {t.chat_mode_show_chat}
            </button>
          </div>
        ) : (
          <div className="flex min-h-0 w-full flex-1 flex-col bg-[var(--surface-pane)]">
            <div className="mx-auto flex min-h-0 w-full max-w-[780px] flex-1 flex-col">
              <SessionChatBody terminalId={card.id} agent={card.type} />
            </div>
          </div>
        )
      ) : (
        <div className="relative min-h-0 flex-1 bg-[var(--bg)]">
          <div ref={setContainer} className="absolute inset-0 m-2" />
          {!borrowed && (
            <div className="absolute inset-0 flex items-center justify-center text-[13px] text-[var(--text-muted)]">
              {t.workdesk_terminal_canvas_only}
            </div>
          )}
          {asleep && borrowed && holder !== "panel" && (
            <button
              type="button"
              className="tc-asleep-chip absolute right-2 bottom-2 z-[5]"
              title={t.terminal_asleep_hint}
              aria-label={`${t.terminal_asleep}. ${t.terminal_asleep_hint}`}
              onClick={() => wakeTerminalRuntime(card.id)}
            >
              <svg width="11" height="11" viewBox="0 0 16 16" aria-hidden="true">
                <path d="M13.5 10.2A5.8 5.8 0 0 1 5.8 2.5a5.8 5.8 0 1 0 7.7 7.7Z" fill="currentColor" />
              </svg>
              {t.terminal_asleep}
            </button>
          )}
          {borrowed && holder === "panel" && (
            // Its live terminal is in the manager panel; one place draws it at a time.
            <div className="absolute inset-0 flex flex-col items-center justify-center gap-2.5 bg-[var(--bg)] text-center">
              <div className="text-[13px] text-[var(--text-primary)]">{t.term_shown_in_panel}</div>
              <button type="button" className={footButton} onClick={() => setReborrow((n) => n + 1)}>
                {t.term_show_here}
              </button>
            </div>
          )}
        </div>
      )}
    </>
  );
}

/**
 * The browser itself, usable: its tile is laid over this window at full
 * scale (CanvasCardLayer), address bar and profile included, and clicks
 * pass through to it. The tile never moves in the page, which would reload it.
 */
function BrowserTab({ card, t }: { card: BrowserCard; t: Dict }) {
  const [hole, setHole] = useState<HTMLDivElement | null>(null);
  const setProjection = useWorkdeskViewStore((s) => s.setProjection);
  const orientation = useWorkdeskViewStore(s => s.tabOrientation);
  const pinned = useWorkdeskViewStore(s => s.tabsPinned);
  // On the move it's a picture: the page can't be laid over the other panels.
  const moving = useGridMotion((s) => !!s.phases[`browser:${card.id}`]);
  useLayoutEffect(() => {
    if (!hole || moving) return;
    let shown = "";
    const publish = () => {
      const box = hole.getBoundingClientRect();
      // The panel's inside, and its corner less its border, for the corners the tile sits in.
      const pane = hole.closest<HTMLElement>(".tc-pane, .tc-float") ?? document.querySelector<HTMLElement>("[data-wd-main]");
      const place = [box.left, box.top, box.width, box.height].join();
      if (place === shown || !box.width || !box.height) return;
      shown = place;
      let fit;
      if (pane) {
        const p = pane.getBoundingClientRect();
        const cs = getComputedStyle(pane);
        const bw = parseFloat(cs.borderTopWidth) || 0;
        const inner = { left: p.left + bw, top: p.top + bw, right: p.right - bw, bottom: p.bottom - bw };
        fit = fitToPanel(box, inner, (parseFloat(cs.borderTopRightRadius) || 0) - bw);
      }
      setProjection(card.id, { cardId: card.id, rect: { x: box.left, y: box.top, w: box.width, h: box.height }, fit });
    };
    publish();
    const observer = new ResizeObserver(publish);
    observer.observe(hole);
    window.addEventListener("resize", publish);
    const stopFollowing = onGridFrame(publish);
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", publish);
      stopFollowing();
      setProjection(card.id, null);
    };
  }, [hole, moving, card.id, setProjection, orientation, pinned]);
  return (
    <>
      <div ref={setHole} className="pointer-events-none min-h-0 flex-1" />
    </>
  );
}

/**
 * The name of a page that isn't a node: Tasks, Memory, Activity, a folder's
 * memory. On the canvas the pane's bar says it; in the grid nothing did once
 * these moved from the navigator (where the lit row named them) to the rail.
 */
function TabHeading({ card, showCanvasBack = false }: { card: TabCard; showCanvasBack?: boolean }) {
  const t = useT();
  const title = card.title;
  return (
    <header className="tc-tab-heading flex min-h-[var(--pane-header-height)] items-center justify-between gap-2 border-b border-[var(--divider)]">
      {/* The page's own icon, as in the rail and the folder strip, a size up. */}
      {/* Its own hover/click host, so it moves like the rail's icons. */}
      <span data-pb-host="" className="tc-tab-heading-icon">
        <PebbleIcon name={tabPebble(card)} size={24} />
      </span>
      <h1 title={title}>{title}</h1>
      <span className="ml-auto" />
      {showCanvasBack && (
        <button
          type="button"
          className="tc-rail-btn flex h-7 shrink-0 items-center gap-1 border border-[var(--border)] px-2 text-[11.5px] text-[var(--text-secondary)] hover:border-[var(--border-hover)] hover:text-[var(--text-primary)]"
          data-grid-back-canvas=""
          title={t.grid_back_to_canvas_hint}
          aria-label={t.grid_back_to_canvas_hint}
          onClick={() => void showOpenNodeOnCanvas()}
        >
          <Minimize2 size={12} strokeWidth={1.8} aria-hidden="true" />
          <span>{t.grid_back_to_canvas}</span>
        </button>
      )}
      <PanelMinimise />
    </header>
  );
}

export function WorkdeskTab({ card, onClose }: { card: TabCard; onClose?: () => void }) {
  const t = useT();
  if (card.kind === "session") return <PastSessionTab key={card.id} filePath={card.id} />;
  if (card.kind === "tasks") {
    return (
      <div className="flex min-h-0 flex-1 flex-col">
        <TabHeading card={card} showCanvasBack />
        <TasksView />
      </div>
    );
  }
  if (card.kind === "usage") {
    return (
      <div className="flex min-h-0 flex-1 flex-col">
        <TabHeading card={card} showCanvasBack />
        <UsageView />
      </div>
    );
  }
  if (card.kind === "tool") {
    const kind = parseFolderToolId(card.id)?.kind;
    const wide = kind === "files" || kind === "changes" || kind === "memory" || kind === "artifacts" || kind === "activity";
    return (
      <div className={wide ? "flex min-h-0 w-full flex-1 flex-col" : "mx-auto flex min-h-0 w-full max-w-[1100px] flex-1 flex-col"}>
        <TabHeading card={card} />
        <FolderToolView key={card.id} toolId={card.id} />
      </div>
    );
  }
  if (card.kind === "file") {
    return (
      <FileEditorDrawer
        key={card.id}
        embedded={{
          path: card.id,
          // Closing it leaves the tab it was open in, or its panel.
          onClose: () => useWorkdeskViewStore.getState().closeFile(card.id),
        }}
      />
    );
  }
  if (card.kind === "terminal") return <TerminalTab key={card.id} card={card} t={t} onClose={onClose} />;
  if (card.kind === "browser") return <BrowserTab key={card.id} card={card} t={t} />;
  return <NotePage key={card.id} id={card.id} />;
}
