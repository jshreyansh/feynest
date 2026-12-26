import * as Haptics from "expo-haptics";
import { router, type Href } from "expo-router";
import {
  BarChart3,
  ChevronDown,
  ChevronRight,
  Cloud,
  Crown,
  ExternalLink,
  Layers,
  MoreHorizontal,
  Plus,
  Search,
  X,
} from "lucide-react-native";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Keyboard,
  Linking,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  useWindowDimensions,
  View,
} from "react-native";
import { Gesture, GestureDetector } from "react-native-gesture-handler";
import Animated, {
  Extrapolation,
  FadeIn,
  FadeOut,
  interpolate,
  runOnJS,
  useAnimatedStyle,
  useSharedValue,
  withSpring,
} from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { awaySummaryTotal, buildAwaySummary, formatAwaySummaryHeadline } from "../../../../../shared/away-summary";
import { isAllowedVendorCloudUrl } from "../../../../../shared/execution-target";
import type { MobileAwaySummaryItem, MobileThread, MobileWorkdesk } from "../../../../../shared/mobile-protocol";
import { describeMobileCloudExecution } from "../../chat/cloudExecutionModel";
import { reconcileThreads, useThreadInbox } from "../../chat/threadInbox";
import { isSettled, isWorking, sortThreads, threadAge, threadStatus, type ThreadStatus } from "../../chat/threadInboxModel";
import { macLink, useLink } from "../../link/app";
import { AgentLogo, AgentOrbit, ManagerMark } from "../AgentLogo";
import { squircle } from "../Glass";
import { DrawerSkeleton } from "../Skeleton";
import { agentLabel, cleanManagerName, stripMarkdown, useTheme } from "../theme";
import { artifactsInScope } from "./ScopeBottomSheet";
import { ThreadActionsSheet, type ThreadActionsTarget } from "./ThreadActionsSheet";
import { Pill, ThreadPill, ThreadRow } from "./ThreadRow";
import { WorkdeskCard } from "./WorkdeskCard";

const DRAWER_EDGE_PX = 48;
const SPRING = { damping: 28, stiffness: 320, mass: 0.9, overshootClamping: true };

export type WorkdeskHubTab = "tasks" | "artifacts";

/**
 * Native push-over drawer shell (Claude Duet / X style):
 * - The drawer itself is no React Native <Modal>, so New thread and the manager sheet
 *   present immediately with zero iOS modal-dismissal collisions.
 * - Main chat screen pushes smoothly to the right, gains continuous rounded corners and a subtle
 *   hairline edge, and responds to interactive swipe gestures from the left edge (open) or
 *   anywhere (close) as well as tapping the exposed chat edge.
 */
