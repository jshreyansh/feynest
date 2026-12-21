import * as Clipboard from "expo-clipboard";
import * as Haptics from "expo-haptics";
import { router, useLocalSearchParams } from "expo-router";
import { ArrowDown, Check, Copy, PanelLeft, RotateCw, Trash2 } from "lucide-react-native";
import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { FlatList, Keyboard, Pressable, StyleSheet, Text, useWindowDimensions, View } from "react-native";
import { Gesture, GestureDetector } from "react-native-gesture-handler";
import { KeyboardAvoidingView, useReanimatedKeyboardAnimation } from "react-native-keyboard-controller";
import Animated, {
  Extrapolation,
  interpolate,
  runOnJS,
  useAnimatedScrollHandler,
  useAnimatedStyle,
  useSharedValue,
} from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import Svg, { Defs, LinearGradient, Rect, Stop } from "react-native-svg";
import { liveStatus, phoneMessages, type PhoneMessage, type WorkSummary } from "../../chat/phoneThread";
import { macLink, useLink } from "../../link/app";
import type { ChatView, OutPicture } from "../../link/macLink";
import { AgentOrb, DeliveryReceipt, ExpandableUserText, ThinkingPill, TypingDots } from "../../ui/ChatMotion";
import { GlassSurface, squircle } from "../../ui/Glass";
import { Markdown } from "../../ui/Markdown";
import { Notice } from "../../ui/Notice";
import { ChatSkeleton } from "../../ui/Skeleton";
import { AgentContextSheet } from "../../ui/chat/AgentContextSheet";
import { Composer } from "../../ui/chat/Composer";
import { Dock, type TrayMode } from "../../ui/chat/Dock";
import { Picture } from "../../ui/chat/Picture";
import { WorkRow } from "../../ui/chat/Work";
import { cleanManagerName, type, useTheme } from "../../ui/theme";
import { SpawnAgentSheet } from "../../ui/workdesk/SpawnAgentSheet";
import { WorkdeskPushDrawer, type WorkdeskHubTab } from "../../ui/workdesk/WorkdeskDrawer";
import { WorkdeskHubSheet } from "../../ui/workdesk/WorkdeskHubSheets";

const EMPTY: ChatView = { messages: [], running: false, asks: [], activity: null, pending: [], loaded: false };

interface ListEntry {
  message: PhoneMessage;
  timestamp: string | null;
  receipt: "sending" | "waiting" | "sent" | "seen" | null;
}

/**
 * Pure-chat multi-agent experience (Feynest Mobile v2):
 * - Top-left: Liquid Glass squircle button opening the Workdesk & Threads drawer
 *   (with a live amber micro-badge whenever another thread needs you)
 * - Top-center: Reactive Apple HIG AgentOrb (touch spring, hold Dynamic Peek, tap Agent Context Sheet)
 * - Top-right: Clean (zero duplicate Settings or Steps buttons)
 * - Smooth shimmer ChatSkeleton while hydrating (never blank or plain "Loading...")
 */
