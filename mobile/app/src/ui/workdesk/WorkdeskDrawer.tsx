import * as Haptics from "expo-haptics";
import {
  Check,
  ChevronDown,
  ChevronRight,
  Crown,
  MoreHorizontal,
  Plus,
  Search,
} from "lucide-react-native";
import { useEffect, useMemo, useState } from "react";
import {
  Dimensions,
  Keyboard,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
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
import type { MobileThread, MobileWorkdesk } from "../../../../../shared/mobile-protocol";
import { reconcileThreads, useThreadInbox } from "../../chat/threadInbox";
import { isSettled, isWorking, sortThreads, threadAge, threadStatus, type ThreadStatus } from "../../chat/threadInboxModel";
import { macLink, useLink } from "../../link/app";
import { AgentLogo, AgentOrbit, ManagerMark } from "../AgentLogo";
import { squircle } from "../Glass";
import { DrawerSkeleton } from "../Skeleton";
import { agentLabel, cleanManagerName, stripMarkdown, useTheme } from "../theme";
import { ThreadActionsSheet, type ThreadActionsTarget } from "./ThreadActionsSheet";
import { Pill, ThreadPill, ThreadRow } from "./ThreadRow";

const SCREEN_WIDTH = Dimensions.get("window").width;
const DRAWER_WIDTH = Math.min(324, Math.round(SCREEN_WIDTH * 0.82));
const SPRING = { damping: 28, stiffness: 320, mass: 0.9 };

export type WorkdeskHubTab = "tasks" | "artifacts";

/**
 * Native push-over drawer shell (Claude Duet / X style):
 * - The drawer itself is no React Native <Modal>, so New agent and the manager sheet
 *   present immediately with zero iOS modal-dismissal collisions.
 * - Main chat screen pushes smoothly to the right, gains continuous rounded corners and a subtle
 *   hairline edge, and responds to interactive swipe gestures from the left edge (open) or
 *   anywhere (close) as well as tapping the exposed chat edge.
 */
export function WorkdeskPushDrawer({
  open,
  currentTerminalId,
  onOpenChange,
  onSelectThread,
  onOpenSpawn,
  onManageManager,
  children,
}: {
  open: boolean;
  currentTerminalId: string | null;
  onOpenChange: (next: boolean) => void;
  onSelectThread: (terminalId: string) => void;
  onOpenSpawn: (workdeskId: string) => void;
  onManageManager?: (workdeskId: string) => void;
  children: React.ReactNode;
}) {
  const { c, dark } = useTheme();
  const progress = useSharedValue(open ? 1 : 0);
  const startProgress = useSharedValue(0);
  const isOpenShared = useSharedValue(open);

  useEffect(() => {
    isOpenShared.value = open;
    if (open) {
      Keyboard.dismiss();
      macLink().refresh();
    }
    progress.value = withSpring(open ? 1 : 0, SPRING);
  }, [open, isOpenShared, progress]);

  const setOpenJS = (next: boolean) => {
    if (next !== open) {
      void Haptics.selectionAsync();
      onOpenChange(next);
    }
  };

  // Interactive pan gesture: swipe right from left 44px edge to open; swipe left anywhere when open to close.
  const panGesture = useMemo(
    () =>
      Gesture.Pan()
        .activeOffsetX([-16, 16])
        .failOffsetY([-14, 14])
        .onStart((e) => {
          if (!isOpenShared.value && e.x > 44) {
            startProgress.value = -1;
            return;
          }
          startProgress.value = progress.value;
        })
        .onUpdate((e) => {
          if (startProgress.value < 0) return;
          const next = startProgress.value + e.translationX / DRAWER_WIDTH;
          progress.value = Math.max(0, Math.min(1, next));
        })
        .onEnd((e) => {
          if (startProgress.value < 0) return;
          const shouldOpen =
            e.velocityX > 420
              ? true
              : e.velocityX < -420
                ? false
                : progress.value > 0.36;
          progress.value = withSpring(shouldOpen ? 1 : 0, SPRING);
          if (shouldOpen !== isOpenShared.value) {
            isOpenShared.value = shouldOpen;
            runOnJS(setOpenJS)(shouldOpen);
          }
        }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [open],
  );

  // Main chat container pushes smoothly right and acquires continuous rounded corners like X & Claude Duet.
  const mainStyle = useAnimatedStyle(() => {
    const p = progress.value;
    const tx = p * DRAWER_WIDTH;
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
          style={[styles.sidebarSlot, { width: DRAWER_WIDTH }, sidebarStyle]}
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
}: {
  visible: boolean;
  currentTerminalId: string | null;
  onClose: () => void;
  onSelectThread: (terminalId: string) => void;
  onOpenSpawn: (workdeskId: string) => void;
  onManageManager?: (workdeskId: string) => void;
}) {
  const { c, dark } = useTheme();
  const insets = useSafeAreaInsets();
  const workdesks = useLink((s) => s.workdesks);
  const workdesksLoaded = useLink((s) => s.workdesksLoaded);
  const activeWorkdeskId = useLink((s) => s.activeWorkdeskId);
  const macOnline = useLink((s) => s.macOnline);
  const paired = useLink((s) => s.paired);
  const inbox = useThreadInbox();
  const now = useNow(visible);

  const [switcherOpen, setSwitcherOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [needsExpanded, setNeedsExpanded] = useState(false);
  const [settledExpanded, setSettledExpanded] = useState(false);
  const [actions, setActions] = useState<ThreadActionsTarget | null>(null);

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
          {switcherOpen ? "Choose a workdesk" : subtitle}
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
            contentContainerStyle={[styles.switcherBody, { paddingBottom: insets.bottom + 24 }]}
            showsVerticalScrollIndicator={false}
            keyboardShouldPersistTaps="handled"
          >
            {filteredWorkdesks.map((wd) => {
              const selected = wd.workdeskId === activeWorkdesk?.workdeskId;
              const waiting = wd.openAsks + wd.taskCounts.needs;
              const busyCount = wd.threads.filter((t) => isWorking(t)).length;
              const wdFolders = wd.folders.length || 1;
              return (
                <Pressable
                  key={wd.workdeskId}
                  onPress={() => {
                    void Haptics.selectionAsync();
                    macLink().selectWorkdesk(wd.workdeskId);
                    setSwitcherOpen(false);
                    setQuery("");
                  }}
                  style={({ pressed }) => [
                    styles.switcherRow,
                    squircle(15),
                    {
                      backgroundColor: selected
                        ? dark
                          ? "rgba(255,255,255,0.09)"
                          : "rgba(0,0,0,0.06)"
                        : "transparent",
                      opacity: pressed ? 0.72 : 1,
                    },
                  ]}
                >
                  <View style={{ flex: 1, gap: 2 }}>
                    <Text style={[styles.switcherName, { color: c.text }]} numberOfLines={1}>
                      {wd.name}
                    </Text>
                    <Text style={[styles.switcherMeta, { color: c.textMuted }]} numberOfLines={1}>
                      {wdFolders} {wdFolders === 1 ? "folder" : "folders"} · {wd.threads.length}{" "}
                      {wd.threads.length === 1 ? "thread" : "threads"}
                      {busyCount > 0 ? ` · ${busyCount} active` : ""}
                    </Text>
                  </View>
                  {waiting > 0 && (
                    <View
                      style={[
                        styles.monoCountBadge,
                        squircle(9),
                        { backgroundColor: c.accent },
                      ]}
                    >
                      <Text style={[styles.monoCountBadgeText, { color: c.accentForeground }]}>
                        {waiting}
                      </Text>
                    </View>
                  )}
                  {selected && <Check size={16} color={c.text} strokeWidth={2.4} />}
                </Pressable>
              );
            })}
          </ScrollView>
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

              {/* ── #3 THREADS, SETTLED FOLD, AND "+ NEW AGENT" ── */}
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

                {/* Clean native "+ New agent" row (Claude Duet / X elegance) */}
                <Pressable
                  onPress={() => {
                    void Haptics.selectionAsync();
                    onOpenSpawn(activeWorkdesk.workdeskId);
                  }}
                  style={({ pressed }) => [
                    styles.newAgentRow,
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
                  accessibilityLabel="Start a new agent"
                >
                  <View
                    style={[
                      styles.newAgentPlus,
                      squircle(10),
                      {
                        backgroundColor: dark ? "rgba(255,255,255,0.08)" : "rgba(0,0,0,0.06)",
                      },
                    ]}
                  >
                    <Plus size={16} color={c.text} strokeWidth={2.2} />
                  </View>
                  <View style={{ flex: 1 }}>
                    <Text style={[styles.newAgentTitle, { color: c.text }]}>New agent</Text>
                    {activeThreads.length === 0 && settledThreads.length === 0 && (
                      <Text style={[styles.newAgentSub, { color: c.textMuted }]} numberOfLines={1}>
                        Claude, Codex, Antigravity or OpenCode
                      </Text>
                    )}
                  </View>
                  <ChevronRight size={15} color={c.textMuted} />
                </Pressable>
              </View>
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
  selected,
  onPress,
  onManage,
}: {
  thread: MobileThread;
  status: ThreadStatus;
  now: number;
  animate: boolean;
  selected: boolean;
  onPress: () => void;
  onManage?: () => void;
}) {
  const { c, dark } = useTheme();
  const surface = dark ? (selected ? "#1a1a1e" : "#121215") : selected ? "#ffffff" : "rgba(255,255,255,0.74)";
  const age = threadAge(thread.lastAt, now);
  const reply = thread.lastReply ? stripMarkdown(thread.lastReply) : "";
  const preview =
    reply || (status === "need" ? "Waiting for your reply" : thread.running ? "Ready when you are" : "Tap to start this workdesk's manager");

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
          {isWorking(thread) ? (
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
              {agentLabel(thread.agent)}
            </Text>
            <Text style={[styles.managerSub, { color: c.textMuted }]}>·</Text>
            <ThreadPill
              thread={thread}
              status={status}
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
    gap: 4,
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
  switcherRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    paddingHorizontal: 12,
    paddingVertical: 11,
  },
  switcherName: { fontSize: 15.5, fontWeight: "600", letterSpacing: -0.25 },
  switcherMeta: { fontSize: 12.5 },
  monoCountBadge: {
    minWidth: 20,
    height: 20,
    paddingHorizontal: 6,
    alignItems: "center",
    justifyContent: "center",
  },
  monoCountBadgeText: { fontSize: 11, fontWeight: "700", fontVariant: ["tabular-nums"] },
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
  newAgentRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 11,
    paddingHorizontal: 10,
    paddingVertical: 10,
    marginTop: 2,
  },
  newAgentPlus: { width: 28, height: 28, alignItems: "center", justifyContent: "center" },
  newAgentTitle: { fontSize: 14.5, fontWeight: "600", letterSpacing: -0.2 },
  newAgentSub: { fontSize: 12, marginTop: 1 },
});