export function WorkdeskPushDrawer({
  open,
  edgeOpenEnabled = true,
  currentTerminalId,
  onOpenChange,
  onSelectThread,
  onOpenSpawn,
  onManageManager,
  onOpenArtifacts,
  children,
}: {
  open: boolean;
  /** Disable left-edge open when a secondary page (Tasks/Artifacts) or overlay owns the left edge. */
  edgeOpenEnabled?: boolean;
  currentTerminalId: string | null;
  onOpenChange: (next: boolean) => void;
  onSelectThread: (terminalId: string) => void;
  onOpenSpawn: (workdeskId: string) => void;
  onManageManager?: (workdeskId: string) => void;
  onOpenArtifacts: (workdeskId: string) => void;
  children: React.ReactNode;
}) {
  const { c, dark } = useTheme();
  const { width: windowWidth } = useWindowDimensions();
  const drawerWidth = Math.min(324, Math.round(windowWidth * 0.82));
  const drawerWidthShared = useSharedValue(drawerWidth);
  const progress = useSharedValue(open ? 1 : 0);
  const targetProgress = useSharedValue(open ? 1 : 0);
  const startProgress = useSharedValue(0);
  const isOpenShared = useSharedValue(open);
  const gestureOriginX = useSharedValue(0);
  const drawerPanEnabled = open || edgeOpenEnabled;
  const openRef = useRef(open);
  openRef.current = open;
  const onOpenChangeRef = useRef(onOpenChange);
  onOpenChangeRef.current = onOpenChange;

  useEffect(() => {
    drawerWidthShared.value = drawerWidth;
  }, [drawerWidth, drawerWidthShared]);

  useEffect(() => {
    const want = open ? 1 : 0;
    isOpenShared.value = open;
    if (open) {
      Keyboard.dismiss();
      macLink().refresh();
    }
    if (targetProgress.value !== want) {
      targetProgress.value = want;
      progress.value = withSpring(want, SPRING);
    }
  }, [open, isOpenShared, progress, targetProgress]);

  const prepareOpenJS = useCallback(() => {
    Keyboard.dismiss();
    macLink().refresh();
  }, []);

  const setOpenJS = useCallback((next: boolean) => {
    if (next !== openRef.current) {
      void Haptics.selectionAsync();
      onOpenChangeRef.current(next);
    }
  }, []);

  // Native UIKit edge hit-test via hitSlop:
  // - Closed on Chat: hitSlop restricts this recognizer to the leftmost 48px strip at the UIKit
  //   touch-routing level, so touches > 48px never even reach the drawer (SwipeToQuote on
  //   messages and FlatList scrolling stay 100% untouched).
  // - Closed on Tasks / Artifacts / over sheets: natively disabled (`enabled={false}`).
  // - Open: full-screen leftward pan closes the sidebar cleanly without blocking vertical scroll.
  const panGesture = useMemo(() => {
    const g = Gesture.Pan()
      .enabled(drawerPanEnabled)
      .failOffsetY([-14, 14])
      .onStart((e) => {
        if (!isOpenShared.value) {
          runOnJS(prepareOpenJS)();
        }
        startProgress.value = progress.value;
        gestureOriginX.value = e.translationX;
      })
      .onUpdate((e) => {
        const width = Math.max(1, drawerWidthShared.value);
        const next = startProgress.value + (e.translationX - gestureOriginX.value) / width;
        progress.value = Math.max(0, Math.min(1, next));
      })
      .onEnd((e, success) => {
        const width = Math.max(1, drawerWidthShared.value);
        const shouldOpen = !success
          ? isOpenShared.value
          : e.velocityX > 380
            ? true
            : e.velocityX < -380
              ? false
              : progress.value > 0.34;
        const want = shouldOpen ? 1 : 0;
        const vel = Math.max(-5, Math.min(5, e.velocityX / width));
        targetProgress.value = want;
        progress.value = withSpring(want, success ? { ...SPRING, velocity: vel } : SPRING);
        if (shouldOpen !== isOpenShared.value) {
          isOpenShared.value = shouldOpen;
          runOnJS(setOpenJS)(shouldOpen);
        }
      });

    if (open) {
      return g.activeOffsetX(-14).failOffsetX(14);
    }
    return g.hitSlop({ left: 0, width: DRAWER_EDGE_PX }).activeOffsetX(14).failOffsetX(-10);
  }, [
    drawerPanEnabled,
    drawerWidthShared,
    gestureOriginX,
    isOpenShared,
    open,
    prepareOpenJS,
    progress,
    setOpenJS,
    startProgress,
    targetProgress,
  ]);

  // Main chat container pushes smoothly right and acquires continuous rounded corners like X & Claude Duet.
  const mainStyle = useAnimatedStyle(() => {
    const p = progress.value;
    const tx = p * drawerWidthShared.value;
    const radius = interpolate(p, [0, 0.25, 1], [0, 18, 28], Extrapolation.CLAMP);
    return {
      transform: [{ translateX: tx }],
      borderRadius: radius,
    };
  });

  // Subtle parallax depth for sidebar content as it reveals.
  const sidebarStyle = useAnimatedStyle(() => {
    const p = progress.value;
    const tx = interpolate(p, [0, 1], [-24, 0], Extrapolation.CLAMP);
    const opacity = interpolate(p, [0, 0.35, 1], [0.25, 0.85, 1], Extrapolation.CLAMP);
    return {
      transform: [{ translateX: tx }],
      opacity,
    };
  });

  const scrimStyle = useAnimatedStyle(() => ({
    opacity: interpolate(progress.value, [0, 1], [0, dark ? 0.54 : 0.28], Extrapolation.CLAMP),
  }));

  return (
    <GestureDetector gesture={panGesture}>
      <View style={[styles.shell, { backgroundColor: c.drawerBg }]}>
        {/* Underlying Sidebar */}
        <Animated.View
          style={[styles.sidebarSlot, { width: drawerWidth }, sidebarStyle]}
          pointerEvents={open ? "auto" : "none"}
        >
          <WorkdeskSidebar
            visible={open}
            currentTerminalId={currentTerminalId}
            onClose={() => onOpenChange(false)}
            onSelectThread={(id) => {
              onSelectThread(id);
              onOpenChange(false);
            }}
            onOpenSpawn={(wdId) => {
              onOpenChange(false);
              onOpenSpawn(wdId);
            }}
            onManageManager={
              onManageManager
                ? (wdId) => {
                    onOpenChange(false);
                    onManageManager(wdId);
                  }
                : undefined
            }
            onOpenArtifacts={(wdId) => {
              onOpenChange(false);
              onOpenArtifacts(wdId);
            }}
          />
        </Animated.View>

        {/* Pushed Main Chat Surface */}
        <Animated.View
          style={[
            styles.mainSlot,
            {
              backgroundColor: c.bg,
              borderCurve: "continuous",
            },
            mainStyle,
          ]}
        >
          {children}

          {/* Exposed chat dim overlay — tap anywhere on the pushed chat to slide back */}
          <Animated.View
            pointerEvents={open ? "auto" : "none"}
            style={[styles.chatScrim, { backgroundColor: "#000000" }, scrimStyle]}
          >
            <Pressable
              style={StyleSheet.absoluteFill}
              onPress={() => {
                void Haptics.selectionAsync();
                onOpenChange(false);
              }}
              accessibilityLabel="Close sidebar"
            />
          </Animated.View>
        </Animated.View>
      </View>
    </GestureDetector>
  );
}