export default function ChatScreen() {
  const { id, voice, openDrawer, openHub, openTray } = useLocalSearchParams<{
    id: string;
    voice?: string;
    openDrawer?: string;
    openHub?: string;
    openTray?: string;
  }>();
  const terminalId = String(id);
  const { c } = useTheme();
  const insets = useSafeAreaInsets();
  const { height: windowHeight } = useWindowDimensions();
  const link = macLink();
  const chat = useLink((s) => s.chats[terminalId]) ?? EMPTY;
  const workdesks = useLink((s) => s.workdesks);
  const managers = useLink((s) => s.managers);
  const macOnline = useLink((s) => s.macOnline);
  const connection = useLink((s) => s.connection);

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
          running: m.running,
          busy: m.busy,
          openAsks: m.openAsks,
        },
        workdesk: null,
      };
    }
    return { thread: null, workdesk: null };
  }, [workdesks, managers, terminalId]);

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
  const [spawnWorkdeskId, setSpawnWorkdeskId] = useState<string | null>(null);
  const [hubState, setHubState] = useState<{ workdeskId: string; tab: WorkdeskHubTab; taskId?: string | null } | null>(null);
  const [trayMode, setTrayMode] = useState<TrayMode>("closed");
  const [composerFocused, setComposerFocused] = useState(false);
  const [askInputFocused, setAskInputFocused] = useState(false);
  const seenAskKeyRef = useRef<string | null>(null);
  const prevTerminalIdRef = useRef(terminalId);

  const hasActivity =
    !!chat.activity &&
    (chat.activity.jobs.length > 0 || (chat.activity.plan?.length ?? 0) > 0 || chat.activity.tasks.length > 0);
  const firstAsk = chat.asks[0];
  const activeAskKey = firstAsk ? `${firstAsk.terminalId}:${firstAsk.requestId}` : null;

  // Only reset drawer/modals/tray when navigating to a DIFFERENT thread — NEVER on workdesk refreshes.
  useEffect(() => {
    if (prevTerminalIdRef.current !== terminalId) {
      prevTerminalIdRef.current = terminalId;
      seenAskKeyRef.current = null;
      setDrawerOpen(false);
      setHubState(null);
      setContextOpen(false);
      setSpawnWorkdeskId(null);
      setTrayMode("closed");
      setComposerFocused(false);
      setAskInputFocused(false);
    }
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
      if (!composerFocused) {
        setTrayMode("ask");
      } else {
        void Haptics.selectionAsync();
      }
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
    if (openHub === "tasks" || openHub === "artifacts" || openHub === "notes") {
      const wdId = threadInfo.thread?.workdeskId ?? workdesks[0]?.workdeskId;
      if (wdId) setHubState({ workdeskId: wdId, tab: openHub });
    }
    if (openTray === "activity") setTrayMode("activity");
    else if (openTray === "ask") setTrayMode("ask");
    else if (openTray === "closed") setTrayMode("closed");
    // Only react to explicit dev-preview URL params.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [openDrawer, openHub, openTray]);

  const messages = useMemo(() => phoneMessages(chat), [chat]);
  const status = useMemo(() => liveStatus(chat), [chat]);
  const liveWork = useMemo(() => lastWork(messages), [messages]);

  const entries = useMemo<ListEntry[]>(() => {
    let lastUserIdx = -1;
    for (let i = messages.length - 1; i >= 0; i--) {
      if (messages[i].role === "user") {
        lastUserIdx = i;
        break;
      }
    }
    const ordered: ListEntry[] = messages.map((m, i) => {
      const prev = i > 0 ? messages[i - 1] : null;
      const timestamp = timestampDivider(m.createdAt, prev?.createdAt);
      let receipt: ListEntry["receipt"] = null;
      if (i === lastUserIdx && m.role === "user") {
        const pending = m.metadata?.custom.pending;
        if (pending === "sending") receipt = "sending";
        else if (pending === "waiting") receipt = "waiting";
        else if (pending === "sent") receipt = "sent";
        else if (pending !== "failed") receipt = i === messages.length - 1 ? "sent" : "seen";
      }
      return { message: m, timestamp, receipt };
    });
    return ordered.reverse();
  }, [messages]);

  const list = useRef<FlatList<ListEntry> | null>(null);
  const scrollY = useSharedValue(0);
  const awayShared = useSharedValue(false);
  const [away, setAway] = useState(false);

  const onScroll = useAnimatedScrollHandler({
    onScroll: (event) => {
      const y = Math.max(0, event.contentOffset.y);
      scrollY.value = y;
      const next = y > 130;
      if (next !== awayShared.value) {
        awayShared.value = next;
        runOnJS(setAway)(next);
      }
    },
  });

  const downOrbStyle = useAnimatedStyle(() => {
    const p = interpolate(scrollY.value, [70, 170], [0, 1], Extrapolation.CLAMP);
    return {
      opacity: p,
      transform: [{ translateY: (1 - p) * 14 }, { scale: 0.86 + p * 0.14 }],
    };
  });

  const centerOrbScrollStyle = useAnimatedStyle(() => {
    const scale = interpolate(scrollY.value, [0, 220], [1, 0.93], Extrapolation.CLAMP);
    return { transform: [{ scale }] };
  });

  const scrollToLatest = useCallback(() => {
    void Haptics.selectionAsync();
    list.current?.scrollToOffset({ offset: 0, animated: true });
  }, []);

  const send = useCallback(
    (text: string, pictures: OutPicture[]) => {
      const ok = link.say(terminalId, text, "typed", pictures);
      if (ok) requestAnimationFrame(() => list.current?.scrollToOffset({ offset: 0, animated: true }));
      return ok;
    },
    [link, terminalId],
  );

  const onStop = useCallback(() => link.stop(terminalId), [link, terminalId]);
  const onNotice = useCallback((w: string) => link.showNotice(w), [link]);

  const keyExtractor = useCallback((item: ListEntry) => item.message.id, []);
  const renderItem = useCallback(
    ({ item }: { item: ListEntry }) => (
      <View style={{ gap: 10 }}>
        {item.timestamp && <Text style={[styles.timestamp, { color: c.textMuted }]}>{item.timestamp}</Text>}
        {item.message.role === "user" ? (
          <UserRow message={item.message} terminalId={terminalId} receipt={item.receipt} />
        ) : (
          <AssistantRow message={item.message} terminalId={terminalId} />
        )}
      </View>
    ),
    [terminalId, c.textMuted],
  );

  const thread = threadInfo.thread;
  const name = thread ? cleanManagerName(thread.name) : "Manager";
  const agent = thread?.chat === false ? "terminal" : (thread?.agent ?? "terminal");
  const isManager = thread ? thread.isManager : true;
  const canWrite = thread ? thread.chat : true;
  const isWorking = chat.running || (!!status && !status.waiting);
  const isWaiting = !!status?.waiting;

  const latestMsg = messages.at(-1);
  const hasLiveReplyText =
    latestMsg?.role === "assistant" &&
    latestMsg.status?.type === "running" &&
    latestMsg.content.some((p) => p.type === "text" && p.text.trim().length > 0);
  const showTypingDots =
    !isWaiting &&
    chat.running &&
    latestMsg?.role === "assistant" &&
    latestMsg.status?.type === "running" &&
    !hasLiveReplyText &&
    !latestMsg.content.some((p) => p.type === "data-work");

  const { progress: kbProgress } = useReanimatedKeyboardAnimation();
  const bottomSafe = Math.max(insets.bottom, 10);
  const bottomBarStyle = useAnimatedStyle(() => ({
    paddingBottom: interpolate(kbProgress.value, [0, 1], [bottomSafe, 8], Extrapolation.CLAMP),
  }));

  const headerTop = insets.top + 6;
  const headerClearance = headerTop + (away && (isWorking || isWaiting) ? 94 : 74);

  const composerHidden = askInputFocused && trayMode === "ask";
  const bottomReserve = keyboardOpen ? keyboardHeight : Math.max(insets.bottom, 10);
  const composerReserve = composerHidden ? 8 : 66;
  const availableAboveDock = windowHeight - bottomReserve - headerClearance - composerReserve;
  const maxTrayHeight = Math.max(156, Math.min(keyboardOpen ? 268 : 360, Math.round(availableAboveDock * 0.78)));

  const handleChatAreaTap = useCallback(() => {
    if (askInputFocused && keyboardOpen) {
      // Dismiss keypad first so the user can review options or tap Send without losing the Question card.
      Keyboard.dismiss();
      return;
    }
    if (keyboardOpen) {
      Keyboard.dismiss();
    }
    if (trayMode !== "closed") {
      void Haptics.selectionAsync();
      setTrayMode("closed");
    }
  }, [askInputFocused, keyboardOpen, trayMode]);

  // Tap outside on the chat surface dismisses the keyboard / folds an open tray without blocking scrolling.
  const chatOutsideTap = useMemo(
    () =>
      Gesture.Tap()
        .enabled(trayMode !== "closed" || keyboardOpen)
        .maxDistance(8)
        .onEnd((_e, success) => {
          if (success) runOnJS(handleChatAreaTap)();
        }),
    [trayMode, keyboardOpen, handleChatAreaTap],
  );

  const onComposerFocusChange = useCallback(
    (focused: boolean) => {
      setComposerFocused(focused);
      if (focused && trayMode !== "closed") {
        setTrayMode("closed");
      }
    },
    [trayMode],
  );

  return (
    <WorkdeskPushDrawer
      open={drawerOpen}
      currentTerminalId={terminalId}
      onOpenChange={setDrawerOpen}
      onSelectThread={(nextId) => {
        if (nextId !== terminalId) {
          router.replace({ pathname: "/chat/[id]", params: { id: nextId } });
        }
      }}
      onOpenSpawn={(wdId) => setSpawnWorkdeskId(wdId)}
      onOpenHub={(wdId, tab) => setHubState({ workdeskId: wdId, tab })}
      onOpenSettings={() => router.push("/settings")}
    >
      <KeyboardAvoidingView behavior="padding" style={[styles.screen, { backgroundColor: c.bg }]}>
      <View style={{ flex: 1 }}>
        <GestureDetector gesture={chatOutsideTap}>
          <View style={{ flex: 1 }}>
            {chat.loaded || entries.length > 0 ? (
              <Animated.FlatList
                ref={list}
                data={entries}
                inverted
                keyExtractor={keyExtractor}
                renderItem={renderItem}
                style={{ flex: 1 }}
                contentContainerStyle={{ paddingHorizontal: 14, paddingTop: 18, paddingBottom: headerClearance, gap: 16 }}
                keyboardDismissMode="interactive"
                keyboardShouldPersistTaps="handled"
                onScroll={onScroll}
                onScrollBeginDrag={() => {
                  if (trayMode === "activity") setTrayMode("closed");
                }}
                scrollEventThrottle={16}
                initialNumToRender={8}
                maxToRenderPerBatch={6}
                windowSize={7}
                maintainVisibleContentPosition={{ minIndexForVisible: 0, autoscrollToTopThreshold: 80 }}
                ListHeaderComponent={
                  status || showTypingDots ? (
                    <View style={styles.liveFooter}>
                      {showTypingDots ? (
                        <TypingDots />
                      ) : status ? (
                        <ThinkingPill
                          label={hasLiveReplyText ? "Working on it" : status.label}
                          waiting={status.waiting}
                          onPress={() => setContextOpen(true)}
                        />
                      ) : null}
                    </View>
                  ) : undefined
                }
              />
            ) : connection.kind === "live" || connection.kind === "connecting" ? (
              <ChatSkeleton topPadding={headerClearance} />
            ) : (
              <View style={[styles.empty, { paddingTop: headerClearance }]}>
                <Text style={[styles.sub, { color: c.textMuted, textAlign: "center" }]}>
                  Your conversation will appear here once your Mac is connected.
                </Text>
              </View>
            )}
          </View>
        </GestureDetector>

        {/* Continuous GPU-composited top gradient melt behind Dynamic Island and floating AgentOrb */}
        <View pointerEvents="none" style={[styles.topScrim, { height: insets.top + 108 }]}>
          <EdgeFade color={c.bg} direction="top" />
        </View>

        {/* Minimal floating Apple Liquid Glass top bar: Drawer squircle (left) + reactive AgentOrb (center) */}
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
                <GlassSurface radius={16} interactive style={styles.circleBtn}>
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
          </View>

          <Animated.View style={[styles.centerOrbWrap, { top: headerTop }, centerOrbScrollStyle]} pointerEvents="box-none">
            <AgentOrb
              agent={agent}
              name={name}
              workdeskName={thread?.workdeskName}
              isManager={isManager}
              running={isWorking}
              waiting={isWaiting}
              macOnline={macOnline}
              statusLabel={!macOnline ? "Mac away" : status?.label ?? (isWorking ? "Working on it" : null)}
              showStatusBadge={!macOnline || (away && (isWorking || isWaiting))}
              onPress={() => setContextOpen(true)}
              onStop={onStop}
              onSwitch={() => setDrawerOpen(true)}
            />
          </Animated.View>
        </View>

        {/* Continuous bottom gradient melt behind the floating Liquid Glass composer */}
        <View pointerEvents="none" style={styles.bottomScrim}>
          <EdgeFade color={c.bg} direction="bottom" />
        </View>

        {/* Continuous UI-thread scroll-to-latest Liquid Glass squircle */}
        <Animated.View style={[styles.downWrap, downOrbStyle]} pointerEvents={away ? "box-none" : "none"}>
          <Pressable
            onPress={scrollToLatest}
            style={({ pressed }) => ({ opacity: pressed ? 0.78 : 1 })}
            accessibilityLabel="Jump to latest message"
          >
            <GlassSurface radius={15} interactive style={styles.down}>
              <ArrowDown size={18} color={c.text} />
            </GlassSurface>
          </Pressable>
        </Animated.View>
      </View>

      <Notice />
      <Animated.View style={bottomBarStyle}>
        <Dock
          asks={chat.asks}
          activity={chat.activity}
          attached={canWrite}
          trayMode={trayMode}
          onTrayModeChange={setTrayMode}
          onAskInputFocusChange={setAskInputFocused}
          onOpenTask={
            thread?.workdeskId
              ? (taskId) => setHubState({ workdeskId: thread.workdeskId, tab: "tasks", taskId })
              : undefined
          }
          maxTrayHeight={maxTrayHeight}
          keyboardOpen={keyboardOpen}
        />

        <View style={composerHidden ? styles.composerHidden : undefined}>
          {canWrite ? (
            <View style={styles.composerRow}>
              <Composer
                running={chat.running}
                placeholder={`Message ${name}`}
                onSend={send}
                onStop={onStop}
                onNotice={onNotice}
                onFocusChange={onComposerFocusChange}
                devPreviewListening={__DEV__ && voice === "1"}
              />
            </View>
          ) : (
            <Text style={[styles.readOnly, { color: c.textMuted }]}>
              This one runs in a terminal on your Mac, so you can watch it here but not write to it.
            </Text>
          )}
        </View>
      </Animated.View>

      {/* Tap-to-Inspect Agent Context Sheet (always interactive from AgentOrb) */}
      <AgentContextSheet
        visible={contextOpen}
        onClose={() => setContextOpen(false)}
        agent={agent}
        name={name}
        workdeskName={thread?.workdeskName}
        folderName={thread?.folderName}
        isManager={isManager}
        running={isWorking}
        waiting={isWaiting}
        macOnline={macOnline}
        activity={chat.activity}
        work={liveWork}
        onStop={onStop}
        onOpenDrawer={() => {
          setContextOpen(false);
          setTimeout(() => setDrawerOpen(true), 220);
        }}
        onOpenTasks={
          thread?.workdeskId
            ? () => {
                const wdId = thread.workdeskId;
                setContextOpen(false);
                setTimeout(() => setHubState({ workdeskId: wdId, tab: "tasks" }), 260);
              }
            : undefined
        }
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

      {/* Tasks / Artifacts / Notes Hub Sheet */}
      <WorkdeskHubSheet
        visible={!!hubState}
        workdeskId={hubState?.workdeskId ?? null}
        initialTab={hubState?.tab ?? "tasks"}
        initialTaskId={hubState?.taskId ?? null}
        onClose={() => setHubState(null)}
      />
      </KeyboardAvoidingView>
    </WorkdeskPushDrawer>
  );
}

/** Smooth pixel-continuous SVG linear gradient scrim (zero horizontal banding). */
function EdgeFade({ color, direction }: { color: string; direction: "top" | "bottom" }) {
  const gradId = `edge-fade-${direction}-${color.replace(/[^a-zA-Z0-9]/g, "")}`;
  const stops =
    direction === "top"
      ? [
          { offset: "0%", opacity: 1 },
          { offset: "36%", opacity: 1 },
          { offset: "50%", opacity: 0.9 },
          { offset: "63%", opacity: 0.7 },
          { offset: "75%", opacity: 0.44 },
          { offset: "86%", opacity: 0.2 },
          { offset: "94%", opacity: 0.06 },
          { offset: "100%", opacity: 0 },
        ]
      : [
          { offset: "0%", opacity: 0 },
          { offset: "18%", opacity: 0.06 },
          { offset: "38%", opacity: 0.22 },
          { offset: "58%", opacity: 0.5 },
          { offset: "78%", opacity: 0.82 },
          { offset: "92%", opacity: 0.96 },
          { offset: "100%", opacity: 1 },
        ];
  return (
    <Svg width="100%" height="100%" preserveAspectRatio="none">
      <Defs>
        <LinearGradient id={gradId} x1="0" y1="0" x2="0" y2="1">
          {stops.map((s) => (
            <Stop key={s.offset} offset={s.offset} stopColor={color} stopOpacity={s.opacity} />
          ))}
        </LinearGradient>
      </Defs>
      <Rect x="0" y="0" width="100%" height="100%" fill={`url(#${gradId})`} />
    </Svg>
  );
}

/** The work behind the newest reply, for the Agent Context Sheet. */
function lastWork(messages: PhoneMessage[]): WorkSummary | null {
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i];
    if (m.role === "user") return null;
    for (let j = m.content.length - 1; j >= 0; j--) {
      const p = m.content[j];
      if (p.type === "data-work") return p.data;
    }
  }
  return null;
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

