import { BlurView } from "expo-blur";
import * as Haptics from "expo-haptics";
import { router, type Href } from "expo-router";
import { BarChart3, ChevronDown, ChevronRight, Layers, MoreHorizontal, Settings, SquarePen, Check, Search, X } from "lucide-react-native";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ActivityIndicator, Keyboard, KeyboardAvoidingView, Linking, Modal, Platform, Pressable, ScrollView, StyleSheet, Text, TextInput, useWindowDimensions, View } from "react-native";
import { Gesture, GestureDetector } from "react-native-gesture-handler";
import Animated, { Easing, Extrapolation, interpolate, runOnJS, useAnimatedStyle, useSharedValue, withSpring, withTiming } from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { awaySummaryTotal, buildAwaySummary, formatAwaySummaryHeadline } from "../../../../../shared/away-summary";
import { isAllowedVendorCloudUrl } from "../../../../../shared/execution-target";
import type { MobileAwaySummaryItem, MobilePastSession, MobileThread, MobileWorkdesk } from "../../../../../shared/mobile-protocol";
import { describeMobileCloudExecution } from "../../chat/cloudExecutionModel";
import { reconcileThreads, useThreadInbox } from "../../chat/threadInbox";
import { isWorking, threadAge, threadStatus, type ThreadStatus } from "../../chat/threadInboxModel";
import { macLink, useLink } from "../../link/app";
import { ManagerMark } from "../AgentLogo";
import { GlassSurface, squircle } from "../Glass";
import { matchesSidebarFilter, searchSidebar, sidebarThreads, sidebarUsage, threadFolderLabel, type SidebarFilter } from "./sidebarModel";
import { DrawerSkeleton } from "../Skeleton";
import { alpha, cleanManagerName, stripMarkdown, useTheme } from "../theme";
import { artifactsInScope } from "./ScopeBottomSheet";
import { ThreadActionsSheet, type ThreadActionsTarget } from "./ThreadActionsSheet";
import { PastSessionRow, ThreadRow } from "./ThreadRow";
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
  onSelectPastSession,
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
  onSelectPastSession?: (session: MobilePastSession, workdeskId: string) => void;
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
            onSelectPastSession={
              onSelectPastSession
                ? (session, workdeskId) => {
                    onOpenChange(false);
                    onSelectPastSession(session, workdeskId);
                  }
                : undefined
            }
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
  onSelectPastSession,
  onOpenSpawn,
  onManageManager,
  onOpenArtifacts
}: {
  visible: boolean;
  currentTerminalId: string | null;
  onClose: () => void;
  onSelectThread: (terminalId: string) => void;
  onSelectPastSession?: (session: MobilePastSession, workdeskId: string) => void;
  onOpenSpawn: (workdeskId: string) => void;
  onManageManager?: (workdeskId: string) => void;
  onOpenArtifacts: (workdeskId: string) => void;
}) {
  const {
    c
  } = useTheme();
  const insets = useSafeAreaInsets();
  const workdesks = useLink(s => s.workdesks);
  const loaded = useLink(s => s.workdesksLoaded);
  const activeWorkdeskId = useLink(s => s.activeWorkdeskId);
  const macOnline = useLink(s => s.macOnline);
  const paired = useLink(s => s.paired);
  const devices = useLink(s => s.devices);
  const artifactCount = useLink(s => artifactsInScope(s.devices, s.hubScope));
  const serverAwaySummary = useLink(s => s.awaySummary);
  const pullIntents = useLink(s => s.pullIntents);
  const canPaginateHistory = useLink(s => s.macFeatures?.includes("history_pagination") ?? false);
  const pastSessionsByWorkdesk = useLink(s => s.pastSessionsByWorkdesk);
  const inbox = useThreadInbox();
  const now = useNow(visible);
  const [switcherOpen, setSwitcherOpen] = useState(false);
  const [searching, setSearching] = useState(false);
  const [query, setQuery] = useState("");
  const scrollRef = useRef<React.ComponentRef<typeof ScrollView>>(null);
  const [filter, setFilter] = useState<SidebarFilter>("all");
  const [folds, setFolds] = useState<Record<string, boolean>>({});
  const [actions, setActions] = useState<ThreadActionsTarget | null>(null);
  const [dismissedAway, setDismissedAway] = useState<string | null>(null);
  const [awayExpanded, setAwayExpanded] = useState(false);
  const activeWorkdesk = workdesks.find(w => w.workdeskId === activeWorkdeskId) ?? workdesks.find(w => w.active) ?? workdesks[0];
  const pastBucket = activeWorkdesk ? pastSessionsByWorkdesk[activeWorkdesk.workdeskId] : undefined;
  const manager = activeWorkdesk?.threads.find(t => t.terminalId === activeWorkdesk.managerId || t.isManager);
  const sections = useMemo(
    () => (activeWorkdesk ? sidebarThreads(activeWorkdesk, inbox, now, currentTerminalId, pastBucket?.entries ?? []) : null),
    [activeWorkdesk, inbox, now, currentTerminalId, pastBucket?.entries],
  );
  const results = useMemo(
    () => (activeWorkdesk && sections ? searchSidebar(activeWorkdesk, sections, query) : null),
    [activeWorkdesk, sections, query],
  );
  const usage = useMemo(() => sidebarUsage(macLink().mergedUsage({
    period: "today",
    includeQuotas: true
  })), [devices]);
  const away = useMemo(() => serverAwaySummary && awaySummaryTotal(serverAwaySummary) > 0 ? serverAwaySummary : buildAwaySummary({
    threads: workdesks.flatMap(w => w.threads),
    pullIntents,
    now
  }), [serverAwaySummary, workdesks, pullIntents, now]);
  const awayHeadline = formatAwaySummaryHeadline(away);
  const awayKey = [...away.finished, ...away.needsReview, ...away.failed].map(i => i.id).join(",");
  const onlineIds = devices.filter(d => d.online).map(d => d.macId).join(",");
  useEffect(() => {
    if (visible) macLink().loadAllUsage();
  }, [visible, onlineIds]);
  const lastLoadedPastKeyRef = useRef<string | null>(null);
  useEffect(() => {
    if (!visible) {
      lastLoadedPastKeyRef.current = null;
      return;
    }
    if (!activeWorkdesk || !canPaginateHistory || !macOnline) return;
    // Fetch/refresh once per drawer open or workdesk switch (never retry in a tight loop on error).
    const fetchKey = `${activeWorkdesk.workdeskId}`;
    if (lastLoadedPastKeyRef.current === fetchKey) return;
    lastLoadedPastKeyRef.current = fetchKey;
    macLink().loadPastSessions(activeWorkdesk.workdeskId, { reset: true });
  }, [visible, activeWorkdesk?.workdeskId, canPaginateHistory, macOnline]);
  useEffect(() => reconcileThreads(workdesks.flatMap(w => w.threads)), [workdesks]);
  useEffect(() => {
    if (!visible) {
      setSwitcherOpen(false);
      setSearching(false);
      setQuery("");
    }
  }, [visible]);
  useEffect(() => {
    setFilter("all");
  }, [activeWorkdesk?.workdeskId]);
  const openThread = (id: string) => {
    void Haptics.selectionAsync();
    Keyboard.dismiss();
    onSelectThread(id);
  };
  const openPast = (session: MobilePastSession) => {
    if (!activeWorkdesk || !onSelectPastSession) return;
    void Haptics.selectionAsync();
    Keyboard.dismiss();
    onSelectPastSession(session, activeWorkdesk.workdeskId);
  };
  const toggle = (key: string, defaultOpen = false) => {
    void Haptics.selectionAsync();
    setFolds(v => ({
      ...v,
      [key]: !(v[key] ?? defaultOpen)
    }));
  };
  const row = (t: MobileThread, settledRow = false) => <ThreadRow
    compact
    key={t.terminalId}
    thread={t}
    status={threadStatus(t, inbox)}
    now={now}
    animate={visible}
    macOnline={macOnline}
    selected={t.terminalId === currentTerminalId}
    dim={settledRow}
    folderLabel={threadFolderLabel(t, activeWorkdesk)}
    onPress={() => openThread(t.terminalId)}
    onLongPress={() => {
      void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
      setActions({
        thread: t,
        settled: settledRow,
        managerName: manager ? cleanManagerName(manager.name) : null
      });
    }} />;
  const section = (name: string, count: number, key: string, open: boolean, onPress: () => void) => <Pressable
    key={key}
    onPress={onPress}
    accessibilityRole="button"
    accessibilityLabel={`${name}, ${count}`}
    accessibilityState={{
      expanded: open
    }}
    style={nativeStyles.folderHeader}>
    <Text style={{
      color: c.textSecondary,
      fontSize: 15,
      fontWeight: "600",
      flex: 1
    }}>{name}</Text>
    <Text style={{
      color: c.textSecondary,
      fontSize: 13
    }}>{count}</Text>
    <ChevronRight
      size={15}
      color={c.textSecondary}
      style={{
        transform: [{
          rotate: open ? "90deg" : "0deg"
        }]
      }} />
  </Pressable>;
  const counts = {
    need: activeWorkdesk?.threads.filter(t => threadStatus(t, inbox) === "need").length ?? 0,
    run: activeWorkdesk?.threads.filter(t => threadStatus(t, inbox) === "run").length ?? 0
  };
  return <KeyboardAvoidingView behavior={Platform.OS === "ios" ? "padding" : "height"} style={[styles.sidebarInner, {
    paddingTop: insets.top + 12
  }]}>

    {!searching && <View style={nativeStyles.header}>

      <Pressable
        onPress={() => setSwitcherOpen(true)}
        accessibilityRole="button"
        accessibilityLabel="Switch workdesk"
        style={{
          flex: 1,
          gap: 4
        }}>

        <View style={styles.headerTitleRow}>
          <Text style={[styles.wdTitle, {
            color: c.text
          }]} numberOfLines={1}>{activeWorkdesk?.name ?? "Feynest"}</Text>
          <ChevronDown size={17} color={c.textSecondary} />
        </View>

        <View style={{
          flexDirection: "row",
          alignItems: "center",
          gap: 6
        }}>
          <View style={[styles.wdStatusDot, {
            backgroundColor: macOnline ? c.green : c.textMuted
          }]} />
          <Text style={{
            fontSize: 13,
            color: c.textSecondary
          }}>{paired?.macName ?? "Mac"}, {macOnline ? "online" : "away"}</Text>
        </View>
      </Pressable>

      <Pressable
        onPress={() => {
          onClose();
          router.push("/settings");
        }}
        style={nativeStyles.iconButton}
        accessibilityRole="button"
        accessibilityLabel="Settings">
        <Settings size={21} color={c.textSecondary} />
      </Pressable>
    </View>}

    <ScrollView
      ref={scrollRef}
      style={{
        flex: 1
      }}
      contentContainerStyle={nativeStyles.body}
      keyboardShouldPersistTaps="handled"
      keyboardDismissMode="interactive"
      showsVerticalScrollIndicator={false}>

      {!loaded ? <DrawerSkeleton /> : !activeWorkdesk ? <Text style={{
        color: c.textSecondary,
        padding: 16
      }}>{macOnline ? "Open a workdesk on your Mac to begin." : "Your Mac is away. Your workdesks will appear when it reconnects."}</Text> : searching ? <>
        {!!results?.active.length && <View>
          <Text style={[nativeStyles.resultTitle, {
            color: c.textSecondary
          }]}>Active chats · {results.active.length}</Text>
          <View style={[nativeStyles.group, {
            backgroundColor: c.surface
          }]}>
            {results.active.map(t => row(t, false))}
          </View>
        </View>}
        {(!!results?.settled.length || !!results?.past.length) && <View>
          <Text style={[nativeStyles.resultTitle, {
            color: c.textSecondary
          }]}>Settled · {(results?.settled.length ?? 0) + (results?.past.length ?? 0)}</Text>
          <View style={[nativeStyles.group, {
            backgroundColor: c.surface
          }]}>
            {results?.settled.map(t => row(t, true))}
            {results?.past.map(s => <PastSessionRow key={s.sessionKey} session={s} now={now} onPress={() => openPast(s)} />)}
          </View>
        </View>}
        {results && !results.active.length && !results.settled.length && !results.past.length && <Text accessibilityLiveRegion="polite" style={{
          color: c.textSecondary,
          padding: 16
        }}>No chats found.</Text>}
      </> : <>
        <View style={nativeStyles.tiles}>

          <Pressable
            onPress={() => onOpenArtifacts(activeWorkdesk.workdeskId)}
            accessibilityRole="button"
            accessibilityLabel={`Artifacts, ${artifactCount}`}
            style={[nativeStyles.tile, {
              backgroundColor: c.surface
            }]}>
            <View style={nativeStyles.tileTop}>
              <Layers size={21} color={c.textSecondary} />
              <Text style={{
                color: c.textSecondary
              }}>{artifactCount}</Text>
            </View>
            <Text style={{
              color: c.text,
              fontSize: 15,
              fontWeight: "600"
            }}>Artifacts</Text>
          </Pressable>

          <Pressable
            onPress={() => {
              onClose();
              router.push("/usage" as Href);
            }}
            accessibilityRole="button"
            accessibilityLabel={`Usage, five hour ${usage.label}${usage.stale ? ", cached" : ""}`}
            style={[nativeStyles.tile, {
              backgroundColor: c.surface
            }]}>
            <View style={nativeStyles.tileTop}>
              <BarChart3 size={21} color={c.textSecondary} />
              <Text style={{
                color: c.textSecondary
              }}>{usage.label}</Text>
            </View>
            <Text style={{
              color: c.text,
              fontSize: 15,
              fontWeight: "600"
            }}>Usage{usage.stale ? " · saved" : ""}</Text>
          </Pressable>
        </View>
        {manager ? <ManagerCard
          thread={manager}
          status={threadStatus(manager, inbox)}
          now={now}
          animate={visible}
          macOnline={macOnline}
          selected={manager.terminalId === currentTerminalId}
          onPress={() => openThread(manager.terminalId)}
          onManage={onManageManager ? () => onManageManager(activeWorkdesk.workdeskId) : undefined} /> : onManageManager && <Pressable
            accessibilityRole="button"
            accessibilityLabel="Assign workdesk manager"
            onPress={() => onManageManager(activeWorkdesk.workdeskId)}
            style={[nativeStyles.group, {
              backgroundColor: c.surface,
              padding: 16
            }]}>
            <Text style={{
              color: c.text
            }}>Assign manager</Text>
          </Pressable>}
        <View style={nativeStyles.filters}>
          {([["all", "All"], ["need", "Needs you"], ["run", "Working"]] as const).map(([id, label]) => <Pressable
            key={id}
            onPress={() => setFilter(v => v === id ? "all" : id)}
            accessibilityRole="button"
            accessibilityState={{
              selected: filter === id
            }}
            style={[nativeStyles.filter, {
              backgroundColor: filter === id ? c.accentSoft : "transparent"
            }]}>
            {id === "need" && counts.need > 0 && <View style={[styles.unreadDot, {
              backgroundColor: c.amber
            }]} />}
            <Text style={{
              fontSize: 13,
              fontWeight: "600",
              color: filter === id ? c.text : c.textSecondary
            }}>{label}{id !== "all" && counts[id] > 0 ? ` ${counts[id]}` : ""}</Text>
          </Pressable>)}
        </View>
        {awayHeadline && dismissedAway !== awayKey && <View style={[nativeStyles.group, {
          backgroundColor: c.surface
        }]}>
          <View style={{
            flexDirection: "row",
            alignItems: "center"
          }}>
            <Pressable
              onPress={() => setAwayExpanded(v => !v)}
              accessibilityRole="button"
              accessibilityState={{
                expanded: awayExpanded
              }}
              style={{
                flex: 1,
                padding: 12
              }}>
              <Text style={{
                color: c.text,
                fontWeight: "600"
              }}>While you were away</Text>
              <Text style={{
                color: c.textSecondary,
                fontSize: 13
              }}>{awayHeadline}</Text>
            </Pressable>
            <Pressable
              onPress={() => setDismissedAway(awayKey)}
              style={nativeStyles.iconButton}
              accessibilityRole="button"
              accessibilityLabel="Dismiss away summary">
              <X size={16} color={c.textSecondary} />
            </Pressable>
          </View>
          {awayExpanded && [...away.needsReview, ...away.failed, ...away.finished].map(item => <View key={item.id} style={{
            padding: 12,
            gap: 4
          }}>
            <Pressable onPress={() => openThread(item.terminalId)}>
              <Text style={{
                color: c.text
              }}>{item.title}</Text>
              <Text style={{
                color: c.textSecondary,
                fontSize: 13
              }}>{item.detail}</Text>
            </Pressable>
            {item.browserUrl && item.openInBrowserRecommended && isAllowedVendorCloudUrl(item.browserUrl) && <Pressable accessibilityRole="link" onPress={() => void Linking.openURL(item.browserUrl!).catch(() => macLink().showNotice("Couldn't open that page in the browser."))}>
              <Text style={{
                color: c.textSecondary
              }}>{item.browserLabel ?? "Open in browser"}</Text>
            </Pressable>}
          </View>)}
        </View>}
        {(() => {
          if (!sections) return null;
          const active = sections.active.filter(t => matchesSidebarFilter(t, filter, inbox));
          const terminals = sections.terminals.filter(t => matchesSidebarFilter(t, filter, inbox));
          const settledLive = sections.settled.filter(t => matchesSidebarFilter(t, filter, inbox));
          const pastVisible = filter === "all" ? sections.past : [];
          const pastTotal = filter === "all" ? Math.max(pastVisible.length, pastBucket?.total ?? 0) : 0;
          const settledCount = settledLive.length + pastTotal;
          const remainingPast = Math.max(0, (pastBucket?.total ?? 0) - (pastBucket?.entries.length ?? 0));
          const totalVisible = active.length + terminals.length + settledLive.length + pastVisible.length;

          if (filter !== "all" && totalVisible === 0) {
            return <Text style={{
              padding: 12,
              color: c.textSecondary
            }}>{filter === "need" ? "Nothing waiting for you." : "No threads working right now."}</Text>;
          }

          const terminalsKey = `${activeWorkdesk.workdeskId}:terminals:${filter}`;
          const terminalsOpen = folds[terminalsKey] ?? filter !== "all";
          const settledKey = `${activeWorkdesk.workdeskId}:settled:${filter}`;
          const settledOpen = folds[settledKey] ?? filter !== "all";

          return <>
            {active.length > 0 ? (
              <View style={[nativeStyles.group, { backgroundColor: c.surface }]}>
                {active.map(t => row(t, false))}
              </View>
            ) : filter === "all" && terminals.length === 0 && settledCount === 0 && !pastBucket?.loading ? (
              <View style={[nativeStyles.group, { backgroundColor: c.surface }]}>
                <Text style={{ padding: 16, color: c.textSecondary, fontSize: 13 }}>No threads yet</Text>
              </View>
            ) : null}

            {terminals.length > 0 && (
              <View>
                {section("Terminals", terminals.length, terminalsKey, terminalsOpen, () => toggle(terminalsKey, filter !== "all"))}
                {terminalsOpen && (
                  <View style={[nativeStyles.group, { backgroundColor: c.surface }]}>
                    {terminals.map(t => row(t, false))}
                  </View>
                )}
              </View>
            )}

            {(settledCount > 0 || (filter === "all" && (pastBucket?.loading || !!pastBucket?.error))) && (
              <View>
                {section("Settled", settledCount, settledKey, settledOpen, () => {
                  const nextOpen = !(folds[settledKey] ?? filter !== "all");
                  toggle(settledKey, filter !== "all");
                  if (nextOpen && canPaginateHistory && macOnline && !pastBucket?.loaded && !pastBucket?.loading && !pastBucket?.error) {
                    macLink().loadPastSessions(activeWorkdesk.workdeskId, { reset: true });
                  }
                })}
                {settledOpen && (
                  <View style={[nativeStyles.group, { backgroundColor: c.surface }]}>
                    {settledLive.map(t => row(t, true))}
                    {pastVisible.map(s => (
                      <PastSessionRow
                        key={s.sessionKey}
                        session={s}
                        now={now}
                        onPress={() => openPast(s)}
                      />
                    ))}
                    {filter === "all" && pastBucket?.loading && pastVisible.length === 0 && (
                      <View style={nativeStyles.loadMoreRow}>
                        <ActivityIndicator size="small" color={c.textSecondary} />
                        <Text style={{ color: c.textSecondary, fontSize: 13 }}>Loading earlier threads…</Text>
                      </View>
                    )}
                    {filter === "all" && pastBucket?.error && !pastBucket.loading && (
                      <Pressable
                        disabled={!macOnline}
                        onPress={() => {
                          void Haptics.selectionAsync();
                          macLink().loadPastSessions(activeWorkdesk.workdeskId, { reset: pastVisible.length === 0 });
                        }}
                        accessibilityRole="button"
                        accessibilityLabel="Retry loading earlier threads"
                        style={({ pressed }) => [
                          nativeStyles.loadMoreRow,
                          {
                            borderTopWidth: settledLive.length > 0 || pastVisible.length > 0 ? StyleSheet.hairlineWidth : 0,
                            borderTopColor: c.borderSubtle,
                            backgroundColor: pressed ? c.accentSoft : "transparent",
                            opacity: !macOnline ? 0.45 : 1,
                          },
                        ]}
                      >
                        <Text style={{ color: c.textSecondary, fontSize: 13 }} numberOfLines={1}>
                          Couldn't load earlier threads · Try again
                        </Text>
                      </Pressable>
                    )}
                    {filter === "all" && pastBucket?.hasMore && (
                      <Pressable
                        disabled={pastBucket.loading || !macOnline}
                        onPress={() => {
                          void Haptics.selectionAsync();
                          macLink().loadPastSessions(activeWorkdesk.workdeskId);
                        }}
                        accessibilityRole="button"
                        accessibilityLabel={remainingPast > 0 ? `Show more, ${remainingPast} earlier` : "Show more earlier threads"}
                        style={({ pressed }) => [
                          nativeStyles.loadMoreRow,
                          {
                            borderTopWidth: StyleSheet.hairlineWidth,
                            borderTopColor: c.borderSubtle,
                            backgroundColor: pressed ? c.accentSoft : "transparent",
                            opacity: !macOnline ? 0.45 : 1,
                          },
                        ]}
                      >
                        {pastBucket.loading ? (
                          <ActivityIndicator size="small" color={c.textSecondary} />
                        ) : (
                          <Text style={{ color: c.textSecondary, fontSize: 13.5, fontWeight: "500" }}>
                            {remainingPast > 0 ? `Show more (${remainingPast} earlier)` : "Show more"}
                          </Text>
                        )}
                      </Pressable>
                    )}
                  </View>
                )}
              </View>
            )}
          </>;
        })()}
      </>}
    </ScrollView>

    <View style={[nativeStyles.thumbBar, {
      paddingBottom: searching ? 8 : Math.max(insets.bottom, 14)
    }]}>

      <GlassSurface radius={24} style={{
        flex: 1
      }}>
        <View style={nativeStyles.searchPill}>
          <Search size={18} color={c.textSecondary} />
          {searching ? <TextInput
            autoFocus
            value={query}
            onChangeText={setQuery}
            placeholder="Search chats"
            placeholderTextColor={c.textSecondary}
            accessibilityLabel="Search chats"
            autoCorrect={false}
            returnKeyType="search"
            style={{
              flex: 1,
              color: c.text,
              fontSize: 16,
              padding: 0
            }} /> : <Pressable
              accessibilityRole="button"
              accessibilityLabel="Search chats"
              style={{
                flex: 1,
                paddingVertical: 12
              }}
              onPress={() => setSearching(true)}>
            <Text style={{
              color: c.textSecondary,
              fontSize: 16
            }}>Search chats</Text>
          </Pressable>}
          {searching && query.length > 0 && <Pressable
            onPress={() => setQuery("")}
            hitSlop={8}
            accessibilityRole="button"
            accessibilityLabel="Clear search">
            <X size={16} color={c.textSecondary} />
          </Pressable>}
        </View>
      </GlassSurface>

      {searching ? <Pressable
        style={{
          justifyContent: "center",
          minHeight: 48
        }}
        onPress={() => {
          setSearching(false);
          setQuery("");
          Keyboard.dismiss();
        }}
        accessibilityRole="button">
        <Text style={{
          color: c.text,
          fontSize: 15
        }}>Cancel</Text>
      </Pressable> : <Pressable
        disabled={!activeWorkdesk}
        onPress={() => {
          if (activeWorkdesk) onOpenSpawn(activeWorkdesk.workdeskId);
        }}
        accessibilityRole="button"
        accessibilityLabel="New thread">
        <GlassSurface radius={24} style={nativeStyles.compose}>
          <SquarePen size={21} color={c.text} />
        </GlassSurface>
      </Pressable>}
    </View>

    <WorkdeskSwitcherPopover
      visible={switcherOpen}
      workdesks={workdesks}
      activeWorkdeskId={activeWorkdesk?.workdeskId ?? null}
      macOnline={macOnline}
      macName={paired?.macName ?? "Mac"}
      onSelect={(workdeskId) => {
        void Haptics.selectionAsync();
        macLink().selectWorkdesk(workdeskId);
        setSwitcherOpen(false);
      }}
      onClose={() => setSwitcherOpen(false)}
    />

    <ThreadActionsSheet
      target={actions}
      onClose={() => setActions(null)}
      onOpen={openThread} />
  </KeyboardAvoidingView>;
}
const nativeStyles = StyleSheet.create({
  header: {
    flexDirection: "row",
    alignItems: "center",
    paddingHorizontal: 20,
    paddingBottom: 14,
    gap: 8
  },
  iconButton: {
    width: 44,
    height: 44,
    alignItems: "center",
    justifyContent: "center"
  },
  body: {
    paddingHorizontal: 14,
    paddingBottom: 16,
    gap: 10
  },
  tiles: {
    flexDirection: "row",
    gap: 10
  },
  tile: {
    flex: 1,
    padding: 14,
    gap: 10,
    borderRadius: 20,
    borderCurve: "continuous"
  },
  tileTop: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center"
  },
  group: {
    borderRadius: 20,
    borderCurve: "continuous",
    overflow: "hidden"
  },
  filters: {
    flexDirection: "row",
    alignItems: "center",
    gap: 2,
    paddingTop: 4
  },
  filter: {
    minHeight: 36,
    paddingHorizontal: 10,
    borderRadius: 18,
    flexDirection: "row",
    alignItems: "center",
    gap: 5
  },
  folderHeader: {
    minHeight: 44,
    paddingHorizontal: 12,
    flexDirection: "row",
    alignItems: "center",
    gap: 10
  },
  thumbBar: {
    paddingTop: 8,
    paddingHorizontal: 14,
    flexDirection: "row",
    alignItems: "center",
    gap: 10
  },
  searchPill: {
    minHeight: 48,
    flexDirection: "row",
    alignItems: "center",
    paddingHorizontal: 16,
    gap: 8
  },
  compose: {
    width: 48,
    height: 48,
    justifyContent: "center",
    alignItems: "center"
  },
  resultTitle: {
    fontSize: 13,
    fontWeight: "600",
    padding: 12
  },
  loadMoreRow: {
    minHeight: 44,
    paddingHorizontal: 14,
    paddingVertical: 10,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 8
  }
});

