import * as Haptics from "expo-haptics";
import {
  Check,
  ChevronDown,
  ChevronRight,
  Crown,
  Layers,
  ListChecks,
  MoreHorizontal,
  Plus,
  Search,
  Settings,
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
import { macLink, useLink } from "../../link/app";
import { AgentLogo, AgentOrbit, ManagerMark } from "../AgentLogo";
import { squircle } from "../Glass";
import { DrawerSkeleton } from "../Skeleton";
import { agentLabel, cleanManagerName, stripMarkdown, useTheme } from "../theme";
import { useUpdatesState } from "../../updates";

const SCREEN_WIDTH = Dimensions.get("window").width;
const DRAWER_WIDTH = Math.min(324, Math.round(SCREEN_WIDTH * 0.82));
const SPRING = { damping: 28, stiffness: 320, mass: 0.9 };

export type WorkdeskHubTab = "tasks" | "artifacts";

/**
 * Native push-over drawer shell (Claude Duet / X style):
 * - Zero React Native <Modal>, so tapping Tasks / Artifacts / Notes / New Agent / Settings
 *   presents sheets immediately with zero iOS modal-dismissal collisions.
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
  onOpenHub,
  onOpenSettings,
  children,
}: {
  open: boolean;
  currentTerminalId: string | null;
  onOpenChange: (next: boolean) => void;
  onSelectThread: (terminalId: string) => void;
  onOpenSpawn: (workdeskId: string) => void;
  onManageManager?: (workdeskId: string) => void;
  onOpenHub: (workdeskId: string, tab: WorkdeskHubTab) => void;
  onOpenSettings: () => void;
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
            onOpenHub={(wdId, tab) => {
              onOpenChange(false);
              onOpenHub(wdId, tab);
            }}
            onOpenSettings={() => {
              onOpenChange(false);
              onOpenSettings();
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
  onOpenHub,
  onOpenSettings,
}: {
  visible: boolean;
  currentTerminalId: string | null;
  onClose: () => void;
  onSelectThread: (terminalId: string) => void;
  onOpenSpawn: (workdeskId: string) => void;
  onManageManager?: (workdeskId: string) => void;
  onOpenHub: (workdeskId: string, tab: WorkdeskHubTab) => void;
  onOpenSettings: () => void;
}) {
  const { c, dark } = useTheme();
  const insets = useSafeAreaInsets();
  const workdesks = useLink((s) => s.workdesks);
  const workdesksLoaded = useLink((s) => s.workdesksLoaded);
  const activeWorkdeskId = useLink((s) => s.activeWorkdeskId);
  const macOnline = useLink((s) => s.macOnline);
  const paired = useLink((s) => s.paired);
  const devices = useLink((s) => s.devices);
  const connection = useLink((s) => s.connection);
  const updateReady = useUpdatesState().ready;

  const [switcherOpen, setSwitcherOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [needsExpanded, setNeedsExpanded] = useState(false);
  const [settledExpanded, setSettledExpanded] = useState(false);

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
    for (const t of workers) {
      if (t.busy || t.running || t.openAsks > 0 || t.terminalId === currentTerminalId) active.push(t);
      else settled.push(t);
    }
    active.sort((a, b) => Number(b.openAsks > 0) - Number(a.openAsks > 0) || Number(b.busy) - Number(a.busy));
    return { managerThread: mgr, activeThreads: active, settledThreads: settled, allWaitingThreads: waitingAll };
  }, [workdesks, activeWorkdesk, currentTerminalId]);

  const isLive = connection.kind === "live" && macOnline;
  const macLabel = paired?.macName ?? "Mac";
  const folderCount = activeWorkdesk?.folders.length || 1;
  const subtitle =
    workdesks.length > 1
      ? `${folderCount} ${folderCount === 1 ? "folder" : "folders"} · ${workdesks.length} workdesks${otherWorkdeskNeeds > 0 ? ` · ${otherWorkdeskNeeds} waiting` : ""}`
      : `${folderCount} ${folderCount === 1 ? "folder" : "folders"}`;

  return (
    <View
      style={[
        styles.sidebarInner,
        {
          paddingTop: insets.top + 14,
          paddingBottom: Math.max(insets.bottom, 14),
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
            contentContainerStyle={styles.switcherBody}
            showsVerticalScrollIndicator={false}
            keyboardShouldPersistTaps="handled"
          >
            {filteredWorkdesks.map((wd) => {
              const selected = wd.workdeskId === activeWorkdesk?.workdeskId;
              const waiting = wd.openAsks + wd.taskCounts.needs;
              const busyCount = wd.threads.filter((t) => t.busy).length;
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
                      {wd.threads.length === 1 ? "agent" : "agents"}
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
          contentContainerStyle={styles.scrollBody}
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

              {/* ── #3 CLEAN MONOCHROME HUB (Tasks · Artifacts) ── */}
              <View style={styles.hubRow}>
                <HubTile
                  icon={<ListChecks size={16} color={c.text} strokeWidth={1.9} />}
                  label="Tasks"
                  count={activeWorkdesk.taskCounts.total}
                  highlight={activeWorkdesk.taskCounts.needs > 0}
                  badge={activeWorkdesk.taskCounts.needs > 0 ? activeWorkdesk.taskCounts.needs : undefined}
                  onPress={() => {
                    void Haptics.selectionAsync();
                    onOpenHub(activeWorkdesk.workdeskId, "tasks");
                  }}
                />
                <HubTile
                  icon={<Layers size={16} color={c.text} strokeWidth={1.9} />}
                  label="Artifacts"
                  count={activeWorkdesk.artifactCount}
                  onPress={() => {
                    void Haptics.selectionAsync();
                    onOpenHub(activeWorkdesk.workdeskId, "artifacts");
                  }}
                />
              </View>

              {/* ── #4 AGENTS SECTION + CLAUDE-DUET STYLE "+ NEW AGENT" ROW ── */}
              <View style={styles.agentsBlock}>
                <Text style={[styles.sectionLabel, { color: c.textMuted }]}>AGENTS</Text>

                {activeThreads.length > 0 && (
                  <View style={{ gap: 4 }}>
                    {activeThreads.map((t) => (
                      <ThreadRow
                        key={t.terminalId}
                        thread={t}
                        selected={t.terminalId === currentTerminalId}
                        onPress={() => {
                          void Haptics.selectionAsync();
                          onSelectThread(t.terminalId);
                          onClose();
                        }}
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
                      style={({ pressed }) => [styles.settledToggle, { opacity: pressed ? 0.7 : 1 }]}
                    >
                      <ChevronRight
                        size={13}
                        color={c.textMuted}
                        style={{ transform: [{ rotate: settledExpanded ? "90deg" : "0deg" }] }}
                      />
                      <Text style={[styles.settledLabel, { color: c.textMuted }]}>
                        Settled ({settledThreads.length})
                      </Text>
                    </Pressable>
                    {settledExpanded && (
                      <View style={{ gap: 4, marginTop: 4 }}>
                        {settledThreads.map((t) => (
                          <ThreadRow
                            key={t.terminalId}
                            thread={t}
                            selected={t.terminalId === currentTerminalId}
                            dim
                            onPress={() => {
                              void Haptics.selectionAsync();
                              onSelectThread(t.terminalId);
                              onClose();
                            }}
                          />
                        ))}
                      </View>
                    )}
                  </View>
                )}

                {/* Clean native "+ New agent" row (Claude Duet / X elegance, zero orange pill) */}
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

      {/* ── Minimal Aligned Footer: Switchable Devices Row + Single Settings Icon ── */}
      <View style={styles.footer}>
        <Pressable
          onPress={() => {
            void Haptics.selectionAsync();
            onClose();
            macLink().openDevicesSheet();
          }}
          hitSlop={6}
          accessibilityRole="button"
          accessibilityLabel="Switch device"
          style={({ pressed }) => [styles.macRow, { opacity: pressed ? 0.68 : 1 }]}
        >
          <View
            style={[
              styles.statusDot,
              {
                backgroundColor: isLive
                  ? c.green
                  : connection.kind === "connecting"
                    ? c.amber
                    : "transparent",
                borderColor: isLive
                  ? c.green
                  : connection.kind === "connecting"
                    ? c.amber
                    : c.textMuted,
                borderWidth: isLive || connection.kind === "connecting" ? 0 : 1.5,
              },
            ]}
          />
          <Text style={[styles.macText, { color: isLive ? c.textSecondary : c.textMuted }]} numberOfLines={1}>
            {isLive ? macLabel : `${macLabel} · ${connection.kind === "connecting" ? "Connecting" : "Away"}`}
          </Text>
          {devices.length > 1 && (
            <Text style={[styles.macText, { color: c.textMuted, flexShrink: 0 }]}>({devices.length})</Text>
          )}
          <ChevronDown size={13} color={c.textMuted} style={{ marginLeft: -2 }} />
        </Pressable>

        <Pressable
          onPress={() => {
            void Haptics.selectionAsync();
            onOpenSettings();
          }}
          hitSlop={10}
          accessibilityLabel="Settings"
          style={({ pressed }) => [
            styles.settingsBtn,
            squircle(12),
            {
              backgroundColor: pressed
                ? dark
                  ? "rgba(255,255,255,0.09)"
                  : "rgba(0,0,0,0.07)"
                : "transparent",
            },
          ]}
        >
          <Settings size={18} color={c.textSecondary} strokeWidth={1.85} />
          {updateReady && (
            <View
              style={{
                position: "absolute",
                top: 6,
                right: 6,
                width: 7,
                height: 7,
                borderRadius: 3.5,
                backgroundColor: c.green,
              }}
            />
          )}
        </Pressable>
      </View>
    </View>
  );
}

/**
 * Signature monochrome Manager Card — whisper-clean elevation (inspired by Claude Duet's
 * main channel card), zero orange tints, zero stacked badge clutter.
 */
function ManagerCard({
  thread,
  selected,
  onPress,
  onManage,
}: {
  thread: MobileThread;
  selected: boolean;
  onPress: () => void;
  onManage?: () => void;
}) {
  const { c, dark } = useTheme();
  const title = cleanManagerName(thread.name);
  const snippet = thread.lastReply
    ? stripMarkdown(thread.lastReply)
    : !thread.running
      ? "Tap to start this workdesk manager"
      : "Workdesk command & coordination";
  const needs = thread.openAsks > 0;
  const subLabel = thread.busy
    ? `${agentLabel(thread.agent)} · Working…`
    : !thread.running
      ? `${agentLabel(thread.agent)} · Tap to start`
      : agentLabel(thread.agent);

  return (
    <Pressable
      onPress={onPress}
      accessibilityRole="button"
      style={({ pressed }) => [
        styles.managerCard,
        squircle(20),
        {
          backgroundColor: selected
            ? dark
              ? "#19191d"
              : "#ffffff"
            : dark
              ? "#121215"
              : "rgba(255,255,255,0.74)",
          opacity: pressed ? 0.84 : 1,
          transform: [{ scale: pressed ? 0.985 : 1 }],
        },
        !dark && selected && styles.lightCardShadow,
      ]}
    >
      <View style={styles.managerTop}>
        <View style={styles.managerMarkWrap}>
          {thread.busy ? (
            <AgentOrbit agent={thread.agent} size={34} still={needs} tileColor={c.text} />
          ) : (
            <ManagerMark
              agent={thread.agent}
              size={30}
              ringColor={selected ? (dark ? "#18181c" : "#ffffff") : dark ? "#111114" : "#f5f5f7"}
            />
          )}
        </View>

        <View style={{ flex: 1, gap: 2 }}>
          <View style={styles.managerTitleRow}>
            <Text style={[styles.managerTitle, { color: c.text }]} numberOfLines={1}>
              {title}
            </Text>
            <View
              style={[
                styles.managerPill,
                squircle(7),
                {
                  backgroundColor: needs
                    ? c.accent
                    : dark
                      ? "rgba(255,255,255,0.08)"
                      : "rgba(0,0,0,0.06)",
                },
              ]}
            >
              <Text
                style={[
                  styles.managerPillText,
                  { color: needs ? c.accentForeground : c.textSecondary },
                ]}
              >
                {needs ? "Needs you" : "Manager"}
              </Text>
            </View>
            {onManage && (
              <Pressable
                onPress={(e) => {
                  e.stopPropagation();
                  onManage();
                }}
                hitSlop={8}
                accessibilityLabel="Manage workdesk manager"
                style={({ pressed }) => [
                  styles.manageMoreBtn,
                  squircle(8),
                  { opacity: pressed ? 0.55 : 0.78 },
                ]}
              >
                <MoreHorizontal size={15} color={c.textSecondary} />
              </Pressable>
            )}
          </View>
          <Text style={[styles.managerSub, { color: thread.busy ? c.text : c.textMuted }]} numberOfLines={1}>
            {subLabel}
          </Text>
        </View>
      </View>

      <Text style={[styles.managerSnippet, { color: c.textSecondary }]} numberOfLines={2}>
        {needs ? "Waiting for your reply…" : snippet}
      </Text>
    </Pressable>
  );
}

function HubTile({
  icon,
  label,
  count,
  badge,
  highlight = false,
  onPress,
}: {
  icon: React.ReactNode;
  label: string;
  count: number;
  badge?: number;
  highlight?: boolean;
  onPress: () => void;
}) {
  const { c, dark } = useTheme();
  return (
    <Pressable
      onPress={onPress}
      style={({ pressed }) => [
        styles.hubTile,
        squircle(16),
        {
          backgroundColor: dark ? (highlight ? "#18181c" : "#121215") : "#ffffff",
          opacity: pressed ? 0.72 : 1,
          transform: [{ scale: pressed ? 0.97 : 1 }],
        },
        !dark && styles.lightCardShadow,
      ]}
      accessibilityRole="button"
    >
      <View style={styles.hubTileTop}>
        {icon}
        {badge ? (
          <View style={[styles.hubBadge, squircle(7), { backgroundColor: c.accent }]}>
            <Text style={[styles.hubBadgeText, { color: c.accentForeground }]}>{badge}</Text>
          </View>
        ) : (
          <Text style={[styles.hubCount, { color: count > 0 ? c.textSecondary : c.textMuted }]}>
            {count}
          </Text>
        )}
      </View>
      <Text style={[styles.hubLabel, { color: c.text }]} numberOfLines={1}>
        {label}
      </Text>
    </Pressable>
  );
}

function ThreadRow({
  thread,
  selected,
  dim = false,
  onPress,
}: {
  thread: MobileThread;
  selected: boolean;
  dim?: boolean;
  onPress: () => void;
}) {
  const { c, dark } = useTheme();
  const needs = thread.openAsks > 0;
  return (
    <Pressable
      onPress={onPress}
      style={({ pressed }) => [
        styles.threadRow,
        squircle(15),
        {
          backgroundColor: selected
            ? dark
              ? "rgba(255,255,255,0.09)"
              : "rgba(0,0,0,0.065)"
            : pressed
              ? dark
                ? "rgba(255,255,255,0.05)"
                : "rgba(0,0,0,0.04)"
              : "transparent",
          opacity: dim && !selected ? 0.68 : 1,
        },
      ]}
      accessibilityRole="button"
    >
      <View style={styles.threadIcon}>
        {thread.busy ? (
          <AgentOrbit agent={thread.agent} size={24} still={needs} tileColor={c.text} />
        ) : (
          <AgentLogo agent={thread.agent} size={21} />
        )}
      </View>
      <View style={{ flex: 1, gap: 1.5 }}>
        <Text style={[styles.threadName, { color: c.text }]} numberOfLines={1}>
          {cleanManagerName(thread.name)}
        </Text>
        <Text
          style={[
            styles.threadMeta,
            { color: needs || thread.busy ? c.textSecondary : c.textMuted },
          ]}
          numberOfLines={1}
        >
          {needs
            ? "Needs your reply"
            : thread.busy
              ? thread.chat
                ? "Working…"
                : "Working in terminal"
              : !thread.chat && thread.running
                ? "Running in terminal"
                : thread.folderName || agentLabel(thread.agent)}
        </Text>
      </View>
      {needs && <View style={[styles.needsDot, { backgroundColor: c.text }]} />}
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
    paddingBottom: 24,
    gap: 14,
  },
  switcherBody: {
    paddingHorizontal: 14,
    paddingTop: 12,
    paddingBottom: 24,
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
  managerCard: {
    padding: 15,
    gap: 11,
  },
  lightCardShadow: {
    shadowColor: "#000",
    shadowOpacity: 0.06,
    shadowRadius: 12,
    shadowOffset: { width: 0, height: 4 },
  },
  managerTop: { flexDirection: "row", alignItems: "center", gap: 12 },
  managerMarkWrap: { width: 38, height: 36, alignItems: "center", justifyContent: "center" },
  managerTitleRow: { flexDirection: "row", alignItems: "center", gap: 6 },
  managerTitle: { flex: 1, fontSize: 16, fontWeight: "600", letterSpacing: -0.3 },
  managerPill: { paddingHorizontal: 7, paddingVertical: 2.5 },
  managerPillText: { fontSize: 10.5, fontWeight: "600", letterSpacing: 0.1 },
  manageMoreBtn: { width: 24, height: 24, alignItems: "center", justifyContent: "center" },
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
  hubRow: { flexDirection: "row", gap: 8 },
  hubTile: {
    flex: 1,
    paddingHorizontal: 12,
    paddingVertical: 11,
    gap: 9,
  },
  hubTileTop: { flexDirection: "row", alignItems: "center", justifyContent: "space-between" },
  hubCount: { fontSize: 13, fontWeight: "600", fontVariant: ["tabular-nums"] },
  hubBadge: { minWidth: 18, height: 18, paddingHorizontal: 5, alignItems: "center", justifyContent: "center" },
  hubBadgeText: { fontSize: 10.5, fontWeight: "700", fontVariant: ["tabular-nums"] },
  hubLabel: { fontSize: 12.5, fontWeight: "600", letterSpacing: -0.1 },
  agentsBlock: { gap: 6, marginTop: 2 },
  sectionLabel: {
    fontSize: 11,
    fontWeight: "600",
    letterSpacing: 0.7,
    paddingHorizontal: 6,
    marginBottom: 2,
  },
  threadRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 11,
    paddingHorizontal: 10,
    paddingVertical: 10,
  },
  threadIcon: { width: 26, height: 26, alignItems: "center", justifyContent: "center" },
  threadName: { fontSize: 14.5, fontWeight: "600", letterSpacing: -0.2 },
  threadMeta: { fontSize: 12 },
  needsDot: { width: 6.5, height: 6.5, borderRadius: 3.5 },
  settledToggle: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    paddingHorizontal: 8,
    paddingVertical: 6,
  },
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
  footer: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingHorizontal: 18,
    paddingTop: 10,
  },
  macRow: { flex: 1, flexDirection: "row", alignItems: "center", gap: 8, paddingRight: 10 },
  statusDot: { width: 7, height: 7, borderRadius: 3.5 },
  macText: { fontSize: 13, fontWeight: "500" },
  settingsBtn: { width: 38, height: 38, alignItems: "center", justifyContent: "center" },
});
