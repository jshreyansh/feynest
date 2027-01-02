import { resumeTargetFor, terminalHoldingSession } from "./actions/sessionResume";
import { useNativeMenu } from "./hooks/useNativeMenu";
import { startWorktreePolling } from "./lib/worktree-polling";
import { startAgentActivity, stopAgentActivity } from "./stores/agentActivityStore";
import { useWorkdeskViewStore } from "./stores/workdeskViewStore";
import { shownColumnsNow } from "./attention/waiting";
import { lazy, Suspense, useEffect, type ComponentType } from "react";
import {
  APP_HOST_LAZY_VIEW_IDS,
  LAZY_VIEW_DESCRIPTORS,
  lazyViewRegistry,
  type AppHostLazyViewId,
  type LazyViewId,
} from "../shared/lazy-views";
import { createRegisteredLazyView, useMountOnceOpened } from "./components/lazyViewHelper";
import { CanvasRoot } from "./canvas/CanvasRoot";
import { addProjectFromDirectoryPath } from "./canvas/sceneCommands";
import { TitleStrip } from "./toolbar/TitleStrip";
import { useSettingsModalStore } from "./stores/settingsModalStore";
import { RepeatOfferScheduleHost } from "./toolbar/chat/RepeatOffer";
import { useChatHandoffStore } from "./actions/chatHandoff";
import { useFolderConfigStore } from "./stores/folderConfigStore";
import { NodeTray } from "./toolbar/NodeTray";
import { LeftRail } from "./toolbar/LeftRail";
import { useOnboardingStore } from "./stores/onboardingStore";
import { useManagerSetupStore, seatManager, workdeskHasWork } from "./actions/managerSeat";
import { NotificationToast } from "./components/NotificationToast";
import { useAttention } from "./attention/useAttention";
import { useNotchBridge } from "./hooks/useNotchBridge";
import { useWindowStillness } from "./hooks/useWindowStillness";
import { hydrateLivingPaperFlag } from "./surfaces/surfaceLeaseStore";
import { AgentApprovalDialog } from "./terminal/AgentApprovalDialog";
import { isTerminalType } from "./terminal/cliConfig";
import { useNotificationStore } from "./stores/notificationStore";
import { startAgentAvailability, useAgentAvailabilityStore } from "./stores/agentAvailabilityStore";
import { useIdentityStore } from "./stores/identityStore";
import { useIdentityManagerStore } from "./stores/identityManagerStore";
import { initUpdaterListeners } from "./stores/updaterStore";
import { HandoffDragChip } from "./components/HandoffDragChip";
import { usePreferencesStore, hydrateApiKey } from "./stores/preferencesStore";
import { ShortcutHints } from "./components/ShortcutHints";
import { DiscoveryCue } from "./components/DiscoveryCue";
import { StatusDigest } from "./components/StatusDigest";
import { CompletionGlow } from "./components/CompletionGlow";
import { initSessionStoreIPC } from "./stores/sessionStore";
import {
  initBridgeActivityIPC,
  initCanvasBridgeEventIPC,
} from "./stores/bridgeActivityStore";
import { useSearchStore } from "./stores/searchStore";
import { useCanvasStore } from "./stores/canvasStore";
import { useCanvasPageStore } from "./stores/canvasPageStore";
import { useHubStore } from "./stores/hubStore";
import { useCanvasManagerStore } from "./stores/canvasManagerStore";
import { useAgentProfilePromptStore } from "./stores/agentProfilePromptStore";
import { useRulePromptStore } from "./canvas/wireRules";
import { useBoardActivitySignal } from "./board/boardActivitySignal";
import { useWorktreeFilesStore } from "./stores/worktreeFilesStore";
import { useLeftPanelRepoStore } from "./stores/leftPanelRepoStore";
import { useChatDockStore } from "./stores/chatDockStore";
import {
  closeTerminalInScene,
  createTerminalInScene,
  updateTerminalCustomTitleInScene,
} from "./actions/terminalSceneActions";
import { useProjectStore, generateId, createTerminal, unstashTerminal } from "./stores/projectStore";
import { useBrowserTabStateStore } from "./stores/browserTabStateStore";
import { useFileTileStore } from "./stores/fileTileStore";
import { useBrowserCardStore } from "./stores/browserCardStore";
import {
  addBrowserCardToScene,
  addPopupBrowserCardToScene,
  updateBrowserCardInScene,
  removeBrowserCardFromScene,
} from "./actions/sceneCardActions";
import { findBrowserCardByWebContentsId } from "./canvas/browserWebviewRegistry";
import { installHandoffFocusTracking } from "./canvas/handoffFocus";
import { installZoomSurfaceTracking, recordZoomSurface } from "./hooks/zoomTarget";
import {
  openBrowserNodeFind,
  resetBrowserNodeZoom,
  stepBrowserNodeZoom,
} from "./browser/browserNodeCommands";
import {
  downloadDoneNotice,
  downloadStartedNotice,
} from "./browser/downloadNotice";
import { useConnectionStore } from "./stores/connectionStore";
import { installWireMailbox, wiresWindowReady } from "./stores/wireMailboxStore";
import { installRereadNotes } from "./canvas/rereadNotes";
import { findTerminal, getLivePtyId } from "./actions/terminalLookup";
import { goToTerminal } from "./tasks/taskActions";
import { browserActionContext } from "./browser/driveBrowserCard";
import { browserAgentLevels, setBrowserAgentLevel, setSiteRule } from "./browser/browserLevels";
import { keepBrowserApproval } from "./browser/browserApprovals";
import { browserBindingsForTerminal, sleepBrowserTile, startBrowserDriving, wakeBrowserTile } from "./browser/browserDriving";
import {
  checkAgentActionOnCard,
  decideSpawnProfile,
  listAgentBrowserProfiles,
} from "./browser/agentBrowserProfiles";
import { appendToNote, installReplyDelivery } from "./browser/chatReplyDelivery";
import { endpointRole, isOnCanvas, nodeTitle, wireEndsOf } from "./canvas/wireEnds";
import { ABILITY_WORDS } from "../shared/node-contracts";
import { startTasks } from "./tasks/taskStore";
import { agentNameOf, agentNames, agentsIn, cleanRoleName, nameFromPrompt } from "./tasks/agentNames";
import { keepAgentNamesSettled, withAgentName } from "./tasks/stableAgentNames";
import { noteEnd, noteEnds, placedTasks } from "./canvas/noteEnds";
import { noteNotOpened, refusedUnopened } from "./actions/stateGuard";
import { addNote, noteById, notes, setNoteText } from "./board/notes";
import { noteTitle } from "./board/noteStore";
import { accessSet } from "./board/boardAccess";
import { useBoardStore } from "./stores/boardStore";
import type { CanvasArrangeLayout, CanvasArrangeScope, CanvasFocusMode, CanvasGuideNodeKind, CanvasTourStopInput } from "../shared/canvas-guide";
import { columnOf } from "../shared/task";
import { visibleCanvasCenter } from "./actions/dockActions";
import { tileRects } from "./board/boardTargets";
import {
  useCanvasRegistryStore,
  getActiveCanvas,
  getWorkspaceManagerTerminalId,
} from "./stores/canvasRegistryStore";
import {
  createConnectionInScene,
  wireSpawnedBrowser,
  setConnectionTwoWayInScene,
  wirePopupLikeOpener,
} from "./actions/sceneConnectionActions";
import type { ConnectionEndpoint } from "./stores/connectionStore";
import type { AxiomIdentity, TerminalType } from "./types";
import { addScannedProjectAndFocus } from "./projects/projectCreation";
import { useKeyboardShortcuts } from "./hooks/useKeyboardShortcuts";
import { getTranslations, useT } from "./i18n/useT";
import { loadAllDownloadedFonts } from "./terminal/fontLoader";
import { startAutoSummaryWatcher } from "./terminal/summaryScheduler";
import { useWorkspaceStore } from "./stores/workspaceStore";
import { startAutoSaveScheduler } from "./stores/autoSaveScheduler";
import {
  readWorkspaceSnapshot,
  restoreWorkspaceSnapshot,
  snapshotState,
  snapshotStateWithRefresh,
  type SkipRestoreSnapshot,
} from "./snapshotState";
import { recordDecision, setCaptureCanvas } from "./capture";
import { installRunStartCheckpoint, recordTopologyCheckpoint } from "./captureTopology";
import {
  ensureManagerChat,
  hasChatMode,
  installManagerChatListener,
  moveManagerToChat,
  sendToManagerChat,
  configureChatFromPhone,
} from "./actions/managerChatMode";
import { launchCloudTerminal } from "./actions/cloudLaunch";
import { cloudOpensInChat } from "./stores/cloudExecutionStore";
import { isCloudCreateProven } from "../shared/execution-target";
import { loadChat, useManagerChatStore } from "./stores/managerChatStore";
import { findAgentAdapter } from "../shared/agent-adapters";
import { workspaceManagerBriefing } from "../shared/manager-role";
import { initAccountsStore } from "./stores/accountsStore";
import { initHarnessProfilesStore } from "./stores/harnessProfilesStore";
import { initCustomAgentsStore } from "./stores/customAgentsStore";
import { useSnapshotHistoryStore } from "./stores/snapshotHistoryStore";
import { startRemoteHosts, useRemoteStore } from "./remote/remoteStore";
import { subscribeWindowTitle } from "./titleHelper";
import { resolveTerminalWithRuntimeState, useTerminalRuntimeStateStore } from "./stores/terminalRuntimeStateStore";
import { logSlowRendererPath } from "./utils/devPerf";
import {
  destroyTerminalRuntimesById,
  ensureTerminalRuntime,
  getTerminalRuntime,
  selectAllTerminalRuntime,
  sleepLaunchFor,
} from "./terminal/terminalRuntimeStore";
import { pickPlacement } from "./canvas/terminalPlacement";
import { defaultConnectionType } from "../shared/connection-types";
import type { ConnectionData } from "./stores/connectionStore";
import { performContextualSelectAll } from "./utils/contextualSelectAll";
import { terminalStartedBy } from "../shared/worker-cap";
import { notAFolderHere, pickFolder } from "../shared/workdesk-folders";
import { startChromeAutoSync } from "./stores/chromeSyncStore";
import { setWindowFullScreen } from "./toolbar/titleStripHeight";
import { confirmAsync } from "./components/ui/confirmAsync";
import { BugReportSheet } from "./bug-report/BugReportSheet";
import { getWindowBugReportsApi, useBugReportStore } from "./bug-report/bugReportStore";
import type { BugArea } from "../shared/bug-report";

// The canvas opacity/blur preference (Settings > Appearance) needs the real
// window to show through, which means every opaque layer stacked above it
// has to get out of the way — not just CanvasRoot's own background. This
// root div is one of those layers: Toolbar/LeftPanel/RightPanel/CanvasRoot
// already tile the full viewport with their own opaque backgrounds, so
// dropping this one is safe on mac and never visible on other platforms.
const IS_MAC = (window.feynest?.app.platform ?? "darwin") === "darwin";

/**
 * Wave 1 Track T5 lazy-view registry wiring for App-hosted views (`shared/lazy-views.ts`).
 *
 * Every secondary modal, overlay, drawer, and pane uses a dynamic `import(...)`
 * registered on `lazyViewRegistry` and gated behind its open condition so Vite
 * splits each view into its own async chunk and startup never downloads or
 * parses closed views.
 */
type AppZeroPropLazyViewId = Exclude<AppHostLazyViewId, "settings">;

const LazySettingsModal = createRegisteredLazyView<ComponentType<{ onClose: () => void }>>(
  "settings",
  () => import("./components/SettingsModal").then((m) => ({ default: m.SettingsModal })),
);

const APP_LAZY_VIEW_COMPONENTS: Record<AppZeroPropLazyViewId, ComponentType> = {
  onboarding: createRegisteredLazyView("onboarding", () =>
    import("./components/OnboardingModal").then((m) => ({ default: m.OnboardingModal })),
  ),
  spotlightTour: createRegisteredLazyView("spotlightTour", () =>
    import("./components/SpotlightTour").then((m) => ({ default: m.SpotlightTour })),
  ),
  walkthroughVideo: createRegisteredLazyView("walkthroughVideo", () =>
    import("./components/WalkthroughVideoModal").then((m) => ({ default: m.WalkthroughVideoModal })),
  ),
  search: createRegisteredLazyView("search", () =>
    import("./components/SearchModal").then((m) => ({ default: m.SearchModal })),
  ),
  sessions: createRegisteredLazyView("sessions", () =>
    import("./components/SessionsOverlay").then((m) => ({ default: m.SessionsOverlay })),
  ),
  snapshotHistory: createRegisteredLazyView("snapshotHistory", () =>
    import("./components/SnapshotHistoryModal").then((m) => ({ default: m.SnapshotHistoryModal })),
  ),
  fileEditor: createRegisteredLazyView("fileEditor", () =>
    import("./components/FileEditorDrawerImpl").then((m) => ({ default: m.FileEditorDrawer })),
  ),
  canvasPage: createRegisteredLazyView("canvasPage", () =>
    import("./components/CanvasPage").then((m) => ({ default: m.CanvasPage })),
  ),
  hub: createRegisteredLazyView("hub", () =>
    import("./components/Hub").then((m) => ({ default: m.Hub })),
  ),
  canvasManager: createRegisteredLazyView("canvasManager", () =>
    import("./components/CanvasManagerModal").then((m) => ({ default: m.CanvasManagerModal })),
  ),
  identityManager: createRegisteredLazyView("identityManager", () =>
    import("./components/IdentityManagerModal").then((m) => ({ default: m.IdentityManagerModal })),
  ),
};

const LazyChatHandoffModalHost = lazy(() =>
  import("./components/ChatHandoffModal").then((m) => ({ default: m.ChatHandoffModalHost })),
);
const LazyFolderSettingsModalHost = lazy(() =>
  import("./components/FolderSettingsModal").then((m) => ({ default: m.FolderSettingsModalHost })),
);
const LazyRulePrompts = lazy(() =>
  import("./components/RulePrompts").then((m) => ({ default: m.RulePrompts })),
);
const LazyWorkdeskView = lazy(() =>
  import("./workdesk/WorkdeskView").then((m) => ({ default: m.WorkdeskView })),
);
const LazyWorkspaceManagerPill = lazy(() =>
  import("./toolbar/WorkspaceManagerPill").then((m) => ({ default: m.WorkspaceManagerPill })),
);
const LazyNavigator = lazy(() =>
  import("./toolbar/Navigator").then((m) => ({ default: m.Navigator })),
);
const LazyManagerSetupCard = lazy(() =>
  import("./components/ManagerSetupCard").then((m) => ({ default: m.ManagerSetupCard })),
);
const LazyComposerBar = lazy(() =>
  import("./components/ComposerBar").then((m) => ({ default: m.ComposerBar })),
);
const LazyCanvasTourBar = lazy(() =>
  import("./board/CanvasTourBar").then((m) => ({ default: m.CanvasTourBar })),
);
const LazyRemoteWorkdeskPane = lazy(() =>
  import("./remote/RemoteWorkdeskPane").then((m) => ({ default: m.RemoteWorkdeskPane })),
);
const LazyNewCanvasDialog = lazy(() =>
  import("./components/NewCanvasDialog").then((m) => ({ default: m.NewCanvasDialog })),
);
const LazyAgentProfilePromptModal = lazy(() =>
  import("./components/AgentProfilePromptModal").then((m) => ({ default: m.AgentProfilePromptModal })),
);