/**
 * Native iOS top-anchored workdesk switcher popover with a full-screen blurred
 * backdrop, matching the long-press blur feel when switching workdesks.
 */
function WorkdeskSwitcherPopover({
  visible,
  workdesks,
  activeWorkdeskId,
  macOnline,
  macName,
  onSelect,
  onClose,
}: {
  visible: boolean;
  workdesks: readonly MobileWorkdesk[];
  activeWorkdeskId: string | null;
  macOnline: boolean;
  macName: string;
  onSelect: (workdeskId: string) => void;
  onClose: () => void;
}) {
  if (!visible) return null;
  return (
    <WorkdeskSwitcherFrame
      workdesks={workdesks}
      activeWorkdeskId={activeWorkdeskId}
      macOnline={macOnline}
      macName={macName}
      onSelect={onSelect}
      onClose={onClose}
    />
  );
}

function WorkdeskSwitcherFrame({
  workdesks,
  activeWorkdeskId,
  macOnline,
  macName,
  onSelect,
  onClose,
}: {
  workdesks: readonly MobileWorkdesk[];
  activeWorkdeskId: string | null;
  macOnline: boolean;
  macName: string;
  onSelect: (workdeskId: string) => void;
  onClose: () => void;
}) {
  const { c, dark } = useTheme();
  const insets = useSafeAreaInsets();
  const { width: windowWidth, height: windowHeight } = useWindowDimensions();
  const shown = useSharedValue(0);
  const closing = useRef(false);

  useEffect(() => {
    shown.value = withSpring(1, { damping: 28, stiffness: 360, mass: 0.85 });
  }, [shown]);

  const dismiss = useCallback(
    (then?: () => void) => {
      if (closing.current) return;
      closing.current = true;
      const finish = () => {
        onClose();
        then?.();
      };
      shown.value = withTiming(0, { duration: 160, easing: Easing.in(Easing.quad) }, () => runOnJS(finish)());
    },
    [onClose, shown],
  );

  const backdropStyle = useAnimatedStyle(() => ({
    opacity: Math.min(1, shown.value),
  }));

  const menuStyle = useAnimatedStyle(() => ({
    opacity: interpolate(shown.value, [0, 0.5, 1], [0, 0.9, 1], Extrapolation.CLAMP),
    transform: [
      { translateY: interpolate(shown.value, [0, 1], [-10, 0]) },
      { scale: interpolate(shown.value, [0, 1], [0.95, 1]) },
    ],
  }));

  const menuWidth = Math.min(296, windowWidth - 32);
  const menuTop = insets.top + 68;
  const maxListHeight = Math.max(200, Math.min(windowHeight * 0.54, windowHeight - menuTop - insets.bottom - 96));
  const glassTint = alpha(c.surfaceElevated, dark ? 0.52 : 0.62);

  return (
    <Modal visible transparent animationType="none" statusBarTranslucent onRequestClose={() => dismiss()}>
      <Animated.View style={[StyleSheet.absoluteFill, backdropStyle]}>
        <BlurView intensity={dark ? 38 : 48} tint={dark ? "dark" : "light"} style={StyleSheet.absoluteFill} />
        <View
          pointerEvents="none"
          style={[StyleSheet.absoluteFill, { backgroundColor: dark ? "rgba(0,0,0,0.40)" : "rgba(0,0,0,0.16)" }]}
        />
        <Pressable
          style={StyleSheet.absoluteFill}
          onPress={() => dismiss()}
          accessibilityRole="button"
          accessibilityLabel="Close workdesk switcher"
        />
      </Animated.View>

      <Animated.View
        pointerEvents="box-none"
        style={[switcherStyles.anchor, { top: menuTop, left: 16, width: menuWidth }, menuStyle]}
        accessibilityViewIsModal
      >
        <GlassSurface radius={20} effect="regular" style={[switcherStyles.card, { borderColor: c.border }]}>
          <View pointerEvents="none" style={[StyleSheet.absoluteFill, { backgroundColor: glassTint }]} />
          <ScrollView style={{ maxHeight: maxListHeight }} showsVerticalScrollIndicator={false}>
            {workdesks.map((wd, idx) => {
              const selected = wd.workdeskId === activeWorkdeskId;
              const workingCount = wd.threads.filter(isWorking).length;
              return (
                <Pressable
                  key={wd.workdeskId}
                  onPress={() => dismiss(() => onSelect(wd.workdeskId))}
                  accessibilityRole="button"
                  accessibilityState={{ selected }}
                  style={({ pressed }) => [
                    switcherStyles.row,
                    idx > 0 && { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: c.borderSubtle },
                    { backgroundColor: pressed ? c.accentSoft : "transparent" },
                  ]}
                >
                  <View style={switcherStyles.checkSlot}>
                    {selected && <Check size={17} color={c.text} strokeWidth={2.2} />}
                  </View>
                  <View style={switcherStyles.rowBody}>
                    <Text style={[switcherStyles.rowTitle, { color: c.text }]} numberOfLines={1}>
                      {wd.name}
                    </Text>
                    <Text style={[switcherStyles.rowSub, { color: c.textSecondary }]} numberOfLines={1}>
                      {workingCount > 0 ? `${workingCount} working` : "Quiet"}
                    </Text>
                  </View>
                  {wd.openAsks > 0 && (
                    <View style={switcherStyles.waitingPill}>
                      <Text style={[switcherStyles.waitingCount, { color: c.text }]}>{wd.openAsks}</Text>
                      <View style={[styles.unreadDot, { backgroundColor: c.amber }]} />
                    </View>
                  )}
                </Pressable>
              );
            })}
          </ScrollView>
          <View style={[switcherStyles.footer, { borderTopColor: c.borderSubtle }]}>
            <View style={[styles.wdStatusDot, { backgroundColor: macOnline ? c.green : c.textMuted }]} />
            <Text style={[switcherStyles.footerText, { color: c.textSecondary }]} numberOfLines={1}>
              {macOnline ? "Connected to" : "Away from"} {macName}
            </Text>
          </View>
        </GlassSurface>
      </Animated.View>
    </Modal>
  );
}