function WorkdeskSidebar({
  visible,
  currentTerminalId,
  onClose,
  onSelectThread,
  onOpenSpawn,
  onManageManager,
  onOpenArtifacts,
}: {
  visible: boolean;
  currentTerminalId: string | null;
  onClose: () => void;
  onSelectThread: (terminalId: string) => void;
  onOpenSpawn: (workdeskId: string) => void;
  onManageManager?: (workdeskId: string) => void;
  onOpenArtifacts: (workdeskId: string) => void;
}) {
  const { c, dark } = useTheme();
  const insets = useSafeAreaInsets();
  const workdesks = useLink((s) => s.workdesks);
  const workdesksLoaded = useLink((s) => s.workdesksLoaded);
  const activeWorkdeskId = useLink((s) => s.activeWorkdeskId);
  const macOnline = useLink((s) => s.macOnline);
  const paired = useLink((s) => s.paired);
  const pullIntents = useLink((s) => s.pullIntents);
  const serverAwaySummary = useLink((s) => s.awaySummary);
  const artifactCount = useLink((s) => artifactsInScope(s.devices, s.hubScope));
  const inbox = useThreadInbox();
  const now = useNow(visible);

  const [switcherOpen, setSwitcherOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [needsExpanded, setNeedsExpanded] = useState(false);
  const [awayExpanded, setAwayExpanded] = useState(false);
  const [dismissedAwayKey, setDismissedAwayKey] = useState<string | null>(null);
  const [settledExpanded, setSettledExpanded] = useState(false);
  const [actions, setActions] = useState<ThreadActionsTarget | null>(null);

  const awaySummary = useMemo(() => {
    if (serverAwaySummary && awaySummaryTotal(serverAwaySummary) > 0) return serverAwaySummary;
    const allThreads = workdesks.flatMap((w) => w.threads);
    return buildAwaySummary({ threads: allThreads, pullIntents, now });
  }, [serverAwaySummary, workdesks, pullIntents, now]);
  const awayHeadline = formatAwaySummaryHeadline(awaySummary);
  const awayKey = awayHeadline
    ? `${awaySummary.finished.map((i) => i.id).join(",")}|${awaySummary.needsReview.map((i) => i.id).join(",")}|${awaySummary.failed.map((i) => i.id).join(",")}`
    : null;
  const showAwaySummary = Boolean(awayHeadline && awayKey && awayKey !== dismissedAwayKey);

  const openVendorUrl = useCallback((url: string | undefined) => {
    if (!url || !isAllowedVendorCloudUrl(url)) return;
    void Haptics.selectionAsync();
    void Linking.openURL(url).catch(() => {
      macLink().showNotice("Couldn't open that page in the browser.");
    });
  }, []);

  // A settled thread that woke up is no longer settled, even once it's quiet again.
  useEffect(() => reconcileThreads(workdesks.flatMap((w) => w.threads)), [workdesks]);

  // Collapse inline workdesk switcher cleanly whenever the sidebar closes.
  useEffect(() => {
    if (!visible) {
      setSwitcherOpen(false);
      setQuery("");
    }
  }, [visible]);

  const activeWorkdesk: MobileWorkdesk | null = useMemo(() => {
    if (!workdesks.length) return null;
    return (
      workdesks.find((w) => w.workdeskId === activeWorkdeskId) ??
      workdesks.find((w) => w.active) ??
      workdesks[0]
    );
  }, [workdesks, activeWorkdeskId]);

  const otherWorkdeskNeeds = useMemo(
    () =>
      workdesks
        .filter((w) => w.workdeskId !== activeWorkdesk?.workdeskId)
        .reduce((sum, w) => sum + w.openAsks + w.taskCounts.needs, 0),
    [workdesks, activeWorkdesk],
  );

  const filteredWorkdesks = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return workdesks;
    return workdesks.filter(
      (w) =>
        w.name.toLowerCase().includes(q) ||
        w.folders.some((f) => f.projectName.toLowerCase().includes(q)),
    );
  }, [workdesks, query]);

  const { managerThread, activeThreads, settledThreads, allWaitingThreads } = useMemo(() => {
    const waitingAll: MobileThread[] = [];
    for (const wd of workdesks) {
      for (const t of wd.threads) {
        if (t.openAsks > 0) waitingAll.push(t);
      }
    }
    if (!activeWorkdesk) {
      return { managerThread: null, activeThreads: [], settledThreads: [], allWaitingThreads: waitingAll };
    }
    const mgr =
      activeWorkdesk.threads.find((t) => t.terminalId === activeWorkdesk.managerId) ??
      activeWorkdesk.threads.find((t) => t.isManager) ??
      null;
    const workers = activeWorkdesk.threads.filter((t) => t.terminalId !== mgr?.terminalId);
    const active: MobileThread[] = [];
    const settled: MobileThread[] = [];
    for (const t of workers) (isSettled(t, inbox, now, t.terminalId === currentTerminalId) ? settled : active).push(t);
    return {
      managerThread: mgr,
      activeThreads: sortThreads(active, inbox),
      settledThreads: sortThreads(settled, inbox),
      allWaitingThreads: waitingAll,
    };
  }, [workdesks, activeWorkdesk, currentTerminalId, inbox, now]);

  const openThread = (terminalId: string) => {
    void Haptics.selectionAsync();
    onSelectThread(terminalId);
    onClose();
  };
  const openActions = (thread: MobileThread, settled: boolean) => {
    void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
    setActions({ thread, settled, managerName: managerThread ? cleanManagerName(managerThread.name) : null });
  };

  const macLabel = paired?.macName ?? "Mac";
  const folderCount = activeWorkdesk?.folders.length || 1;
  const totalBusyAcrossWorkdesks = useMemo(
    () => workdesks.reduce((sum, wd) => sum + wd.threads.filter((t) => isWorking(t)).length, 0),
    [workdesks],
  );
  const totalWaitingAcrossWorkdesks = useMemo(
    () => workdesks.reduce((sum, wd) => sum + wd.openAsks + wd.taskCounts.needs, 0),
    [workdesks],
  );
  const switcherSubtitle = [
    `${workdesks.length} ${workdesks.length === 1 ? "workdesk" : "workdesks"}`,
    totalBusyAcrossWorkdesks > 0 ? `${totalBusyAcrossWorkdesks} working` : null,
    totalWaitingAcrossWorkdesks > 0 ? `${totalWaitingAcrossWorkdesks} waiting` : null,
  ]
    .filter(Boolean)
    .join(" · ");
  const subtitle = !macOnline
    ? `${macLabel} is away`
    : workdesks.length > 1
      ? `${folderCount} ${folderCount === 1 ? "folder" : "folders"} · ${workdesks.length} workdesks${otherWorkdeskNeeds > 0 ? ` · ${otherWorkdeskNeeds} waiting` : ""}`
      : `${folderCount} ${folderCount === 1 ? "folder" : "folders"}`;

  return (
    <View
      style={[
        styles.sidebarInner,
        {
          paddingTop: insets.top + 14,
        },
      ]}
    >
      {/* ── Clean Borderless Typographic Workdesk Header (no box, no logo clutter, no X button) ── */}
      <Pressable
        onPress={() => {
          void Haptics.selectionAsync();
          setSwitcherOpen((v) => !v);
        }}
        style={({ pressed }) => [styles.header, { opacity: pressed ? 0.68 : 1 }]}
        accessibilityRole="button"
        accessibilityLabel="Switch workdesk"
      >
        <View style={styles.headerTitleRow}>
          <Text style={[styles.wdTitle, { color: c.text }]} numberOfLines={1}>
            {activeWorkdesk?.name ?? "Feynest"}
          </Text>
          <ChevronDown
            size={18}
            color={c.textMuted}
            strokeWidth={2}
            style={{
              marginTop: 2,
              transform: [{ rotate: switcherOpen ? "180deg" : "0deg" }],
            }}
          />
        </View>
        <Text style={[styles.wdSub, { color: c.textMuted }]} numberOfLines={1}>
          {switcherOpen ? switcherSubtitle : subtitle}
        </Text>
      </Pressable>

      {/* ── Body: either inline Workdesk Switcher OR active Workdesk workspace ── */}
      {switcherOpen ? (
        <Animated.View entering={FadeIn.duration(150)} exiting={FadeOut.duration(120)} style={{ flex: 1 }}>
          {workdesks.length > 4 && (
            <View style={{ paddingHorizontal: 16, paddingTop: 12 }}>
              <View
                style={[
                  styles.searchBox,
                  squircle(13),
                  {
                    backgroundColor: dark ? "rgba(255,255,255,0.06)" : "rgba(0,0,0,0.05)",
                    borderColor: c.borderSubtle,
                  },
                ]}
              >
                <Search size={14} color={c.textMuted} />
                <TextInput
                  value={query}
                  onChangeText={setQuery}
                  placeholder="Filter workdesks"
                  placeholderTextColor={c.textMuted}
                  style={[styles.searchInput, { color: c.text }]}
                  autoCorrect={false}
                />
              </View>
            </View>
          )}

          <ScrollView
            style={{ flex: 1 }}
            contentContainerStyle={[styles.switcherBody, { paddingBottom: insets.bottom + 20 }]}
            showsVerticalScrollIndicator={false}
            keyboardShouldPersistTaps="handled"
          >
            {filteredWorkdesks.map((wd) => (
              <WorkdeskCard
                key={wd.workdeskId}
                workdesk={wd}
                selected={wd.workdeskId === activeWorkdesk?.workdeskId}
                now={now}
                onPress={() => {
                  macLink().selectWorkdesk(wd.workdeskId);
                  setSwitcherOpen(false);
                  setQuery("");
                }}
              />
            ))}
          </ScrollView>

          <View
            style={[
              styles.switcherFooter,
              {
                paddingBottom: Math.max(insets.bottom, 12) + 4,
                borderTopColor: dark ? "rgba(255,255,255,0.06)" : "rgba(0,0,0,0.06)",
              },
            ]}
          >
            <View style={[styles.wdStatusDot, { backgroundColor: macOnline ? c.green : c.textFaint }]} />
            <Text style={[styles.switcherFooterText, { color: c.textMuted }]} numberOfLines={1}>
              {macOnline ? `Connected to ${macLabel}` : `${macLabel} is away`}
            </Text>
          </View>
        </Animated.View>
      ) : (
        <ScrollView
          style={{ flex: 1 }}
          contentContainerStyle={[styles.scrollBody, { paddingBottom: insets.bottom + 24 }]}
          showsVerticalScrollIndicator={false}
        >
          {!workdesksLoaded ? (
            <DrawerSkeleton />
          ) : !activeWorkdesk ? (
            <View
              style={[
                styles.emptyBox,
                squircle(18),
                { backgroundColor: c.surface, borderColor: c.borderSubtle },
              ]}
            >
              <Text style={[styles.emptyTitle, { color: c.text }]}>
                {macOnline ? "No workdesks open yet" : `${macLabel} is away`}
              </Text>
              <Text style={[styles.emptySub, { color: c.textMuted }]}>
                {macOnline
                  ? "Open a workdesk in Feynest on your Mac and it will appear here."
                  : "Open Feynest on your Mac to see your workdesks, agents, tasks, and artifacts."}
              </Text>
            </View>
          ) : (
            <>
              {/* ── #1 PINNED WORKDESK MANAGER CARD (or Assign Manager CTA when none is seated) ── */}
              {managerThread ? (
                <ManagerCard
                  thread={managerThread}
                  status={threadStatus(managerThread, inbox)}
                  now={now}
                  animate={visible}
                  macOnline={macOnline}
                  selected={managerThread.terminalId === currentTerminalId}
                  onPress={() => {
                    void Haptics.selectionAsync();
                    onSelectThread(managerThread.terminalId);
                    onClose();
                  }}
                  onManage={
                    onManageManager
                      ? () => {
                          void Haptics.selectionAsync();
                          onManageManager(activeWorkdesk.workdeskId);
                        }
                      : undefined
                  }
                />
              ) : onManageManager ? (
                <Pressable
                  onPress={() => {
                    void Haptics.selectionAsync();
                    onManageManager(activeWorkdesk.workdeskId);
                  }}
                  style={({ pressed }) => [
                    styles.managerCard,
                    squircle(20),
                    {
                      backgroundColor: dark ? "#121215" : "rgba(255,255,255,0.84)",
                      borderColor: c.borderSubtle,
                      borderWidth: StyleSheet.hairlineWidth,
                      opacity: pressed ? 0.8 : 1,
                    },
                    !dark && styles.lightCardShadow,
                  ]}
                  accessibilityRole="button"
                  accessibilityLabel="Assign workdesk manager"
                >
                  <View style={styles.managerTop}>
                    <View
                      style={[
                        styles.assignMark,
                        squircle(12),
                        { backgroundColor: dark ? "rgba(255,255,255,0.08)" : "rgba(0,0,0,0.06)" },
                      ]}
                    >
                      <Crown size={17} color={c.text} strokeWidth={2} />
                    </View>
                    <View style={{ flex: 1, gap: 2 }}>
                      <Text style={[styles.managerTitle, { color: c.text }]}>Assign manager</Text>
                      <Text style={[styles.managerSub, { color: c.textMuted }]} numberOfLines={1}>
                        Pick an agent or start a new one
                      </Text>
                    </View>
                    <ChevronRight size={16} color={c.textMuted} />
                  </View>
                </Pressable>
              ) : null}

              {/* ── #2 COMPACT 1-ROW NEEDS YOU STRIP (Fixed height even with 5+ waiting agents) ── */}
              {allWaitingThreads.length > 0 && (
                <View style={styles.needsWrap}>
                  <Pressable
                    onPress={() => {
                      void Haptics.selectionAsync();
                      if (allWaitingThreads.length === 1) {
                        onSelectThread(allWaitingThreads[0].terminalId);
                        onClose();
                      } else {
                        setNeedsExpanded((v) => !v);
                      }
                    }}
                    style={({ pressed }) => [
                      styles.needsStrip,
                      squircle(15),
                      {
                        backgroundColor: dark ? "#18181c" : "#ffffff",
                        opacity: pressed ? 0.78 : 1,
                      },
                      !dark && styles.lightCardShadow,
                    ]}
                    accessibilityRole="button"
                  >
                    <View style={styles.avatarStack}>
                      {allWaitingThreads.slice(0, 3).map((t, idx) => (
                        <View
                          key={t.terminalId}
                          style={[
                            styles.stackChip,
                            squircle(8),
                            {
                              backgroundColor: dark ? "#27272a" : "#f4f4f5",
                              borderColor: dark ? "#18181b" : "#ffffff",
                              marginLeft: idx === 0 ? 0 : -6,
                            },
                          ]}
                        >
                          <AgentLogo agent={t.agent} size={14} />
                        </View>
                      ))}
                    </View>
                    <Text style={[styles.needsTitle, { color: c.text }]} numberOfLines={1}>
                      {allWaitingThreads.length === 1
                        ? `Needs you · ${cleanManagerName(allWaitingThreads[0].name)}`
                        : `${allWaitingThreads.length} agents need you`}
                    </Text>
                    {allWaitingThreads.length === 1 ? (
                      <ChevronRight size={14} color={c.textMuted} />
                    ) : (
                      <ChevronDown
                        size={14}
                        color={c.textMuted}
                        style={{ transform: [{ rotate: needsExpanded ? "180deg" : "0deg" }] }}
                      />
                    )}
                  </Pressable>

                  {needsExpanded && allWaitingThreads.length > 1 && (
                    <Animated.View
                      entering={FadeIn.duration(150)}
                      style={[
                        styles.needsList,
                        squircle(16),
                        {
                          backgroundColor: dark ? "#131316" : "#ffffff",
                        },
                        !dark && styles.lightCardShadow,
                      ]}
                    >
                      {allWaitingThreads.map((t, idx) => (
                        <Pressable
                          key={t.terminalId}
                          onPress={() => {
                            void Haptics.selectionAsync();
                            onSelectThread(t.terminalId);
                            onClose();
                          }}
                          style={({ pressed }) => [
                            styles.needsRow,
                            idx > 0 && {
                              borderTopWidth: StyleSheet.hairlineWidth,
                              borderTopColor: c.borderSubtle,
                            },
                            { opacity: pressed ? 0.72 : 1 },
                          ]}
                        >
                          <AgentLogo agent={t.agent} size={18} />
                          <View style={{ flex: 1 }}>
                            <Text style={[styles.needsRowName, { color: c.text }]} numberOfLines={1}>
                              {cleanManagerName(t.name)}
                            </Text>
                            <Text style={[styles.needsRowSub, { color: c.textMuted }]} numberOfLines={1}>
                              {t.workdeskName} · {t.openAsks === 1 ? "Waiting for reply" : `${t.openAsks} waiting`}
                            </Text>
                          </View>
                          <ChevronRight size={14} color={c.textMuted} />
                        </Pressable>
                      ))}
                    </Animated.View>
                  )}
                </View>
              )}

              {/* ── #2b AWAY SUMMARY (what finished, what needs review, what failed) ── */}
              {showAwaySummary && awayHeadline && (
                <View style={styles.needsWrap}>
                  <Pressable
                    onPress={() => {
                      void Haptics.selectionAsync();
                      setAwayExpanded((v) => !v);
                    }}
                    style={({ pressed }) => [
                      styles.needsStrip,
                      squircle(15),
                      {
                        backgroundColor: dark ? "#18181c" : "#ffffff",
                        opacity: pressed ? 0.78 : 1,
                      },
                      !dark && styles.lightCardShadow,
                    ]}
                    accessibilityRole="button"
                    accessibilityLabel={`Cloud summary: ${awayHeadline}`}
                  >
                    <Cloud size={15} color={c.textSecondary} strokeWidth={2} />
                    <View style={{ flex: 1, gap: 1 }}>
                      <Text style={[styles.needsTitle, { color: c.text }]} numberOfLines={1}>
                        While you were away
                      </Text>
                      <Text style={[styles.needsRowSub, { color: c.textMuted }]} numberOfLines={1}>
                        {awayHeadline}
                      </Text>
                    </View>
                    <Pressable
                      onPress={(e) => {
                        e.stopPropagation();
                        void Haptics.selectionAsync();
                        setDismissedAwayKey(awayKey);
                        setAwayExpanded(false);
                      }}
                      hitSlop={8}
                      accessibilityRole="button"
                      accessibilityLabel="Dismiss summary"
                    >
                      <X size={14} color={c.textMuted} />
                    </Pressable>
                    <ChevronDown
                      size={14}
                      color={c.textMuted}
                      style={{ transform: [{ rotate: awayExpanded ? "180deg" : "0deg" }] }}
                    />
                  </Pressable>

                  {awayExpanded && (
                    <Animated.View
                      entering={FadeIn.duration(150)}
                      style={[
                        styles.needsList,
                        squircle(16),
                        { backgroundColor: dark ? "#131316" : "#ffffff" },
                        !dark && styles.lightCardShadow,
                      ]}
                    >
                      {[
                        ...awaySummary.needsReview,
                        ...awaySummary.failed,
                        ...awaySummary.finished,
                      ].map((item: MobileAwaySummaryItem, idx: number) => {
                        const bucketLabel =
                          item.bucket === "finished"
                            ? "Finished"
                            : item.bucket === "needs_review"
                              ? "Needs review"
                              : "Failed";
                        const bucketColor =
                          item.bucket === "finished"
                            ? c.greenInk
                            : item.bucket === "needs_review"
                              ? c.amberInk
                              : c.red;
                        return (
                          <Pressable
                            key={item.id}
                            onPress={() => {
                              void Haptics.selectionAsync();
                              onSelectThread(item.terminalId);
                              onClose();
                            }}
                            style={({ pressed }) => [
                              styles.needsRow,
                              idx > 0 && {
                                borderTopWidth: StyleSheet.hairlineWidth,
                                borderTopColor: c.borderSubtle,
                              },
                              { opacity: pressed ? 0.72 : 1 },
                            ]}
                          >
                            <AgentLogo agent={item.provider} size={18} />
                            <View style={{ flex: 1, gap: 2 }}>
                              <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
                                <Text style={[styles.needsRowName, { color: c.text, flex: 1 }]} numberOfLines={1}>
                                  {cleanManagerName(item.title)}
                                </Text>
                                <Text style={{ fontSize: 11, fontWeight: "600", color: bucketColor }}>
                                  {bucketLabel}
                                </Text>
                              </View>
                              <Text style={[styles.needsRowSub, { color: c.textMuted }]} numberOfLines={2}>
                                {item.detail}
                              </Text>
                              {item.browserUrl && item.openInBrowserRecommended && (
                                <Pressable
                                  onPress={(e) => {
                                    e.stopPropagation();
                                    openVendorUrl(item.browserUrl);
                                  }}
                                  hitSlop={6}
                                  style={{ flexDirection: "row", alignItems: "center", gap: 4, marginTop: 3 }}
                                  accessibilityRole="link"
                                  accessibilityLabel={item.browserLabel ?? "Open in browser"}
                                >
                                  <ExternalLink size={11.5} color={c.textSecondary} />
                                  <Text style={{ fontSize: 11.5, fontWeight: "600", color: c.textSecondary }}>
                                    {item.browserLabel ?? "Open in browser"}
                                  </Text>
                                </Pressable>
                              )}
                            </View>
                          </Pressable>
                        );
                      })}
                    </Animated.View>
                  )}
                </View>
              )}

              {/* ── #3 "+ NEW THREAD" PINNED ABOVE THREADS SO LONG LISTS NEVER PUSH IT DOWN ── */}
              <Pressable
                onPress={() => {
                  void Haptics.selectionAsync();
                  onOpenSpawn(activeWorkdesk.workdeskId);
                }}
                style={({ pressed }) => [
                  styles.newThreadRow,
                  squircle(15),
                  {
                    backgroundColor: pressed
                      ? dark
                        ? "rgba(255,255,255,0.08)"
                        : "rgba(0,0,0,0.06)"
                      : "transparent",
                  },
                ]}
                accessibilityRole="button"
                accessibilityLabel="Start a new thread"
              >
                <View
                  style={[
                    styles.newThreadPlus,
                    squircle(10),
                    {
                      backgroundColor: dark ? "rgba(255,255,255,0.08)" : "rgba(0,0,0,0.06)",
                    },
                  ]}
                >
                  <Plus size={16} color={c.text} strokeWidth={2.2} />
                </View>
                <View style={{ flex: 1 }}>
                  <Text style={[styles.newThreadTitle, { color: c.text }]}>New thread</Text>
                  {activeThreads.length === 0 && settledThreads.length === 0 && (
                    <Text style={[styles.newThreadSub, { color: c.textMuted }]} numberOfLines={1}>
                      Claude, Codex, Antigravity or OpenCode
                    </Text>
                  )}
                </View>
                <ChevronRight size={15} color={c.textMuted} />
              </Pressable>

              {/* ── #4 ARTIFACTS: what the agents made, for the same workdesks as the page it opens ── */}
              <Pressable
                onPress={() => {
                  void Haptics.selectionAsync();
                  onOpenArtifacts(activeWorkdesk.workdeskId);
                }}
                style={({ pressed }) => [
                  styles.newThreadRow,
                  squircle(15),
                  { backgroundColor: pressed ? c.accentSoft : "transparent" },
                ]}
                accessibilityRole="button"
                accessibilityLabel={artifactCount > 0 ? `Artifacts, ${artifactCount}` : "Artifacts"}
              >
                <View style={[styles.newThreadPlus, squircle(10), { backgroundColor: c.accentSoft }]}>
                  <Layers size={15} color={c.text} strokeWidth={2} />
                </View>
                <Text style={[styles.newThreadTitle, { color: c.text, flex: 1 }]}>Artifacts</Text>
                {artifactCount > 0 && <Text style={[styles.managerAge, { color: c.textMuted }]}>{artifactCount}</Text>}
                <ChevronRight size={15} color={c.textMuted} />
              </Pressable>

              {/* ── #4b USAGE: unified multi-device spend, tokens & quotas over E2EE relay ── */}
              <Pressable
                onPress={() => {
                  void Haptics.selectionAsync();
                  onClose();
                  router.push("/usage" as Href);
                }}
                style={({ pressed }) => [
                  styles.newThreadRow,
                  squircle(15),
                  { backgroundColor: pressed ? c.accentSoft : "transparent" },
                ]}
                accessibilityRole="button"
                accessibilityLabel="Usage"
              >
                <View style={[styles.newThreadPlus, squircle(10), { backgroundColor: c.accentSoft }]}>
                  <BarChart3 size={15} color={c.text} strokeWidth={2} />
                </View>
                <Text style={[styles.newThreadTitle, { color: c.text, flex: 1 }]}>Usage</Text>
                <ChevronRight size={15} color={c.textMuted} />
              </Pressable>

              {/* ── #5 THREADS AND SETTLED FOLD ── */}
              {(activeThreads.length > 0 || settledThreads.length > 0) && (
                <View style={styles.agentsBlock}>
                  <Text style={[styles.sectionLabel, { color: c.textMuted }]}>THREADS</Text>

                  {activeThreads.length > 0 && (
                    <View style={{ gap: 2 }}>
                      {activeThreads.map((t) => (
                        <ThreadRow
                          key={t.terminalId}
                          thread={t}
                          status={threadStatus(t, inbox)}
                          now={now}
                          animate={visible}
                          macOnline={macOnline}
                          selected={t.terminalId === currentTerminalId}
                          onPress={() => openThread(t.terminalId)}
                          onLongPress={() => openActions(t, false)}
                        />
                      ))}
                    </View>
                  )}

                  {settledThreads.length > 0 && (
                    <View style={{ marginTop: 2 }}>
                      <Pressable
                        onPress={() => {
                          void Haptics.selectionAsync();
                          setSettledExpanded((v) => !v);
                        }}
                        hitSlop={4}
                        accessibilityRole="button"
                        accessibilityState={{ expanded: settledExpanded }}
                        style={({ pressed }) => [styles.settledToggle, { opacity: pressed ? 0.7 : 1 }]}
                      >
                        <View style={styles.settledChevron}>
                          <ChevronRight
                            size={13}
                            color={c.textMuted}
                            style={{ transform: [{ rotate: settledExpanded ? "90deg" : "0deg" }] }}
                          />
                        </View>
                        <Text style={[styles.settledLabel, { color: c.textMuted }]}>
                          Settled ({settledThreads.length})
                        </Text>
                      </Pressable>
                      {settledExpanded && (
                        <Animated.View entering={FadeIn.duration(150)} style={{ gap: 2, marginTop: 2 }}>
                          {settledThreads.map((t) => (
                            <ThreadRow
                              key={t.terminalId}
                              thread={t}
                              status={threadStatus(t, inbox)}
                              now={now}
                              animate={visible}
                              macOnline={macOnline}
                              selected={t.terminalId === currentTerminalId}
                              dim
                              onPress={() => openThread(t.terminalId)}
                              onLongPress={() => openActions(t, true)}
                            />
                          ))}
                        </Animated.View>
                      )}
                    </View>
                  )}
                </View>
              )}
            </>
          )}
        </ScrollView>
      )}

      <ThreadActionsSheet target={actions} onClose={() => setActions(null)} onOpen={openThread} />
    </View>
  );
}