function useAppLazyViewShouldMount(id: AppZeroPropLazyViewId): boolean {
  const onboardingDismissed = usePreferencesStore((s) => (id === "onboarding" ? s.onboardingDismissed : true));
  const onboardingReplay = useOnboardingStore((s) => (id === "onboarding" ? s.modalReplayOpen : false));
  const projectCount = useProjectStore((s) => (id === "onboarding" ? s.projects.length : 1));
  const tourOpen = useOnboardingStore((s) => (id === "spotlightTour" ? s.tourOpen : false));
  const walkthroughOpen = useOnboardingStore((s) => (id === "walkthroughVideo" ? s.walkthroughOpen : false));
  const searchOpen = useSearchStore((s) => (id === "search" ? s.open : false));
  const sessionsOpen = useCanvasStore((s) => (id === "sessions" ? s.sessionsOverlayOpen : false));
  const snapshotOpen = useSnapshotHistoryStore((s) => (id === "snapshotHistory" ? s.open : false));
  const fileEditorOpen = useCanvasStore((s) => (id === "fileEditor" ? s.fileEditorPath !== null : false));
  const canvasPageOpen = useCanvasPageStore((s) => (id === "canvasPage" ? s.page !== null : false));
  const hubOpen = useHubStore((s) => (id === "hub" ? s.open : false));
  const canvasManagerOpen = useCanvasManagerStore((s) => (id === "canvasManager" ? s.open : false));
  const identityManagerOpen = useIdentityManagerStore((s) => (id === "identityManager" ? s.open : false));

  let isOpen = false;
  switch (id) {
    case "onboarding":
      isOpen = onboardingReplay || (!onboardingDismissed && projectCount === 0);
      break;
    case "spotlightTour":
      isOpen = tourOpen;
      break;
    case "walkthroughVideo":
      isOpen = walkthroughOpen;
      break;
    case "search":
      isOpen = searchOpen;
      break;
    case "sessions":
      isOpen = sessionsOpen;
      break;
    case "snapshotHistory":
      isOpen = snapshotOpen;
      break;
    case "fileEditor":
      isOpen = fileEditorOpen;
      break;
    case "canvasPage":
      isOpen = canvasPageOpen;
      break;
    case "hub":
      isOpen = hubOpen;
      break;
    case "canvasManager":
      isOpen = canvasManagerOpen;
      break;
    case "identityManager":
      isOpen = identityManagerOpen;
      break;
  }
  return useMountOnceOpened(isOpen);
}

function AppLazyViewSlot({ id }: { id: AppZeroPropLazyViewId }) {
  const descriptor = LAZY_VIEW_DESCRIPTORS[id];
  const mounted = useAppLazyViewShouldMount(descriptor.id as AppZeroPropLazyViewId);
  if (!mounted) return null;
  const Component = APP_LAZY_VIEW_COMPONENTS[descriptor.id as AppZeroPropLazyViewId];
  return (
    <Suspense fallback={null}>
      <Component />
    </Suspense>
  );
}

export function getRegisteredAppLazyViewIds(): readonly AppHostLazyViewId[] {
  return APP_HOST_LAZY_VIEW_IDS;
}

export function preloadAppLazyView(id: LazyViewId): Promise<unknown> {
  return lazyViewRegistry.preload(id);
}

function isSkipRestoreSnapshot(
  snapshot: ReturnType<typeof readWorkspaceSnapshot>,
): snapshot is SkipRestoreSnapshot {
  return !!snapshot && "skipRestore" in snapshot;
}

function selectFocusedTerminalBuffer(): boolean {
  const { projects } = useProjectStore.getState();
  for (const project of projects) {
    for (const worktree of project.worktrees) {
      for (const terminal of worktree.terminals) {
        if (terminal.focused) {
          return selectAllTerminalRuntime(terminal.id);
        }
      }
    }
  }

  return false;
}

function useWorktreeWatcher() {
  const projectCount = useProjectStore((s) => s.projects.length);

  useEffect(() => {
    if (!window.feynest || projectCount === 0) return;

    const inFlight = new Set<string>();
    const pending = new Set<string>();
    const latestSeqByPath = new Map<string, number>();
    let disposed = false;

    const scheduleRescan = (projectPath: string) => {
      if (inFlight.has(projectPath)) {
        pending.add(projectPath);
        return;
      }

      inFlight.add(projectPath);
      const seq = (latestSeqByPath.get(projectPath) ?? 0) + 1;
      latestSeqByPath.set(projectPath, seq);

      void window.feynest.project
        .rescanWorktrees(projectPath)
        .then((worktrees) => {
          if (disposed) return;
          if (latestSeqByPath.get(projectPath) !== seq) return;
          useProjectStore.getState().syncWorktrees(projectPath, worktrees);
        })
        .catch((err) => {
          if (!disposed) {
            console.error(
              `[useWorktreeWatcher] failed to rescan ${projectPath}:`,
              err,
            );
          }
        })
        .finally(() => {
          inFlight.delete(projectPath);
          if (!disposed && pending.delete(projectPath)) {
            scheduleRescan(projectPath);
          }
        });
    };

    const rescanAll = () => {
      const { projects } = useProjectStore.getState();
      for (const p of projects) {
        scheduleRescan(p.path);
      }
    };

    const stopPolling = startWorktreePolling({
      active: () => document.visibilityState === "visible" && document.hasFocus(),
      rescan: rescanAll, window, document,
    });
    return () => {
      disposed = true;
      stopPolling();
    };
  }, [projectCount]);
}

function useStatePersistence() {
  useEffect(() => {
    if (!window.feynest) return;
    window.feynest.state
      .load()
      .then(async (saved) => {
        const restored = readWorkspaceSnapshot(saved);
        if (!restored) {
          // Nothing saved yet is fine; something that can't be read isn't.
          const empty = !saved || (typeof saved === "object" && Object.keys(saved).every((k) => k === "skipRestore"));
          if (!empty) throw new Error("The saved workdesks aren't in a form this Feynest can read.");
          await window.feynest.state.opened();
          return;
        }
        if (isSkipRestoreSnapshot(restored)) {
          await window.feynest.state.opened();
          await window.feynest.state.save({ skipRestore: false });
          return;
        }
        restoreWorkspaceSnapshot(restored);
        useWorkspaceStore.getState().setWorkspacePath(null);
        useWorkspaceStore.getState().markClean();
        await window.feynest.state.opened();
      })
      .catch((err) => {
        console.error("[useStatePersistence] failed to load state:", err);
        noteNotOpened();
      })
      // With the workdesk in place, what wires were waiting on before a
      // restart can be matched to its terminals.
      .finally(() => {
        wiresWindowReady().catch((err) => console.error("[wires] couldn't tell main the window is ready", err));
      });
  }, []);
}

function useAutoSave() {
  useEffect(() => {
    if (!window.feynest) return;

    const saveSnapshot = async () => {
      const startedAt = performance.now();
      try {
        await window.feynest.state.save(snapshotState());
        useWorkspaceStore.setState((state) => ({
          ...state,
          lastSavedAt: Date.now(),
        }));
        // Throttled history capture rides on the autosave heartbeat — see
        // MIN_HISTORY_INTERVAL_MS in snapshotHistory.ts. Awaiting the autosave
        // first guarantees state.json and the history slot agree.
        void import("./snapshotHistory").then((m) => m.appendSnapshotToHistory());
        // Same heartbeat, its own (longer) throttle — see captureTopology.ts.
        recordTopologyCheckpoint();
      } catch (err) {
        console.error("[useAutoSave] failed to save recovery snapshot:", err);
        if (refusedUnopened(err)) noteNotOpened();
      } finally {
        logSlowRendererPath("App.autoSaveSnapshot", startedAt, {
          thresholdMs: 20,
        });
      }
    };

    const scheduler = startAutoSaveScheduler({
      source: useWorkspaceStore,
      save: () => {
        void saveSnapshot();
      },
    });

    // Closes the gap where a quit shortly after a change loses that change
    // even on a clean quit — see requestFinalFlushAndWait in
    // electron/main.ts's "will-quit" handler, which pushes this event and
    // waits (with a timeout) for the ack below before destroying any PTYs.
    const unsubscribeFlush = window.feynest.state.onFlushBeforeQuit(() => {
      scheduler.cancelPendingSave();
      // Uses the refreshing variant (not plain saveSnapshot/snapshotState)
      // per its own doc comment: close-time saves should re-read live
      // Claude session state from disk first, so a /resume switch or
      // permission-mode change from moments ago is actually captured, not
      // just whatever was already cached at the last debounced autosave.
      snapshotStateWithRefresh()
        .then((snap) => window.feynest.state.save(snap))
        .then(() => {
          useWorkspaceStore.setState((state) => ({
            ...state,
            lastSavedAt: Date.now(),
          }));
        })
        .catch((err) => {
          console.error("[useAutoSave] failed to flush before quit:", err);
        })
        .finally(() => window.feynest.state.notifyFlushComplete());
    });

    return () => {
      scheduler.stop();
      unsubscribeFlush();
    };
  }, []);
}

function useWorkspaceOpen() {
  useEffect(() => {
    const handler = async (e: Event) => {
      const { dirty } = useWorkspaceStore.getState();
      if (dirty) {
        const t = getTranslations();
        const ok = await confirmAsync({
          title: t.workdesk_open_unsaved_title,
          body: t.workdesk_open_unsaved_body,
          confirmLabel: t.workdesk_open_unsaved_action,
          confirmTone: "danger",
          focusCancel: true,
        });
        if (!ok) return;
      }

      const raw = (e as CustomEvent<string>).detail;
      try {
        const restored = readWorkspaceSnapshot(raw);
        if (!restored || isSkipRestoreSnapshot(restored)) {
          return;
        }
        restoreWorkspaceSnapshot(restored);
        useWorkspaceStore.getState().setWorkspacePath(null);
        useWorkspaceStore.getState().markClean();
      } catch (err) {
        console.error(
          "[useWorkspaceOpen] failed to parse workspace file:",
          err,
        );
      }
    };
    window.addEventListener("feynest:open-workspace", handler);
    return () =>
      window.removeEventListener("feynest:open-workspace", handler);
  }, []);
}