const switcherStyles = StyleSheet.create({
  anchor: {
    position: "absolute",
  },
  card: {
    borderWidth: StyleSheet.hairlineWidth,
    overflow: "hidden",
  },
  row: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    minHeight: 54,
    paddingHorizontal: 14,
    paddingVertical: 10,
  },
  checkSlot: {
    width: 20,
    alignItems: "center",
    justifyContent: "center",
  },
  rowBody: {
    flex: 1,
    gap: 1.5,
  },
  rowTitle: {
    fontSize: 15.5,
    fontWeight: "600",
    letterSpacing: -0.25,
  },
  rowSub: {
    fontSize: 12.5,
  },
  waitingPill: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
  },
  waitingCount: {
    fontSize: 13,
    fontWeight: "600",
    fontVariant: ["tabular-nums"],
  },
  footer: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    paddingHorizontal: 16,
    paddingVertical: 11,
    borderTopWidth: StyleSheet.hairlineWidth,
  },
  footerText: {
    fontSize: 12.5,
  },
});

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
  onManage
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
  const {
    c
  } = useTheme();
  const surface = selected ? c.surfaceElevated : c.surface;
  const age = threadAge(thread.lastAt, now);
  const cloud = describeMobileCloudExecution(thread.execution, {
    macOnline,
    now
  });
  const reply = thread.lastReply ? stripMarkdown(thread.lastReply) : "";
  const preview = cloud ? reply ? `${cloud.confirmedLabel} · ${reply}` : cloud.confirmedLabel : reply || (status === "need" ? "Waiting for your reply" : thread.running ? "Ready when you are" : "Tap to start this workdesk's manager");
  const managerWorking = cloud ? cloud.isConfirmedLiveWorking : isWorking(thread);
  return <Pressable
    onPress={onPress}
    accessibilityRole="button"
    accessibilityLabel={`Manager, ${preview}`}
    style={({
      pressed
    }) => [styles.managerCard, squircle(20), {
      backgroundColor: surface,
      opacity: pressed ? 0.75 : 1
    }]}>

    <View style={styles.managerTop}>

      <ManagerMark
        agent={thread.agent}
        size={34}
        ringColor={surface} />

      <View style={{
        flex: 1,
        gap: 4
      }}>

        <View style={styles.managerTitleRow}>
          <Text style={[styles.managerTitle, {
            color: c.text
          }]} numberOfLines={1}>Manager</Text>
          {status === "unread" && <View style={[styles.unreadDot, {
            backgroundColor: c.blue
          }]} />}
          {status === "need" && <View style={[styles.unreadDot, {
            backgroundColor: c.amber
          }]} />}
          {!!age && <Text style={[styles.managerAge, {
            color: c.textSecondary
          }]}>{age}</Text>}
        </View>

        <Text style={{
          color: status === "need" ? c.amberInk : c.textSecondary,
          fontSize: 14,
          lineHeight: 19
        }} numberOfLines={1}>{managerWorking ? "Working · " : ""}{preview}</Text>
      </View>

      {onManage && <Pressable
        onPress={e => {
          e.stopPropagation();
          onManage();
        }}
        accessibilityRole="button"
        accessibilityLabel="Manage workdesk manager"
        style={{
          width: 32,
          height: 44,
          alignItems: "center",
          justifyContent: "center"
        }}>
        <MoreHorizontal size={18} color={c.textSecondary} />
      </Pressable>}
    </View>
  </Pressable>;
}
const styles = StyleSheet.create({
  shell: {
    flex: 1,
    overflow: "hidden"
  },
  sidebarSlot: {
    position: "absolute",
    top: 0,
    bottom: 0,
    left: 0,
    zIndex: 1
  },
  mainSlot: {
    flex: 1,
    zIndex: 2,
    overflow: "hidden",
    shadowColor: "#000",
    shadowOpacity: 0.36,
    shadowRadius: 24,
    shadowOffset: {
      width: -6,
      height: 0
    }
  },
  chatScrim: {
    position: "absolute",
    top: 0,
    right: 0,
    bottom: 0,
    left: 0,
    zIndex: 40
  },
  sidebarInner: {
    flex: 1
  },
  headerTitleRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6
  },
  wdTitle: {
    fontSize: 23,
    fontWeight: "700",
    letterSpacing: -0.55,
    flexShrink: 1
  },
  wdStatusDot: {
    width: 6,
    height: 6,
    borderRadius: 3
  },
  unreadDot: {
    width: 7,
    height: 7,
    borderRadius: 4
  },
  managerCard: {
    paddingHorizontal: 14,
    paddingVertical: 10
  },
  managerTop: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12
  },
  managerTitleRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 7
  },
  managerTitle: {
    flex: 1,
    fontSize: 16,
    fontWeight: "600"
  },
  managerAge: {
    fontSize: 12,
    fontVariant: ["tabular-nums"]
  }
});
