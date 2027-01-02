import * as Clipboard from "expo-clipboard";
import * as Haptics from "expo-haptics";
import { router, useLocalSearchParams, type Href } from "expo-router";
import { ArrowDown, ArrowUp, ArrowUpRight, Check, ChevronDown, ChevronUp, Copy, MessageSquare, PanelLeft, RotateCw, Trash2, X } from "lucide-react-native";
import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ActivityIndicator, AppState, BackHandler, FlatList, Keyboard, Pressable, StyleSheet, Text, useWindowDimensions, View, type LayoutChangeEvent } from "react-native";
import { Gesture, GestureDetector } from "react-native-gesture-handler";
import { KeyboardAvoidingView, useReanimatedKeyboardAnimation } from "react-native-keyboard-controller";
import Animated, {
  Easing,
  Extrapolation,
  FadeIn,
  interpolate,
  runOnJS,
  useReducedMotion,
  useAnimatedScrollHandler,
  useAnimatedStyle,
  useSharedValue,
  withSpring,
  withTiming,
  ZoomIn,
  ZoomOut,
  type EntryAnimationsValues,
} from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { MOBILE_LIMITS } from "../../../../../shared/mobile-protocol";
import { describeMobileCloudExecution } from "../../chat/cloudExecutionModel";
import { splitQuote } from "../../chat/quote";
import { agentSupportsMidTurnSteer } from "../../../../../shared/agent-adapters";
import { REACTION_MEANING } from "../../../../../shared/chat-reactions";
import { liveStatus, phoneMessages, QUEUE_WORDS, queuedMessages, type PhoneMessage, type WorkSummary } from "../../chat/phoneThread";
import { markThreadOpened } from "../../chat/threadInbox";
import { chatWorkers, isTerminalThread, isWaiting as isThreadWaiting, isWorking as isThreadWorking } from "../../chat/threadInboxModel";
import { macLink, useLink } from "../../link/app";
import { isHydrating, MAC_AWAY_GUIDANCE } from "../../link/hydration";
import { askKeyOf } from "../../voice/signalPool";
import type { ChatView, OutPicture } from "../../link/macLink";
import { AgentLogo } from "../../ui/AgentLogo";
import { AgentOrb, DeliveryReceipt, ExpandableContent, ExpandableUserText, LiveTurnRow, REPLY_PANEL_PAD, type ReceiptState } from "../../ui/ChatMotion";
import { EdgeFade } from "../../ui/EdgeFade";
import {
  BAR_EDGE,
  BAR_GAP,
  BAR_HEIGHT,
  BAR_SPRING,
  barBottom,
  COLLAPSED_INSET,
  FloatingBottomNav,
} from "../../ui/FloatingBottomNav";
import { GlassSurface, squircle } from "../../ui/Glass";
import { estimateMarkdownHeight, Markdown, markdownSections } from "../../ui/Markdown";
import { haptic, LONG_RUN_MS } from "../../ui/haptics";
import { Notice } from "../../ui/Notice";
import { SettingsButton } from "../../ui/SettingsButton";
import { ChatSkeleton } from "../../ui/Skeleton";
import { ChatWallpaper, useTextBacking } from "../../ui/WallpaperLayers";
import { AgentContextSheet } from "../../ui/chat/AgentContextSheet";
import { CameraDrawer, type CameraShot } from "../../ui/chat/CameraDrawer";
import { addressedManager, Composer, type ComposerHandle, type ComposerManager } from "../../ui/chat/Composer";
import { Dock, type TrayMode } from "../../ui/chat/Dock";
import { MessageFocusOverlay, type FocusedMessage } from "../../ui/chat/MessageFocusOverlay";
import { Picture } from "../../ui/chat/Picture";
import { ReaderSheet } from "../../ui/chat/ReaderSheet";
import { SwipeToQuote } from "../../ui/chat/SwipeToQuote";
import { TerminalModeHero } from "../../ui/chat/TerminalModeHero";
import { liveDetail, StepsSheet, WorkRow } from "../../ui/chat/Work";
import { agentLabel, alpha, cleanManagerName, stripMarkdown, type, useTheme } from "../../ui/theme";
import { OnWallpaper, useOnWallpaper, useWallpaperShown } from "../../ui/wallpaper";
import { ManageManagerSheet, type LinkTargetRef } from "../../ui/workdesk/ManageManagerSheet";
import type { HubSelectedSchedule } from "../../ui/workdesk/ScheduleDetailSheet";
import { SpawnAgentSheet } from "../../ui/workdesk/SpawnAgentSheet";
import { WorkdeskPushDrawer, type WorkdeskHubTab } from "../../ui/workdesk/WorkdeskDrawer";
import { formatScopeSummary, ScopeBottomSheet } from "../../ui/workdesk/ScopeBottomSheet";
import { TasksBoardView } from "../../ui/workdesk/TasksExperience";
import {
  ArtifactsGalleryView,
  HubDetailLayer,
  HubScopePill,
  scopedArtifactOf,
  UpdateMacCard,
  useHubLoader,
  type HubSelectedTask,
  type ScopedArtifact,
} from "../../ui/workdesk/WorkdeskHubSheets";

const EMPTY_MANAGERS: readonly ComposerManager[] = [];

/** Scrolling up past AWAY_AT collapses the bottom bar; coming back under BACK_AT opens it. */
const AWAY_AT = 110;
const BACK_AT = 44;
/** The nav row and the gap above it: how far the composer comes down when the bar collapses. */
const NAV_ROW = BAR_HEIGHT + BAR_GAP;
/** Gap between the composer and the keyboard. */
const KEYBOARD_GAP = 8;
/** The camera drawer's gap to the screen's bottom edge, and the composer's gap above it. */
const CAMERA_BOTTOM = 6;
const CAMERA_GAP = 8;

const EMPTY: ChatView = { messages: [], running: false, asks: [], activity: null, pending: [], loaded: false };

interface ListEntry {
  message: PhoneMessage;
  timestamp: string | null;
  receipt: ReceiptState | null;
  /** A newer message of the person's follows: this turn is history, and may fold. */
  historical: boolean;
  /** How long the turn took, when the Mac didn't say but this phone watched it happen. */
  durationMs?: number;
}

/** The live turn's status, handed only to the row it belongs to. */
interface LiveTurn {
  label: string;
  startedAt: number | null;
  waiting: boolean;
  detail: string | null;
  checkpoint: string | null;
}

/** Long replies fold above this, to this. */
const FOLD_ABOVE = 380;
const FOLD_TO = 236;
/** A swiped quote is the gist, not the whole reply: the composer has its own limit too. */
const SWIPE_QUOTE_CHARS = 280;

/** The pages of the chat screen, left to right. */
type ScreenTab = "chat" | WorkdeskHubTab;
const TAB_INDEX: Record<ScreenTab, number> = { chat: 0, tasks: 1, artifacts: 2 };

function quoteExcerpt(text: string): string {
  const flat = (stripMarkdown(text) || text).replace(/\s+/g, " ").trim();
  if (flat.length <= SWIPE_QUOTE_CHARS) return flat;
  const cut = flat.slice(0, SWIPE_QUOTE_CHARS);
  const at = cut.lastIndexOf(" ");
  return `${(at > SWIPE_QUOTE_CHARS * 0.6 ? cut.slice(0, at) : cut).replace(/[\s.,;:]+$/, "")}…`;
}

/**
 * Pure-chat multi-agent experience (Feynest Mobile v2):
 * - Top-left: Liquid Glass squircle button opening the Workdesk & Threads drawer
 *   (with a count badge whenever another thread needs you)
 * - Top-center: Reactive Apple HIG AgentOrb (touch spring, hold Dynamic Peek, tap Agent Context Sheet)
 * - Top-right: Settings, a mirror of the sidebar button (green dot when an update is ready)
 * - Behind it all: the wallpaper chosen in Settings, the same one in every chat
 * - Bottom: composer over the floating nav. Scrolling up morphs them into one row,
 *   `( chat ) ( + Message … )`, with the conversation running on underneath
 * - Smooth shimmer ChatSkeleton while hydrating (never blank or plain "Loading...")
 */