export function App() {
  useWorktreeWatcher();
  // Prune cached worktree file lists and repo diff/git caches when projects
  // are removed or the user switches workdesks.
  useEffect(() => {
    const collectActivePaths = (): Set<string> => {
      const active = new Set<string>();
      for (const project of useProjectStore.getState().projects) {
        active.add(project.path);
        for (const wt of project.worktrees) active.add(wt.path);
      }
      return active;
    };
    const prune = () => {
      const active = collectActivePaths();
      useWorktreeFilesStore.getState().prune(active);
      useLeftPanelRepoStore.getState().prunePaths(active);
    };
    let prevKey = [...collectActivePaths()].sort().join("\0");
    let prevCanvasId = useCanvasRegistryStore.getState().activeCanvasId;
    const unsubProjects = useProjectStore.subscribe(() => {
      const nextKey = [...collectActivePaths()].sort().join("\0");
      if (nextKey === prevKey) return;
      prevKey = nextKey;
      prune();
    });
    const unsubCanvas = useCanvasRegistryStore.subscribe((state) => {
      if (state.activeCanvasId === prevCanvasId) return;
      prevCanvasId = state.activeCanvasId;
      prevKey = [...collectActivePaths()].sort().join("\0");
      prune();
    });
    return () => {
      unsubProjects();
      unsubCanvas();
    };
  }, []);
  // Imported profiles go stale; copy them from Chrome again (SHR-132).
  useEffect(() => (window.feynest ? startChromeAutoSync() : undefined), []);
  // Full screen has no title strip: the OS shows its own bar on hover.
  useEffect(() => {
    if (!window.feynest?.app.onFullScreenChange) return;
    const off = window.feynest.app.onFullScreenChange(setWindowFullScreen);
    void window.feynest.app.isFullScreen().then(setWindowFullScreen, (error) => {
      console.warn("[title-strip] couldn't read full screen state", error);
    });
    return off;
  }, []);
  // Tasks change in the main process: an agent's work, the CLI, what's seen of a terminal.
  useEffect(() => (window.feynest?.tasks ? startTasks() : undefined), []);
  // Workdesks on your other hosts, as those hosts report them.
  useEffect(() => startRemoteHosts(), []);
  // Each agent keeps one name; ones from before that are named once (T-22).
  useEffect(() => keepAgentNamesSettled(), []);
  useStatePersistence();
  useAutoSave();
  useWorkspaceOpen();
  useKeyboardShortcuts();
  useAttention();
  useNativeMenu();
  useNotchBridge();
  useWindowStillness();
  const t = useT();
  const composerEnabled = usePreferencesStore((s) => s.composerEnabled);
  const gridMode = useWorkdeskViewStore((s) => s.mode === "grid");
  const globalSearchEnabled = usePreferencesStore((s) => s.globalSearchEnabled);
  const summaryEnabled = usePreferencesStore((s) => s.summaryEnabled);
  const completionGlowEnabled = usePreferencesStore(
    (s) => s.completionGlowEnabled,
  );

  useEffect(() => {
    if (!summaryEnabled) return;
    return startAutoSummaryWatcher();
  }, [summaryEnabled]);

  useEffect(() => initUpdaterListeners(), []);
  // Keeps main's view of the active canvas current, so prompt entries — which
  // arrive from the hook socket in main, not here — get attributed to the right
  // canvas. Subscribing rather than reading once: switching canvases has to
  // move subsequent entries with it.
  useEffect(() => {
    setCaptureCanvas(useCanvasRegistryStore.getState().activeCanvasId);
    return useCanvasRegistryStore.subscribe((state, prev) => {
      if (state.activeCanvasId !== prev.activeCanvasId) {
        setCaptureCanvas(state.activeCanvasId);
      }
    });
  }, []);
  useEffect(() => {
    void useSnapshotHistoryStore.getState().refresh();
  }, []);
  useEffect(() => {
    void hydrateApiKey();
  }, []);
  useEffect(() => {
    if (!window.feynest?.sessions) return;
    return initSessionStoreIPC();
  }, []);
  useEffect(() => {
    if (!window.feynest?.browser?.onBridgeCall) return;
    return initBridgeActivityIPC();
  }, []);
  // What browser data is on disk, against the profiles this workspace knows.
  // Run at startup and again whenever the profile list changes — a restore that
  // dropped every imported profile is exactly the case this catches, and the
  // workspace only finishes loading after mount. Nothing is acted on: these
  // folders hold real sign-ins, so the manager suggests and the user decides.
  useEffect(() => {
    if (!window.feynest?.browserIdentity?.listOrphanPartitions) return;
    const refresh = () => void useIdentityManagerStore.getState().refreshOrphans();
    refresh();
    let known = Object.keys(useIdentityStore.getState().identities).sort().join();
    return useIdentityStore.subscribe((state) => {
      const next = Object.keys(state.identities).sort().join();
      if (next === known) return;
      known = next;
      refresh();
    });
  }, []);
  useEffect(() => {
    if (!window.feynest?.browser?.onCanvasBridgeEvent) return;
    return initCanvasBridgeEventIPC();
  }, []);
  useEffect(() => startAgentAvailability(), []);
  // Who drives each browser tile, for the bar on it (src/browser/browserDriving.ts).
  useEffect(() => startBrowserDriving(), []);
  useEffect(() => {
    return window.feynest?.terminal?.onCompactionUnavailable?.(({ reason }) => {
      useNotificationStore.getState().notify("warn", `Feynest skipped its compaction setting; the agent will use its own settings. Could not inspect ${reason}`);
    });
  }, []);
  useEffect(() => {
    if (!window.feynest?.terminal?.onToolsUnavailable) return;
    return window.feynest.terminal.onToolsUnavailable(({ terminalType, reason }) => {
      useNotificationStore
        .getState()
        .notify(
          "warn",
          `This ${terminalType ?? "agent"} terminal has no Feynest workdesk tools: ${reason}`,
        );
    });
  }, []);
  useEffect(() => {
    if (!window.feynest?.browser?.onExternalAuthRedirect) return;
    return window.feynest.browser.onExternalAuthRedirect(({ url, identityId }) => {
      let host = url;
      try {
        host = new URL(url).hostname;
      } catch {
        // keep raw url as fallback
      }
      const profile = identityId ? useIdentityStore.getState().identities[identityId] : undefined;
      useNotificationStore
        .getState()
        .notify(
          "info",
          profile?.provenance
            ? `Sign in opened in Chrome, in the profile “${profile.provenance.sourceProfileName}”. Once you're signed in there, Feynest syncs “${profile.name}” by itself; then reload the page.`
            : `Opened ${host} in your browser to sign in — the embedded browser can't complete Google/Microsoft-style sign-in.`,
        );
    });
  }, []);
  useEffect(() => {
    if (!window.feynest?.browser?.onPopupRequested) return;
    return window.feynest.browser.onPopupRequested(
      ({ url, profileId, sourceWebContentsId }) => {
        const sourceCardId =
          findBrowserCardByWebContentsId(sourceWebContentsId) ?? null;
        const source = sourceCardId
          ? useBrowserCardStore.getState().cards[sourceCardId]
          : undefined;
        // Offset from the opener so the new tile is visibly related to it and
        // does not land exactly on top, the way a stacked window would.
        const position = source
          ? { x: source.x + 48, y: source.y + 48 }
          : undefined;
        const popupId = addPopupBrowserCardToScene({ url, identityId: profileId, sourceCardId, position });
        // The agents driving the page that opened it can carry on in it.
        if (sourceCardId) wirePopupLikeOpener(sourceCardId, popupId);
      },
    );
  }, []);
  // The half of ⌘F / ⌘± that the renderer can never see for itself: once the
  // user clicks into a page, its keys go to the guest and stop there. Main
  // recognises the four chords and sends the name back; matching it to a tile
  // is the same webContents-id lookup the popup path uses.
  useEffect(() => {
    if (!window.feynest?.browser?.onGuestShortcut) return;
    return window.feynest.browser.onGuestShortcut(
      ({ shortcut, sourceWebContentsId }) => {
        const cardId = findBrowserCardByWebContentsId(sourceWebContentsId);
        if (!cardId) return;
        recordZoomSurface({ kind: "browser", cardId });
        if (shortcut === "find") openBrowserNodeFind(cardId);
        else if (shortcut === "zoom-in") stepBrowserNodeZoom(cardId, "in");
        else if (shortcut === "zoom-out") stepBrowserNodeZoom(cardId, "out");
        else resetBrowserNodeZoom(cardId);
      },
    );
  }, []);
  // A `sends-replies-to` wire fires here: the agent finishes, its answer is
  // typed into the chat page at the other end and submitted, and that is the
  // whole interaction — nothing reads the response back.
  useEffect(() => installReplyDelivery(), []);
  useEffect(() => installWireMailbox(), []);
  useEffect(() => { startAgentActivity(); return stopAgentActivity; }, []);
  // The renderer sends structure; the main process publishes live activity.
  useEffect(() => {
    const notify = window.feynest?.mobile?.notifyWorkdesksChanged;
    if (!notify) return;
    const fingerprint = () => {
      const reg = useCanvasRegistryStore.getState();
      const liveProjects = useProjectStore.getState().projects;
      return reg.canvases
        .map((c) => {
          const isActive = c.id === reg.activeCanvasId;
          const projects = isActive ? liveProjects : (c.scene?.projects ?? []);
          const terms = projects.flatMap((p) =>
            p.worktrees.flatMap((w) =>
              w.terminals
                .filter((t) => !t.stashed)
                .map((t) => {
                  return `${t.id}:${t.type}:${t.chatMode ? 1 : 0}:${t.origin ?? ""}:${t.parentTerminalId ?? ""}:${t.customTitle ?? ""}:${t.agentName ?? ""}`;
                }),
            ),
          );
          return `${c.id}|${c.name}|${c.workspaceManagerTerminalId ?? ""}|${terms.join(",")}`;
        })
        .join(";");
    };
    let last = fingerprint();
    const check = () => {
      const next = fingerprint();
      if (next !== last) {
        last = next;
        notify();
      }
    };
    const u1 = useProjectStore.subscribe(check);
    const u2 = useCanvasRegistryStore.subscribe(check);
    const u3 = useTerminalRuntimeStateStore.subscribe(check);
    return () => {
      u1();
      u2();
      u3();
    };
  }, []);
  useEffect(() => {
    void hydrateLivingPaperFlag();
  }, []);
  useEffect(() => installRereadNotes(), []);
  // Where pasted text came from (SHR-62): which node has focus, and copies
  // made inside browser tiles.
  useEffect(() => installHandoffFocusTracking(), []);
  // Last-interacted zoom surface (chat / browser / canvas) for ⌘+ / ⌘− / ⌘0.
  useEffect(() => installZoomSurfaceTracking(), []);
  useEffect(() => installRunStartCheckpoint(), []);
  useEffect(() => installManagerChatListener(), []);
  useEffect(() => initAccountsStore(), []);
  useEffect(() => initHarnessProfilesStore(), []);
  useEffect(() => initCustomAgentsStore(), []);
  useEffect(() => {
    if (!window.feynest?.browser?.onDownloadEvent) return;
    return window.feynest.browser.onDownloadEvent((event) => {
      const notice =
        event.phase === "started"
          ? downloadStartedNotice(event.filename)
          : downloadDoneNotice(event.outcome ?? "interrupted", event.filename);
      if (notice) {
        // "Show in Finder" goes back through main by token — the renderer is
        // never given the path, so it cannot end up in state or a snapshot.
        const token = event.revealToken;
        const action = token
          ? {
              label: "Show in Finder",
              run: () => { void window.feynest?.browser?.revealDownload?.(token); },
            }
          : undefined;
        useNotificationStore.getState().notify(notice.type, notice.message, action);
      }
      if (event.phase !== "done" || event.outcome !== "completed") return;
      // Listed in each browser node's menu, newest first.
      if (event.revealToken) useBrowserTabStateStore.getState().addDownload(event.filename, event.revealToken);
      // A file the user now has is a choice point, not activity: it is the
      // one thing from a browsing session that outlives the session. Recorded
      // only when it can be attributed to a node — an entry with no node to
      // hang off joins to nothing.
      const cardId =
        event.sourceWebContentsId === null
          ? undefined
          : findBrowserCardByWebContentsId(event.sourceWebContentsId);
      if (!cardId) return;
      const card = useBrowserCardStore.getState().cards[cardId];
      recordDecision({
        kind: "browser_action",
        node: `browser:${cardId}`,
        action: "download",
        backend: "managed",
        by: "user",
        ok: true,
        url: event.url,
        ...(card ? { profile: card.identityId } : {}),
      });
    });
  }, []);
  useEffect(() => {
    if (!window.feynest?.menu) return;
    const removeOpenFolderListener = window.feynest.menu.onOpenFolder(
      async (dirPath: string) => {
        await addProjectFromDirectoryPath(dirPath, t);
      },
    );
    const removeSelectAllListener = window.feynest.menu.onSelectAll(() => {
      performContextualSelectAll(
        document.activeElement,
        selectFocusedTerminalBuffer,
      );
    });

    return () => {
      removeOpenFolderListener();
      removeSelectAllListener();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [t]);

  useEffect(() => {
    const openFromPayload = (detail?: {
      id?: string;
      reportId?: string;
      area?: BugArea;
      failure?: string;
    }) => {
      const targetId = detail?.id ?? detail?.reportId;
      if (targetId) {
        void useBugReportStore.getState().openExisting(targetId);
      } else {
        void useBugReportStore.getState().openNew({
          ...(detail?.area ? { area: detail.area } : {}),
          ...(detail?.failure ? { failure: detail.failure } : {}),
        });
      }
    };

    const onCustomOpen = (e: Event) => {
      const detail = (
        e as CustomEvent<{ id?: string; reportId?: string; area?: BugArea; failure?: string }>
      ).detail;
      openFromPayload(detail);
    };
    window.addEventListener("feynest:open-bug-report", onCustomOpen);

    const bugReportsApi = getWindowBugReportsApi();
    const unsubs: Array<() => void> = [];
    if (bugReportsApi?.onChanged) {
      unsubs.push(
        bugReportsApi.onChanged((reports) => {
          useBugReportStore.getState().syncReports(reports);
        }),
      );
    }
    const menuOpenHook = bugReportsApi?.onOpenRequested ?? bugReportsApi?.onOpen;
    if (menuOpenHook) {
      unsubs.push(
        menuOpenHook((payload) => {
          bugReportsApi?.ackOpen?.();
          openFromPayload(payload);
        }),
      );
    }
    const menuReportProblem = (
      window.feynest?.menu as
        | { onReportProblem?: (cb: (payload?: { id?: string; area?: BugArea; failure?: string }) => void) => () => void }
        | undefined
    )?.onReportProblem;
    if (menuReportProblem) {
      unsubs.push(
        menuReportProblem((payload) => {
          bugReportsApi?.ackOpen?.();
          openFromPayload(payload);
        }),
      );
    }

    return () => {
      window.removeEventListener("feynest:open-bug-report", onCustomOpen);
      for (const off of unsubs) off();
    };
  }, []);

  useEffect(() => {
    loadAllDownloadedFonts();
  }, []);

  useEffect(() => subscribeWindowTitle(), []);

  useEffect(() => {
    const findCanvasView = (workdeskId?: string | null) => {
      const { canvases, activeCanvasId } = useCanvasRegistryStore.getState();
      const targetId = workdeskId && workdeskId.trim() ? workdeskId.trim() : activeCanvasId;
      if (targetId === activeCanvasId) {
        return {
          canvasId: activeCanvasId,
          isActive: true,
          projects: useProjectStore.getState().projects,
          cards: useBrowserCardStore.getState().cards,
          board: useBoardStore.getState().elements,
          connections: Object.values(useConnectionStore.getState().connections),
          files: Object.values(useFileTileStore.getState().tiles).map((tile) => tile.path),
          workspaceManagerTerminalId: getWorkspaceManagerTerminalId(activeCanvasId),
        };
      }
      const canvas = canvases.find((c) => c.id === targetId);
      if (!canvas) return null;
      return {
        canvasId: canvas.id,
        isActive: false,
        projects: canvas.scene?.projects ?? [],
        cards: canvas.scene?.browserCards ?? {},
        board: canvas.scene?.board ?? [],
        connections: Object.values(canvas.scene?.connections ?? {}),
        files: Object.values(canvas.scene?.fileTiles ?? {}).map((tile) => tile.path),
        workspaceManagerTerminalId: canvas.workspaceManagerTerminalId ?? null,
      };
    };

    const findTerminalInAnyCanvas = (terminalId: string) => {
      const { canvases, activeCanvasId } = useCanvasRegistryStore.getState();
      const activeFound = findTerminal(terminalId);
      if (activeFound) {
        return { ...activeFound, canvasId: activeCanvasId, isActive: true };
      }
      for (const canvas of canvases) {
        if (canvas.id === activeCanvasId) continue;
        for (const project of canvas.scene?.projects ?? []) {
          for (const worktree of project.worktrees) {
            const terminal = worktree.terminals.find((t) => t.id === terminalId);
            if (terminal) {
              return { terminal, worktree, project, canvasId: canvas.id, isActive: false };
            }
          }
        }
      }
      return null;
    };

    const resolveTerminalOnCanvas = (terminal: any, isActive: boolean) => {
      if (isActive) return resolveTerminalWithRuntimeState(terminal);
      const runtime = getTerminalRuntime(terminal.id);
      const ptyId = getLivePtyId(terminal.id);
      return {
        ...terminal,
        ...(runtime ? { status: runtime.currentStatus } : {}),
        ...(ptyId != null ? { ptyId } : {}),
      };
    };

    const api = {
      getProjects: (workdeskId?: string) => {
        const view = findCanvasView(workdeskId);
        if (!view) return [];
        return JSON.parse(
          JSON.stringify(
            view.projects.map((p: any) => ({
              id: p.id,
              name: p.name,
              path: p.path,
              collapsed: p.collapsed,
              worktrees: p.worktrees.map((w: any) => ({
                id: w.id,
                name: w.name,
                path: w.path,
                terminals: w.terminals.map((t: any) => {
                  const liveTerminal = resolveTerminalOnCanvas(t, view.isActive);
                  return {
                    id: liveTerminal.id,
                    title: liveTerminal.title,
                    customTitle: liveTerminal.customTitle,
                    agentName: liveTerminal.agentName,
                    starred: liveTerminal.starred,
                    type: liveTerminal.type,
                    status: liveTerminal.status,
                    ptyId: liveTerminal.ptyId,
                    width: liveTerminal.width,
                    height: liveTerminal.height,
                    parentTerminalId: liveTerminal.parentTerminalId,
                  };
                }),
              })),
            })),
          ),
        );
      },

      addProject: (projectData: any) => {
        useProjectStore.getState().addProject(projectData);
        return true;
      },

      removeProject: (projectId: string) => {
        useProjectStore.getState().removeProject(projectId);
        return true;
      },

      addTerminal: (
        projectId: string,
        worktreeId: string,
        type: string,
        prompt?: string,
        autoApprove?: boolean,
        parentTerminalId?: string | null,
        axiom?: AxiomIdentity | null,
        delegation?: { delegationRootId?: string; delegationDepth?: number; autoApprove?: boolean; origin?: "user" | "agent" },
      ) => {
        const terminal = createTerminalInScene({
          projectId,
          worktreeId,
          type: type as any,
          initialPrompt: prompt,
          autoApprove,
          origin: "agent",
          parentTerminalId: parentTerminalId ?? undefined,
          ...(axiom ? { axiom } : {}),
          ...(delegation ?? {}),
        });
        return JSON.parse(JSON.stringify(terminal));
      },

      removeTerminal: async (
        projectId: string,
        worktreeId: string,
        terminalId: string,
      ) => {
        return await closeTerminalInScene(projectId, worktreeId, terminalId);
      },

      syncWorktrees: (projectPath: string, worktrees: any[], workdeskId?: string) => {
        const { activeCanvasId } = useCanvasRegistryStore.getState();
        if (!workdeskId || workdeskId === activeCanvasId) {
          useProjectStore.getState().syncWorktrees(projectPath, worktrees);
        } else {
          useCanvasRegistryStore.getState().syncBackgroundWorktrees(workdeskId, projectPath, worktrees);
        }
        return true;
      },

      getTerminal: (terminalId: string) => {
        const { projects } = useProjectStore.getState();
        for (const p of projects) {
          for (const w of p.worktrees) {
            const t = w.terminals.find((t: any) => t.id === terminalId);
            if (t) {
              const liveTerminal = resolveTerminalWithRuntimeState(t);
              return JSON.parse(
                JSON.stringify({
                  id: liveTerminal.id,
                  title: liveTerminal.title,
                  customTitle: liveTerminal.customTitle,
                  agentName: liveTerminal.agentName,
                  starred: liveTerminal.starred,
                  type: liveTerminal.type,
                  status: liveTerminal.status,
                  ptyId: liveTerminal.ptyId,
                  width: liveTerminal.width,
                  height: liveTerminal.height,
                  parentTerminalId: liveTerminal.parentTerminalId,
                  projectId: p.id,
                  worktreeId: w.id,
                  worktreePath: w.path,
                }),
              );
            }
          }
        }
        return null;
      },

      setCustomTitle: (terminalId: string, customTitle: string) => {
        const { projects } = useProjectStore.getState();
        for (const p of projects) {
          for (const w of p.worktrees) {
            const t = w.terminals.find((t) => t.id === terminalId);
            if (t) {
              updateTerminalCustomTitleInScene(
                p.id,
                w.id,
                terminalId,
                customTitle,
              );
              return true;
            }
          }
        }
        throw new Error("Terminal not found");
      },

      listBrowserCards: () => {
        return JSON.parse(
          JSON.stringify(Object.values(useBrowserCardStore.getState().cards)),
        );
      },

      addBrowserCard: (url: string, x?: number, y?: number) => {
        const position =
          typeof x === "number" && typeof y === "number" ? { x, y } : undefined;
        return addBrowserCardToScene(position, url);
      },

      updateBrowserCard: (id: string, patch: Record<string, unknown>) => {
        if (!useBrowserCardStore.getState().cards[id]) {
          throw new Error(`Browser card not found: ${id}`);
        }
        updateBrowserCardInScene(id, patch);
        return true;
      },

      removeBrowserCard: (id: string) => {
        if (!useBrowserCardStore.getState().cards[id]) {
          throw new Error(`Browser card not found: ${id}`);
        }
        removeBrowserCardFromScene(id);
        return true;
      },

      // Backs the feynest-bridge MCP server's gating check
      // (feynest-bridge/src/mcp-server.ts) and the server's per-call check in
      // electron/api-server.ts: a terminal's browser tools work only on a
      // browser it may read over a wire, which follows the wire's direction
      // and skips plain links. "Most recently connected wins" if a terminal
      // can reach more than one browser. `access` is "read" when the wire is
      // read-only.
      getBrowserBindingForTerminal: (terminalId: string) => {
        let best: { id: string; createdAt: number; access: "read" | "drive" } | null = null;
        for (const end of wireEndsOf("terminal", terminalId)) {
          if (end.kind !== "browser" || !end.can.includes("read")) continue;
          if (!best || end.createdAt > best.createdAt) {
            best = { id: end.id, createdAt: end.createdAt, access: end.can.includes("drive") ? "drive" : "read" };
          }
        }
        return { browserId: best?.id ?? null, access: best?.access ?? null };
      },

      // Backs the remember MCP tool (feynest-bridge/src/mcp-server.ts via
      // electron/api-server.ts's /terminal/:id/remember route). Returns the
      // terminal's own worktree.path, not a re-derived path, so a note
      // written for this terminal lands in that folder's memory.
      getWorktreePathForTerminal: (terminalId: string) => {
        const found = findTerminal(terminalId);
        return { worktreePath: found?.worktree.path ?? null };
      },

      // Backs the emit_event MCP tool (feynest-bridge/src/mcp-server.ts via
      // electron/api-server.ts's /node/:kind/:id/emit route). Unlike
      // getBrowserBindingForTerminal above (which deliberately picks only
      // the most-recently-connected browser for the narrower drive tools),
      // this fans out to *every* connected endpoint — the actual
      // graph-not-point-to-point behavior emit_event is for.
      // Each end says which way its wire runs, so an event doesn't travel
      // up a wire that points at the emitter.
      getConnectionsForNode: (kind: ConnectionEndpoint["kind"], id: string) => {
        // A plain link carries nothing, events included.
        return wireEndsOf(kind, id).filter((end) => !end.plain).map((end) => {
          if (end.kind === "terminal") {
            return {
              kind: "terminal" as const,
              id: end.id,
              ptyId: end.ptyId ?? null,
              terminalType: end.terminalType ?? null,
              worktreePath: end.worktreePath ?? null,
              direction: end.direction,
              can: end.can,
            };
          }
          // A note is reported so callers can see it is connected, but it has
          // no reaction — nodeEmit (electron/api-server.ts) skips notes
          // rather than treating them as a drivable endpoint.
          return { kind: end.kind, id: end.id, direction: end.direction, can: end.can };
        });
      },

      // Backs send_to_connected (electron/wire-message.ts): the sender and
      // everything wired to it.
      getWiresOfTerminal: (terminalId: string) => {
        const found = findTerminal(terminalId);
        if (!found) return null;
        return JSON.parse(
          JSON.stringify({
            sender: {
              id: terminalId,
              title: nodeTitle("terminal", terminalId) ?? terminalId,
              role: endpointRole({ kind: "terminal", id: terminalId }),
            },
            ends: wireEndsOf("terminal", terminalId),
          }),
        );
      },

      appendToNote: (noteId: string, source: string, text: string) =>
        appendToNote(noteId, source, text).then((result) =>
          result.ok ? { ok: true } : { ok: false, detail: result.detail },
        ),

      // Backs the workspace-manager query tools (list_nodes/get_node_state/
      // get_workspace_summary in feynest-bridge/src/mcp-server.ts via
      // electron/api-server.ts). Flat across all three node kinds — no
      // project/worktree nesting — since the PM reasons about the canvas as
      // one flat space, same as focusableNodes.ts's collector does for
      // focus view. Tasks that were never placed on the
      // canvas) are excluded, same as focusableNodes.ts excludes them.
      // The canvas an agent reads (docs/architecture/workdesk-board.md).
      readCanvas: async (...args: Parameters<typeof import("./board/boardForAgents").readCanvas>) =>
        (await import("./board/boardForAgents")).readCanvas(...args),
      pictureOfCanvas: async (...args: Parameters<typeof import("./board/boardForAgents").pictureOfCanvas>) =>
        (await import("./board/boardForAgents")).pictureOfCanvas(...args),
      agentDraws: async (...args: Parameters<typeof import("./board/agentOps").agentDraws>) =>
        (await import("./board/agentOps")).agentDraws(...args),
      agentChanges: async (...args: Parameters<typeof import("./board/agentOps").agentChanges>) =>
        (await import("./board/agentOps")).agentChanges(...args),
      agentDeletes: async (...args: Parameters<typeof import("./board/agentOps").agentDeletes>) =>
        (await import("./board/agentOps")).agentDeletes(...args),
      applyCanvasRequest: async (...args: Parameters<typeof import("./board/agentOps").applyCanvasRequest>) =>
        (await import("./board/agentOps")).applyCanvasRequest(...args),

      listWorkspaceNodes: (forTerminalId?: string | null, everything = true) => {
        // Scope strictly to the calling terminal's own workdesk so a background
        // workdesk's agent never sees another open workdesk's nodes.
        const owner = forTerminalId ? findTerminalInAnyCanvas(forTerminalId) : null;
        if (forTerminalId && !owner) return [];
        const view = owner ? findCanvasView(owner.canvasId) : findCanvasView();
        if (!view) return [];

        const wires = new Map<string, { wire: string; purpose?: string; can: string[] }>();
        if (forTerminalId && view.isActive) {
          for (const end of wireEndsOf("terminal", forTerminalId)) {
            wires.set(`${end.kind === "note" ? end.role : end.kind}:${end.id}`, {
              wire: end.plain ? "relates_only" : end.direction,
              ...(end.purpose ? { purpose: end.purpose } : {}),
              can: end.can.map((ability) => ABILITY_WORDS[ability]),
            });
          }
        } else if (forTerminalId && !view.isActive) {
          for (const conn of view.connections) {
            const fromMe = conn.from.kind === "terminal" && conn.from.id === forTerminalId;
            const toMe = conn.to.kind === "terminal" && conn.to.id === forTerminalId;
            if (!fromMe && !toMe) continue;
            const other = fromMe ? conn.to : conn.from;
            const wire = conn.twoWay || conn.origin === "spawn" ? "both_ways" : fromMe ? "to_it" : "from_it";
            wires.set(`${other.kind}:${other.id}`, {
              wire,
              ...(conn.purpose ? { purpose: conn.purpose } : {}),
              can: [],
            });
          }
        }
        const nodes: Array<{
          kind: "terminal" | "browser" | "note" | "task";
          id: string;
          x: number;
          y: number;
          w: number;
          h: number;
          type: string | null;
          status: string | null;
          title: string | null;
          startedBy: string | null;
          you?: true;
          wire?: string;
          purpose?: string;
          can?: string[];
        }> = [];

        const names = view.isActive ? null : agentNames(agentsIn(view.projects));
        for (const project of view.projects) {
          for (const worktree of project.worktrees) {
            for (const terminal of worktree.terminals) {
              if (terminal.stashed) continue;
              const live = resolveTerminalOnCanvas(terminal, view.isActive);
              nodes.push({
                kind: "terminal",
                id: live.id,
                x: live.x,
                y: live.y,
                w: live.width,
                h: live.height,
                type: live.type,
                status: live.status,
                title: (view.isActive ? agentNameOf(live) : (live.customTitle?.trim() || names?.get(live.id) || agentNameOf(live))) || null,
                startedBy: terminalStartedBy(live),
              });
            }
          }
        }

        for (const card of Object.values(view.cards)) {
          nodes.push({
            kind: "browser",
            id: card.id,
            x: card.x,
            y: card.y,
            w: card.w,
            h: card.h,
            type: null,
            status: null,
            title: card.title || card.url || null,
            startedBy: card.spawnedBy ?? "user",
          });
        }

        if (view.isActive) {
          // Where each shows: Needs you while a drawing request waits on it, as the person sees it.
          const columns = shownColumnsNow(placedTasks().map(({ task }) => task));
          for (const end of noteEnds()) {
            nodes.push({
              kind: end.role,
              id: end.id,
              ...end.rect,
              type: null,
              status: columns.get(end.id) ?? null,
              title: end.title,
              startedBy: null,
            });
          }
        } else {
          for (const note of notes(view.board)) {
            nodes.push({
              kind: "note",
              id: note.id,
              x: note.x,
              y: note.y,
              w: note.w,
              h: note.h,
              type: null,
              status: null,
              title: note.title,
              startedBy: null,
            });
          }
        }

        if (forTerminalId) {
          for (const node of nodes) {
            if (node.kind === "terminal" && node.id === forTerminalId) node.you = true;
            const wire = wires.get(`${node.kind}:${node.id}`);
            if (wire) {
              node.wire = wire.wire;
              if (wire.purpose) node.purpose = wire.purpose;
              node.can = wire.can;
            }
          }
          if (!everything) {
            return JSON.parse(JSON.stringify(nodes.filter((node) => node.you || node.wire)));
          }
        }
        return JSON.parse(JSON.stringify(nodes));
      },

      getNodeState: (kind: "terminal" | "browser" | "note", id: string, workdeskId?: string) => {
        const view = findCanvasView(workdeskId);
        if (!view) return null;
        if (kind === "terminal") {
          for (const project of view.projects) {
            for (const worktree of project.worktrees) {
              const terminal = worktree.terminals.find((t) => t.id === id);
              if (!terminal) continue;
              const live = resolveTerminalOnCanvas(terminal, view.isActive);
              const names = view.isActive ? null : agentNames(agentsIn(view.projects));
              return JSON.parse(
                JSON.stringify({
                  kind: "terminal",
                  id: live.id,
                  type: live.type,
                  status: live.status,
                  title: (view.isActive ? agentNameOf(live) : (live.customTitle?.trim() || names?.get(live.id) || agentNameOf(live))) || null,
                  startedBy: terminalStartedBy(live),
                  x: live.x,
                  y: live.y,
                  w: live.width,
                  h: live.height,
                  worktreePath: worktree.path,
                }),
              );
            }
          }
          return null;
        }
        if (kind === "browser") {
          const card = view.cards[id];
          if (!card) return null;
          return JSON.parse(JSON.stringify(card));
        }
        if (kind === "note") {
          if (view.isActive) {
            const note = noteById(id);
            return note ? { kind: "note", ...note } : null;
          }
          const note = notes(view.board).find((n) => n.id === id);
          return note ? { kind: "note", ...note } : null;
        }
        return null;
      },

      // Backs the worker cap (shared/worker-cap.ts): open terminals and
      // browsers any agent started. What the person opened never counts.
      countManagerWorkers: () => {
        // One app-wide census, including retained and orphaned workers on inactive workdesks.
        const { canvases, activeCanvasId } = useCanvasRegistryStore.getState();
        const projects = [useProjectStore.getState().projects, ...canvases.filter((c) => c.id !== activeCanvasId).map((c) => c.scene.projects)];
        const terminals = new Set<string>();
        for (const scene of projects) for (const p of scene) for (const w of p.worktrees) for (const terminal of w.terminals) {
          if (terminalStartedBy(terminal) !== "user") terminals.add(terminal.id);
        }
        const cards = [useBrowserCardStore.getState().cards, ...canvases.filter((c) => c.id !== activeCanvasId).map((c) => c.scene.browserCards ?? {})];
        const browsers = new Set<string>();
        for (const scene of cards) for (const [id, card] of Object.entries(scene)) {
          if (card && typeof card === "object" && "spawnedBy" in card && card.spawnedBy) browsers.add(id);
        }
        return { terminals: terminals.size, browsers: browsers.size };
      },

      // Backs close_node. The manager is recorded as the one who closed it,
      // with its reason; the same path as the close button otherwise, so the
      // PTY, the tile and the node's wires all go.
      closeNode: async (opts: {
        requesterTerminalId: string;
        kind: "terminal" | "browser";
        id: string;
        reason?: string;
      }) => {
        const by = `terminal:${opts.requesterTerminalId}` as const;
        if (opts.kind === "terminal") {
          const found = findTerminal(opts.id);
          if (found) {
            const closed = await closeTerminalInScene(found.project.id, found.worktree.id, opts.id, by, opts.reason);
            return closed ? { ok: true } : { ok: false, reason: "jobs_kept_running" };
          }
          const bgTarget = findTerminalInAnyCanvas(opts.id);
          const bgRequester = findTerminalInAnyCanvas(opts.requesterTerminalId);
          if (!bgTarget || !bgRequester || bgTarget.canvasId !== bgRequester.canvasId) {
            return { ok: false, reason: "not_found" };
          }
          destroyTerminalRuntimesById([opts.id], bgTarget.canvasId);
          void window.feynest?.terminal?.destroyByTerminal?.(opts.id)?.catch(() => {});
          const removed = useCanvasRegistryStore.getState().removeTerminalFromBackgroundCanvas(bgTarget.canvasId, opts.id);
          if (removed) window.feynest?.mobile?.notifyWorkdesksChanged?.();
          return removed ? { ok: true } : { ok: false, reason: "not_found" };
        }
        if (!useBrowserCardStore.getState().cards[opts.id]) {
          return { ok: false, reason: "not_found" };
        }
        removeBrowserCardFromScene(opts.id, by, opts.reason);
        return { ok: true };
      },

      // Backs send_prompt_to_node: which kind of node an id is, and for a
      // terminal what delivery needs. The manager addresses by id alone, so
      // the kind is looked up here rather than trusted from the caller.
      findPromptTarget: (id: string, workdeskId?: string) => {
        const view = findCanvasView(workdeskId);
        if (!view) return null;
        for (const project of view.projects) {
          for (const worktree of project.worktrees) {
            const terminal = worktree.terminals.find((t) => t.id === id);
            if (terminal) {
              return {
                kind: "terminal" as const,
                id,
                ptyId: getLivePtyId(id),
                terminalType: terminal.type,
                worktreePath: worktree.path,
                startedBy: terminalStartedBy(terminal),
              };
            }
          }
        }
        const card = view.cards[id];
        if (card) {
          return { kind: "browser" as const, id, startedBy: card.spawnedBy ?? "user" };
        }
        if (view.isActive) {
          const end = noteEnd(id);
          if (end) {
            const note = useBoardStore.getState().elements.find((e) => e.id === id);
            const author = note && "author" in note ? note.author : undefined;
            return { kind: end.role, id, startedBy: author && typeof author === "object" && "terminalId" in author && typeof author.terminalId === "string" ? `terminal:${author.terminalId}` : "user" };
          }
        } else {
          const note = notes(view.board).find((n) => n.id === id);
          if (note) {
            return { kind: "note" as const, id, startedBy: "user" };
          }
        }
        return null;
      },

      getWorkspaceLiveSummary: (workdeskId?: string) => {
        const view = findCanvasView(workdeskId);
        if (!view) {
          return {
            terminalCount: 0,
            browserCount: 0,
            noteCount: 0,
            connectionCount: 0,
            statusCounts: {},
            files: [],
          };
        }
        let terminalCount = 0;
        const statusCounts: Record<string, number> = {};
        for (const project of view.projects) {
          for (const worktree of project.worktrees) {
            for (const terminal of worktree.terminals) {
              if (terminal.stashed) continue;
              terminalCount++;
              const live = resolveTerminalOnCanvas(terminal, view.isActive);
              statusCounts[live.status] = (statusCounts[live.status] ?? 0) + 1;
            }
          }
        }
        const browserCount = Object.keys(view.cards).length;
        const noteCount = view.isActive ? notes().length : notes(view.board).length;
        const connectionCount = view.connections.length;
        return {
          terminalCount,
          browserCount,
          noteCount,
          connectionCount,
          statusCounts,
          files: view.files,
        };
      },

      // Live gating check for PM-only routes — compares against the
      // *active* canvas's assignment (see docs/workspace_project_manager.md:
      // Phase 1 scopes "workspace" to the active canvas, not true
      // simultaneous multi-canvas). Checked fresh per call, not cached.
      isWorkspaceManager: (terminalId: string) => {
        return getWorkspaceManagerTerminalId() === terminalId;
      },

      getActiveCanvasId: () => getActiveCanvas().id,

      // Idle agents' sleep (electron/agent-sleep.ts): the person's setting,
      // and the launch that resumes an agent, or null when it shouldn't sleep.
      agentSleepMinutes: () => usePreferencesStore.getState().agentSleep,
      sleepLaunchFor: (terminalId: string, liveSessionId?: string | null) => sleepLaunchFor(terminalId, liveSessionId),

      // Who a task that comes back is told about, when whoever handed it out is gone
      // (electron/manager-notices.ts).
      workdeskManagerOf: (canvasId: string) => getWorkspaceManagerTerminalId(canvasId),

      // Which workdesk this terminal is Manager of, open or background (workdesk links).
      workdeskOfManager: (terminalId: string) =>
        useCanvasRegistryStore.getState().canvases.find((c) => c.workspaceManagerTerminalId === terminalId)?.id ?? null,

      // Feynest on the phone (electron/mobile-bridge): every workdesk's
      // manager, open or not, by the name it has on its workdesk.
      mobileManagers: () => {
        const { canvases, activeCanvasId } = useCanvasRegistryStore.getState();
        return canvases.flatMap((canvas) => {
          const id = canvas.workspaceManagerTerminalId;
          if (!id) return [];
          const projects = canvas.id === activeCanvasId ? useProjectStore.getState().projects : (canvas.scene?.projects ?? []);
          for (const project of projects) {
            for (const worktree of project.worktrees) {
              const terminal = worktree.terminals.find((x) => x.id === id);
              if (!terminal) continue;
              return [{
                terminalId: id,
                workdeskId: canvas.id,
                workdeskName: canvas.name,
                name: terminal.customTitle?.trim() || agentNames(agentsIn(projects)).get(id) || terminal.title,
                type: terminal.type,
                chat: terminal.chatMode === true,
              }];
            }
          }
          return [];
        });
      },

      // Feynest on the phone v2: every workdesk's folders, manager, and all
      // agent threads (both chat-mode AND manager-spawned PTY coding workers;
      // no raw filesystem paths leave the Mac).
      // Internal desktop bridge data. Paths are resolved here and never sent to the phone.
      mobileHistoryFolders: (workdeskId: string) => {
        const registry = useCanvasRegistryStore.getState();
        const canvas = registry.canvases.find(c => c.id === workdeskId);
        if (!canvas) return [];
        const projects = canvas.id === registry.activeCanvasId ? useProjectStore.getState().projects : canvas.scene?.projects ?? [];
        return projects.flatMap(p => [
          { folderId: `${p.id}:${p.worktrees.find(w => w.isPrimary)?.id ?? p.worktrees[0]?.id ?? ""}`, folderName: p.name, path: p.path,
            sessionIds: p.worktrees.flatMap(w => w.terminals.filter(t => !t.stashed).map(t => t.sessionId).filter(Boolean)) },
          ...p.worktrees.filter(w => w.path !== p.path).map(w => ({ folderId: `${p.id}:${w.id}`, folderName: `${p.name} · ${w.name}`, path: w.path,
            sessionIds: w.terminals.filter(t => !t.stashed).map(t => t.sessionId).filter(Boolean) })),
        ]);
      },
      mobileContinueSession: async (opts: { workdeskId: string; provider: "claude" | "codex" | "opencode"; sessionId: string; projectDir: string; title: string; accountId?: string }) => {
        const registry = useCanvasRegistryStore.getState();
        if (!registry.canvases.some(c => c.id === opts.workdeskId)) return { ok: false, refusal: "unknown_workdesk" };
        if (registry.activeCanvasId !== opts.workdeskId) registry.switchCanvas(opts.workdeskId);
        let terminalId = terminalHoldingSession(opts.sessionId);
        if (!terminalId) {
          const target = resumeTargetFor(opts.provider, opts.sessionId, opts.projectDir, opts.title);
          if (!target) return { ok: false, refusal: "unknown_folder", detail: "The session's folder is no longer available. Read its history instead." };
          const terminal = createTerminal(opts.provider, opts.title.slice(0, 60) || undefined, undefined, false, "user", undefined, undefined, undefined, opts.accountId);
          terminal.sessionId = opts.sessionId;
          terminal.chatMode = true;
          terminalId = createTerminalInScene({ projectId: target.projectId, worktreeId: target.worktreeId, terminal, origin: "user" }).id;
        }
        if (terminalId) {
          unstashTerminal(terminalId);
          if (!findTerminal(terminalId)?.terminal.chatMode) await moveManagerToChat(terminalId);
          else await ensureManagerChat(terminalId);
        }
        window.feynest?.mobile?.notifyWorkdesksChanged?.();
        return { ok: true, terminalId };
      },

      mobileWorkdesks: () => {
        const { canvases, activeCanvasId } = useCanvasRegistryStore.getState();
        return canvases.map((canvas) => {
          const isActive = canvas.id === activeCanvasId;
          const projects = isActive ? useProjectStore.getState().projects : (canvas.scene?.projects ?? []);
          const managerId = canvas.workspaceManagerTerminalId ?? null;
          const names = agentNames(agentsIn(projects));
          const folders: Array<{ folderId: string; projectName: string; worktreeName?: string; isPrimary: boolean }> = [];
          const threads: Array<{
            terminalId: string;
            name: string;
            type: string;
            chat: boolean;
            canChat: boolean;
            isManager: boolean;
            parentTerminalId?: string;
            origin?: "agent" | "user";
            folderId: string;
            folderName: string;
          }> = [];
          const folderByPath = new Map<string, { folderId: string; folderName: string }>();
          for (const project of projects) {
            for (const worktree of project.worktrees) {
              const pathKey = worktree.path.replace(/\/+$/, "");
              const existingFolder = folderByPath.get(pathKey);
              const folderId = existingFolder?.folderId ?? `${project.id}:${worktree.id}`;
              const isPrimary = worktree.isPrimary === true || worktree.name === "main" || project.worktrees.length === 1;
              const folderName = existingFolder?.folderName ?? (worktree.name && !isPrimary ? `${project.name} · ${worktree.name}` : project.name);
              folderByPath.set(pathKey, { folderId, folderName });
              if (!existingFolder) folders.push({
                folderId,
                projectName: project.name,
                ...(worktree.name && !isPrimary ? { worktreeName: worktree.name } : {}),
                isPrimary,
              });
              for (const terminal of worktree.terminals) {
                if (terminal.stashed) continue;
                const isManager = terminal.id === managerId;
                const isAgent =
                  terminal.chatMode === true ||
                  isManager ||
                  !!findAgentAdapter(terminal.type) ||
                  (terminal.type === "custom" && !!terminal.customAgentId);
                if (!isAgent) continue;
                threads.push({
                  terminalId: terminal.id,
                  name: terminal.customTitle?.trim() || names.get(terminal.id) || terminal.title,
                  type: terminal.type,
                  chat: terminal.chatMode === true,
                  canChat: hasChatMode(terminal.type, terminal.customAgentId),
                  isManager,
                  ...(terminal.parentTerminalId ? { parentTerminalId: terminal.parentTerminalId } : {}),
                  ...(terminal.origin === "agent" || terminal.origin === "user" ? { origin: terminal.origin } : {}),
                  folderId,
                  folderName,
                });
              }
            }
          }
          const boardEls = isActive ? undefined : (canvas.scene?.board ?? []);
          const workdeskNotes = isActive ? notes() : notes(boardEls ?? []);
          return {
            workdeskId: canvas.id,
            name: canvas.name,
            active: isActive,
            managerId,
            folders,
            threads,
            noteCount: workdeskNotes.length,
          };
        });
      },

      // Notes on one workdesk, for the phone's workdesk drawer.
      mobileNotes: (workdeskId: string) => {
        const { canvases, activeCanvasId } = useCanvasRegistryStore.getState();
        const canvas = canvases.find((c) => c.id === workdeskId);
        if (!canvas) return [];
        const list = canvas.id === activeCanvasId ? notes() : notes(canvas.scene?.board ?? []);
        return list.slice(0, 60).map((n) => ({
          id: n.id,
          workdeskId: canvas.id,
          title: (n.title || "Note").slice(0, 120),
          preview: n.text.replace(/\s+/g, " ").trim().slice(0, 180),
          body: n.text.slice(0, 12_000),
        }));
      },

      // Scoped spawn of a new chat agent from the paired phone on an existing
      // workdesk folder. Always starts in Chat mode so the phone can immediately
      // drive it; never takes raw paths, never enables autoApprove.
      mobileSpawnAgent: async (opts: { workdeskId: string; folderId: string; agent: string; name?: string; prompt?: string }) => {
        const allowed = new Set(["claude", "codex", "opencode", "antigravity"]);
        if (!allowed.has(opts.agent) || !isTerminalType(opts.agent)) {
          return { ok: false, refusal: "malformed", detail: "Unsupported agent" };
        }
        const registry = useCanvasRegistryStore.getState();
        const canvas = registry.canvases.find((c) => c.id === opts.workdeskId);
        if (!canvas) return { ok: false, refusal: "unknown_workdesk" };
        if (registry.activeCanvasId !== opts.workdeskId) {
          registry.switchCanvas(opts.workdeskId);
        }
        const projects = useProjectStore.getState().projects;
        let matched: { projectId: string; worktreeId: string; folderName: string } | null = null;
        for (const project of projects) {
          for (const worktree of project.worktrees) {
            if (`${project.id}:${worktree.id}` === opts.folderId) {
              const isPrimary = worktree.isPrimary === true || project.worktrees.length === 1;
              matched = {
                projectId: project.id,
                worktreeId: worktree.id,
                folderName: worktree.name && !isPrimary ? `${project.name} · ${worktree.name}` : project.name,
              };
              break;
            }
          }
          if (matched) break;
        }
        if (!matched) return { ok: false, refusal: "unknown_folder" };
        const created = createTerminalInScene({
          projectId: matched.projectId,
          worktreeId: matched.worktreeId,
          type: opts.agent,
          origin: "user",
          autoApprove: false,
          role: cleanRoleName(opts.name) ?? undefined,
          promptName: nameFromPrompt(opts.prompt) ?? undefined,
        });
        useProjectStore.getState().setTerminalChatMode(matched.projectId, matched.worktreeId, created.id, true);
        await ensureManagerChat(created.id);
        if (opts.prompt?.trim()) {
          void sendToManagerChat(created.id, opts.prompt.trim());
        }
        window.feynest?.mobile?.notifyWorkdesksChanged?.();
        return {
          ok: true,
          thread: {
            terminalId: created.id,
            workdeskId: canvas.id,
            workdeskName: canvas.name,
            name: created.customTitle?.trim() || created.agentName || created.title,
            agent: created.type,
            chat: true,
            canChat: true,
            isManager: false,
            folderId: opts.folderId,
            folderName: matched.folderName,
          },
        };
      },

      // Scoped launch of a vendor Cloud session from the paired phone, through the
      // exact same launchCloudTerminal path desktop uses. Only proven Cloud providers are accepted.
      mobileSpawnCloudAgent: async (opts: {
        workdeskId: string;
        folderId: string;
        provider: string;
        name?: string;
        prompt?: string;
        environmentId?: string;
        projectRef?: string;
        useLocalBundle?: boolean;
      }) => {
        if (!isCloudCreateProven(opts.provider)) {
          return { ok: false, refusal: "unsupported", detail: "This provider does not have a proven Cloud launch." };
        }
        const registry = useCanvasRegistryStore.getState();
        const canvas = registry.canvases.find((c) => c.id === opts.workdeskId);
        if (!canvas) return { ok: false, refusal: "unknown_workdesk" };
        if (registry.activeCanvasId !== opts.workdeskId) {
          registry.switchCanvas(opts.workdeskId);
        }
        const projects = useProjectStore.getState().projects;
        let matched: { projectId: string; worktreeId: string; folderName: string } | null = null;
        for (const project of projects) {
          for (const worktree of project.worktrees) {
            if (`${project.id}:${worktree.id}` === opts.folderId) {
              const isPrimary = worktree.isPrimary === true || project.worktrees.length === 1;
              matched = {
                projectId: project.id,
                worktreeId: worktree.id,
                folderName: worktree.name && !isPrimary ? `${project.name} · ${worktree.name}` : project.name,
              };
              break;
            }
          }
          if (matched) break;
        }
        if (!matched) return { ok: false, refusal: "unknown_folder" };
        const created = await launchCloudTerminal(
          opts.provider,
          { projectId: matched.projectId, worktreeId: matched.worktreeId },
          {
            input: {
              ...(opts.prompt?.trim() ? { prompt: opts.prompt.trim() } : {}),
              ...(opts.environmentId?.trim() ? { environmentId: opts.environmentId.trim() } : {}),
              ...(opts.projectRef?.trim() ? { projectRef: opts.projectRef.trim() } : {}),
              ...(opts.useLocalBundle ? { useLocalBundle: true } : {}),
            },
          },
        );
        if (!created) {
          return { ok: false, refusal: "failed", detail: "Couldn't start that Cloud session on your Mac." };
        }
        const customTitle = cleanRoleName(opts.name) ?? (opts.name?.trim() ? opts.name.trim().slice(0, 60) : null);
        if (customTitle) {
          updateTerminalCustomTitleInScene(matched.projectId, matched.worktreeId, created.id, customTitle);
        }
        const opensInChat = cloudOpensInChat(opts.provider);
        if (opensInChat) {
          await ensureManagerChat(created.id);
          if (opts.prompt?.trim()) {
            void sendToManagerChat(created.id, opts.prompt.trim());
          }
        }
        window.feynest?.mobile?.notifyWorkdesksChanged?.();
        return {
          ok: true,
          thread: {
            terminalId: created.id,
            workdeskId: canvas.id,
            workdeskName: canvas.name,
            name: customTitle || created.customTitle?.trim() || created.agentName || created.title,
            agent: created.type,
            chat: opensInChat,
            canChat: opensInChat,
            isManager: false,
            folderId: opts.folderId,
            folderName: matched.folderName,
          },
        };
      },

      // Wakes an unstarted chat-mode agent on ANY workdesk (even inactive ones
      // like Content Factory without switching the Mac's open canvas), OR moves
      // a chat-capable PTY worker into Chat mode so the phone can read & drive it.
      mobileStartChat: async (terminalId: string) => {
        const active = findTerminal(terminalId);
        if (active) {
          if (!hasChatMode(active.terminal.type, active.terminal.customAgentId)) {
            return { ok: false, refusal: "not_a_chat", detail: "This agent doesn't support Chat mode." };
          }
          if (!active.terminal.chatMode) {
            await moveManagerToChat(terminalId);
          } else {
            await ensureManagerChat(terminalId);
          }
          window.feynest?.mobile?.notifyWorkdesksChanged?.();
          return { ok: true };
        }
        // Inactive workdesk: start chat directly in background without switching Mac's canvas.
        const reg = useCanvasRegistryStore.getState();
        for (const canvas of reg.canvases) {
          if (canvas.id === reg.activeCanvasId) continue;
          const projects = canvas.scene?.projects ?? [];
          for (const project of projects) {
            for (const worktree of project.worktrees) {
              const terminal = worktree.terminals.find((t) => t.id === terminalId && !t.stashed);
              if (!terminal) continue;
              if (!hasChatMode(terminal.type, terminal.customAgentId)) {
                return { ok: false, refusal: "not_a_chat", detail: "This agent doesn't support Chat mode." };
              }
              if (!terminal.chatMode) {
                terminal.chatMode = true;
                useWorkspaceStore.getState().markDirty();
              }
              const result = await window.feynest.chat.start({
                terminalId,
                agent: terminal.type,
                cwd: worktree.path,
                sessionId: terminal.sessionId ?? null,
                ...(terminal.profileId ? { profileId: terminal.profileId } : {}),
                ...(terminal.customAgentId ? { customAgentId: terminal.customAgentId } : {}),
                ...(terminal.accountId ? { accountId: terminal.accountId } : {}),
                ...(terminal.type === "codex"
                  ? { fullAccess: !!terminal.autoApprove }
                  : terminal.type === "antigravity" && terminal.autoApprove !== undefined
                    ? { fullAccess: terminal.autoApprove }
                    : {}),
              });
              if (!result.ok) {
                return { ok: false, refusal: "failed", detail: result.error ?? "Couldn't start that chat." };
              }
              await loadChat(terminalId);
              window.feynest?.mobile?.notifyWorkdesksChanged?.();
              return { ok: true };
            }
          }
        }
        return { ok: false, refusal: "unknown_manager" };
      },

      // A model, effort or mode picked on the phone: the same change the chat's own picker makes.
      mobileConfigureChat: async (terminalId: string, change: { model?: string | null; effort?: string | null; mode?: string }) => {
        await configureChatFromPhone(terminalId, change);
        return { ok: true };
      },

      // Assign or reassign a workdesk's manager from the phone: either seat an
      // existing agent on that workdesk, or start a fresh Chat-mode manager.
      mobileAssignManager: async (opts: {
        workdeskId: string;
        terminalId?: string;
        folderId?: string;
        agent?: string;
        name?: string;
      }) => {
        const reg = useCanvasRegistryStore.getState();
        const canvas = reg.canvases.find((c) => c.id === opts.workdeskId);
        if (!canvas) return { ok: false, refusal: "unknown_workdesk" };
        const isActive = reg.activeCanvasId === opts.workdeskId;

        if (opts.terminalId) {
          const projects = isActive ? useProjectStore.getState().projects : (canvas.scene?.projects ?? []);
          const names = agentNames(agentsIn(projects));
          for (const project of projects) {
            for (const worktree of project.worktrees) {
              const terminal = worktree.terminals.find((t) => t.id === opts.terminalId && !t.stashed);
              if (!terminal) continue;
              const isPrimary = worktree.isPrimary === true || worktree.name === "main" || project.worktrees.length === 1;
              const folderId = `${project.id}:${worktree.id}`;
              const folderName = worktree.name && !isPrimary ? `${project.name} · ${worktree.name}` : project.name;
              if (isActive) {
                seatManager(terminal.id);
              } else {
                reg.setWorkspaceManager(canvas.id, terminal.id);
                if (terminal.chatMode && hasChatMode(terminal.type, terminal.customAgentId)) {
                  const res = await window.feynest.chat.start({
                    terminalId: terminal.id,
                    agent: terminal.type,
                    cwd: worktree.path,
                    sessionId: terminal.sessionId ?? null,
                    ...(terminal.profileId ? { profileId: terminal.profileId } : {}),
                    ...(terminal.customAgentId ? { customAgentId: terminal.customAgentId } : {}),
                    ...(terminal.accountId ? { accountId: terminal.accountId } : {}),
                  });
                  if (res.ok) {
                    const hasOther = projects.some((p) =>
                      p.worktrees.some((w) => w.terminals.some((x) => !x.stashed && x.id !== terminal.id)),
                    );
                    void sendToManagerChat(terminal.id, workspaceManagerBriefing(hasOther));
                  }
                }
              }
              window.feynest?.mobile?.notifyWorkdesksChanged?.();
              return {
                ok: true,
                thread: {
                  terminalId: terminal.id,
                  workdeskId: canvas.id,
                  workdeskName: canvas.name,
                  name: terminal.customTitle?.trim() || names.get(terminal.id) || terminal.title,
                  agent: terminal.type,
                  chat: terminal.chatMode === true,
                  canChat: hasChatMode(terminal.type, terminal.customAgentId),
                  isManager: true,
                  folderId,
                  folderName,
                },
              };
            }
          }
          return { ok: false, refusal: "unknown_manager" };
        }

        const allowed = new Set(["claude", "codex", "opencode", "antigravity"]);
        if (!opts.agent || !allowed.has(opts.agent) || !isTerminalType(opts.agent)) {
          return { ok: false, refusal: "malformed", detail: "Choose an agent for the manager." };
        }
        if (!isActive) reg.switchCanvas(opts.workdeskId);
        const projects = useProjectStore.getState().projects;
        let matched: { projectId: string; worktreeId: string; folderId: string; folderName: string } | null = null;
        for (const project of projects) {
          for (const worktree of project.worktrees) {
            const folderId = `${project.id}:${worktree.id}`;
            const isPrimary = worktree.isPrimary === true || project.worktrees.length === 1;
            const folderName = worktree.name && !isPrimary ? `${project.name} · ${worktree.name}` : project.name;
            if (opts.folderId ? folderId === opts.folderId : !matched || isPrimary) {
              matched = { projectId: project.id, worktreeId: worktree.id, folderId, folderName };
              if (opts.folderId || isPrimary) break;
            }
          }
          if (matched && (opts.folderId || matched.folderName)) break;
        }
        if (!matched) {
          return { ok: false, refusal: "unknown_folder", detail: "Add a folder to this workdesk on your Mac first." };
        }
        const created = createTerminalInScene({
          projectId: matched.projectId,
          worktreeId: matched.worktreeId,
          type: opts.agent,
          origin: "user",
          autoApprove: false,
          role: cleanRoleName(opts.name) ?? undefined,
        });
        useProjectStore.getState().setTerminalChatMode(matched.projectId, matched.worktreeId, created.id, true);
        seatManager(created.id, { briefedAtLaunch: true });
        await ensureManagerChat(created.id);
        void sendToManagerChat(created.id, workspaceManagerBriefing(workdeskHasWork(created.id)));
        window.feynest?.mobile?.notifyWorkdesksChanged?.();
        return {
          ok: true,
          thread: {
            terminalId: created.id,
            workdeskId: canvas.id,
            workdeskName: canvas.name,
            name: created.customTitle?.trim() || created.agentName || created.title,
            agent: created.type,
            chat: true,
            canChat: true,
            isManager: true,
            folderId: matched.folderId,
            folderName: matched.folderName,
          },
        };
      },

      // Clears the workdesk's manager seat; the agent and any workers keep running.
      mobileRemoveManager: (opts: { workdeskId: string }) => {
        const reg = useCanvasRegistryStore.getState();
        if (!reg.canvases.some((c) => c.id === opts.workdeskId)) {
          return { ok: false, refusal: "unknown_workdesk" };
        }
        reg.setWorkspaceManager(opts.workdeskId, null);
        window.feynest?.mobile?.notifyWorkdesksChanged?.();
        return { ok: true };
      },

      // Why a manager's tool was refused (notManagerText in shared/manager-role.ts).
      workdeskManager: (terminalId: string) => {
        const id = getWorkspaceManagerTerminalId();
        const manager = id ? findTerminal(id) : null;
        return { here: findTerminal(terminalId) !== null, manager: manager ? (agentNames(agentsIn(useProjectStore.getState().projects)).get(manager.terminal.id) ?? manager.terminal.title) : null };
      },

      // An agent's CLI that was looked for and not found: why. Null when it's
      // there, or hasn't been looked for.
      agentMissing: (type: string) => {
        const found = useAgentAvailabilityStore.getState().byId[type];
        return found && !found.installed ? (found.reason ?? "") : null;
      },

      // You approved one agent reaching another (electron/api-server.ts): a
      // wire from it, or one that ran the other way made two-way. Neither is
      // told by a message of its own; the answer says so.
      wireForTask: (from: string, to: string) => {
        const a = { kind: "terminal" as const, id: from }, b = { kind: "terminal" as const, id: to };
        const missing = [a, b].find((end) => !isOnCanvas(end));
        if (missing) return { ok: false, error: "That terminal isn't on the workdesk any more" };
        const id = createConnectionInScene(a, b, { by: `terminal:${from}`, announce: false });
        if (!id) return { ok: false, error: "They couldn't be wired" };
        if (useConnectionStore.getState().connections[id]?.from.id !== from) setConnectionTwoWayInScene(id, true, `terminal:${from}`, false);
        return { ok: true };
      },

      // Backs tasks (electron/task-runner.ts): a terminal on any workdesk, the
      // open one or one whose agents are stopped until it's opened.
      taskTerminal: (id: string) => {
        const found = findTerminal(id);
        const { canvases, activeCanvasId } = useCanvasRegistryStore.getState();
        if (found) {
          return {
            id,
            name: agentNames(agentsIn(useProjectStore.getState().projects)).get(id) ?? (found.terminal.customTitle?.trim() || found.terminal.title),
            type: found.terminal.type,
            workdesk: activeCanvasId,
            worktree: found.worktree.path,
            ptyId: getLivePtyId(id),
            manager: getWorkspaceManagerTerminalId() === id,
            here: true,
            origin: found.terminal.origin,
            autoApprove: found.terminal.autoApprove === true,
            delegationRootId: found.terminal.delegationRootId,
            delegationDepth: found.terminal.delegationDepth,
            openedBy: found.terminal.origin === "agent" ? (found.terminal.parentTerminalId ?? null) : null,
          };
        }
        for (const canvas of canvases) {
          if (canvas.id === activeCanvasId) continue;
          for (const project of canvas.scene.projects) {
            for (const worktree of project.worktrees) {
              const terminal = worktree.terminals.find((x) => x.id === id);
              if (!terminal) continue;
              return { id, name: agentNames(agentsIn(canvas.scene.projects)).get(id) ?? terminal.title, type: terminal.type, workdesk: canvas.id, worktree: worktree.path, ptyId: getLivePtyId(id), manager: canvas.workspaceManagerTerminalId === id, here: false, origin: terminal.origin, autoApprove: terminal.autoApprove === true, delegationRootId: terminal.delegationRootId, delegationDepth: terminal.delegationDepth, openedBy: terminal.origin === "agent" ? (terminal.parentTerminalId ?? null) : null };
            }
          }
        }
        return null;
      },

      // Notes, for `feyn note`.
      listNotes: () => notes().map(({ id, title, text }) => ({ id, title, text })),
      addNote: (text: string, by: string | null) => {
        const found = by ? findTerminal(by) : null;
        const id = addNote(text, visibleCanvasCenter(), found ? { kind: "agent", agent: found.terminal.type, name: agentNameOf(found.terminal), terminalId: found.terminal.id } : { kind: "you" });
        return noteById(id);
      },

      setWorkspaceManager: (terminalId: string | null) => {
        const canvasId = getActiveCanvas().id;
        // Recording lives inside the store action — see the note there. Doing
        // it here as well would double-log every assignment made this way.
        useCanvasRegistryStore.getState().setWorkspaceManager(canvasId, terminalId);
        return { canvasId, terminalId };
      },

      // Backs the spawn_terminal MCP tool. requesterTerminalId (always the
      // PM itself, per the gating check in electron/api-server.ts) becomes
      // parentTerminalId, which drives auto-placement (pickPlacement in
      // terminalPlacement.ts anchors next to a parent) and, via
      // createTerminalInScene, the spawn-origin connection back to the PM.
      // connectTo is an additional, optional wire to some *other* node —
      // omit it for a plain spawn; the parent link is automatic.
      spawnTerminal: (opts: {
        requesterTerminalId: string;
        /** The id main has already set its tools up under. */
        newTerminalId?: string;
        type?: string;
        prompt?: string;
        position?: { x: number; y: number };
        connectTo?: ConnectionEndpoint;
        /** One of this workdesk's folders (main checked it's a plain absolute path); absent, the requester's. */
        folder?: string;
        /** Its name, as the manager gave it: kept everywhere it's shown (tasks/agentNames.ts). */
        name?: string;
        /** Words to name it by when it has no name and its prompt isn't them (a request_agent message). */
        nameFrom?: string;
        delegationRootId?: string;
        delegationDepth?: number;
        autoApprove?: boolean;
      }) => {
        const found = findTerminal(opts.requesterTerminalId);
        if (opts.type !== undefined && !isTerminalType(opts.type)) {
          return { ok: false, code: "unknown_terminal_type", reason: `"${opts.type}" is not a terminal Feynest can open.` };
        }
        if (!found) {
          // Background workdesk spawn: add to that workdesk's scene and launch
          // its live PTY runtime headlessly without switching the active canvas.
          const bgOwner = findTerminalInAnyCanvas(opts.requesterTerminalId);
          if (!bgOwner) return { ok: false, reason: "requester terminal not found" };
          const bgView = findCanvasView(bgOwner.canvasId);
          if (!bgView) return { ok: false, reason: "requester workdesk not found" };
          let where = { projectId: bgOwner.project.id, worktreeId: bgOwner.worktree.id, path: bgOwner.worktree.path };
          if (opts.folder) {
            const folders = bgView.projects.flatMap((p) => p.worktrees.map((w) => ({ projectId: p.id, worktreeId: w.id, path: w.path })));
            const picked = pickFolder(folders, opts.folder);
            if (!picked) return { ok: false, code: "not_a_workdesk_folder", reason: notAFolderHere(opts.folder, folders) };
            where = picked;
          }
          const made = createTerminal(
            opts.type ?? "shell",
            undefined,
            opts.prompt,
            opts.autoApprove === true,
            "agent",
            opts.requesterTerminalId,
          );
          const identified = opts.newTerminalId ? { ...made, id: opts.newTerminalId } : made;
          const lineage = {
            ...identified,
            ...(opts.delegationRootId ? { delegationRootId: opts.delegationRootId } : {}),
            ...(opts.delegationDepth !== undefined ? { delegationDepth: opts.delegationDepth } : {}),
          };
          const placement = pickPlacement({
            projects: bgView.projects.map((p) => ({
              ...p,
              worktrees: p.worktrees.map((w) => ({
                ...w,
                terminals: w.terminals.map((t) => ({ ...t, ptyId: null, status: "idle" as const })),
              })),
            })),
            projectId: where.projectId,
            worktreeId: where.worktreeId,
            parentTerminalId: opts.requesterTerminalId,
            width: lineage.width,
            height: lineage.height,
            preferredPosition: opts.position,
          });
          const placed = { ...lineage, x: placement.x, y: placement.y };
          const named = withAgentName(
            placed,
            cleanRoleName(opts.name) ?? undefined,
            nameFromPrompt(opts.nameFrom) ?? nameFromPrompt(opts.prompt) ?? undefined,
            bgOwner.canvasId,
          );
          const conns: ConnectionData[] = [
            {
              id: generateId(),
              from: { kind: "terminal", id: opts.requesterTerminalId },
              to: { kind: "terminal", id: named.id },
              createdAt: Date.now(),
              origin: "spawn",
              type: defaultConnectionType("terminal", "terminal"),
            },
          ];
          if (opts.connectTo) {
            conns.push({
              id: generateId(),
              from: { kind: "terminal", id: named.id },
              to: opts.connectTo,
              createdAt: Date.now(),
              origin: "manual",
              type: defaultConnectionType("terminal", opts.connectTo.kind),
            });
          }
          const added = useCanvasRegistryStore
            .getState()
            .addTerminalToBackgroundCanvas(bgOwner.canvasId, where.projectId, where.worktreeId, named, conns);
          if (!added) return { ok: false, reason: "could not add terminal to background workdesk" };
          ensureTerminalRuntime({
            projectId: where.projectId,
            worktreeId: where.worktreeId,
            worktreePath: where.path,
            terminal: named,
            canvasId: bgOwner.canvasId,
          });
          window.feynest?.mobile?.notifyWorkdesksChanged?.();
          return { ok: true, id: named.id, ...(named.agentName ? { name: named.agentName } : {}), x: named.x, y: named.y, folder: where.path };
        }
        let where = { projectId: found.project.id, worktreeId: found.worktree.id, path: found.worktree.path };
        if (opts.folder) {
          const folders = useProjectStore.getState().projects.flatMap((p) => p.worktrees.map((w) => ({ projectId: p.id, worktreeId: w.id, path: w.path })));
          const picked = pickFolder(folders, opts.folder);
          if (!picked) return { ok: false, code: "not_a_workdesk_folder", reason: notAFolderHere(opts.folder, folders) };
          where = picked;
        }
        const terminal = createTerminalInScene({
          projectId: where.projectId,
          worktreeId: where.worktreeId,
          terminalId: opts.newTerminalId,
          type: opts.type ?? "shell",
          initialPrompt: opts.prompt,
          origin: "agent",
          parentTerminalId: opts.requesterTerminalId,
          delegationRootId: opts.delegationRootId,
          delegationDepth: opts.delegationDepth,
          autoApprove: opts.autoApprove === true,
          position: opts.position,
          role: cleanRoleName(opts.name) ?? undefined,
          promptName: nameFromPrompt(opts.nameFrom) ?? nameFromPrompt(opts.prompt) ?? undefined,
        });
        // No recordDecision here: createTerminalInScene already recorded the
        // spawn, so doing it again would double-count every delegation.
        if (opts.connectTo) {
          createConnectionInScene(
            { kind: "terminal", id: terminal.id },
            opts.connectTo,
            { by: `terminal:${opts.requesterTerminalId}` },
          );
        }
        return { ok: true, id: terminal.id, ...(terminal.agentName ? { name: terminal.agentName } : {}), x: terminal.x, y: terminal.y, folder: where.path };
      },

      // A tile that follows one of a chat's background jobs (T-3, main's
      // chat:open-job-tile). Main picks the id and decides what it runs;
      // here it's only placed beside the chat and wired to it. The person
      // asked for it, so it's theirs, not a worker.
      openJobTile: (opts: { chatTerminalId: string; id: string; title: string; jobId: string; onlyExisting?: boolean }) => {
        const existingOutput = useProjectStore.getState().projects.flatMap((p) => p.worktrees.flatMap((w) => w.terminals)).find((t) => t.jobSource?.terminalId === opts.chatTerminalId && t.jobSource.jobId === opts.jobId);
        const existingId = existingOutput?.id ?? (findTerminal(opts.id) ? opts.id : null);
        if (existingId) {
          goToTerminal(existingId);
          return { ok: true, id: existingId };
        }
        if (opts.onlyExisting) return { ok: false };
        const chat = findTerminal(opts.chatTerminalId);
        if (!chat) return { ok: false, reason: "chat terminal not found" };
        const made = { ...createTerminal("shell", opts.title, undefined, undefined, "user", opts.chatTerminalId), id: opts.id, jobSource: { terminalId: opts.chatTerminalId, jobId: opts.jobId } };
        const terminal = createTerminalInScene({
          projectId: chat.project.id,
          worktreeId: chat.worktree.id,
          terminal: made,
          parentTerminalId: opts.chatTerminalId,
        });
        goToTerminal(terminal.id);
        return { ok: true, id: terminal.id };
      },

      // Backs the list_browser_profiles MCP tool. Withheld profiles are
      // absent, not marked — a name an agent can read is a name it can use.
      listAgentBrowserProfiles: () => ({
        profiles: listAgentBrowserProfiles(),
      }),

      // Backs the spawn_browser MCP tool.
      spawnBrowser: async (opts: {
        requesterTerminalId: string;
        url: string;
        position?: { x: number; y: number };
        connectTo?: ConnectionEndpoint;
        profile?: string;
      }) => {
        // Which identity an agent works as is a permission decision, so it is
        // resolved before anything is created and the answer is reported back.
        // This used to inherit whatever profile the *user* was last working
        // as, silently — which is how an agent opened a signed-out page and
        // said nothing about it.
        // Awaited: when the canvas has no default yet this opens the prompt
        // and waits for the answer, rather than refusing and leaving the agent
        // to ask the same question again in its own terminal.
        const decision = await decideSpawnProfile({
          requesterTerminalId: opts.requesterTerminalId,
          profile: opts.profile,
        });
        if (!decision.ok) {
          // No node is created. A browser on the wrong identity is worse than
          // no browser: the agent can re-call once it knows which to use.
          return {
            ok: false,
            code: decision.code,
            reason: decision.message,
            ...(decision.choices ? { choices: decision.choices } : {}),
          };
        }
        // addBrowserCardToScene records the spawn itself — passing the
        // requester is what makes it read as the agent's rather than yours.
        const id = addBrowserCardToScene(
          opts.position,
          opts.url,
          `terminal:${opts.requesterTerminalId}`,
          decision.profileId,
        );
        if (opts.connectTo) {
          createConnectionInScene({ kind: "browser", id }, opts.connectTo, {
            origin: "spawn",
            by: `terminal:${opts.requesterTerminalId}`,
          });
        } else {
          // No explicit target means "for me" — wire it straight to the
          // agent that asked, so the browser_* drive tools work immediately
          // instead of returning "Not wired to a browser yet" until a
          // separate connect_nodes call lands. Replaces that agent's
          // previous browser wire; see wireSpawnedBrowser.
          wireSpawnedBrowser(opts.requesterTerminalId, id);
        }
        return {
          ok: true,
          id,
          profile: {
            id: decision.profileId,
            name: decision.profileName,
            reason: decision.reason,
            isGuest: decision.isGuest,
            ...(decision.overrodeCanvasDefault
              ? { overrodeCanvasDefault: decision.overrodeCanvasDefault }
              : {}),
          },
          note: decision.summary,
        };
      },

      spawnNote: async (opts: {
        requesterTerminalId: string;
        body: string;
        position?: { x: number; y: number };
        open?: boolean;
        focus?: boolean;
        callout?: string;
      }) => {
        const found = findTerminal(opts.requesterTerminalId);
        if (!found) return { ok: false, reason: "requester terminal not found" };
        const at = opts.position ?? visibleCanvasCenter();
        const name = found.terminal.customTitle?.trim() || found.terminal.title;
        const id = addNote(opts.body, at, { kind: "agent", agent: found.terminal.type, name, terminalId: found.terminal.id });
        const title = noteTitle(opts.body);
        recordDecision({
          kind: "spawn",
          node: `note:${id}`,
          by: `terminal:${opts.requesterTerminalId}`,
          parent: `terminal:${opts.requesterTerminalId}`,
        });
        // Notes are connectable purely so their provenance is visible — a
        // note wire grants nothing, and nodeEmit (electron/api-server.ts)
        // deliberately applies no reaction to a note target.
        createConnectionInScene(
          { kind: "terminal", id: opts.requesterTerminalId },
          { kind: "note", id },
          { origin: "spawn", by: `terminal:${opts.requesterTerminalId}` },
        );
        if (opts.open) {
          const { focusCanvasNode } = await import("./board/canvasGuide");
          focusCanvasNode({
            id,
            kind: "note",
            mode: "open",
            callout: opts.callout,
            requesterTerminalId: opts.requesterTerminalId,
          });
        } else if (opts.focus) {
          const { focusCanvasNode } = await import("./board/canvasGuide");
          focusCanvasNode({
            id,
            kind: "note",
            mode: "canvas",
            callout: opts.callout ?? title,
            requesterTerminalId: opts.requesterTerminalId,
          });
        } else {
          const { notify, dismiss } = useNotificationStore.getState();
          const toastId = notify("info", `${name} added a note: ${title}`, undefined, "Note", {
            actions: [
              {
                label: "Open",
                run: () => {
                  void import("./board/canvasGuide").then(({ focusCanvasNode }) =>
                    focusCanvasNode({ id, kind: "note", mode: "open", requesterTerminalId: opts.requesterTerminalId }),
                  );
                  dismiss(toastId);
                },
              },
              {
                label: "Show on canvas",
                run: () => {
                  void import("./board/canvasGuide").then(({ focusCanvasNode }) =>
                    focusCanvasNode({ id, kind: "note", mode: "canvas", callout: title, requesterTerminalId: opts.requesterTerminalId }),
                  );
                  dismiss(toastId);
                },
              },
            ],
          });
        }
        return { ok: true, id, title, link: `feynest://open/${id}` };
      },

      /**
       * An agent's new artifact (electron/api-server.ts artifactTool): its
       * tile, a file tile for its artifact.json, beside the agent's terminal.
       */
      placeArtifactTile: async (opts: { requesterTerminalId: string; path: string; title: string; focus?: boolean }) => {
        const found = findTerminal(opts.requesterTerminalId);
        if (!found) return { placed: false, why: "requester terminal not found" };
        const size = { w: 640, h: 460 };
        const rects = tileRects();
        const center = visibleCanvasCenter();
        const home = rects.find((t) => t.id === opts.requesterTerminalId) ?? { x: center.x - size.w / 2, y: center.y - size.h / 2, w: 0, h: 0 };
        const { clearSpot } = await import("./board/agentDraw");
        const spot = clearSpot(size, home, [...rects, ...Object.values(useFileTileStore.getState().tiles)], 80, true);
        const id = useFileTileStore.getState().add(opts.path, { x: Math.round(spot.x), y: Math.round(spot.y), ...size });
        recordDecision({ kind: "spawn", node: `file:${id}`, by: `terminal:${opts.requesterTerminalId}`, parent: `terminal:${opts.requesterTerminalId}` });
        const name = found.terminal.customTitle?.trim() || found.terminal.title;
        const inGrid = useWorkdeskViewStore.getState().mode === "grid";
        if (opts.focus) {
          const { focusCanvasNode } = await import("./board/canvasGuide");
          focusCanvasNode({
            id,
            kind: "file",
            mode: inGrid ? "open" : "canvas",
            callout: opts.title,
            requesterTerminalId: opts.requesterTerminalId,
          });
        } else if (inGrid) {
          // Stay in Grid mode and open the new artifact directly as a highlighted tab.
          const { focusCanvasNode } = await import("./board/canvasGuide");
          focusCanvasNode({
            id,
            kind: "file",
            mode: "open",
            callout: opts.title,
            requesterTerminalId: opts.requesterTerminalId,
          });
        } else {
          const { notify, dismiss } = useNotificationStore.getState();
          const toastId = notify("info", `${name} made an artifact: ${opts.title}`, undefined, "Artifact", {
            actions: [
              { label: "Open", run: () => { void import("./board/canvasGuide").then(({ focusCanvasNode }) => focusCanvasNode({ id, kind: "file", mode: "open", requesterTerminalId: opts.requesterTerminalId })); dismiss(toastId); } },
              { label: "Show on canvas", run: () => { void import("./board/canvasGuide").then(({ focusCanvasNode }) => focusCanvasNode({ id, kind: "file", mode: "canvas", callout: opts.title, requesterTerminalId: opts.requesterTerminalId })); dismiss(toastId); } },
            ],
          });
        }
        return { placed: true, id, link: `feynest://focus/${id}` };
      },

      updateNote: async (opts: {
        requesterTerminalId: string;
        id: string;
        body: string;
        append?: boolean;
        open?: boolean;
        focus?: boolean;
        callout?: string;
      }) => {
        const existing = noteById(opts.id);
        if (!existing) {
          return { ok: false, error: `No note "${opts.id}" exists on this canvas.` };
        }
        const board = useBoardStore.getState();
        const rawSticky = board.elements.find((el) => el.id === opts.id);
        if (rawSticky && accessSet(rawSticky, board.elements) === "mine") {
          return { ok: false, error: `Note "${existing.title}" is set to Only me, so agents can't edit it.` };
        }
        const nextText = opts.append
          ? existing.text.trimEnd()
            ? `${existing.text.trimEnd()}\n\n${opts.body}`
            : opts.body
          : opts.body;
        board.checkpoint();
        setNoteText(opts.id, nextText);
        const title = noteTitle(nextText);
        if (opts.open) {
          const { focusCanvasNode } = await import("./board/canvasGuide");
          focusCanvasNode({
            id: opts.id,
            kind: "note",
            mode: "open",
            callout: opts.callout,
            requesterTerminalId: opts.requesterTerminalId,
          });
        } else if (opts.focus) {
          const { focusCanvasNode } = await import("./board/canvasGuide");
          focusCanvasNode({
            id: opts.id,
            kind: "note",
            mode: "canvas",
            callout: opts.callout ?? title,
            requesterTerminalId: opts.requesterTerminalId,
          });
        }
        return { ok: true, id: opts.id, title, link: `feynest://open/${opts.id}` };
      },

      focusNode: async (opts: {
        requesterTerminalId: string;
        id: string;
        kind?: CanvasGuideNodeKind;
        mode?: CanvasFocusMode;
        callout?: string;
      }) => {
        const { focusCanvasNode } = await import("./board/canvasGuide");
        return focusCanvasNode({
          id: opts.id,
          kind: opts.kind,
          mode: opts.mode,
          callout: opts.callout,
          requesterTerminalId: opts.requesterTerminalId,
        });
      },

      presentTour: async (opts: {
        requesterTerminalId: string;
        title?: string;
        stops: CanvasTourStopInput[];
        autoPlay?: boolean;
        stepMs?: number;
      }) => {
        const { presentCanvasTour } = await import("./board/canvasGuide");
        return presentCanvasTour({
          title: opts.title,
          stops: opts.stops,
          autoPlay: opts.autoPlay,
          stepMs: opts.stepMs,
          requesterTerminalId: opts.requesterTerminalId,
        });
      },

      arrangeNodes: async (opts: {
        requesterTerminalId: string;
        ids?: string[];
        scope?: CanvasArrangeScope;
        layout?: CanvasArrangeLayout;
        gap?: number;
        columns?: number;
        origin?: { x: number; y: number };
        focus?: boolean;
      }) => {
        const { arrangeCanvasNodes } = await import("./board/canvasGuide");
        return arrangeCanvasNodes({
          ids: opts.ids,
          scope: opts.scope,
          layout: opts.layout,
          gap: opts.gap,
          columns: opts.columns,
          origin: opts.origin,
          focus: opts.focus,
          requesterTerminalId: opts.requesterTerminalId,
        });
      },

      groupInSection: async (opts: {
        requesterTerminalId: string;
        ids: string[];
        title: string;
        color?: string;
        arrange?: CanvasArrangeLayout;
        gap?: number;
        focus?: boolean;
      }) => {
        const { groupCanvasNodes } = await import("./board/canvasGuide");
        return groupCanvasNodes({
          ids: opts.ids,
          title: opts.title,
          color: opts.color,
          arrange: opts.arrange,
          gap: opts.gap,
          focus: opts.focus,
          requesterTerminalId: opts.requesterTerminalId,
        });
      },

      // Backs the connect_nodes MCP tool. A manual wire is a real capability
      // grant, not just a drawn line: it is what browser-bridge resolves
      // terminal→browser control from, and what emit_event fans out along.
      connectNodes: (
        source: ConnectionEndpoint,
        target: ConnectionEndpoint,
        requesterTerminalId?: string,
      ) => {
        // An id that isn't on the canvas (a typo, a closed node) would make
        // a wire to nothing, and tell the other end it was wired to a shell.
        const missing = [source, target].find((end) => !isOnCanvas(end));
        if (missing) return { ok: false, id: null, error: `There is no ${missing.kind} "${missing.id}" on the canvas; list_nodes shows what is.` };
        const id = createConnectionInScene(source, target, {
          by: requesterTerminalId ? `terminal:${requesterTerminalId}` : "user",
        });
        return { ok: id !== null, id };
      },

      // What main asks about a tile before it does an agent's browser action
      // (electron/browser-service.ts); the action itself runs in main.
      browserActionContext,
      browserAgentLevels,
      // How freely agents act in browser tiles, by scope (src/browser/browserLevels.ts).
      setBrowserAgentLevel,
      // How agents act on one site here, whatever the workdesk's level (null: as the workdesk).
      setBrowserSiteRule: setSiteRule,
      // A standing approval the person gave an agent's ask; main makes it (src/browser/browserApprovals.ts).
      keepBrowserApproval,
      // Every browser a terminal may use, newest wire first (src/browser/browserDriving.ts).
      getBrowserBindingsForTerminal: browserBindingsForTerminal,
      // Keeps a driven tile drawn while it's off screen or behind the grid, then lets it go.
      wakeBrowserTile,
      sleepBrowserTile,
      // Onboarding & Spotlight Tour helpers (Command Palette + live QA verification).
      openOnboardingReplay: () => useOnboardingStore.getState().openModalReplay(),
      closeOnboardingReplay: () => useOnboardingStore.getState().closeModalReplay(),
      startSpotlightTour: (step = 0) => useOnboardingStore.getState().startTour(step),
      setSpotlightTourStep: (step: number) => useOnboardingStore.getState().setTourStep(step),
      closeSpotlightTour: (markSeen = false) =>
        useOnboardingStore.getState().closeTour({ markSeen }),
      openWalkthroughModal: () => useOnboardingStore.getState().openWalkthrough(),
      closeWalkthroughModal: () => useOnboardingStore.getState().closeWalkthrough(),
    };

    (window as any).__tcApi = api;
    return () => {
      delete (window as any).__tcApi;
    };
  }, []);

  return (
    <div
      className={`h-screen w-screen overflow-hidden text-[var(--text-primary)] ${
        IS_MAC ? "" : "bg-[var(--bg)]"
      }`}
    >
      <TitleStrip />
      <SettingsModalHost />
      <RepeatOfferScheduleHost />
      <LazyChatHandoffHost />
      <LazyFolderSettingsHost />
      <LazyRulePromptsHost />
      <LeftRail />
      {gridMode && (
        <Suspense fallback={null}>
          <LazyWorkdeskView />
        </Suspense>
      )}
      <NodeTray />
      <CanvasRoot />
      <AppLazyViewSlot id="onboarding" />
      <AppLazyViewSlot id="spotlightTour" />
      <AppLazyViewSlot id="walkthroughVideo" />
      <LazyNavigatorHost />
      <Suspense fallback={null}>
        <LazyWorkspaceManagerPill />
      </Suspense>
      <LazyManagerSetupCardHost />
      {/* Canvas-only overlays: the grid has none of what they point at. */}
      {!gridMode && completionGlowEnabled && <CompletionGlow />}
      {!gridMode && <ShortcutHints />}
      {!gridMode && <DiscoveryCue />}
      {!gridMode && <StatusDigest />}
      {!gridMode && composerEnabled && (
        <Suspense fallback={null}>
          <LazyComposerBar />
        </Suspense>
      )}
      <HandoffDragChip />
      <LazyCanvasTourBarHost />
      <NotificationToast />
      <AgentApprovalDialog />
      {globalSearchEnabled && <AppLazyViewSlot id="search" />}
      <AppLazyViewSlot id="snapshotHistory" />
      {/* In the grid, sessions, files, tasks, memory and usage open as tabs of their own. */}
      {!gridMode && <AppLazyViewSlot id="sessions" />}
      {!gridMode && <AppLazyViewSlot id="fileEditor" />}
      {!gridMode && <AppLazyViewSlot id="canvasPage" />}
      {/* Another host's workdesk: over the canvas and the grid alike, since it is no node of this one. */}
      <LazyRemoteWorkdeskHost />
      <AppLazyViewSlot id="hub" />
      <AppLazyViewSlot id="canvasManager" />
      <LazyNewCanvasDialogHost />
      <AppLazyViewSlot id="identityManager" />
      <LazyAgentProfilePromptHost />
      <BugReportSheet />
    </div>
  );
}

/**
 * Settings used to be mounted by the top toolbar, which no longer exists.
 * It hangs off the store rather than any one control, because three things
 * open it: the left rail, the palette, and a keyboard shortcut.
 */
function SettingsModalHost() {
  const open = useSettingsModalStore((s) => s.open);
  const closeSettings = useSettingsModalStore((s) => s.closeSettings);
  if (!open) return null;
  void LAZY_VIEW_DESCRIPTORS.settings;
  return (
    <Suspense fallback={null}>
      <LazySettingsModal onClose={closeSettings} />
    </Suspense>
  );
}

function LazyChatHandoffHost() {
  const open = useChatHandoffStore((s) => s.request !== null);
  if (!open) return null;
  return (
    <Suspense fallback={null}>
      <LazyChatHandoffModalHost />
    </Suspense>
  );
}

function LazyFolderSettingsHost() {
  const open = useFolderConfigStore((s) => s.modal !== null);
  if (!open) return null;
  return (
    <Suspense fallback={null}>
      <LazyFolderSettingsModalHost />
    </Suspense>
  );
}

function LazyRulePromptsHost() {
  const hasPrompts = useRulePromptStore((s) => s.prompts.length > 0);
  if (!hasPrompts) return null;
  return (
    <Suspense fallback={null}>
      <LazyRulePrompts />
    </Suspense>
  );
}

function LazyManagerSetupCardHost() {
  const activeId = useCanvasRegistryStore((s) => s.activeCanvasId);
  const asking = useManagerSetupStore((s) => (activeId ? !!s.asking[activeId] : false));
  if (!asking) return null;
  return (
    <Suspense fallback={null}>
      <LazyManagerSetupCard />
    </Suspense>
  );
}

function LazyCanvasTourBarHost() {
  const active = useBoardActivitySignal((s) => s.active);
  if (!active) return null;
  return (
    <Suspense fallback={null}>
      <LazyCanvasTourBar />
    </Suspense>
  );
}

function LazyRemoteWorkdeskHost() {
  const open = useRemoteStore((s) => s.open !== null);
  if (!open) return null;
  return (
    <Suspense fallback={null}>
      <LazyRemoteWorkdeskPane />
    </Suspense>
  );
}

function LazyNewCanvasDialogHost() {
  const open = useCanvasManagerStore((s) => s.newCanvasOpen);
  const mounted = useMountOnceOpened(open);
  if (!mounted) return null;
  return (
    <Suspense fallback={null}>
      <LazyNewCanvasDialog />
    </Suspense>
  );
}

function LazyAgentProfilePromptHost() {
  const open = useAgentProfilePromptStore((s) => s.canvasId !== null);
  if (!open) return null;
  return (
    <Suspense fallback={null}>
      <LazyAgentProfilePromptModal />
    </Suspense>
  );
}

function LazyNavigatorHost() {
  const listOpen = useChatDockStore((s) => s.listOpen);
  const listOverlay = useChatDockStore((s) => s.listOverlay);
  const mounted = useMountOnceOpened(listOpen || listOverlay);
  if (!mounted) return null;
  return (
    <Suspense fallback={null}>
      <LazyNavigator />
    </Suspense>
  );
}