/** The time, ticking once a minute while the sidebar is open, so ages stay true. */
function useNow(ticking: boolean): number {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    if (!ticking) return;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 60_000);
    return () => clearInterval(timer);
  }, [ticking]);
  return now;
}

/**
 * The workdesk's manager: the same anatomy as a thread row (name · age, then
 * agent · state, then what it last said), given a card, its mark and a second
 * line of preview because it's the one you talk to most.
 */
function ManagerCard({
  thread,
  status,
  now,
  animate,
  macOnline,
  selected,
  onPress,
  onManage,
}: {
  thread: MobileThread;
  status: ThreadStatus;
  now: number;
  animate: boolean;
  macOnline: boolean;
  selected: boolean;
  onPress: () => void;
  onManage?: () => void;
}) {
  const { c, dark } = useTheme();
  const surface = dark ? (selected ? "#1a1a1e" : "#121215") : selected ? "#ffffff" : "rgba(255,255,255,0.74)";
  const age = threadAge(thread.lastAt, now);
  const cloud = describeMobileCloudExecution(thread.execution, { macOnline, now });
  const reply = thread.lastReply ? stripMarkdown(thread.lastReply) : "";
  const preview = cloud
    ? reply
      ? `${cloud.confirmedLabel} · ${reply}`
      : cloud.confirmedLabel
    : reply || (status === "need" ? "Waiting for your reply" : thread.running ? "Ready when you are" : "Tap to start this workdesk's manager");
  const managerWorking = cloud ? cloud.isConfirmedLiveWorking : isWorking(thread);

  return (
    <Pressable
      onPress={onPress}
      accessibilityRole="button"
      style={({ pressed }) => [
        styles.managerCard,
        squircle(20),
        {
          backgroundColor: surface,
          borderWidth: StyleSheet.hairlineWidth,
          borderColor: selected ? c.border : c.borderSubtle,
          opacity: pressed ? 0.84 : 1,
          transform: [{ scale: pressed ? 0.985 : 1 }],
        },
        !dark && styles.lightCardShadow,
      ]}
    >
      <View style={styles.managerTop}>
        <View style={styles.managerMarkWrap}>
          {managerWorking ? (
            <AgentOrbit agent={thread.agent} size={36} active={animate} still={status === "need"} tileColor={c.text} />
          ) : (
            <ManagerMark agent={thread.agent} size={32} ringColor={dark ? surface : "#ffffff"} />
          )}
        </View>

        <View style={{ flex: 1, gap: 3 }}>
          <View style={styles.managerTitleRow}>
            <Text style={[styles.managerTitle, { color: c.text }]} numberOfLines={1}>
              {cleanManagerName(thread.name)}
            </Text>
            {status === "unread" && <View style={[styles.unreadDot, { backgroundColor: c.blue }]} />}
            {!!age && <Text style={[styles.managerAge, { color: c.textMuted }]}>{age}</Text>}
          </View>
          <View style={styles.managerMetaRow}>
            <Text style={[styles.managerSub, { color: c.textSecondary }]} numberOfLines={1}>
              {cloud ? cloud.providerLabel : agentLabel(thread.agent)}
            </Text>
            <Text style={[styles.managerSub, { color: c.textMuted }]}>·</Text>
            <ThreadPill
              thread={thread}
              status={status}
              macOnline={macOnline}
              now={now}
              idle={<Pill label="Manager" color={c.textSecondary} background={c.accentSoft} />}
            />
          </View>
        </View>

        {onManage && (
          <Pressable
            onPress={(e) => {
              e.stopPropagation();
              onManage();
            }}
            hitSlop={10}
            accessibilityRole="button"
            accessibilityLabel="Manage workdesk manager"
            style={({ pressed }) => [styles.manageMoreBtn, { opacity: pressed ? 0.5 : 1 }]}
          >
            <MoreHorizontal size={16} color={c.textMuted} />
          </Pressable>
        )}
      </View>

      <Text style={[styles.managerSnippet, { color: c.textSecondary }]} numberOfLines={2}>
        {preview}
      </Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  shell: { flex: 1, overflow: "hidden" },
  sidebarSlot: {
    position: "absolute",
    top: 0,
    bottom: 0,
    left: 0,
    zIndex: 1,
  },
  mainSlot: {
    flex: 1,
    zIndex: 2,
    overflow: "hidden",
    shadowColor: "#000",
    shadowOpacity: 0.36,
    shadowRadius: 24,
    shadowOffset: { width: -6, height: 0 },
  },
  chatScrim: {
    position: "absolute",
    top: 0,
    right: 0,
    bottom: 0,
    left: 0,
    zIndex: 40,
  },
  sidebarInner: { flex: 1 },
  header: {
    paddingHorizontal: 20,
    paddingBottom: 6,
    gap: 2,
  },
  headerTitleRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
  },
  wdTitle: {
    fontSize: 23,
    fontWeight: "700",
    letterSpacing: -0.55,
    flexShrink: 1,
  },
  wdSub: {
    fontSize: 13,
    fontWeight: "500",
  },
  scrollBody: {
    paddingHorizontal: 16,
    paddingTop: 12,
    gap: 14,
  },
  switcherBody: {
    paddingHorizontal: 14,
    paddingTop: 12,
    gap: 10,
  },
  searchBox: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    paddingHorizontal: 12,
    paddingVertical: 9,
    borderWidth: StyleSheet.hairlineWidth,
  },
  searchInput: { flex: 1, fontSize: 14, padding: 0 },
  wdStatusDot: { width: 5.5, height: 5.5, borderRadius: 3 },
  switcherFooter: {
    flexDirection: "row",
    alignItems: "center",
    gap: 7,
    paddingHorizontal: 20,
    paddingTop: 12,
    borderTopWidth: StyleSheet.hairlineWidth,
  },
  switcherFooterText: { fontSize: 12, fontWeight: "500", flex: 1 },
  emptyBox: { padding: 18, gap: 6, borderWidth: StyleSheet.hairlineWidth },
  emptyTitle: { fontSize: 15, fontWeight: "600" },
  emptySub: { fontSize: 13, lineHeight: 18.5 },
  managerCard: { padding: 14, gap: 10 },
  lightCardShadow: {
    shadowColor: "#000",
    shadowOpacity: 0.06,
    shadowRadius: 12,
    shadowOffset: { width: 0, height: 4 },
  },
  managerTop: { flexDirection: "row", alignItems: "center", gap: 12 },
  managerMarkWrap: { width: 38, height: 36, alignItems: "center", justifyContent: "center" },
  managerTitleRow: { flexDirection: "row", alignItems: "center", gap: 7 },
  managerTitle: { flex: 1, fontSize: 16, fontWeight: "600", letterSpacing: -0.3 },
  managerAge: { fontSize: 12, fontVariant: ["tabular-nums"] },
  managerMetaRow: { flexDirection: "row", alignItems: "center", gap: 5 },
  unreadDot: { width: 7, height: 7, borderRadius: 3.5 },
  manageMoreBtn: { width: 22, height: 36, alignItems: "center", justifyContent: "center" },
  assignMark: { width: 34, height: 34, alignItems: "center", justifyContent: "center" },
  managerSub: { fontSize: 12.5, fontWeight: "500" },
  managerSnippet: { fontSize: 13, lineHeight: 18.5 },
  needsWrap: { gap: 6 },
  needsStrip: {
    flexDirection: "row",
    alignItems: "center",
    gap: 9,
    paddingHorizontal: 12,
    paddingVertical: 10,
  },
  avatarStack: { flexDirection: "row", alignItems: "center" },
  stackChip: {
    width: 22,
    height: 22,
    alignItems: "center",
    justifyContent: "center",
    borderWidth: 1.5,
  },
  needsTitle: { flex: 1, fontSize: 13, fontWeight: "600", letterSpacing: -0.15 },
  needsList: { overflow: "hidden" },
  needsRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    paddingHorizontal: 12,
    paddingVertical: 10,
  },
  needsRowName: { fontSize: 13.5, fontWeight: "600" },
  needsRowSub: { fontSize: 11.5 },
  agentsBlock: { gap: 6, marginTop: 2 },
  sectionLabel: {
    fontSize: 11,
    fontWeight: "600",
    letterSpacing: 0.7,
    paddingHorizontal: 6,
    marginBottom: 2,
  },
  settledToggle: { flexDirection: "row", alignItems: "center", paddingLeft: 8, paddingVertical: 8 },
  settledChevron: { width: 16, marginRight: 9, alignItems: "center" },
  settledLabel: { fontSize: 12, fontWeight: "600" },
  newThreadRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 11,
    paddingHorizontal: 10,
    paddingVertical: 9,
    marginVertical: -2,
  },
  newThreadPlus: { width: 28, height: 28, alignItems: "center", justifyContent: "center" },
  newThreadTitle: { fontSize: 14.5, fontWeight: "600", letterSpacing: -0.2 },
  newThreadSub: { fontSize: 12, marginTop: 1 },
});