export default function ChatScreen() {
  const { id, voice, openDrawer, openHub, openTaskId, openTray } = useLocalSearchParams<{
    id: string;
    voice?: string;
    openDrawer?: string;
    openHub?: string;
    openTaskId?: string;
    openTray?: string;
  }>();
  const terminalId = String(id);
  const { c } = useTheme();
  const insets = useSafeAreaInsets();
  const { height: windowHeight, width: windowWidth } = useWindowDimensions();
  const link = macLink();
  const chat = useLink((s) => s.chats[terminalId]) ?? EMPTY;
  const workdesks = useLink((s) => s.workdesks);
  const managers = useLink((s) => s.managers);
  const macOnline = useLink((s) => s.macOnline);
  const connection = useLink((s) => s.connection);
  const activeDevice = useLink((s) => s.activeDevice);

  // Resolve this chat's thread metadata across all workdesks (falls back to managers).
  const threadInfo = useMemo(() => {
    for (const wd of workdesks) {
      const found = wd.threads.find((t) => t.terminalId === terminalId);
      if (found) return { thread: found, workdesk: wd };
    }
    const m = managers.find((x) => x.terminalId === terminalId);
    if (m) {
      return {
        thread: {
          terminalId: m.terminalId,
          workdeskId: m.workdeskId,
          workdeskName: m.workdeskName,
          folderName: undefined,
          name: m.name,
          agent: m.agent,
          isManager: true,
          chat: m.chat,
          canChat: m.chat || m.agent !== "terminal",
          running: m.running,
          busy: m.busy,
          openAsks: m.openAsks,
          ...(m.execution ? { execution: m.execution } : {}),
        },
        workdesk: null,
      };
    }
    return { thread: null, workdesk: null };
  }, [workdesks, managers, terminalId]);

  // A terminal-mode agent: the phone can't see its turns, so nothing on this screen may
  // spin or claim it's working unless a newer Mac reports the turn honestly.
  const terminalMode = threadInfo.thread ? isTerminalThread(threadInfo.thread) : false;
  const terminalWorking = !!threadInfo.thread && terminalMode && isThreadWorking(threadInfo.thread);
  const terminalWaiting = !!threadInfo.thread && terminalMode && isThreadWaiting(threadInfo.thread);
  const chatRunning = terminalMode ? terminalWorking : chat.running;
  /** A message sent while this agent works joins the turn; others read it when they're done. */
  const steers = agentSupportsMidTurnSteer(threadInfo.thread?.agent);
  const queueable = useLink((s) => s.macFeatures?.includes("chat_queue") ?? false);
  const canReact = useLink((s) => s.macFeatures?.includes("chat_reactions") ?? false) && !terminalMode;
  const childWorkers = useMemo(
    () => (threadInfo.workdesk ? chatWorkers(terminalId, threadInfo.workdesk.threads) : []),
    [threadInfo.workdesk, terminalId],
  );

  const otherNeedsCount = useMemo(() => {
    let n = 0;
    for (const wd of workdesks) {
      for (const t of wd.threads) {
        if (t.terminalId !== terminalId && t.openAsks > 0) n += t.openAsks;
      }
    }
    return n;
  }, [workdesks, terminalId]);

  useEffect(() => {
    link.setActiveChat(terminalId);
    return () => link.setActiveChat(null);
  }, [link, terminalId, connection.kind]);

  // Seeing a reply arrive counts as reading it, but only while the app is really on screen.
  const lastAt = threadInfo.thread && "lastAt" in threadInfo.thread ? threadInfo.thread.lastAt : undefined;
  useEffect(() => {
    const seen = () => {
      if (AppState.currentState !== "background") markThreadOpened({ terminalId, lastAt });
    };
    seen();
    const sub = AppState.addEventListener("change", (s) => s === "active" && seen());
    return () => sub.remove();
  }, [terminalId, lastAt]);

  const wallpaperShown = useWallpaperShown();

  const [keyboardHeight, setKeyboardHeight] = useState(0);
  const keyboardOpen = keyboardHeight > 0;
  useEffect(() => {
    const show = Keyboard.addListener("keyboardWillShow", (e) => setKeyboardHeight(e.endCoordinates.height));
    const change = Keyboard.addListener("keyboardWillChangeFrame", (e) => {
      if (e.endCoordinates.screenY >= windowHeight - 2) setKeyboardHeight(0);
      else setKeyboardHeight(e.endCoordinates.height);
    });
    const hide = Keyboard.addListener("keyboardWillHide", () => setKeyboardHeight(0));
    return () => {
      show.remove();
      change.remove();
      hide.remove();
    };
  }, [windowHeight]);

  const [drawerOpen, setDrawerOpen] = useState(false);
  const [contextOpen, setContextOpen] = useState(false);
  const [stepsOpen, setStepsOpen] = useState(false);
  const [spawnWorkdeskId, setSpawnWorkdeskId] = useState<string | null>(null);
  const [manageManagerWorkdeskId, setManageManagerWorkdeskId] = useState<string | null>(null);
  /** The workdesk picked in the composer to link, so the sheet opens on its consent step. */
  const [managerLinkTarget, setManagerLinkTarget] = useState<LinkTargetRef | null>(null);
  const [switchingToChat, setSwitchingToChat] = useState(false);
  // Chat, Tasks and Artifacts are pages of this one screen, gliding sideways over one wallpaper.
  const [tab, setTab] = useState<ScreenTab>("chat");
  const [visited, setVisited] = useState<Record<WorkdeskHubTab, boolean>>({ tasks: false, artifacts: false });
  const [hubTask, setHubTask] = useState<HubSelectedTask | null>(null);
  const [hubArtifact, setHubArtifact] = useState<ScopedArtifact | null>(null);
  const [hubSchedule, setHubSchedule] = useState<HubSelectedSchedule | null>(null);
  const [scopeSheetOpen, setScopeSheetOpen] = useState(false);
  const [trayMode, setTrayMode] = useState<TrayMode>("closed");
  const [composerFocused, setComposerFocused] = useState(false);
  // The in-app camera: mounted while it is up or animating away, open while it is up.
  const [cameraMounted, setCameraMounted] = useState(false);
  const [cameraOpen, setCameraOpen] = useState(false);
  const cameraOpenRef = useRef(false);
  const composerRef = useRef<ComposerHandle>(null);
  const [askInputFocused, setAskInputFocused] = useState(false);
  const [focusedMessage, setFocusedMessage] = useState<FocusedMessage | null>(null);
  const [draftQuote, setDraftQuote] = useState<{ id: number; text: string; terminalId: string; immediate?: boolean } | null>(null);
  const quoteSeqRef = useRef(0);
  const seenAskKeyRef = useRef<string | null>(null);
  const prevTerminalIdRef = useRef(terminalId);

  const hasActivity =
    childWorkers.length > 0 ||
    (!!chat.activity &&
      (chat.activity.jobs.length > 0 || (chat.activity.plan?.length ?? 0) > 0 || chat.activity.tasks.length > 0));
  const firstAsk = chat.asks[0];
  const activeAskKey = firstAsk ? askKeyOf("", firstAsk) : null;

  // Only reset drawer/modals/tray when navigating to a DIFFERENT thread — NEVER on workdesk refreshes.
  useEffect(() => {
    if (prevTerminalIdRef.current !== terminalId) {
      prevTerminalIdRef.current = terminalId;
      seenAskKeyRef.current = null;
      setDrawerOpen(false);
      setTab("chat");
      pager.value = 0;
      setHubTask(null);
      setHubArtifact(null);
      setHubSchedule(null);
      setScopeSheetOpen(false);
      setContextOpen(false);
      setStepsOpen(false);
      setSpawnWorkdeskId(null);
      setManageManagerWorkdeskId(null);
      setManagerLinkTarget(null);
      setSwitchingToChat(false);
      setTrayMode("closed");
      setCameraOpen(false);
      setComposerFocused(false);
      setAskInputFocused(false);
      setFocusedMessage(null);
      setDraftQuote(null);
      setAway(false);
      setNavPinned(false);
      awayShared.value = false;
      pinnedShared.value = false;
      collapseTarget.value = 0;
      collapse.value = 0;
      downTarget.value = 0;
      downShown.value = 0;
      scrollY.value = 0;
    }
    // Shared values and setters are stable; this runs on navigation only.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [terminalId]);

  // Auto-open incoming Question/Approval ONLY when a new ask arrives and the user isn't mid-sentence in the main composer.
  useEffect(() => {
    if (!activeAskKey) {
      seenAskKeyRef.current = null;
      setAskInputFocused(false);
      setTrayMode((m) => (m === "ask" ? "closed" : m));
      return;
    }
    if (seenAskKeyRef.current !== activeAskKey) {
      seenAskKeyRef.current = activeAskKey;
      haptic("attention");
      // Not over the camera: the ask waits in the dock until the camera closes.
      if (!composerFocused && !cameraOpenRef.current) setTrayMode("ask");
    }
  }, [activeAskKey, composerFocused]);

  useEffect(() => {
    if (!hasActivity) {
      setTrayMode((m) => (m === "activity" ? "closed" : m));
    }
  }, [hasActivity]);

  useEffect(() => {
    if (!__DEV__) return;
    if (openDrawer === "1") setDrawerOpen(true);
    if (openHub === "tasks" || openHub === "artifacts") {
      const wdId = threadInfo.thread?.workdeskId ?? workdesks[0]?.workdeskId;
      if (wdId) {
        setVisited((v) => ({ ...v, [openHub]: true }));
        setTab(openHub);
        if (openTaskId) setHubTask({ id: openTaskId, workdeskId: wdId, category: "needs" });
      }
    }
    if (openTray === "activity") setTrayMode("activity");
    else if (openTray === "ask") setTrayMode("ask");
    else if (openTray === "closed") setTrayMode("closed");
    // Only react to explicit dev-preview URL params.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [openDrawer, openHub, openTaskId, openTray]);

  const messages = useMemo(() => phoneMessages(chat), [chat]);
  const queued = useMemo(() => queuedMessages(chat.queue), [chat.queue]);
  const status = useMemo(() => (terminalMode ? null : liveStatus(chat)), [chat, terminalMode]);
  const liveWork = useMemo(() => lastWork(messages), [messages]);

  // Turns this phone watched from start to finish, for "Worked for 1m 42s" when the Mac
  // doesn't send a duration (older desktop builds never do).
  const [watchedMs, setWatchedMs] = useState<Record<string, number>>({});
  const liveId = latestMsgId(messages);
  const liveStartRef = useRef<{ id: string; terminalId: string; startedAt: number } | null>(null);
  useEffect(() => {
    const start = liveStartRef.current;
    if (start && start.terminalId !== terminalId) liveStartRef.current = null;
    if (liveId && status?.startedAt) {
      if (!start || start.id !== liveId) liveStartRef.current = { id: liveId, terminalId, startedAt: status.startedAt };
      return;
    }
    if (!start || start.terminalId !== terminalId) return;
    liveStartRef.current = null;
    // Only a turn that really ended counts (not one a new message of the person's interrupted).
    const ended = messages.find((m) => m.id === start.id);
    if (!ended || ended.status?.type === "running") return;
    const ms = Date.now() - start.startedAt;
    if (ms < 1000 || ms > 6 * 3600_000) return;
    setWatchedMs((m) => ({ ...m, [start.id]: ms }));
    if (ms >= LONG_RUN_MS) haptic("complete");
    // Runs on turn boundaries only; `messages` is read, not watched.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [liveId, status?.startedAt, terminalId]);

  const entries = useMemo<ListEntry[]>(() => {
    let lastUserIdx = -1;
    // The latest turn began here: with the person's message, or with Feynest waking the agent.
    let lastTurnIdx = -1;
    for (let i = messages.length - 1; i >= 0; i--) {
      if (lastTurnIdx < 0 && startsTurn(messages[i])) lastTurnIdx = i;
      if (messages[i].role === "user") {
        lastUserIdx = i;
        break;
      }
    }
    const all = [...messages, ...queued];
    const ordered: ListEntry[] = all.map((m, i) => {
      const prev = i > 0 ? all[i - 1] : null;
      const timestamp = timestampDivider(m.createdAt, prev?.createdAt);
      let receipt: ListEntry["receipt"] = null;
      if (m.metadata?.custom.queued) receipt = "queued";
      else if (i === lastUserIdx && m.role === "user") {
        const pending = m.metadata?.custom.pending;
        if (pending === "sending") receipt = "sending";
        else if (pending === "waiting") receipt = "waiting";
        else if (pending === "sent") receipt = "delivered";
        else if (m.metadata?.custom.steered && chatRunning) receipt = "steered";
        // In the thread: the reply below speaks for itself, so the receipt bows out.
        else if (pending !== "failed" && i === messages.length - 1) receipt = chatRunning ? "working" : "delivered";
      }
      const entry: ListEntry = { message: m, timestamp, receipt, historical: m.role === "assistant" && i < lastTurnIdx };
      const watched = watchedMs[m.id];
      if (watched) entry.durationMs = watched;
      return entry;
    });
    return ordered.reverse();
  }, [messages, queued, chatRunning, watchedMs]);

  // The Mac took it: one quiet tick, the moment "Sending" becomes "Delivered".
  const lastReceipt = entries.find((e) => e.receipt)?.receipt ?? null;
  const prevReceiptRef = useRef<ReceiptState | null>(null);
  useEffect(() => {
    const prev = prevReceiptRef.current;
    prevReceiptRef.current = lastReceipt;
    if (prev === "sending" && lastReceipt && lastReceipt !== "sending" && lastReceipt !== "waiting") haptic("accepted");
  }, [lastReceipt]);

  const list = useRef<FlatList<ListEntry> | null>(null);
  const scrollY = useSharedValue(0);
  const awayShared = useSharedValue(false);
  const [away, setAway] = useState(false);
  /** The person tapped the collapsed circle: keep the full bar until they scroll again. */
  const [navPinned, setNavPinned] = useState(false);
  const pinnedShared = useSharedValue(false);
  const byHand = useSharedValue(false);
  const dragFrom = useSharedValue(0);
  const settling = useSharedValue(false);
  const canCollapseShared = useSharedValue(true);
  const collapse = useSharedValue(0);
  const collapseTarget = useSharedValue(0);
  const downShown = useSharedValue(0);
  const downTarget = useSharedValue(0);

  // A message or a tray arriving moves the list by itself for a moment before it
  // settles back at the latest message. Only a move that lasts counts as "away".
  const settleTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => void (settleTimer.current && clearTimeout(settleTimer.current)), []);
  const checkSettled = useCallback(() => {
    if (settleTimer.current) clearTimeout(settleTimer.current);
    settleTimer.current = setTimeout(() => {
      settling.value = false;
      if (scrollY.value > AWAY_AT && !awayShared.value) {
        awayShared.value = true;
        setAway(true);
      }
    }, 420);
  }, [awayShared, scrollY, settling]);

  const foldActivityTray = useCallback(() => setTrayMode((m) => (m === "activity" ? "closed" : m)), []);

  const onScroll = useAnimatedScrollHandler({
    onBeginDrag: (event) => {
      byHand.value = true;
      dragFrom.value = event.contentOffset.y;
      runOnJS(foldActivityTray)();
    },
    onScroll: (event) => {
      const y = Math.max(0, event.contentOffset.y);
      scrollY.value = y;
      if (pinnedShared.value && byHand.value && Math.abs(y - dragFrom.value) > 28) {
        pinnedShared.value = false;
        if (awayShared.value && canCollapseShared.value && collapseTarget.value !== 1) {
          collapseTarget.value = 1;
          collapse.value = withSpring(1, BAR_SPRING);
        }
        runOnJS(setNavPinned)(false);
      }
      if (awayShared.value) {
        if (y < BACK_AT) {
          awayShared.value = false;
          if (downTarget.value !== 0) {
            downTarget.value = 0;
            downShown.value = withSpring(0, BAR_SPRING);
          }
          if (collapseTarget.value !== 0) {
            collapseTarget.value = 0;
            collapse.value = withSpring(0, BAR_SPRING);
          }
          runOnJS(setAway)(false);
        }
      } else if (y > AWAY_AT) {
        if (byHand.value) {
          awayShared.value = true;
          if (downTarget.value !== 1) {
            downTarget.value = 1;
            downShown.value = withSpring(1, BAR_SPRING);
          }
          if (canCollapseShared.value && !pinnedShared.value && collapseTarget.value !== 1) {
            collapseTarget.value = 1;
            collapse.value = withSpring(1, BAR_SPRING);
          }
          runOnJS(setAway)(true);
        } else if (!settling.value) {
          settling.value = true;
          runOnJS(checkSettled)();
        }
      }
    },
    onEndDrag: (event) => {
      if (Math.abs(event.velocity?.y ?? 0) < 0.05) byHand.value = false;
    },
    onMomentumEnd: () => {
      byHand.value = false;
    },
  });

  const centerOrbScrollStyle = useAnimatedStyle(() => {
    const scale = interpolate(scrollY.value, [0, 220], [1, 0.93], Extrapolation.CLAMP);
    return { transform: [{ scale }] };
  });

  const expandNav = useCallback(() => {
    pinnedShared.value = true;
    collapseTarget.value = 0;
    collapse.value = withSpring(0, BAR_SPRING);
    setNavPinned(true);
  }, [pinnedShared, collapseTarget, collapse]);

  const scrollToLatest = useCallback(() => {
    void Haptics.selectionAsync();
    byHand.value = false;
    list.current?.scrollToOffset({ offset: 0, animated: true });
  }, [byHand]);

  const onStop = useCallback(() => link.stop(terminalId), [link, terminalId]);
  const onNotice = useCallback((w: string) => link.showNotice(w), [link]);

  const loadOlderLiveMessages = useCallback(() => {
    if (!chat.hasOlder || chat.loadingOlder || !macOnline) return;
    link.loadOlderMessages(terminalId);
  }, [chat.hasOlder, chat.loadingOlder, macOnline, link, terminalId]);

  const onOpenAgent = useCallback(
    (nextId: string) => {
      void Haptics.selectionAsync();
      link.refresh();
      if (nextId !== terminalId) {
        router.replace({ pathname: "/chat/[id]", params: { id: nextId } });
      }
    },
    [link, terminalId],
  );

  const onSwitchToChatMode = useCallback(async () => {
    if (switchingToChat) return;
    setSwitchingToChat(true);
    void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
    try {
      await link.startChat(terminalId);
    } catch (e) {
      link.showNotice(e instanceof Error ? e.message : "Couldn't open this agent in Chat mode.");
    } finally {
      setSwitchingToChat(false);
    }
  }, [link, switchingToChat, terminalId]);

  const onLongPressMessage = useCallback((msg: FocusedMessage) => {
    void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
    Keyboard.dismiss();
    setFocusedMessage(msg);
  }, []);

  const onSwipeQuote = useCallback(
    (text: string) => {
      const excerpt = quoteExcerpt(text);
      if (!excerpt) return;
      quoteSeqRef.current += 1;
      setDraftQuote({ id: quoteSeqRef.current, text: excerpt, terminalId, immediate: true });
    },
    [terminalId],
  );

  const [reader, setReader] = useState<{ text: string; title: string } | null>(null);
  const onOpenReader = useCallback(
    (text: string) => {
      const heading = markdownSections(text).find((x) => x.heading)?.heading;
      setReader({ text, title: heading ?? `${threadInfo.thread ? cleanManagerName(threadInfo.thread.name) : "Manager"}'s reply` });
    },
    [threadInfo.thread],
  );

  const openLiveSteps = useCallback(() => {
    if (liveWork && liveWork.steps.length > 0) setStepsOpen(true);
    else setContextOpen(true);
  }, [liveWork]);

  // ── The live turn, drawn at the bottom (leading edge) of its own row ──
  const activeMsg = liveId && latestMsgIsRunning(messages) ? messages.at(-1)! : null;
  const runningReply = !!activeMsg && activeMsg.content.some((p) => p.type === "text" && p.text.trim().length > 0);
  const activeAskedCount = activeMsg ? activeMsg.content.filter((p) => p.type === "data-asked").length : 0;

  // Honest active timer: reset the elapsed anchor whenever the turn resumes after a human
  // Asked/approval pause so `Saving to memory · 14s` reflects active work, not wait time.
  const [segmentStart, setSegmentStart] = useState<{ id: string; at: number } | null>(null);
  const prevWaitRef = useRef<{ id: string | null; waiting: boolean; asked: number }>({
    id: null,
    waiting: false,
    asked: 0,
  });
  useEffect(() => {
    const waitingNow = !!status?.waiting;
    const prev = prevWaitRef.current;
    if (!liveId) {
      prevWaitRef.current = { id: null, waiting: false, asked: 0 };
      setSegmentStart(null);
      return;
    }
    if (prev.id !== liveId) {
      prevWaitRef.current = { id: liveId, waiting: waitingNow, asked: activeAskedCount };
      setSegmentStart(null);
      return;
    }
    const resumedFromWait = prev.waiting && !waitingNow;
    const newAskedSettled = activeAskedCount > prev.asked && !waitingNow;
    if (resumedFromWait || newAskedSettled) {
      setSegmentStart({ id: liveId, at: Date.now() });
    }
    prevWaitRef.current = { id: liveId, waiting: waitingNow, asked: activeAskedCount };
  }, [liveId, status?.waiting, activeAskedCount]);

  const effectiveStartedAt =
    segmentStart && segmentStart.id === liveId ? segmentStart.at : (status?.startedAt ?? null);

  const live = useMemo<LiveTurn | null>(() => {
    if (!status) return null;
    const working = !!liveWork?.running;
    return {
      label: !status.waiting && runningReply && !working ? "Writing the reply" : status.label,
      startedAt: effectiveStartedAt,
      waiting: status.waiting,
      detail: !status.waiting && working && liveWork ? liveDetail(liveWork) : null,
      checkpoint: working ? (liveWork?.checkpoint ?? null) : null,
    };
  }, [status, liveWork, runningReply, effectiveStartedAt]);

  // The answer starting to arrive gets one soft tap.
  const prevReplyRef = useRef<{ id: string | null; reply: boolean }>({ id: null, reply: false });
  useEffect(() => {
    const prev = prevReplyRef.current;
    // Only for a turn watched before its words began, never on opening a chat mid-reply.
    if (runningReply && prev.id === liveId && !prev.reply) haptic("answer");
    prevReplyRef.current = { id: liveId, reply: runningReply };
  }, [runningReply, liveId]);

  // Reading-first: once the live reply outgrows the screen, the list holds the top of it
  // (and the question above) still and lets new lines arrive below, instead of dragging
  // the text away from the reader. It lets go when the turn ends.
  const [liveHeight, setLiveHeight] = useState(0);
  const [listHeight, setListHeight] = useState(0);
  const onLiveLayout = useCallback((h: number) => setLiveHeight((prev) => (Math.abs(prev - h) < 8 ? prev : h)), []);
  useEffect(() => {
    if (!liveId) setLiveHeight(0);
  }, [liveId]);

  const keyExtractor = useCallback((item: ListEntry) => item.message.id, []);
  const renderItem = useCallback(
    ({ item }: { item: ListEntry }) => {
      const isLive = item.message.id === liveId;
      return (
        <View style={{ gap: 10 }}>
          {item.timestamp && <Timestamp text={item.timestamp} />}
          {item.message.role === "user" ? (
            <UserRow
              message={item.message}
              terminalId={terminalId}
              receipt={item.receipt}
              sendStops={chatRunning && !steers}
              onFocusMessage={onLongPressMessage}
              onQuote={onSwipeQuote}
            />
          ) : (
            <AssistantRow
              message={item.message}
              terminalId={terminalId}
              historical={item.historical}
              durationMs={item.durationMs}
              onLiveLayout={isLive ? onLiveLayout : undefined}
              onOpenAgent={onOpenAgent}
              onFocusMessage={onLongPressMessage}
              onQuote={onSwipeQuote}
              onOpenReader={onOpenReader}
            />
          )}
        </View>
      );
    },
    [terminalId, onOpenAgent, onLongPressMessage, onSwipeQuote, onOpenReader, liveId, onLiveLayout, chatRunning, steers],
  );

  const thread = threadInfo.thread;
  const execution = thread?.execution ?? chat.activity?.execution ?? null;
  const cloudSummary = describeMobileCloudExecution(execution, { macOnline });
  const name = thread ? cleanManagerName(thread.name) : "Manager";
  const agent = thread?.chat === false && !cloudSummary ? "terminal" : (thread?.agent ?? "terminal");
  const isManager = thread ? thread.isManager : true;
  const canWrite = thread ? thread.chat : true;
  const isWorking = cloudSummary ? cloudSummary.isConfirmedLiveWorking : chatRunning || (!!status && !status.waiting);
  const isWaiting = cloudSummary ? cloudSummary.stateLabel === "Needs you" || !!status?.waiting : !!status?.waiting || terminalWaiting;
  // Terminal mode with nothing to read: one calm card instead of a skeleton that never resolves.
  // A terminal agent that has an earlier chat history still shows it, read-only.
  const terminalHero = terminalMode && entries.length === 0;

  const activeWorkdeskId = thread?.workdeskId ?? workdesks.find((w) => w.active)?.workdeskId ?? workdesks[0]?.workdeskId ?? null;

  // The managers of other workdesks this one can write to, for the composer's + menu and `@Name`.
  const linkBucket = useLink((s) => (activeWorkdeskId ? s.linksByWorkdesk[activeWorkdeskId] : undefined));
  useEffect(() => {
    if (activeWorkdeskId && macOnline) link.loadWorkdeskLinks(activeWorkdeskId);
  }, [link, activeWorkdeskId, macOnline]);
  const linkedManagers = useMemo<readonly ComposerManager[]>(() => {
    if (!linkBucket) return EMPTY_MANAGERS;
    const linked = linkBucket.links.map((l) => ({
      hostId: l.partnerHostId,
      workdeskId: l.partnerWorkdeskId,
      name: l.partnerName,
      hostName: l.partnerHostId === "self" ? undefined : l.partnerHostName,
      status: l.partnerStatus,
      linked: true,
      canStart: l.canStartFromHere,
    }));
    const others = linkBucket.targets
      .filter((t) => !t.linked)
      .map((t) => ({
        hostId: t.hostId,
        workdeskId: t.workdeskId,
        name: t.name,
        hostName: t.hostId === "self" ? undefined : t.hostName,
        status: t.status,
        linked: false,
        canStart: false,
      }));
    return [...linked, ...others];
  }, [linkBucket]);

  const send = useCallback(
    (text: string, pictures: OutPicture[], when?: "after") => {
      const { quote, text: words } = splitQuote(text);
      const to = addressedManager(words, linkedManagers);
      if (to && activeWorkdeskId) {
        if (!to.manager.canStart) {
          link.showNotice(`Only ${to.manager.name} can start messages on this link. Change that in Workdesk Manager.`);
          return false;
        }
        if (!to.body) {
          link.showNotice(`Write what you want to tell ${to.manager.name}.`);
          return false;
        }
        // In Manager chat, send through the conversation (matching Mac) so your message appears
        // immediately in the thread and the Manager relays the linked exchange cleanly.
        if (isManager) {
          const ok = link.say(terminalId, text, "typed", pictures, when);
          if (ok) requestAnimationFrame(() => list.current?.scrollToOffset({ offset: 0, animated: true }));
          return ok;
        }
        if (pictures.length > 0) {
          link.showNotice("Messages to another workdesk carry words only. Remove the photos to send this.");
          return false;
        }
        const body = quote ? `${quote.split("\n").map((line) => `> ${line}`).join("\n")}\n\n${to.body}` : to.body;
        const sent = link.sendToLinkedWorkdesk(activeWorkdeskId, to.manager.hostId, to.manager.workdeskId, body);
        if (sent) link.showNotice(`Sent to ${to.manager.name}.`);
        return sent;
      }
      const ok = link.say(terminalId, text, "typed", pictures, when);
      if (ok) requestAnimationFrame(() => list.current?.scrollToOffset({ offset: 0, animated: true }));
      return ok;
    },
    [link, terminalId, linkedManagers, activeWorkdeskId, isManager],
  );

  // ── Bottom bar ──
  // The composer, the nav and the list each follow the same shared values, driven
  // directly on the UI thread during scroll so streaming updates never stall it.
  // Nothing here changes the list's layout: it only slides.
  const { progress: kbProgress } = useReanimatedKeyboardAnimation();
  const navBottom = barBottom(insets.bottom);
  const navCollapsed = tab === "chat" && away && !navPinned && canWrite && trayMode === "closed" && !cameraOpen;
  const navHidden = keyboardOpen || cameraOpen || (tab === "chat" && trayMode !== "closed");
  /** The bar can't be reached: a minimized call floats instead of living in it. */
  const navCovered =
    navHidden ||
    drawerOpen ||
    scopeSheetOpen ||
    contextOpen ||
    stepsOpen ||
    !!reader ||
    !!focusedMessage ||
    !!hubTask ||
    !!hubArtifact ||
    !!hubSchedule ||
    !!spawnWorkdeskId ||
    !!manageManagerWorkdeskId;
  const trayHide = useSharedValue(trayMode === "closed" ? 0 : 1);
  useEffect(() => {
    canCollapseShared.value = tab === "chat" && canWrite && trayMode === "closed" && !cameraOpen;
  }, [tab, canWrite, trayMode, cameraOpen, canCollapseShared]);

  // ── Camera drawer ──
  // Half height keeps the chat, the attached photos and the composer in view above it;
  // full height stops just under the header.
  const cameraHalf = Math.round(Math.min(400, Math.max(280, windowHeight * 0.4)));
  const cameraFull = Math.round(windowHeight - (insets.top + 66) - CAMERA_BOTTOM);
  const cameraLift = cameraHalf + CAMERA_BOTTOM + CAMERA_GAP;
  const camP = useSharedValue(0);
  useEffect(() => {
    cameraOpenRef.current = cameraOpen;
    camP.value = withTiming(cameraOpen ? 1 : 0, { duration: cameraOpen ? 300 : 220, easing: Easing.out(Easing.cubic) });
  }, [cameraOpen, camP]);
  const openCamera = useCallback(() => {
    Keyboard.dismiss();
    composerRef.current?.closePreview();
    setTrayMode("closed");
    setCameraMounted(true);
    setCameraOpen(true);
  }, []);
  const closeCamera = useCallback(() => setCameraOpen(false), []);
  const cameraGone = useCallback(() => {
    if (!cameraOpenRef.current) setCameraMounted(false);
  }, []);
  const cameraShot = useCallback(
    (shot: CameraShot) => composerRef.current?.addPhoto(shot) ?? Promise.resolve("failed" as const),
    [],
  );
  const cameraRoom = useCallback(() => composerRef.current?.room() ?? 0, []);
  const cameraToPhotos = useCallback(() => {
    setCameraOpen(false);
    setTimeout(() => composerRef.current?.openLibrary(), 240);
  }, []);
  // Nowhere left to put a photo (read-only, or the terminal took over): close the camera.
  useEffect(() => {
    if (!canWrite || terminalHero) setCameraOpen(false);
  }, [canWrite, terminalHero]);
  useEffect(() => {
    const want = navCollapsed ? 1 : 0;
    if (collapseTarget.value !== want) {
      collapseTarget.value = want;
      collapse.value = withSpring(want, BAR_SPRING);
    }
  }, [navCollapsed, collapse, collapseTarget]);
  useEffect(() => {
    trayHide.value = withTiming(trayMode === "closed" ? 0 : 1, { duration: 200 });
  }, [trayMode, trayHide]);

  /** Composer height only (never the expanded Dock tray): the tray floats over the chat. */
  const [composerHeight, setComposerHeight] = useState(BAR_HEIGHT);
  const composerHeightRef = useRef(BAR_HEIGHT);
  const prevComposerHeightRef = useRef(BAR_HEIGHT);
  const composerTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => void (composerTimer.current && clearTimeout(composerTimer.current)), []);
  // Only react to genuine vertical composer height changes (multiline typing, quote chip, photo strip).
  const onComposerLayout = useCallback((e: LayoutChangeEvent) => {
    const h = Math.round(e.nativeEvent.layout.height);
    if (h < 1 || Math.abs(h - composerHeightRef.current) < 2) return;
    if (composerTimer.current) clearTimeout(composerTimer.current);
    composerTimer.current = setTimeout(() => {
      composerHeightRef.current = h;
      setComposerHeight(h);
    }, 48);
  }, []);
  // At the latest message, stay there when the composer itself grows (multiline/quote/photos).
  useEffect(() => {
    const grew = composerHeight > prevComposerHeightRef.current;
    prevComposerHeightRef.current = composerHeight;
    if (grew && !awayShared.value && !byHand.value) {
      list.current?.scrollToOffset({ offset: 0, animated: true });
    }
  }, [composerHeight, awayShared, byHand]);
  // Measure the closed Dock lip height ONLY when closed (and <= 72px so a closing animation
  // frame never inflates it); expanded trays stay frozen at this height so they float over chat
  // while the closed lip never overlaps messages or live status at any Dynamic Type size.
  const hasDock = !terminalHero && (!!firstAsk || hasActivity);
  const [closedLipHeight, setClosedLipHeight] = useState(0);
  const closedLipRef = useRef(0);
  const trayModeRef = useRef(trayMode);
  trayModeRef.current = trayMode;
  useEffect(() => {
    if (!hasDock) {
      closedLipRef.current = 0;
      setClosedLipHeight(0);
    }
  }, [hasDock]);
  const onDockLayout = useCallback((e: LayoutChangeEvent) => {
    if (trayModeRef.current !== "closed") return;
    const h = Math.round(e.nativeEvent.layout.height);
    if (h < 1 || h > 72 || Math.abs(h - closedLipRef.current) < 2) return;
    closedLipRef.current = h;
    setClosedLipHeight(h);
  }, []);
  const lipReserve = hasDock ? Math.max(44, closedLipHeight) : 0;
  const listBottomClearance = composerHeight + lipReserve;
  const restingBottom = navBottom + NAV_ROW;
  const listLift = restingBottom - KEYBOARD_GAP;

  const composerSlideStyle = useAnimatedStyle(() => {
    const hide = Math.max(trayHide.value, camP.value);
    const row = NAV_ROW * (1 - collapse.value) * (1 - hide);
    const base = (navBottom + row) * (1 - kbProgress.value) + KEYBOARD_GAP * kbProgress.value;
    const bottom = base * (1 - camP.value) + cameraLift * camP.value;
    return { transform: [{ translateY: restingBottom - bottom }] };
  });
  const composerInsetStyle = useAnimatedStyle(() => {
    const k = interpolate(collapse.value, [0, 0.8], [0, 1], Extrapolation.CLAMP);
    return { paddingLeft: COLLAPSED_INSET * k * (1 - Math.max(trayHide.value, camP.value)) * (1 - kbProgress.value) };
  });
  // Lifts the chat with the keyboard and camera, NEVER when a Dock tray opens over it.
  const listSlideStyle = useAnimatedStyle(() => {
    const base =
      (navBottom + NAV_ROW * (1 - camP.value)) * (1 - kbProgress.value) + KEYBOARD_GAP * kbProgress.value;
    const bottom = base * (1 - camP.value) + cameraLift * camP.value;
    return { transform: [{ translateY: restingBottom - bottom }] };
  });
  const navStyle = useAnimatedStyle(() => {
    const gone = Math.max(trayHide.value, camP.value, interpolate(kbProgress.value, [0, 0.4], [0, 1], Extrapolation.CLAMP));
    // Off the bottom edge, never faded: Liquid Glass loses its backdrop under an animated opacity.
    return { transform: [{ translateY: gone * (navBottom + BAR_HEIGHT + BAR_GAP) }] };
  });

  useEffect(() => {
    const want = away ? 1 : 0;
    if (downTarget.value !== want) {
      downTarget.value = want;
      downShown.value = withSpring(want, BAR_SPRING);
    }
  }, [away, downShown, downTarget]);
  const downOrbStyle = useAnimatedStyle(() => ({
    opacity: downShown.value * (1 - trayHide.value),
    transform: [{ translateY: (1 - downShown.value) * 12 }, { scale: 0.84 + downShown.value * 0.16 }],
  }));

  // Something arrived below while the person reads further up: a dot on ↓, until they're back.
  const latest = messages.at(-1);
  const latestTextLen = latest ? latest.content.reduce((n, p) => n + (p.type === "text" ? p.text.length : 0), 0) : 0;
  // Words streaming in count too, a line or so at a time.
  const latestSig = latest ? `${latest.id}:${latest.content.length}:${latest.status?.type ?? ""}:${Math.floor(latestTextLen / 60)}` : "";
  const [newBelow, setNewBelow] = useState(false);
  const prevSigRef = useRef(latestSig);
  useEffect(() => {
    if (prevSigRef.current === latestSig) return;
    prevSigRef.current = latestSig;
    if (away && latest?.role === "assistant") setNewBelow(true);
  }, [latestSig, away, latest?.role]);
  useEffect(() => {
    if (!away) setNewBelow(false);
  }, [away]);


  const headerTop = insets.top + 6;
  const headerClearance = headerTop + 82;
  // Tasks and Artifacts: the title row, then the scope pill under it.
  const hubClearance = headerTop + 96;

  // ── Pages ──
  const pager = useSharedValue(0);
  const reducePagerMotion = useReducedMotion();
  useEffect(() => {
    const to = TAB_INDEX[tab];
    pager.value = reducePagerMotion ? to : withTiming(to, { duration: 280, easing: Easing.out(Easing.cubic) });
  }, [tab, pager, reducePagerMotion]);
  const openTab = useCallback(
    (next: ScreenTab) => {
      if (next !== "chat" && !activeWorkdeskId) return;
      Keyboard.dismiss();
      if (next !== "chat") {
        setTrayMode("closed");
        setCameraOpen(false);
        setVisited((v) => (v[next] ? v : { ...v, [next]: true }));
      }
      setTab((cur) => {
        if (cur !== next) void Haptics.selectionAsync();
        return next;
      });
    },
    [activeWorkdeskId],
  );
  // No workdesk left to show (the Mac closed it): back to the chat rather than a blank page.
  useEffect(() => {
    if (!activeWorkdeskId && tab !== "chat") setTab("chat");
  }, [activeWorkdeskId, tab]);
  // Android's back steps from Tasks or Artifacts to the chat before leaving the screen.
  useEffect(() => {
    if (tab === "chat") return;
    const sub = BackHandler.addEventListener("hardwareBackPress", () => {
      openTab("chat");
      return true;
    });
    return () => sub.remove();
  }, [tab, openTab]);
  useHubLoader(tab !== "chat", tab === "artifacts" ? "artifacts" : "tasks");
  const macSupportsV2 = useLink((s) => s.macSupportsV2);
  const scopeDevices = useLink((s) => s.devices);
  const hubScope = useLink((s) => s.hubScope);
  const multiDevice = useMemo(
    () => formatScopeSummary(scopeDevices, hubScope).selectedDeviceCount > 1,
    [scopeDevices, hubScope],
  );
  const chatPageStyle = useAnimatedStyle(() => ({ transform: [{ translateX: -pager.value * windowWidth }] }));
  const tasksPageStyle = useAnimatedStyle(() => ({ transform: [{ translateX: (1 - pager.value) * windowWidth }] }));
  const artifactsPageStyle = useAnimatedStyle(() => ({ transform: [{ translateX: (2 - pager.value) * windowWidth }] }));
  const orbTabStyle = useAnimatedStyle(() => ({
    opacity: interpolate(pager.value, [0, 0.55], [1, 0], Extrapolation.CLAMP),
    transform: [{ scale: interpolate(pager.value, [0, 1], [1, 0.86], Extrapolation.CLAMP) }],
  }));
  const tasksTitleStyle = useAnimatedStyle(() => ({
    opacity: interpolate(Math.abs(pager.value - 1), [0, 0.5], [1, 0], Extrapolation.CLAMP),
  }));
  const artifactsTitleStyle = useAnimatedStyle(() => ({
    opacity: interpolate(Math.abs(pager.value - 2), [0, 0.5], [1, 0], Extrapolation.CLAMP),
  }));
  const scopePillStyle = useAnimatedStyle(() => ({
    opacity: interpolate(pager.value, [0.3, 0.9], [0, 1], Extrapolation.CLAMP),
  }));
  const pageProps = (page: ScreenTab) =>
    ({
      pointerEvents: tab === page ? ("box-none" as const) : ("none" as const),
      accessibilityElementsHidden: tab !== page,
      importantForAccessibility: tab === page ? ("auto" as const) : ("no-hide-descendants" as const),
    });

  const visibleListHeight = Math.max(0, listHeight - headerClearance - restingBottom - listBottomClearance);
  const readingFirst = !!liveId && entries.length >= 2 && visibleListHeight > 0 && liveHeight > visibleListHeight - 96;
  const mvcp = useMemo(
    () => (readingFirst ? { minIndexForVisible: 1 } : { minIndexForVisible: 0, autoscrollToTopThreshold: 80 }),
    [readingFirst],
  );

  const composerHidden = askInputFocused && trayMode === "ask";
  const bottomReserve = keyboardOpen ? keyboardHeight + KEYBOARD_GAP : navBottom;
  const composerReserve = composerHidden ? 0 : BAR_HEIGHT;
  const availableAboveDock = windowHeight - bottomReserve - headerClearance - composerReserve;
  const maxTrayHeight = Math.max(156, Math.min(keyboardOpen ? 268 : 360, Math.round(availableAboveDock * 0.78)));
  // Where the composer's bottom sits right now, so the photo preview above it never runs under the header.
  const composerBottom = keyboardOpen
    ? keyboardHeight + KEYBOARD_GAP
    : cameraOpen
      ? cameraLift
      : navCollapsed || trayMode !== "closed"
        ? navBottom
        : restingBottom;
  const previewRoom = windowHeight - headerClearance - composerBottom - 8;
  const [previewOpen, setPreviewOpen] = useState(false);
  const onPreviewChange = useCallback((open: boolean) => {
    setPreviewOpen(open);
    if (open) {
      setTrayMode("closed");
      setCameraOpen(false);
    }
  }, []);

  const edgeGesturesBlocked =
    drawerOpen ||
    cameraOpen ||
    trayMode !== "closed" ||
    previewOpen ||
    scopeSheetOpen ||
    contextOpen ||
    stepsOpen ||
    !!reader ||
    !!focusedMessage ||
    !!hubTask ||
    !!hubArtifact ||
    !!hubSchedule ||
    !!spawnWorkdeskId ||
    !!manageManagerWorkdeskId;

  const handleChatAreaTap = useCallback(() => {
    if (askInputFocused && keyboardOpen) {
      // Dismiss keypad first so the user can review options or tap Send without losing the Question card.
      Keyboard.dismiss();
      return;
    }
    if (keyboardOpen) {
      Keyboard.dismiss();
    }
    if (cameraOpen) {
      void Haptics.selectionAsync();
      setCameraOpen(false);
    }
    if (trayMode !== "closed") {
      void Haptics.selectionAsync();
      setTrayMode("closed");
    }
  }, [askInputFocused, keyboardOpen, cameraOpen, trayMode]);

  // Tap outside on the chat surface dismisses the keyboard / folds an open tray without blocking scrolling.
  const chatOutsideTap = useMemo(
    () =>
      Gesture.Tap()
        .enabled(trayMode !== "closed" || keyboardOpen || cameraOpen)
        .maxDistance(8)
        .onEnd((_e, success) => {
          if (success) runOnJS(handleChatAreaTap)();
        }),
    [trayMode, keyboardOpen, cameraOpen, handleChatAreaTap],
  );

  const onComposerFocusChange = useCallback(
    (focused: boolean) => {
      setComposerFocused(focused);
      // Typing brings the keyboard up where the camera was.
      if (focused) setCameraOpen(false);
      if (focused && trayMode !== "closed") {
        setTrayMode("closed");
      }
    },
    [trayMode],
  );

  return (
    <WorkdeskPushDrawer
      open={drawerOpen}
      edgeOpenEnabled={tab === "chat" && !edgeGesturesBlocked}
      currentTerminalId={terminalId}
      onOpenChange={setDrawerOpen}
      onSelectThread={(nextId) => {
        if (nextId !== terminalId) {
          router.replace({ pathname: "/chat/[id]", params: { id: nextId } });
        } else if (tab !== "chat") {
          openTab("chat");
        }
      }}
      onSelectPastSession={(session, wdId) => {
        router.push({
          pathname: "/past",
          params: {
            workdeskId: wdId,
            sessionKey: session.sessionKey,
            title: session.title,
            agent: session.agent,
            folderName: session.folderName,
            canContinue: session.canContinue ? "1" : "0",
          },
        } as unknown as Href);
      }}
      onOpenSpawn={(wdId) => setSpawnWorkdeskId(wdId)}
      onManageManager={(wdId) => setManageManagerWorkdeskId(wdId)}
      onOpenArtifacts={() => openTab("artifacts")}
    >
      <KeyboardAvoidingView behavior="padding" style={[styles.screen, { backgroundColor: c.bg }]}>
      {/* Fills the screen under the keyboard's padding too, so it never moves with the keyboard */}
      <ChatWallpaper />
      <View style={{ flex: 1 }}>
        <Animated.View style={[StyleSheet.absoluteFill, chatPageStyle]} {...pageProps("chat")}>
        <GestureDetector gesture={chatOutsideTap}>
          <Animated.View style={[styles.listSlot, { top: -listLift }, listSlideStyle]}>
            <OnWallpaper.Provider value={wallpaperShown}>
            {terminalHero ? (
              <View style={{ flex: 1, paddingTop: headerClearance + listLift, paddingBottom: restingBottom + BAR_HEIGHT + 24 }}>
                <TerminalModeHero
                  agent={thread?.agent ?? "terminal"}
                  name={name}
                  folderName={thread?.folderName}
                  workdeskName={thread?.workdeskName}
                  running={thread?.running !== false}
                  working={terminalWorking}
                  waiting={terminalWaiting}
                  currentTool={thread && "terminalTool" in thread ? thread.terminalTool : undefined}
                  canChat={thread?.canChat !== false}
                  macOnline={macOnline}
                  switching={switchingToChat}
                  execution={execution}
                  onContinueInChat={onSwitchToChatMode}
                />
              </View>
            ) : chat.loaded || entries.length > 0 ? (
              <Animated.FlatList
                ref={list}
                data={entries}
                inverted
                keyExtractor={keyExtractor}
                renderItem={renderItem}
                style={{ flex: 1 }}
                contentContainerStyle={{
                  paddingHorizontal: 16,
                  paddingTop: restingBottom + listBottomClearance + 16,
                  paddingBottom: headerClearance + listLift,
                  gap: 16,
                }}
                keyboardDismissMode="interactive"
                keyboardShouldPersistTaps="handled"
                onScroll={onScroll}
                scrollEventThrottle={16}
                initialNumToRender={8}
                maxToRenderPerBatch={6}
                windowSize={7}
                maintainVisibleContentPosition={mvcp}
                onEndReachedThreshold={0.35}
                onEndReached={loadOlderLiveMessages}
                onLayout={(e) => setListHeight(Math.round(e.nativeEvent.layout.height))}
                ListFooterComponent={
                  chat.loadingOlder ? (
                    <View style={styles.olderWrap}>
                      <ActivityIndicator size="small" color={c.textSecondary} />
                      <Text style={[styles.olderText, { color: c.textSecondary }]}>Loading earlier messages…</Text>
                    </View>
                  ) : chat.hasOlder ? (
                    <Pressable
                      disabled={!macOnline}
                      onPress={loadOlderLiveMessages}
                      accessibilityRole="button"
                      accessibilityLabel="Load earlier messages"
                      style={({ pressed }) => [styles.olderWrap, { opacity: !macOnline ? 0.45 : pressed ? 0.7 : 1 }]}
                    >
                      <Text style={[styles.olderText, { color: c.textSecondary }]}>Load earlier messages</Text>
                    </Pressable>
                  ) : undefined
                }
                ListHeaderComponent={
                  // Single persistent mount for the leading-edge live status at the bottom of
                  // the chat (above the composer). Stays mounted across Send -> tools ->
                  // Asked/Worker cards -> streaming reply, eliminating double-mount flicker.
                  live ? (
                    <View style={styles.liveFooter}>
                      <LiveTurnRow
                        label={live.label}
                        startedAt={live.startedAt}
                        waiting={live.waiting}
                        detail={live.detail}
                        checkpoint={live.checkpoint}
                        onPress={openLiveSteps}
                      />
                    </View>
                  ) : undefined
                }
              />
            ) : isHydrating(chat.loaded, connection.kind, macOnline) ? (
              <ChatSkeleton topPadding={headerClearance + listLift} />
            ) : (
              <View style={[styles.empty, { paddingTop: headerClearance + listLift }]}>
                <Text style={[styles.sub, { color: c.textMuted, textAlign: "center" }]}>
                  {macOnline ? "Your conversation will appear here once your Mac is connected." : "Your Mac is away"}
                </Text>
                {!macOnline && (
                  <>
                    <Text style={[styles.sub, { color: c.textMuted, textAlign: "center" }]}>{MAC_AWAY_GUIDANCE}</Text>
                    <Pressable onPress={() => link.refresh()} accessibilityRole="button" accessibilityLabel="Refresh connection">
                      <Text style={[styles.sub, { color: c.text, textAlign: "center" }]}>Refresh</Text>
                    </Pressable>
                  </>
                )}
              </View>
            )}
            </OnWallpaper.Provider>
          </Animated.View>
        </GestureDetector>

        {/* Composer block: slides as one piece, with the fade behind it and ↓ above it */}
        <Animated.View style={[styles.bottomBlock, composerSlideStyle]} pointerEvents="box-none">
          <View
            pointerEvents="none"
            style={[styles.bottomScrim, { height: restingBottom + BAR_HEIGHT + 44 }]}
          >
            <EdgeFade color={c.bg} direction="bottom" strength={wallpaperShown ? 0.6 : 1} />
          </View>

          <Animated.View
            style={[styles.downWrap, downOrbStyle]}
            pointerEvents={away && trayMode === "closed" ? "box-none" : "none"}
            accessibilityElementsHidden={!away || trayMode !== "closed"}
          >
            <Pressable
              onPress={scrollToLatest}
              hitSlop={6}
              style={({ pressed }) => ({ opacity: pressed ? 0.7 : 1 })}
              accessibilityRole="button"
              accessibilityLabel={newBelow ? "Jump to the new messages" : "Jump to latest message"}
            >
              <GlassSurface radius={21} shape="circle" interactive style={styles.down}>
                <ArrowDown size={19} color={c.text} strokeWidth={2} />
              </GlassSurface>
              {newBelow && (
                <Animated.View
                  entering={ZoomIn.springify().damping(14)}
                  exiting={ZoomOut.duration(140)}
                  style={[styles.downBadge, { backgroundColor: c.accent, borderColor: c.bg }]}
                  accessibilityLabel="New below"
                />
              )}
            </Pressable>
          </Animated.View>

          <Notice />
          <Animated.View
            style={composerInsetStyle}
            pointerEvents="box-none"
          >
        <View onLayout={onDockLayout}>
        <Dock
          asks={chat.asks}
          activity={chat.activity}
          workers={childWorkers}
          attached={canWrite}
          trayMode={trayMode}
          onTrayModeChange={setTrayMode}
          onAskInputFocusChange={setAskInputFocused}
          onOpenTask={
            thread?.workdeskId
              ? (taskId, column) => {
                  openTab("tasks");
                  setHubTask({
                    id: taskId,
                    workdeskId: thread.workdeskId,
                    category: column === "needs" || column === "working" || column === "next" || column === "later" || column === "done" || column === "dropped" ? column : "needs",
                  });
                }
              : undefined
          }
          onOpenWorker={onOpenAgent}
          maxTrayHeight={maxTrayHeight}
          keyboardOpen={keyboardOpen}
        />
        </View>

        <View style={composerHidden ? styles.composerHidden : undefined} onLayout={onComposerLayout}>
          {terminalHero ? null : canWrite ? (
            <View style={styles.composerRow}>
              <Composer
                key={terminalId}
                draftKey={terminalId}
                compact={navCollapsed}
                running={chatRunning}
                placeholder={`Message ${name}`}
                onSend={send}
                onStop={onStop}
                canSendAfter={steers && queueable}
                onNotice={onNotice}
                onFocusChange={onComposerFocusChange}
                onNewTask={
                  activeWorkdeskId
                    ? () => openTab("tasks")
                    : undefined
                }
                onNewAgent={
                  activeWorkdeskId
                    ? () => setSpawnWorkdeskId(activeWorkdeskId)
                    : undefined
                }
                managers={linkedManagers}
                onLinkManager={(m) => {
                  setManagerLinkTarget({ hostId: m.hostId, workdeskId: m.workdeskId });
                  setManageManagerWorkdeskId(activeWorkdeskId);
                }}
                draftQuote={draftQuote?.terminalId === terminalId ? draftQuote : null}
                devPreviewListening={__DEV__ && voice === "1"}
                ref={composerRef}
                onOpenCamera={openCamera}
                previewRoom={previewRoom}
                onPreviewChange={onPreviewChange}
              />
            </View>
          ) : (
            <View style={[styles.terminalModeCard, squircle(18), { backgroundColor: c.surface, borderColor: c.borderSubtle }]}>
              <View style={{ flex: 1, gap: 2 }}>
                <Text style={[styles.terminalModeTitle, { color: c.text }]}>
                  {terminalWaiting
                    ? "Waiting for input in terminal"
                    : terminalWorking
                      ? "Working in terminal on Mac"
                      : "Open in terminal on Mac"}
                </Text>
                <Text style={[styles.terminalModeSub, { color: c.textMuted }]}>
                  {thread?.canChat !== false
                    ? "Move it to Chat mode to read its thread and reply from iPhone."
                    : "This terminal can only be driven on your Mac."}
                </Text>
              </View>
              {thread?.canChat !== false && (
                <Pressable
                  onPress={onSwitchToChatMode}
                  disabled={!macOnline || switchingToChat}
                  style={({ pressed }) => [
                    styles.switchChatBtn,
                    squircle(13),
                    {
                      backgroundColor: macOnline ? c.accent : c.surfaceHover,
                      opacity: pressed ? 0.8 : 1,
                    },
                  ]}
                  accessibilityRole="button"
                  accessibilityLabel="Open in Chat mode"
                >
                  {switchingToChat ? (
                    <ActivityIndicator size="small" color={c.accentForeground} />
                  ) : (
                    <>
                      <MessageSquare size={14} color={macOnline ? c.accentForeground : c.textMuted} />
                      <Text style={[styles.switchChatText, { color: macOnline ? c.accentForeground : c.textMuted }]}>
                        Open in Chat
                      </Text>
                    </>
                  )}
                </Pressable>
              )}
            </View>
          )}
        </View>

          </Animated.View>
          <View style={{ height: restingBottom }} pointerEvents="none" />
        </Animated.View>
        </Animated.View>

        {/* Tasks page, mounted the first time it's opened and kept */}
        {visited.tasks && activeWorkdeskId && (
          <Animated.View style={[StyleSheet.absoluteFill, tasksPageStyle]} {...pageProps("tasks")}>
            <OnWallpaper.Provider value={wallpaperShown}>
              <View style={{ flex: 1, paddingTop: hubClearance }}>
                {!macSupportsV2 && <UpdateMacCard />}
                <TasksBoardView
                  workdeskId={activeWorkdeskId}
                  hideScopeToolbar
                  bottomNavReserve={BAR_HEIGHT + BAR_GAP}
                  onSelectTask={(task, category) =>
                    setHubTask({
                      id: task.id,
                      workdeskId: task.workdeskId,
                      macId: (task as { macId?: string }).macId,
                      category,
                    })
                  }
                  onSelectArtifact={(art) => setHubArtifact(scopedArtifactOf(art))}
                  onSelectSchedule={(s) => setHubSchedule({ id: s.id, workdeskId: s.workdeskId, macId: s.macId })}
                />
              </View>
            </OnWallpaper.Provider>
          </Animated.View>
        )}

        {/* Artifacts page */}
        {visited.artifacts && activeWorkdeskId && (
          <Animated.View style={[StyleSheet.absoluteFill, artifactsPageStyle]} {...pageProps("artifacts")}>
            <OnWallpaper.Provider value={wallpaperShown}>
              {!macSupportsV2 && (
                <View style={{ paddingTop: hubClearance }}>
                  <UpdateMacCard />
                </View>
              )}
              <ArtifactsGalleryView
                multiDevice={multiDevice}
                topInset={macSupportsV2 ? hubClearance : 0}
                onSelect={setHubArtifact}
              />
              <View pointerEvents="none" style={[styles.bottomScrim, { height: restingBottom + BAR_HEIGHT + 20 }]}>
                <EdgeFade color={c.bg} direction="bottom" strength={wallpaperShown ? 0.6 : 1} />
              </View>
            </OnWallpaper.Provider>
          </Animated.View>
        )}

        {/* Continuous GPU-composited top gradient melt behind Dynamic Island and floating AgentOrb */}
        <View pointerEvents="none" style={[styles.topScrim, { height: insets.top + 108 }]}>
          <EdgeFade color={c.bg} direction="top" strength={wallpaperShown ? 0.88 : 1} />
        </View>

        {/* Minimal floating Apple Liquid Glass top bar: Drawer (left) + AgentOrb (center) + Settings (right) */}
        <View style={[styles.floatingHeader, { paddingTop: headerTop }]} pointerEvents="box-none">
          <View style={styles.headerRow} pointerEvents="box-none">
            <Pressable
              onPress={() => {
                void Haptics.selectionAsync();
                setDrawerOpen(true);
              }}
              hitSlop={10}
              accessibilityLabel="Open workdesk and threads"
              style={({ pressed }) => ({ opacity: pressed ? 0.78 : 1, transform: [{ scale: pressed ? 0.94 : 1 }] })}
            >
              <View style={styles.drawerBtnWrap}>
                <GlassSurface radius={22} shape="circle" effect="clear" interactive style={styles.circleBtn}>
                  <PanelLeft size={19} color={c.text} />
                </GlassSurface>
                {otherNeedsCount > 0 && (
                  <View style={[styles.drawerBadge, { backgroundColor: c.accent, borderColor: c.bg }]}>
                    <Text style={[styles.drawerBadgeText, { color: c.accentForeground }]}>
                      {otherNeedsCount > 9 ? "9+" : otherNeedsCount}
                    </Text>
                  </View>
                )}
              </View>
            </Pressable>

            <View style={styles.settingsBtnWrap}>
              <SettingsButton />
            </View>
          </View>

          <Animated.View
            style={[styles.centerOrbWrap, { top: headerTop }, centerOrbScrollStyle]}
            {...pageProps("chat")}
          >
            <Animated.View style={orbTabStyle} pointerEvents="box-none">
            <AgentOrb
              agent={agent}
              name={name}
              workdeskName={cloudSummary ? cloudSummary.providerLabel : thread?.workdeskName}
              isManager={isManager}
              running={isWorking}
              waiting={isWaiting}
              macOnline={macOnline}
              statusLabel={
                cloudSummary
                  ? cloudSummary.detailLine
                  : !macOnline
                    ? "Mac away"
                    : status?.label ?? (isWorking ? "Working on it" : null)
              }
              showStatusBadge={Boolean(cloudSummary) || !macOnline || (away && (isWorking || isWaiting))}
              onPress={() => setContextOpen(true)}
              onStop={onStop}
              onSwitch={() => setDrawerOpen(true)}
            />
            </Animated.View>
          </Animated.View>

          {/* Tasks / Artifacts: a centred title, the scope filter right under it */}
          {(visited.tasks || visited.artifacts) && (
            <View
              style={[styles.hubHeading, { top: headerTop + 4 }]}
              pointerEvents={tab === "chat" ? "none" : "box-none"}
              accessibilityElementsHidden={tab === "chat"}
              importantForAccessibility={tab === "chat" ? "no-hide-descendants" : "auto"}
            >
              <View style={styles.hubTitleRow} pointerEvents="none">
                <Animated.Text
                  style={[styles.hubTitle, { color: c.text }, tasksTitleStyle]}
                  accessibilityRole="header"
                  accessibilityElementsHidden={tab !== "tasks"}
                >
                  Tasks
                </Animated.Text>
                <Animated.Text
                  style={[styles.hubTitle, { color: c.text }, artifactsTitleStyle]}
                  accessibilityRole="header"
                  accessibilityElementsHidden={tab !== "artifacts"}
                >
                  Artifacts
                </Animated.Text>
              </View>
              <Animated.View style={scopePillStyle}>
                <HubScopePill onPress={() => setScopeSheetOpen(true)} />
              </Animated.View>
            </View>
          )}
        </View>

      </View>

      {/* Outside the keyboard's padding on purpose: the keyboard rises over the nav instead of pushing it up */}
      <Animated.View
        style={[styles.navWrap, { bottom: navBottom }, navStyle]}
        pointerEvents={navHidden ? "none" : "box-none"}
        accessibilityElementsHidden={navHidden}
        importantForAccessibility={navHidden ? "no-hide-descendants" : "auto"}
      >
        <FloatingBottomNav
          activeTab={tab === "artifacts" ? null : tab}
          covered={navCovered}
          above={tab === "chat" ? listBottomClearance + BAR_GAP : 0}
          collapse={collapse}
          collapsed={navCollapsed}
          onExpand={expandNav}
          onSelectTab={(next) => {
            if (next === "chat" && tab === "chat") {
              if (away) scrollToLatest();
            } else {
              openTab(next);
            }
          }}
          onOpenDevices={() => macLink().openDevicesSheet()}
        />
      </Animated.View>

      {cameraMounted && (
        <View style={styles.cameraLayer} pointerEvents="box-none">
          <CameraDrawer
            open={cameraOpen}
            halfHeight={cameraHalf}
            fullHeight={cameraFull}
            bottom={CAMERA_BOTTOM}
            maxPhotos={MOBILE_LIMITS.attachmentsPerMessage}
            room={cameraRoom}
            onShot={cameraShot}
            onOpenLibrary={cameraToPhotos}
            onRequestClose={closeCamera}
            onGone={cameraGone}
          />
        </View>
      )}

      {/* Long-press Message Focus Overlay (native iOS draggable partial selection + Reply/Copy/Share) */}
      <MessageFocusOverlay
        message={focusedMessage}
        onClose={() => setFocusedMessage(null)}
        onReact={canReact && focusedMessage?.messageId ? (emoji) => link.react(terminalId, focusedMessage.messageId!, emoji) : undefined}
        onQuote={(quotedText) => {
          quoteSeqRef.current += 1;
          setDraftQuote({ id: quoteSeqRef.current, text: quotedText, terminalId });
        }}
      />

      {/* Tap-to-Inspect Agent Context Sheet (always interactive from AgentOrb) */}
      <AgentContextSheet
        visible={contextOpen}
        onClose={() => setContextOpen(false)}
        terminalId={terminalId}
        chat={!!thread?.chat}
        agent={agent}
        name={name}
        deviceName={activeDevice?.displayName}
        workdeskName={thread?.workdeskName}
        folderName={thread?.folderName}
        isManager={isManager}
        running={isWorking}
        waiting={isWaiting}
        macOnline={macOnline}
        activity={chat.activity}
        execution={execution}
        work={liveWork}
        onStop={onStop}
        onOpenSteps={() => {
          setContextOpen(false);
          setTimeout(() => setStepsOpen(true), 260);
        }}
        onOpenDrawer={() => {
          setContextOpen(false);
          setTimeout(() => setDrawerOpen(true), 220);
        }}
        onOpenTasks={
          thread?.workdeskId
            ? () => {
                setContextOpen(false);
                setTimeout(() => openTab("tasks"), 260);
              }
            : undefined
        }
        onManageManager={
          activeWorkdeskId
            ? () => {
                const wdId = activeWorkdeskId;
                setContextOpen(false);
                setTimeout(() => setManageManagerWorkdeskId(wdId), 260);
              }
            : undefined
        }
      />

      {/* Assign / Reassign / Remove Workdesk Manager Sheet */}
      <ManageManagerSheet
        visible={!!manageManagerWorkdeskId}
        workdeskId={manageManagerWorkdeskId}
        linkTarget={managerLinkTarget}
        onClose={() => {
          setManageManagerWorkdeskId(null);
          setManagerLinkTarget(null);
        }}
        onAssigned={(assigned) => {
          setManageManagerWorkdeskId(null);
          setManagerLinkTarget(null);
          if (assigned.terminalId !== terminalId) {
            router.replace({ pathname: "/chat/[id]", params: { id: assigned.terminalId } });
          } else {
            link.openChat(assigned.terminalId);
          }
        }}
      />

      {/* Spawn New Agent Sheet */}
      <SpawnAgentSheet
        visible={!!spawnWorkdeskId}
        workdeskId={spawnWorkdeskId}
        onClose={() => setSpawnWorkdeskId(null)}
        onSpawned={(spawned) => {
          setSpawnWorkdeskId(null);
          router.replace({ pathname: "/chat/[id]", params: { id: spawned.terminalId } });
        }}
      />

      {/* Live Steps Sheet opened by tapping the inline live status line */}
      {stepsOpen && liveWork && (
        <StepsSheet
          steps={liveWork.steps}
          title={liveWork.label}
          running={liveWork.running}
          open
          onClose={() => setStepsOpen(false)}
          terminalId={terminalId}
          startedAt={liveWork.running ? (effectiveStartedAt ?? undefined) : undefined}
        />
      )}

      {/* Long replies, opened for reading */}
      <ReaderSheet
        visible={!!reader}
        text={reader?.text ?? ""}
        title={reader?.title ?? ""}
        onClose={() => setReader(null)}
      />

      {/* Task and artifact drill-downs over the Tasks and Artifacts pages, with a Back chevron */}
      <HubDetailLayer
        task={hubTask}
        artifact={hubArtifact}
        schedule={hubSchedule}
        fallbackWorkdeskId={activeWorkdeskId ?? ""}
        onCloseTask={() => setHubTask(null)}
        onCloseArtifact={() => setHubArtifact(null)}
        onCloseSchedule={() => setHubSchedule(null)}
        onSelectArtifact={setHubArtifact}
        onSelectThread={(nextId) => {
          setHubTask(null);
          setHubArtifact(null);
          setHubSchedule(null);
          if (nextId !== terminalId) {
            router.replace({ pathname: "/chat/[id]", params: { id: nextId } });
          } else {
            openTab("chat");
          }
        }}
      />

      {/* Device → Workdesk scope tray, shared by Tasks and Artifacts */}
      <ScopeBottomSheet
        visible={scopeSheetOpen && tab !== "chat"}
        mode={tab === "artifacts" ? "artifacts" : "tasks"}
        onClose={() => setScopeSheetOpen(false)}
      />
      </KeyboardAvoidingView>
    </WorkdeskPushDrawer>
  );
}

const startsTurn = (m: PhoneMessage) => m.role === "user" || m.metadata?.custom.wake === true;

/** The work behind the newest reply, combining chronological segments for the Steps sheet & live status. */
function lastWork(messages: PhoneMessage[]): WorkSummary | null {
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i];
    if (startsTurn(m)) return null;
    const works = m.content.filter(
      (p): p is Extract<PhoneMessage["content"][number], { type: "data-work" }> => p.type === "data-work",
    );
    if (works.length === 0) continue;
    if (works.length === 1) return works[0].data;
    const newest = works[works.length - 1].data;
    const allSteps = works.flatMap((w) => w.data.steps);
    const totalTools = allSteps.filter((s) => s.kind === "tool").length;
    const label = newest.running
      ? totalTools
        ? `Working · ${totalTools} ${totalTools === 1 ? "step" : "steps"} so far`
        : "Working"
      : totalTools
        ? `Ran ${totalTools} ${totalTools === 1 ? "step" : "steps"}`
        : newest.label;
    return {
      ...newest,
      steps: allSteps,
      label,
    };
  }
  return null;
}

/** The newest message, when it's the agent's turn still in progress. */
function latestMsgIsRunning(messages: PhoneMessage[]): boolean {
  const m = messages.at(-1);
  return m?.role === "assistant" && m.status?.type === "running";
}

function latestMsgId(messages: PhoneMessage[]): string | null {
  return latestMsgIsRunning(messages) ? messages.at(-1)!.id : null;
}

/** A sent bubble rises into place from the composer, from its bottom-right corner. */
function bubbleEnter(values: EntryAnimationsValues) {
  "worklet";
  void values;
  const spring = { damping: 17, stiffness: 260, mass: 0.8 };
  return {
    initialValues: { opacity: 0, transform: [{ translateY: 22 }, { scale: 0.92 }] },
    animations: {
      opacity: withTiming(1, { duration: 160 }),
      transform: [{ translateY: withSpring(0, spring) }, { scale: withSpring(1, spring) }],
    },
  };
}

/** Centered subtle timestamp divider ("Today 9:06 PM") when turns are > 10 minutes apart. */
function timestampDivider(at?: Date, prev?: Date): string | null {
  if (!at || Number.isNaN(at.getTime())) return null;
  if (prev && !Number.isNaN(prev.getTime()) && at.getTime() - prev.getTime() < 10 * 60_000) return null;
  const now = new Date();
  const time = at.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
  if (at.toDateString() === now.toDateString()) return `Today ${time}`;
  const yesterday = new Date(now);
  yesterday.setDate(now.getDate() - 1);
  if (at.toDateString() === yesterday.toDateString()) return `Yesterday ${time}`;
  return `${at.toLocaleDateString([], { month: "short", day: "numeric" })} ${time}`;
}

function Timestamp({ text }: { text: string }) {
  const { c } = useTheme();
  const backing = useTextBacking();
  return (
    <View style={[styles.timestampWrap, backing]}>
      <Text style={[styles.timestamp, { color: backing ? c.textSecondary : c.textMuted }]}>{text}</Text>
    </View>
  );
}

type Custom = NonNullable<PhoneMessage["metadata"]>["custom"];

const UserRow = memo(function UserRow({
  message,
  terminalId,
  receipt,
  sendStops,
  onFocusMessage,
  onQuote,
}: {
  message: PhoneMessage;
  terminalId: string;
  receipt: ListEntry["receipt"];
  /** This agent reads one message at a time: sending a waiting one now stops what it's doing. */
  sendStops: boolean;
  onFocusMessage: (msg: FocusedMessage) => void;
  onQuote: (text: string) => void;
}) {
  const { c } = useTheme();
  const onWallpaper = useOnWallpaper();
  const backing = useTextBacking();
  const reduceMotion = useReducedMotion();
  const custom = (message.metadata?.custom ?? {}) as Custom;
  const failed = custom.pending === "failed";
  const waiting = custom.pending === "waiting";
  const inFlight = custom.pending === "sending" || waiting;
  // Only a message sent just now springs in; a thread that loads stays still.
  const [freshlySent] = useState(custom.pending === "sending");
  return (
    <Animated.View
      entering={freshlySent && !reduceMotion ? bubbleEnter : undefined}
      style={[styles.userWrap, { opacity: inFlight ? 0.78 : 1 }]}
    >
      {custom.answered && (
        <Text style={[styles.answeredTag, backing, { color: backing ? c.textSecondary : c.textMuted }]}>Answered</Text>
      )}
      {message.content.map((part, idx) => {
        if (part.type === "text") {
          const { quote, text } = splitQuote(part.text);
          return (
            <SwipeToQuote key={`t-${idx}`} onQuote={() => onQuote(text)} enabled={!inFlight && !failed}>
            <Pressable
              onLongPress={() => onFocusMessage({ role: "user", text })}
              delayLongPress={260}
              style={[
                styles.bubble,
                squircle(20),
                { borderBottomRightRadius: 7, backgroundColor: c.userBubble, borderColor: c.userBubbleBorder },
              ]}
            >
              {quote && (
                <View style={styles.sentQuote}>
                  <View style={styles.sentQuoteBar} />
                  <Text style={styles.sentQuoteText} numberOfLines={2}>
                    {stripMarkdown(quote) || quote}
                  </Text>
                </View>
              )}
              <ExpandableUserText text={text} color={c.userBubbleText} />
            </Pressable>
            </SwipeToQuote>
          );
        }
        if (part.type === "data-picture") {
          return (
            <View key={`p-${part.data.ref}-${idx}`} style={styles.userPicture}>
              <Picture terminalId={terminalId} refName={part.data.ref} small />
            </View>
          );
        }
        if (part.type === "data-photo") {
          return (
            <View key={`ph-${idx}`} style={styles.userPicture}>
              <Picture terminalId={terminalId} uri={part.data.uri} width={part.data.width} height={part.data.height} small />
            </View>
          );
        }
        return null;
      })}
      {custom.reactions?.agent && (
        <Text
          style={[styles.reaction, { backgroundColor: c.surfaceElevated, borderColor: c.borderSubtle }]}
          accessibilityLabel={`The agent reacted: ${REACTION_MEANING[custom.reactions.agent]}`}
        >
          {custom.reactions.agent}
        </Text>
      )}
      {custom.queued ? (
        <View style={styles.failRow}>
          <DeliveryReceipt state="queued" words={QUEUE_WORDS[custom.queued]} />
          {custom.queued !== "failed" && (
            <Pressable
              onPress={() => macLink().sendQueued(terminalId, message.id)}
              hitSlop={8}
              style={[styles.failBtn, onWallpaper && [styles.failRowWallpaper, { backgroundColor: alpha(c.bg, 0.62), borderColor: c.borderSubtle }]]}
              accessibilityRole="button"
              accessibilityHint={sendStops ? "Stops what it's doing and sends this" : undefined}
            >
              <ArrowUp size={12} color={c.textSecondary} />
              <Text style={[styles.meta, { color: c.textSecondary }]}>{sendStops ? "Stop and send" : "Send now"}</Text>
            </Pressable>
          )}
          <Pressable onPress={() => macLink().removeQueued(terminalId, message.id)}
            hitSlop={8}
            style={[styles.failBtn, onWallpaper && [styles.failRowWallpaper, { backgroundColor: alpha(c.bg, 0.62), borderColor: c.borderSubtle }]]}
            accessibilityRole="button"
          >
            <Trash2 size={12} color={c.textMuted} />
            <Text style={[styles.meta, { color: c.textMuted }]}>Remove</Text>
          </Pressable>
        </View>
      ) : failed && custom.localId ? (
        <View
          style={[
            styles.failRow,
            onWallpaper && [styles.failRowWallpaper, { backgroundColor: alpha(c.bg, 0.62), borderColor: c.borderSubtle }],
          ]}
        >
          <Text style={[styles.meta, { color: c.red }]}>{custom.error ?? "Couldn't send."}</Text>
          <Pressable onPress={() => macLink().retry(terminalId, custom.localId!)} hitSlop={8} style={styles.failBtn}>
            <RotateCw size={12} color={c.textSecondary} />
            <Text style={[styles.meta, { color: c.textSecondary }]}>Try again</Text>
          </Pressable>
          <Pressable onPress={() => macLink().discard(terminalId, custom.localId!)} hitSlop={8} style={styles.failBtn}>
            <Trash2 size={12} color={c.textMuted} />
            <Text style={[styles.meta, { color: c.textMuted }]}>Remove</Text>
          </Pressable>
        </View>
      ) : waiting && custom.localId ? (
        <View style={styles.failRow}>
          <DeliveryReceipt state="waiting" />
          <Pressable
            onPress={() => macLink().discard(terminalId, custom.localId!)}
            hitSlop={8}
            style={[
              styles.failBtn,
              onWallpaper && [styles.failRowWallpaper, { backgroundColor: alpha(c.bg, 0.62), borderColor: c.borderSubtle }],
            ]}
          >
            <Trash2 size={12} color={onWallpaper ? c.textSecondary : c.textMuted} />
            <Text style={[styles.meta, { color: onWallpaper ? c.textSecondary : c.textMuted }]}>Cancel</Text>
          </Pressable>
        </View>
      ) : receipt ? (
        <DeliveryReceipt state={receipt} />
      ) : null}
    </Animated.View>
  );
});

/** A line from Feynest, not a reply. One with more to say opens on a tap. */
function NoteText({ text, details, color }: { text: string; details?: string; color: string }) {
  const [open, setOpen] = useState(false);
  if (!details) return <Text style={[styles.note, { color }]}>{text}</Text>;
  const Chevron = open ? ChevronUp : ChevronDown;
  return (
    <View style={{ gap: 6 }}>
      <Pressable
        onPress={() => {
          void Haptics.selectionAsync();
          setOpen((v) => !v);
        }}
        hitSlop={10}
        style={({ pressed }) => [styles.noteToggle, { opacity: pressed ? 0.6 : 1 }]}
        accessibilityRole="button"
        accessibilityState={{ expanded: open }}
        accessibilityLabel={text}
        accessibilityHint={open ? "Hides the details" : "Shows the details"}
      >
        <Text style={[styles.note, { color, flexShrink: 1 }]}>{text}</Text>
        <Chevron size={13} color={color} />
      </Pressable>
      {open && (
        <Text style={[styles.note, styles.noteDetails, { color }]} selectable>
          {details}
        </Text>
      )}
    </View>
  );
}

const AssistantRow = memo(function AssistantRow({
  message,
  terminalId,
  historical,
  durationMs,
  onLiveLayout,
  onOpenAgent,
  onFocusMessage,
  onQuote,
  onOpenReader,
}: {
  message: PhoneMessage;
  terminalId: string;
  historical: boolean;
  durationMs?: number;
  onLiveLayout?: (height: number) => void;
  onOpenAgent: (terminalId: string) => void;
  onFocusMessage: (msg: FocusedMessage) => void;
  onQuote: (text: string) => void;
  onOpenReader: (text: string) => void;
}) {
  const { c } = useTheme();
  const onWallpaper = useOnWallpaper();
  const reduceMotion = useReducedMotion();
  const { width } = useWindowDimensions();
  const [copied, setCopied] = useState(false);
  const running = message.status?.type === "running";
  // Room the reply text gets: the list's side padding, plus the panel's on a wallpaper.
  const textWidth = width - 32 - (onWallpaper ? REPLY_PANEL_PAD * 2 : 0);

  const bodyParts = message.content.filter((p) => p.type !== "data-work");
  const isNoteOnly = bodyParts.length > 0 && bodyParts.every((p) => p.type === "data-note");
  const isTurnNoteOnly = bodyParts.length > 0 && bodyParts.every((p) => p.type === "data-turn-note");
  const hasBody = bodyParts.length > 0 && !isNoteOnly && !isTurnNoteOnly;
  const totalWorkSegments = message.content.filter((p) => p.type === "data-work").length;

  type TimelineBlock =
    | { kind: "work"; id: string; work: WorkSummary }
    | { kind: "asked"; id: string; part: Extract<PhoneMessage["content"][number], { type: "data-asked" }> }
    | { kind: "worker"; id: string; part: Extract<PhoneMessage["content"][number], { type: "data-worker" }> }
    | { kind: "prose"; id: string; parts: PhoneMessage["content"][number][] };

  // Build true chronological blocks with stable semantic keys so appending a new card or
  // segment never shifts earlier keys or causes React to remount/flash existing blocks.
  const timelineBlocks = useMemo<TimelineBlock[]>(() => {
    if (isNoteOnly || isTurnNoteOnly) return [];
    const blocks: TimelineBlock[] = [];
    let proseBuf: PhoneMessage["content"][number][] = [];
    let lastAnchor = "start";
    let proseSeq = 0;
    const flushProse = () => {
      if (proseBuf.length > 0) {
        blocks.push({ kind: "prose", id: `prose-${lastAnchor}-${proseSeq++}`, parts: proseBuf });
        proseBuf = [];
      }
    };
    for (const part of message.content) {
      if (part.type === "data-work") {
        // Active trailing work is rendered by the persistent bottom LiveTurnRow.
        if (part.data.running) continue;
        // Skip orphan step pill if a running turn has no milestones or prose yet.
        if (running && !hasBody) continue;
        flushProse();
        const workKey = part.data.steps[0]?.key ?? `seg-${blocks.length}`;
        lastAnchor = `wk-${workKey}`;
        blocks.push({ kind: "work", id: lastAnchor, work: part.data });
      } else if (part.type === "data-asked") {
        flushProse();
        lastAnchor = `ask-${part.data.key}`;
        blocks.push({ kind: "asked", id: lastAnchor, part });
      } else if (part.type === "data-worker") {
        flushProse();
        lastAnchor = `wkcard-${part.data.key}`;
        blocks.push({ kind: "worker", id: lastAnchor, part });
      } else {
        proseBuf.push(part);
      }
    }
    flushProse();
    return blocks;
  }, [message.content, isNoteOnly, isTurnNoteOnly, running, hasBody]);

  const replyText = useMemo(
    () =>
      bodyParts
        .filter((p): p is Extract<PhoneMessage["content"][number], { type: "text" }> => p.type === "text")
        .map((p) => p.text)
        .join("\n\n")
        .trim(),
    [bodyParts],
  );

  const onCopy = useCallback(() => {
    if (!replyText) return;
    void Clipboard.setStringAsync(replyText);
    void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
    setCopied(true);
    setTimeout(() => setCopied(false), 1600);
  }, [replyText]);

  const completedTurnNoteWork =
    !running && isTurnNoteOnly
      ? message.content.filter(
          (p): p is Extract<PhoneMessage["content"][number], { type: "data-work" }> =>
            p.type === "data-work" && !p.data.running,
        )
      : [];

  if (timelineBlocks.length === 0 && !isNoteOnly && !isTurnNoteOnly) {
    return null;
  }

  const liveEnter = running && !reduceMotion ? FadeIn.duration(180) : undefined;

  return (
    <View
      style={styles.assistant}
      onLayout={onLiveLayout ? (e) => onLiveLayout(Math.round(e.nativeEvent.layout.height)) : undefined}
    >
      {completedTurnNoteWork.map((part, idx) => (
        <WorkRow
          key={`tnwk-${part.data.steps[0]?.key ?? idx}`}
          work={part.data}
          terminalId={terminalId}
          durationMs={totalWorkSegments === 1 ? (part.data.durationMs ?? durationMs) : part.data.durationMs}
        />
      ))}

      {isNoteOnly ? (
        bodyParts.map((part, idx) =>
          part.type === "data-note" ? (
            <View
              key={`n-${idx}`}
              style={[
                styles.noteWrap,
                onWallpaper && [styles.noteWrapWallpaper, { backgroundColor: alpha(c.bg, 0.58), borderColor: c.borderSubtle }],
              ]}
            >
              <NoteText text={part.data.text} details={part.data.details} color={onWallpaper ? c.textSecondary : c.textMuted} />
            </View>
          ) : null,
        )
      ) : isTurnNoteOnly ? (
        bodyParts.map((part, idx) => {
          if (part.type !== "data-turn-note") return null;
          const isError = part.data.kind === "error";
          const label = isError
            ? part.data.error
              ? `It stopped with an error: ${part.data.error}`
              : "It stopped with an error."
            : "Stopped";
          return (
            <View
              key={`tn-only-${idx}`}
              style={[
                styles.turnNotePill,
                onWallpaper && [
                  styles.turnNotePillWallpaper,
                  {
                    backgroundColor: alpha(c.bg, 0.62),
                    borderColor: isError ? alpha(c.red, 0.35) : c.borderSubtle,
                  },
                ],
              ]}
            >
              <View style={[styles.turnNoteDot, { backgroundColor: isError ? c.red : c.textMuted }]} />
              <Text
                style={[
                  styles.meta,
                  { color: isError ? c.red : onWallpaper ? c.textSecondary : c.textMuted, flexShrink: 1 },
                ]}
              >
                {label}
              </Text>
            </View>
          );
        })
      ) : (
        timelineBlocks.map((block) => {
          if (block.kind === "work") {
            return (
              <WorkRow
                key={block.id}
                work={block.work}
                terminalId={terminalId}
                durationMs={totalWorkSegments === 1 ? (block.work.durationMs ?? durationMs) : block.work.durationMs}
                animate={running && !reduceMotion}
              />
            );
          }
          if (block.kind === "asked") {
            const { view } = block.part.data;
            const total = view.questions.length;
            const statusLabel =
              view.answered === 0
                ? "Skipped"
                : total > 1
                  ? `${view.answered} of ${total} answered`
                  : "Answered";
            return (
              <Animated.View
                key={block.id}
                entering={liveEnter}
                style={[
                  styles.askedCard,
                  squircle(18),
                  {
                    backgroundColor: onWallpaper ? alpha(c.bg, 0.72) : c.surface,
                    borderColor: c.borderSubtle,
                  },
                ]}
              >
                <View style={styles.askedHead}>
                  <Text style={[styles.askedTitle, { color: c.text }]}>Asked</Text>
                  <Text style={[styles.askedState, { color: c.textMuted }]}>· {statusLabel}</Text>
                  {view.answered > 0 && <Check size={13} color={c.green} strokeWidth={2.5} style={styles.askedCheck} />}
                </View>
                {view.questions.map((q) => (
                  <View key={q.id} style={styles.askedItem}>
                    <Text style={[styles.askedQ, { color: c.textSecondary }]}>{q.question}</Text>
                    <Text style={[styles.askedA, { color: q.answer.length > 0 ? c.text : c.textMuted }]}>
                      {q.answer.length > 0 ? `→ ${q.secret ? "••••••" : q.answer.join(", ")}` : "Skipped"}
                    </Text>
                  </View>
                ))}
              </Animated.View>
            );
          }
          if (block.kind === "worker") {
            const w = block.part.data;
            const displayAgent = w.agent
              ? agentLabel(w.agent as "claude" | "codex" | "opencode" | "antigravity" | "custom" | "terminal")
              : "Agent";
            return (
              <Animated.View
                key={block.id}
                entering={liveEnter}
                style={[
                  styles.workerCard,
                  squircle(18),
                  {
                    backgroundColor: onWallpaper ? alpha(c.bg, 0.72) : c.surface,
                    borderColor: c.borderSubtle,
                  },
                ]}
              >
                <View style={[styles.workerIcon, squircle(10), { backgroundColor: c.accentSoft }]}>
                  <AgentLogo agent={w.agent ?? "terminal"} size={18} />
                </View>
                <View style={{ flex: 1, gap: 2 }}>
                  <View style={styles.workerTitleRow}>
                    <Text style={[styles.workerTitle, { color: c.text }]} numberOfLines={1}>
                      {`${w.status === "error" ? "Couldn't start worker" : w.status === "running" ? "Starting worker" : "Started worker"}${w.agent ? ` · ${displayAgent}` : ""}`}
                    </Text>
                    {w.status === "done" ? (
                      <Check size={13} color={c.green} strokeWidth={2.5} />
                    ) : w.status === "error" ? (
                      <X size={13} color={c.red} strokeWidth={2.5} />
                    ) : (
                      <View style={[styles.workerLiveDot, { backgroundColor: c.text }]} />
                    )}
                  </View>
                  {!!w.title && (
                    <Text style={[styles.workerSub, { color: c.textMuted }]} numberOfLines={2}>
                      “{w.title}”
                    </Text>
                  )}
                  {w.status === "error" && !!w.error && (
                    <Text style={[styles.workerSub, { color: c.red }]} numberOfLines={2}>
                      {w.error}
                    </Text>
                  )}
                </View>
                {w.terminalId && (
                  <Pressable
                    onPress={() => onOpenAgent(w.terminalId!)}
                    style={({ pressed }) => [
                      styles.showAgentBtn,
                      squircle(11),
                      {
                        backgroundColor: c.accentSoft,
                        borderColor: c.border,
                        opacity: pressed ? 0.88 : 1,
                      },
                    ]}
                    accessibilityRole="button"
                    accessibilityLabel={`Show ${displayAgent} agent`}
                  >
                    <Text style={[styles.showAgentText, { color: c.text }]}>Show agent</Text>
                    <ArrowUpRight size={13} color={c.textSecondary} />
                  </Pressable>
                )}
              </Animated.View>
            );
          }
          // Prose / picture block
          return (
            <Animated.View
              key={block.id}
              entering={liveEnter}
              style={
                onWallpaper
                  ? [styles.assistantPanel, squircle(20), { backgroundColor: alpha(c.bg, 0.64), borderColor: c.borderSubtle }]
                  : styles.assistantEditorial
              }
            >
              <View style={{ gap: 10 }}>
                {block.parts.map((part, idx) => {
                  switch (part.type) {
                    case "text":
                      return (
                        <SwipeToQuote key={`md-${idx}`} onQuote={() => onQuote(part.text)} enabled={!running}>
                          <Pressable
                            onLongPress={() => onFocusMessage({ role: "assistant", text: part.text, ...(running ? {} : { messageId: message.id, reaction: message.metadata?.custom.reactions?.user }) })}
                            delayLongPress={260}
                          >
                            {/* The turn in progress, and the one just finished, never fold: only history does. */}
                            <ExpandableContent
                              fadeColor={c.bg}
                              collapsedHeight={FOLD_TO}
                              collapseAbove={FOLD_ABOVE}
                              shouldCollapse={historical && !running && part.text.trim().length > 0}
                              estimatedHeight={historical ? estimateMarkdownHeight(part.text, textWidth) : undefined}
                              onOpenReader={running ? undefined : () => onOpenReader(part.text)}
                            >
                              <Markdown text={part.text} foldCode={historical} />
                            </ExpandableContent>
                          </Pressable>
                        </SwipeToQuote>
                      );
                    case "data-picture":
                      return <Picture key={`pic-${part.data.ref}-${idx}`} terminalId={terminalId} refName={part.data.ref} />;
                    case "data-note":
                      return (
                        <NoteText key={`n-${idx}`} text={part.data.text} details={part.data.details} color={c.textMuted} />
                      );
                    case "data-turn-note":
                      return (
                        <Text key={`tn-${idx}`} style={[styles.meta, { color: part.data.kind === "error" ? c.red : c.textMuted }]}>
                          {part.data.kind === "error"
                            ? part.data.error
                              ? `It stopped with an error: ${part.data.error}`
                              : "It stopped with an error."
                            : "Stopped."}
                        </Text>
                      );
                    default:
                      return null;
                  }
                })}
              </View>
            </Animated.View>
          );
        })
      )}

      {!running && message.metadata?.custom.reactions?.user && (
        <Pressable
          onPress={() => macLink().react(terminalId, message.id, null)}
          hitSlop={8}
          style={({ pressed }) => ({ alignSelf: "flex-start", opacity: pressed ? 0.6 : 1 })}
          accessibilityRole="button"
          accessibilityLabel={`You reacted: ${REACTION_MEANING[message.metadata.custom.reactions.user]}. Tap to take it back.`}
        >
          <Text style={[styles.reaction, { backgroundColor: c.surfaceElevated, borderColor: c.borderSubtle }]}>
            {message.metadata.custom.reactions.user}
          </Text>
        </Pressable>
      )}
      {!running && hasBody && !!replyText && (
        <Pressable
          onPress={onCopy}
          hitSlop={8}
          style={({ pressed }) => [
            styles.copyAction,
            onWallpaper && [
              styles.copyActionWallpaper,
              { backgroundColor: alpha(c.bg, 0.62), borderColor: c.borderSubtle },
            ],
            pressed && { opacity: 0.65 },
          ]}
          accessibilityRole="button"
          accessibilityLabel="Copy reply"
        >
          {copied ? <Check size={13.5} color={c.green} /> : <Copy size={13.5} color={onWallpaper ? c.textSecondary : c.textMuted} />}
          {copied && <Text style={[styles.copyLabel, { color: c.green }]}>Copied</Text>}
        </Pressable>
      )}
    </View>
  );
});

const styles = StyleSheet.create({
  screen: { flex: 1 },
  topScrim: { position: "absolute", top: 0, left: 0, right: 0, zIndex: 9 },
  downBadge: { position: "absolute", top: 1, right: 1, width: 11, height: 11, borderRadius: 6, borderWidth: 2 },
  listSlot: { position: "absolute", left: 0, right: 0, bottom: 0 },
  bottomBlock: { position: "absolute", left: 0, right: 0, bottom: 0, zIndex: 11 },
  bottomScrim: { position: "absolute", bottom: 0, left: 0, right: 0 },
  navWrap: { position: "absolute", left: 0, right: 0, zIndex: 12 },
  cameraLayer: { position: "absolute", top: 0, left: 0, right: 0, bottom: 0, zIndex: 13 },
  floatingHeader: { position: "absolute", top: 0, left: 0, right: 0, zIndex: 10 },
  headerRow: {
    flexDirection: "row",
    alignItems: "flex-start",
    justifyContent: "space-between",
    paddingHorizontal: 14,
  },
  drawerBtnWrap: { position: "relative", marginTop: 4 },
  settingsBtnWrap: { marginTop: 4, flexDirection: "row", alignItems: "center", gap: 8 },
  circleBtn: { width: 44, height: 44, alignItems: "center", justifyContent: "center" },
  drawerBadge: {
    position: "absolute",
    top: -4,
    right: -4,
    minWidth: 18,
    height: 18,
    borderRadius: 9,
    borderWidth: 2,
    paddingHorizontal: 4,
    alignItems: "center",
    justifyContent: "center",
  },
  drawerBadgeText: { color: "#141311", fontSize: 10, fontWeight: "800" },
  centerOrbWrap: { position: "absolute", left: 0, right: 0, alignItems: "center" },
  hubHeading: { position: "absolute", left: 70, right: 70, alignItems: "center", gap: 8 },
  hubTitleRow: { alignSelf: "stretch", height: 44, alignItems: "center", justifyContent: "center" },
  hubTitle: { position: "absolute", fontSize: 17, fontWeight: "700", letterSpacing: -0.3 },
  sub: { fontSize: type.caption },
  empty: { flex: 1, alignItems: "center", justifyContent: "center", padding: 32 },
  timestampWrap: { alignSelf: "center", paddingVertical: 2 },
  timestamp: { fontSize: 11.5, fontWeight: "500", textAlign: "center" },
  liveFooter: { paddingBottom: 2 },
  userWrap: { alignItems: "flex-end", gap: 4, paddingLeft: 44 },
  answeredTag: { fontSize: type.micro, fontWeight: "600", letterSpacing: 0.3, paddingRight: 6 },
  bubble: { paddingHorizontal: 15, paddingVertical: 11, maxWidth: "100%", borderWidth: StyleSheet.hairlineWidth },
  sentQuote: { flexDirection: "row", gap: 9, marginBottom: 8 },
  sentQuoteBar: { width: 2.5, borderRadius: 2, backgroundColor: "rgba(255,255,255,0.34)" },
  sentQuoteText: { flexShrink: 1, fontSize: 13, lineHeight: 18, color: "rgba(255,255,255,0.62)" },
  userPicture: { width: 180 },
  assistant: { gap: 6 },
  assistantEditorial: {
    paddingHorizontal: 3,
    paddingVertical: 2,
  },
  /** Over a wallpaper a reply sits on a translucent panel, so any picture stays readable. */
  assistantPanel: {
    marginHorizontal: -4,
    paddingHorizontal: REPLY_PANEL_PAD,
    paddingVertical: 9,
    borderWidth: StyleSheet.hairlineWidth,
    overflow: "hidden",
  },
  askedCard: {
    borderWidth: StyleSheet.hairlineWidth,
    paddingHorizontal: 12,
    paddingVertical: 10,
    gap: 7,
  },
  askedHead: {
    flexDirection: "row",
    alignItems: "center",
    gap: 5,
  },
  askedTitle: {
    fontSize: type.caption,
    fontWeight: "600",
  },
  askedState: {
    fontSize: type.caption,
  },
  askedCheck: {
    marginLeft: "auto",
  },
  askedItem: {
    gap: 2,
  },
  askedQ: {
    fontSize: type.small,
    lineHeight: 18,
  },
  askedA: {
    fontSize: type.small,
    fontWeight: "500",
    lineHeight: 18,
  },
  copyAction: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 5,
    alignSelf: "flex-start",
    paddingHorizontal: 6,
    paddingVertical: 4,
    opacity: 0.88,
  },
  copyActionWallpaper: {
    borderRadius: 14,
    borderCurve: "continuous",
    borderWidth: StyleSheet.hairlineWidth,
    paddingHorizontal: 10,
    paddingVertical: 6,
    minHeight: 28,
    marginTop: 2,
    opacity: 1,
  },
  copyLabel: { fontSize: type.micro, fontWeight: "500" },
  noteWrap: { alignSelf: "center", maxWidth: "92%", paddingVertical: 2 },
  noteWrapWallpaper: {
    borderRadius: 12,
    borderCurve: "continuous",
    borderWidth: StyleSheet.hairlineWidth,
    paddingHorizontal: 11,
    paddingVertical: 5,
  },
  note: { fontSize: type.caption, textAlign: "center", lineHeight: 17 },
  noteToggle: { flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 4 },
  noteDetails: { textAlign: "left" },
  turnNotePill: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    alignSelf: "flex-start",
    maxWidth: "88%",
    paddingVertical: 3,
    paddingHorizontal: 4,
  },
  turnNotePillWallpaper: {
    borderRadius: 13,
    borderCurve: "continuous",
    borderWidth: StyleSheet.hairlineWidth,
    paddingHorizontal: 10,
    paddingVertical: 5,
  },
  turnNoteDot: { width: 5.5, height: 5.5, borderRadius: 3 },
  meta: { fontSize: type.caption },
  reaction: {
    alignSelf: "flex-end",
    fontSize: 13,
    lineHeight: 18,
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: 13,
    borderWidth: StyleSheet.hairlineWidth,
    overflow: "hidden",
  },
  failRow: { flexDirection: "row", alignItems: "center", alignSelf: "flex-end", gap: 10, flexWrap: "wrap" },
  failRowWallpaper: {
    borderRadius: 13,
    borderCurve: "continuous",
    borderWidth: StyleSheet.hairlineWidth,
    paddingHorizontal: 10,
    paddingVertical: 5,
  },
  failBtn: { flexDirection: "row", alignItems: "center", gap: 4 },
  composerRow: { flexDirection: "row", alignItems: "flex-end", paddingHorizontal: BAR_EDGE },
  composerHidden: { display: "none" },
  terminalModeCard: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    marginHorizontal: BAR_EDGE,
    paddingHorizontal: 14,
    paddingVertical: 11,
    borderWidth: StyleSheet.hairlineWidth,
  },
  terminalModeTitle: { fontSize: type.small, fontWeight: "600" },
  terminalModeSub: { fontSize: 12, lineHeight: 16 },
  switchChatBtn: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    paddingHorizontal: 12,
    paddingVertical: 9,
  },
  switchChatText: { fontSize: 13, fontWeight: "600" },
  workerCard: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    paddingHorizontal: 12,
    paddingVertical: 10,
    borderWidth: StyleSheet.hairlineWidth,
  },
  workerIcon: { width: 32, height: 32, alignItems: "center", justifyContent: "center" },
  workerTitleRow: { flexDirection: "row", alignItems: "center", gap: 6 },
  workerTitle: { fontSize: type.caption, fontWeight: "600", flexShrink: 1 },
  workerLiveDot: { width: 6, height: 6, borderRadius: 3 },
  workerSub: { fontSize: 12, lineHeight: 16 },
  showAgentBtn: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    paddingHorizontal: 10,
    paddingVertical: 7,
    borderWidth: StyleSheet.hairlineWidth,
  },
  showAgentText: { fontSize: 12, fontWeight: "600" },
  readOnly: { fontSize: type.small, textAlign: "center", paddingHorizontal: 24, paddingVertical: 12 },
  olderWrap: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 8,
    paddingVertical: 12,
  },
  olderText: { fontSize: type.caption, fontWeight: "500" },
  downWrap: { alignSelf: "flex-end", marginRight: BAR_EDGE, marginBottom: BAR_GAP },
  down: { width: 42, height: 42, alignItems: "center", justifyContent: "center" },
});