type Custom = NonNullable<PhoneMessage["metadata"]>["custom"];

const UserRow = memo(function UserRow({
  message,
  terminalId,
  receipt,
}: {
  message: PhoneMessage;
  terminalId: string;
  receipt: ListEntry["receipt"];
}) {
  const { c } = useTheme();
  const custom = (message.metadata?.custom ?? {}) as Custom;
  const failed = custom.pending === "failed";
  const inFlight = custom.pending === "sending" || custom.pending === "waiting";
  return (
    <View style={[styles.userWrap, { opacity: inFlight ? 0.78 : 1 }]}>
      {custom.answered && <Text style={[styles.answeredTag, { color: c.textMuted }]}>Answered</Text>}
      {message.content.map((part, idx) => {
        if (part.type === "text") {
          return (
            <View
              key={`t-${idx}`}
              style={[
                styles.bubble,
                squircle(20),
                { borderBottomRightRadius: 7, backgroundColor: c.userBubble, borderColor: c.userBubbleBorder },
              ]}
            >
              <ExpandableUserText text={part.text} color={c.userBubbleText} />
            </View>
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
      {failed && custom.localId ? (
        <View style={styles.failRow}>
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
      ) : receipt ? (
        <DeliveryReceipt state={receipt} />
      ) : null}
    </View>
  );
});

const AssistantRow = memo(function AssistantRow({ message, terminalId }: { message: PhoneMessage; terminalId: string }) {
  const { c } = useTheme();
  const [copied, setCopied] = useState(false);
  const running = message.status?.type === "running";

  const workParts = message.content.filter((p) => p.type === "data-work");
  const bodyParts = message.content.filter((p) => p.type !== "data-work");
  const isNoteOnly = bodyParts.length > 0 && bodyParts.every((p) => p.type === "data-note");
  const hasBodyCard = bodyParts.length > 0 && !isNoteOnly;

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

  return (
    <View style={styles.assistant}>
      {workParts.map((part, idx) =>
        part.type === "data-work" ? <WorkRow key={`wk-${idx}`} work={part.data} terminalId={terminalId} /> : null,
      )}

      {isNoteOnly ? (
        bodyParts.map((part, idx) =>
          part.type === "data-note" ? (
            <Text key={`n-${idx}`} style={[styles.note, { color: c.textMuted }]}>
              {part.data.text}
            </Text>
          ) : null,
        )
      ) : hasBodyCard ? (
        <View style={[styles.assistantCard, squircle(20), { backgroundColor: c.assistantCard, borderColor: c.borderSubtle }]}>
          {bodyParts.map((part, idx) => {
            switch (part.type) {
              case "text":
                return <Markdown key={`md-${idx}`} text={part.text} />;
              case "data-asked": {
                const { view } = part.data;
                const total = view.questions.length;
                const statusLabel =
                  view.answered === 0
                    ? "Skipped"
                    : total > 1
                      ? `${view.answered} of ${total} answered`
                      : "Answered";
                return (
                  <View
                    key={`ask-${part.data.key}-${idx}`}
                    style={[styles.askedCard, squircle(14), { backgroundColor: c.surfaceElevated, borderColor: c.borderSubtle }]}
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
                  </View>
                );
              }
              case "data-picture":
                return <Picture key={`pic-${part.data.ref}-${idx}`} terminalId={terminalId} refName={part.data.ref} />;
              case "data-note":
                return (
                  <Text key={`n-${idx}`} style={[styles.note, { color: c.textMuted }]}>
                    {part.data.text}
                  </Text>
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
      ) : null}

      {!running && hasBodyCard && !!replyText && (
        <Pressable onPress={onCopy} hitSlop={8} style={styles.copyAction} accessibilityRole="button" accessibilityLabel="Copy reply">
          {copied ? <Check size={13} color={c.green} /> : <Copy size={13} color={c.textMuted} />}
          {copied && <Text style={[styles.copyLabel, { color: c.green }]}>Copied</Text>}
        </Pressable>
      )}
    </View>
  );
});

const styles = StyleSheet.create({
  screen: { flex: 1 },
  topScrim: { position: "absolute", top: 0, left: 0, right: 0, zIndex: 9 },
  bottomScrim: { position: "absolute", bottom: 0, left: 0, right: 0, height: 34, zIndex: 8 },
  floatingHeader: { position: "absolute", top: 0, left: 0, right: 0, zIndex: 10 },
  headerRow: {
    flexDirection: "row",
    alignItems: "flex-start",
    justifyContent: "space-between",
    paddingHorizontal: 14,
  },
  drawerBtnWrap: { position: "relative", marginTop: 4 },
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
  sub: { fontSize: type.caption },
  empty: { flex: 1, alignItems: "center", justifyContent: "center", padding: 32 },
  timestamp: { fontSize: 11.5, fontWeight: "500", textAlign: "center", paddingVertical: 2 },
  liveFooter: { paddingBottom: 6, paddingTop: 2 },
  userWrap: { alignItems: "flex-end", gap: 4, paddingLeft: 44 },
  answeredTag: { fontSize: type.micro, fontWeight: "600", letterSpacing: 0.3, paddingRight: 6 },
  bubble: { paddingHorizontal: 15, paddingVertical: 11, maxWidth: "100%", borderWidth: StyleSheet.hairlineWidth },
  userPicture: { width: 180 },
  assistant: { gap: 5 },
  assistantCard: {
    borderWidth: StyleSheet.hairlineWidth,
    paddingHorizontal: 15,
    paddingVertical: 13,
    gap: 8,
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
  copyAction: { flexDirection: "row", alignItems: "center", gap: 4, alignSelf: "flex-start", paddingLeft: 6, paddingTop: 1, opacity: 0.72 },
  copyLabel: { fontSize: type.micro, fontWeight: "500" },
  note: { fontSize: type.caption, textAlign: "center", paddingVertical: 4 },
  meta: { fontSize: type.caption },
  failRow: { flexDirection: "row", alignItems: "center", gap: 12 },
  failBtn: { flexDirection: "row", alignItems: "center", gap: 4 },
  composerRow: { flexDirection: "row", alignItems: "flex-end", gap: 8, paddingHorizontal: 12 },
  composerHidden: { display: "none" },
  readOnly: { fontSize: type.small, textAlign: "center", paddingHorizontal: 24, paddingVertical: 12 },
  downWrap: { position: "absolute", bottom: 12, right: 16 },
  down: { width: 42, height: 42, alignItems: "center", justifyContent: "center" },
});
