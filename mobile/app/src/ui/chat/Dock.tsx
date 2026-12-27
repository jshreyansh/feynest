import * as Haptics from "expo-haptics";
import * as Speech from "expo-speech";
import {
  ArrowUp,
  ArrowUpRight,
  Bot,
  Check,
  ChevronDown,
  ChevronRight,
  ChevronUp,
  CircleDot,
  ListChecks,
  Mic,
  ScanFace,
  Square,
  SquareCheck,
  Terminal,
  Waves,
  X,
} from "lucide-react-native";
import { useEffect, useMemo, useRef, useState } from "react";
import { Keyboard, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from "react-native";
import { Gesture, GestureDetector } from "react-native-gesture-handler";
import Animated, {
  Easing,
  Extrapolation,
  interpolate,
  runOnJS,
  useAnimatedStyle,
  useSharedValue,
  withSpring,
  withTiming,
} from "react-native-reanimated";
import { kindUnknown, LOOKS_GOOD, parseTaskAskId } from "../../../../../shared/mobile-protocol";
import type { MobileActivity, MobileAgent, MobileApprovalAsk, MobileAsk, MobileQuestionAsk, MobileThread } from "../../../../../shared/mobile-protocol";
import { withoutTerminalIds } from "../../../../../shared/wake-message-format";
import { isFinished, isTerminalThread, isWaiting, isWorking, terminalActivityOf } from "../../chat/threadInboxModel";
import { macLink, useLink } from "../../link/app";
import { RISK_LABEL } from "../../link/words";
import { askKeyOf } from "../../voice/signalPool";
import { isTaskBoardAsk } from "../workdesk/taskRequestModel";
import { AgentLogo, AgentOrbit } from "../AgentLogo";
import { GlassSurface, squircle } from "../Glass";
import { cleanManagerName, stripMarkdown, type, useTheme } from "../theme";
import { useDictation } from "../useDictation";

export type TrayMode = "closed" | "activity" | "ask";

const SNAP_SPRING = { damping: 26, stiffness: 340, mass: 0.85 };
const TRAY_OPEN_EASE = { duration: 220, easing: Easing.out(Easing.cubic) };
const TRAY_CLOSE_EASE = { duration: 185, easing: Easing.out(Easing.cubic) };

/**
 * Unified composer tray (Feynest Mobile v2):
 * - ZERO Reanimated `layout={LinearTransition}` on outer containers so the tray
 *   NEVER detaches or lags behind `KeyboardAvoidingView` during keyboard open/close.
 * - Activity lip and expanded drawer share ONE mounted container whose inner height,
 *   corner radius, horizontal inset, grabber, and chevron animate smoothly on the UI thread.
 * - Question/Approval cards attach flush above the composer at rest, float cleanly
 *   above the keyboard when typing in "Other", and fold down to the 1-line lip on
 *   swipe-down, collapse tap, outside chat tap, or main composer focus.
 */
export function Dock({
  asks,
  activity,
  workers = [],
  attached = false,
  trayMode,
  onTrayModeChange,
  onAskInputFocusChange,
  onOpenTask,
  onOpenWorker,
  maxTrayHeight = 320,
  keyboardOpen = false,
}: {
  asks: readonly MobileAsk[];
  activity: MobileActivity | null;
  /** Spawned worker threads belonging to this chat (direct or nested via parentTerminalId). */
  workers?: readonly MobileThread[];
  /** When true, the collapsed lip and expanded trays attach flush onto the top edge of the composer pill. */
  attached?: boolean;
  trayMode: TrayMode;
  onTrayModeChange: (next: TrayMode) => void;
  onAskInputFocusChange?: (focused: boolean) => void;
  /** Opens a task row directly in the Workdesk Task Detail sheet. */
  onOpenTask?: (taskId: string, column?: MobileActivity["tasks"][number]["column"]) => void;
  /** Jumps straight to a spawned worker's thread. */
  onOpenWorker?: (terminalId: string) => void;
  /** Dynamic height budget computed from windowHeight - keyboardHeight - headerClearance. */
  maxTrayHeight?: number;
  keyboardOpen?: boolean;
}) {
  const [index, setIndex] = useState(0);
  const i = Math.min(index, Math.max(0, asks.length - 1));
  const ask = asks[i];
  const hasActivity =
    workers.length > 0 ||
    (!!activity && (activity.jobs.length > 0 || (activity.plan?.length ?? 0) > 0 || activity.tasks.length > 0));

  if (!ask && !hasActivity) return null;

  const showExpandedAsk = trayMode === "ask" && !!ask;
  const collapse = () => {
    Keyboard.dismiss();
    onAskInputFocusChange?.(false);
    onTrayModeChange("closed");
  };

  // Expanded Question or Approval card: floats cleanly as frosted Liquid Glass over the chat above the composer.
  if (showExpandedAsk && ask) {
    return (
      <View style={styles.dock}>
        <SwipeToCollapse onCollapse={collapse}>
          <View key={askKeyOf("", ask)}>
            {ask.kind === "approval" ? (
              <ApprovalCard
                ask={ask}
                asksCount={asks.length}
                askIndex={i}
                onPrev={i > 0 ? () => setIndex(i - 1) : undefined}
                onNext={i < asks.length - 1 ? () => setIndex(i + 1) : undefined}
                onCollapse={collapse}
              />
            ) : ask.questions.every((q) => q.kind === "check") ? (
              <ReviewCard
                ask={ask}
                asksCount={asks.length}
                askIndex={i}
                onPrev={i > 0 ? () => setIndex(i - 1) : undefined}
                onNext={i < asks.length - 1 ? () => setIndex(i + 1) : undefined}
                onCollapse={collapse}
                onInputFocusChange={onAskInputFocusChange}
                maxBodyHeight={Math.max(96, maxTrayHeight - 168)}
                onOpenTask={onOpenTask}
              />
            ) : (
              <QuestionCard
                ask={ask}
                asksCount={asks.length}
                askIndex={i}
                onPrev={i > 0 ? () => setIndex(i - 1) : undefined}
                onNext={i < asks.length - 1 ? () => setIndex(i + 1) : undefined}
                onCollapse={collapse}
                onInputFocusChange={onAskInputFocusChange}
                maxBodyHeight={Math.max(120, maxTrayHeight - 104)}
                keyboardOpen={keyboardOpen}
              />
            )}
          </View>
        </SwipeToCollapse>
      </View>
    );
  }

  // Unified Liquid Glass lip + expandable Activity/Workers tray floating over the chat above the composer.
  return (
    <View style={styles.dock}>
      <UnifiedLipAndActivity
        ask={ask ?? null}
        asksCount={asks.length}
        activity={hasActivity ? activity : null}
        workers={workers}
        attached={attached}
        expanded={trayMode === "activity" && hasActivity}
        maxListHeight={Math.max(116, Math.min(268, maxTrayHeight - 52))}
        onOpenAsk={() => {
          void Haptics.selectionAsync();
          Keyboard.dismiss();
          onTrayModeChange("ask");
        }}
        onToggleActivity={() => {
          void Haptics.selectionAsync();
          if (trayMode === "activity") {
            onTrayModeChange("closed");
          } else {
            Keyboard.dismiss();
            onTrayModeChange("activity");
          }
        }}
        onOpenTask={onOpenTask}
        onOpenWorker={onOpenWorker}
        onCollapse={collapse}
      />
    </View>
  );
}

// ── Swipe-to-collapse wrapper for expanded trays ───────────────

function SwipeToCollapse({
  onCollapse,
  enabled = true,
  children,
}: {
  onCollapse: () => void;
  enabled?: boolean;
  children: React.ReactNode;
}) {
  const translateY = useSharedValue(0);

  const triggerCollapse = () => {
    void Haptics.selectionAsync();
    onCollapse();
  };

  // Vertical downward drag collapses the tray without conflicting with the horizontal sidebar drawer.
  const pan = useMemo(
    () =>
      Gesture.Pan()
        .enabled(enabled)
        .activeOffsetY(12)
        .failOffsetX([-20, 20])
        .onUpdate((e) => {
          translateY.value = e.translationY < 0 ? e.translationY * 0.16 : e.translationY;
        })
        .onEnd((e) => {
          if (e.translationY > 38 || e.velocityY > 360) {
            translateY.value = withSpring(0, SNAP_SPRING);
            runOnJS(triggerCollapse)();
          } else {
            translateY.value = withSpring(0, SNAP_SPRING);
          }
        }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [enabled, onCollapse],
  );

  const animStyle = useAnimatedStyle(() => ({
    transform: [{ translateY: translateY.value }],
  }));

  return (
    <GestureDetector gesture={pan}>
      <Animated.View style={animStyle}>{children}</Animated.View>
    </GestureDetector>
  );
}

function Grabber({ color }: { color: string }) {
  return (
    <View style={styles.grabberWrap} pointerEvents="none">
      <View style={[styles.grabber, { backgroundColor: color }]} />
    </View>
  );
}

// ── Unified Tucked Lip + Smoothly Expanding Activity Drawer ───

function UnifiedLipAndActivity({
  ask,
  asksCount,
  activity,
  workers,
  attached,
  expanded,
  maxListHeight,
  onOpenAsk,
  onToggleActivity,
  onOpenTask,
  onOpenWorker,
  onCollapse,
}: {
  ask: MobileAsk | null;
  asksCount: number;
  activity: MobileActivity | null;
  workers: readonly MobileThread[];
  attached: boolean;
  expanded: boolean;
  maxListHeight: number;
  onOpenAsk: () => void;
  onToggleActivity: () => void;
  onOpenTask?: (taskId: string, column?: MobileActivity["tasks"][number]["column"]) => void;
  onOpenWorker?: (terminalId: string) => void;
  onCollapse: () => void;
}) {
  const { c, dark } = useTheme();
  const openProgress = useSharedValue(expanded ? 1 : 0);
  const measuredContentHeight = useSharedValue(0);
  const [bodyMounted, setBodyMounted] = useState(expanded);

  useEffect(() => {
    if (expanded) {
      setBodyMounted(true);
      openProgress.value = withTiming(1, TRAY_OPEN_EASE);
    } else {
      openProgress.value = withTiming(0, TRAY_CLOSE_EASE, (finished) => {
        if (finished) runOnJS(setBodyMounted)(false);
      });
    }
  }, [expanded, openProgress]);

  const running = activity ? activity.jobs.filter((j) => j.state === "running") : [];
  const plan = activity?.plan ?? [];
  const done = plan.filter((s) => s.status === "done").length;
  const waitingWorkers = workers.filter((w) => w.openAsks > 0 || isWaiting(w));
  const workingWorkers = workers.filter((w) => isWorking(w));
  const activeWorkers = waitingWorkers.length > 0 ? waitingWorkers : workingWorkers;
  const activeWorkerTypes = [...new Set(activeWorkers.map((w) => w.agent))].slice(0, 3);
  const allWorkerTypes = [...new Set(workers.map((w) => w.agent))].slice(0, 3);

  const singleRunningWorkerOnly =
    workingWorkers.length === 1 &&
    workers.length === 1 &&
    waitingWorkers.length === 0 &&
    plan.length === 0 &&
    running.length === 0 &&
    (activity?.tasks.length ?? 0) === 0;

  const workerBit =
    waitingWorkers.length > 0
      ? `${waitingWorkers.length} ${waitingWorkers.length === 1 ? "needs you" : "need you"}`
      : singleRunningWorkerOnly
        ? `${cleanManagerName(workingWorkers[0].name)} · working`
        : workingWorkers.length > 0
          ? `${workingWorkers.length} working`
          : workers.length > 0
            ? `${workers.length} ${workers.length === 1 ? "worker" : "workers"}`
            : null;

  const activityBits = [
    plan.length ? `Plan ${done} of ${plan.length}` : null,
    workerBit,
    running.length ? `${running.length} running` : activity ? endedJobs(activity.jobs) : null,
    activity && activity.tasks.length ? `${activity.tasks.length} ${activity.tasks.length === 1 ? "task" : "tasks"}` : null,
  ].filter(Boolean);

  const hasLiveWork = running.length > 0 || workingWorkers.length > 0;
  const hasWaitingWorker = waitingWorkers.length > 0;
  const hasBodyContent = !!activity || workers.length > 0;

  const showingAskHeader = !!ask && !expanded;
  const askLabel = ask
    ? ask.kind === "approval"
      ? asksCount > 1
        ? `${asksCount} approvals waiting · Tap to review`
        : "Approval needed · Tap to review"
      : ask.questions.every((q) => q.kind === "check") && asksCount === 1
        ? "Finished work · Tap to review"
      : asksCount > 1
        ? `${asksCount} questions waiting · Tap to answer`
        : "Question waiting · Tap to answer"
    : "";

  const glassOuterStyle = useAnimatedStyle(() => {
    const p = openProgress.value;
    return {
      marginHorizontal: attached ? interpolate(p, [0, 1], [10, 0], Extrapolation.CLAMP) : 0,
    };
  });

  const glassInnerPadStyle = useAnimatedStyle(() => {
    const p = openProgress.value;
    return {
      paddingTop: interpolate(p, [0, 1], [8, 6], Extrapolation.CLAMP),
      paddingBottom: interpolate(p, [0, 1], [8, 10], Extrapolation.CLAMP),
    };
  });

  const grabberAnimStyle = useAnimatedStyle(() => {
    const p = openProgress.value;
    return {
      height: interpolate(p, [0, 1], [0, 10], Extrapolation.CLAMP),
      opacity: interpolate(p, [0.15, 1], [0, 1], Extrapolation.CLAMP),
    };
  });

  const chevronStyle = useAnimatedStyle(() => ({
    transform: [{ rotate: `${interpolate(openProgress.value, [0, 1], [0, 180], Extrapolation.CLAMP)}deg` }],
  }));

  const bodyStyle = useAnimatedStyle(() => {
    const p = openProgress.value;
    const cap = measuredContentHeight.value > 0 ? Math.min(measuredContentHeight.value, maxListHeight) : maxListHeight;
    return {
      maxHeight: p * cap,
      opacity: interpolate(p, [0, 0.25, 1], [0, 0.4, 1], Extrapolation.CLAMP),
    };
  });

  const inner = (
    <>
      <Animated.View style={[styles.animatedGrabberWrap, grabberAnimStyle]} pointerEvents="none">
        <View style={[styles.grabber, { backgroundColor: dark ? "rgba(255,255,255,0.22)" : "rgba(0,0,0,0.18)" }]} />
      </Animated.View>

      <Pressable
        onPress={showingAskHeader ? onOpenAsk : onToggleActivity}
        style={({ pressed }) => [styles.activityHead, { opacity: pressed ? 0.72 : 1 }]}
        accessibilityRole="button"
        accessibilityLabel={
          showingAskHeader
            ? askLabel
            : `${activityBits.join(", ")}. ${expanded ? "Hide" : "Show"} details.`
        }
      >
        {showingAskHeader ? (
          <View style={[styles.askDot, { backgroundColor: c.amber }]} />
        ) : hasWaitingWorker ? (
          activeWorkerTypes.length === 1 ? (
            <AgentOrbit agent={activeWorkerTypes[0]} size={20} still tileColor={c.amber} />
          ) : (
            <View style={styles.lipLogos}>
              <View style={[styles.askDot, { backgroundColor: c.amber }]} />
              {activeWorkerTypes.map((agent) => (
                <AgentLogo key={agent} agent={agent} size={13.5} />
              ))}
            </View>
          )
        ) : workingWorkers.length > 0 ? (
          activeWorkerTypes.length === 1 ? (
            <AgentOrbit agent={activeWorkerTypes[0]} size={20} active />
          ) : (
            <View style={styles.lipLogos}>
              {activeWorkerTypes.map((agent) => (
                <AgentLogo key={agent} agent={agent} size={13.5} />
              ))}
            </View>
          )
        ) : running.length > 0 ? (
          <Waves size={13.5} color={c.green} />
        ) : allWorkerTypes.length > 0 ? (
          <View style={[styles.lipLogos, { opacity: 0.72 }]}>
            {allWorkerTypes.map((agent) => (
              <AgentLogo key={agent} agent={agent} size={13.5} />
            ))}
          </View>
        ) : (
          <ListChecks size={13.5} color={c.textSecondary} />
        )}
        <Text
          style={[
            styles.activityText,
            {
              color: showingAskHeader || hasWaitingWorker || hasLiveWork ? c.text : c.textSecondary,
              fontWeight: showingAskHeader || hasWaitingWorker ? "600" : "500",
            },
          ]}
          numberOfLines={1}
        >
          {showingAskHeader ? askLabel : activityBits.join(" · ")}
        </Text>

        {showingAskHeader && activityBits.length > 0 && (
          <Pressable
            onPress={(e) => {
              e.stopPropagation();
              onToggleActivity();
            }}
            hitSlop={8}
            style={[
              styles.lipChip,
              { backgroundColor: dark ? "rgba(255,255,255,0.08)" : "rgba(0,0,0,0.06)" },
            ]}
            accessibilityRole="button"
            accessibilityLabel="Open activity details"
          >
            <Text style={[styles.lipChipText, { color: c.textMuted }]} numberOfLines={1}>
              {plan.length
                ? `${done}/${plan.length}`
                : `${workingWorkers.length || running.length || workers.length || activity?.jobs.length || activity?.tasks.length}`}
            </Text>
          </Pressable>
        )}

        {expanded && ask && (
          <Pressable
            onPress={(e) => {
              e.stopPropagation();
              onOpenAsk();
            }}
            hitSlop={8}
            style={[styles.lipChip, { backgroundColor: dark ? "rgba(255,255,255,0.09)" : "rgba(0,0,0,0.07)" }]}
          >
            <View style={[styles.miniDot, { backgroundColor: c.amber }]} />
            <Text style={[styles.lipChipText, { color: c.text }]}>Answer</Text>
          </Pressable>
        )}

        <Animated.View style={chevronStyle}>
          <ChevronUp size={14} color={c.textMuted} />
        </Animated.View>
      </Pressable>

      {/* `expanded` too: a close that finishes late must not empty a tray that has reopened. */}
      {hasBodyContent && (expanded || bodyMounted) && (
        <Animated.View
          style={[
            {
              overflow: "hidden",
              borderTopWidth: StyleSheet.hairlineWidth,
              borderTopColor: dark ? "rgba(255,255,255,0.09)" : "rgba(0,0,0,0.07)",
              marginTop: 8,
            },
            bodyStyle,
          ]}
        >
          <ScrollView
            style={{ maxHeight: maxListHeight }}
            contentContainerStyle={{ gap: 10, paddingTop: 9, paddingBottom: 8 }}
            showsVerticalScrollIndicator={false}
            keyboardShouldPersistTaps="handled"
            onContentSizeChange={(_w, h) => {
              if (h > 0) measuredContentHeight.value = h + 4;
            }}
          >
            {plan.length > 0 && (
              <View style={{ gap: 4 }}>
                {plan.map((s, n) => (
                  <View key={n} style={styles.planRow}>
                    <Text style={[styles.planStep, styles.planMark, { color: s.status === "active" ? c.text : c.textMuted }]}>
                      {s.status === "done" ? "✓" : s.status === "active" ? "●" : "○"}
                    </Text>
                    <Text
                      style={[
                        styles.planStep,
                        {
                          flex: 1,
                          color: s.status === "done" ? c.textMuted : c.text,
                          textDecorationLine: s.status === "done" ? "line-through" : "none",
                          fontWeight: s.status === "active" ? "600" : "400",
                        },
                      ]}
                    >
                      {s.text}
                    </Text>
                  </View>
                ))}
              </View>
            )}
            {workers.length > 0 && (
              <View style={styles.sectionGroup}>
                <View style={styles.groupHead}>
                  <Text style={[styles.groupHeadTitle, { color: c.textMuted }]}>WORKERS</Text>
                  <Text style={[styles.groupHeadCount, { color: c.textFaint }]}>{workers.length}</Text>
                </View>
                {workers.map((w) => {
                  const wWaiting = w.openAsks > 0 || isWaiting(w);
                  const wWorking = isWorking(w);
                  const wActive = wWaiting || wWorking;
                  const wActivity = terminalActivityOf(w);
                  const wDone = isFinished(w);
                  const statusWord = wWaiting
                    ? "needs you"
                    : wWorking
                      ? w.terminalTool
                        ? `working · ${w.terminalTool}`
                        : "working"
                      : wDone
                        ? "finished"
                        : wActivity === "idle" || !isTerminalThread(w)
                          ? "idle"
                          : "terminal";
                  const statusColor = wWaiting ? c.amberInk : wWorking ? c.greenInk : c.textMuted;
                  return (
                    <Pressable
                      key={`worker:${w.terminalId}`}
                      onPress={() => {
                        if (!onOpenWorker) return;
                        void Haptics.selectionAsync();
                        onCollapse();
                        onOpenWorker(w.terminalId);
                      }}
                      disabled={!onOpenWorker}
                      style={({ pressed }) => [
                        styles.workerRow,
                        { opacity: pressed ? 0.45 : wActive ? 1 : 0.56 },
                      ]}
                      accessibilityRole="button"
                      accessibilityLabel={`${cleanManagerName(w.name)}, ${workerProviderName(w.agent)}, ${statusWord}`}
                    >
                      <View style={styles.workerOrbitSlot}>
                        {wWorking ? (
                          <AgentOrbit agent={w.agent} size={28} active />
                        ) : wWaiting ? (
                          <AgentOrbit agent={w.agent} size={28} still tileColor={c.amber} />
                        ) : (
                          <AgentLogo agent={w.agent} size={17} />
                        )}
                      </View>
                      <View style={{ flex: 1, gap: 1 }}>
                        <Text style={[styles.workerName, { color: c.text }]} numberOfLines={1}>
                          {cleanManagerName(w.name)}
                        </Text>
                        <Text style={styles.workerMeta} numberOfLines={1}>
                          <Text style={[styles.caption, { color: c.textMuted }]}>
                            {workerProviderName(w.agent)}
                          </Text>
                          <Text style={[styles.caption, { color: c.textFaint }]}>{" · "}</Text>
                          <Text
                            style={[
                              styles.caption,
                              { color: statusColor, fontWeight: wActive ? "600" : "400" },
                            ]}
                          >
                            {statusWord}
                          </Text>
                        </Text>
                      </View>
                      {onOpenWorker && <ArrowUpRight size={15} color={c.textMuted} />}
                    </Pressable>
                  );
                })}
              </View>
            )}
            {(activity?.jobs ?? []).map((j) => {
              const Icon = j.kind === "agent" || j.kind === "workflow" ? Bot : Terminal;
              return (
                <View key={j.id} style={styles.job}>
                  <Icon
                    size={14}
                    color={j.state === "failed" ? c.red : j.state === "running" ? c.green : c.textMuted}
                    style={{ marginTop: 2 }}
                  />
                  <View style={{ flex: 1 }}>
                    <Text style={[styles.jobName, { color: c.text }]} numberOfLines={1}>
                      {withoutTerminalIds(j.name)}
                    </Text>
                    <Text style={[styles.caption, { color: c.textMuted }]} numberOfLines={2}>
                      {[jobState(j.state), withoutTerminalIds(j.summary ?? j.detail ?? "")].filter(Boolean).join(" · ")}
                    </Text>
                  </View>
                </View>
              );
            })}
            {(activity?.tasks ?? []).map((t) => (
              <Pressable
                key={t.id}
                onPress={() => {
                  if (!onOpenTask) return;
                  void Haptics.selectionAsync();
                  onCollapse();
                  onOpenTask(t.id, t.column);
                }}
                disabled={!onOpenTask}
                style={({ pressed }) => [styles.job, { opacity: pressed ? 0.68 : 1, alignItems: "center" }]}
              >
                {t.column === "needs" ? (
                  <View style={styles.jobDotSlot}>
                    <View style={[styles.askDot, { backgroundColor: c.amber }]} />
                  </View>
                ) : (
                  <ListChecks size={14} color={c.textMuted} />
                )}
                <View style={{ flex: 1 }}>
                  <Text style={[styles.jobName, { color: c.text }]} numberOfLines={1}>
                    T-{t.n} {t.title}
                  </Text>
                  <Text style={[styles.caption, { color: t.column === "needs" ? c.textSecondary : c.textMuted }]}>
                    {t.column === "needs" ? "Needs you" : t.column.charAt(0).toUpperCase() + t.column.slice(1)}
                    {t.partsTotal ? ` · ${t.partsDone} of ${t.partsTotal} parts` : ""}
                  </Text>
                </View>
                {onOpenTask && <ChevronRight size={14} color={c.textMuted} />}
              </Pressable>
            ))}
          </ScrollView>
        </Animated.View>
      )}
    </>
  );

  const trayTint = expanded
    ? dark
      ? "rgba(14, 14, 18, 0.42)"
      : "rgba(255, 255, 255, 0.52)"
    : undefined;

  return (
    <SwipeToCollapse enabled={expanded} onCollapse={onCollapse}>
      <Animated.View style={glassOuterStyle}>
        <GlassSurface radius={20} effect="regular" tintColor={trayTint} style={styles.activityGlass}>
          <Animated.View style={[styles.activityInner, glassInnerPadStyle]}>
            {inner}
          </Animated.View>
        </GlassSurface>
      </Animated.View>
    </SwipeToCollapse>
  );
}

// ── Shared card primitives ─────────────────────────────────────

function Pager({ label, onPrev, onNext }: { label: string; onPrev?: () => void; onNext?: () => void }) {
  const { c } = useTheme();
  return (
    <View style={styles.pagerRow}>
      <Pressable onPress={onPrev} disabled={!onPrev} hitSlop={8} accessibilityLabel="Previous question">
        <Text style={[styles.pagerArrow, { color: onPrev ? c.textSecondary : c.textFaint }]}>‹</Text>
      </Pressable>
      <Text style={[styles.caption, { color: c.textMuted }]}>{label}</Text>
      <Pressable onPress={onNext} disabled={!onNext} hitSlop={8} accessibilityLabel="Next question">
        <Text style={[styles.pagerArrow, { color: onNext ? c.textSecondary : c.textFaint }]}>›</Text>
      </Pressable>
    </View>
  );
}

function Card({
  children,
}: {
  children: React.ReactNode;
}) {
  const { dark } = useTheme();
  // Never wrap native iOS 26 GlassView in an opacity FadeIn: animating parent opacity
  // drops UIGlassEffect's backdrop. Subtle native tint keeps options crisp over chat text.
  return (
    <GlassSurface
      radius={24}
      effect="regular"
      tintColor={dark ? "rgba(14, 14, 18, 0.50)" : "rgba(252, 252, 255, 0.62)"}
      style={styles.cardGlass}
    >
      {children}
    </GlassSurface>
  );
}

function CardHeader({
  kicker,
  kickerColor,
  dot,
  asksCount,
  askIndex,
  onPrev,
  onNext,
  onCollapse,
}: {
  kicker: string;
  kickerColor: string;
  /** Status dot before the kicker, for approvals that carry a risk. */
  dot?: string;
  asksCount: number;
  askIndex: number;
  onPrev?: () => void;
  onNext?: () => void;
  onCollapse: () => void;
}) {
  const { c, dark } = useTheme();
  return (
    <View style={styles.cardHeadWrap}>
      <Grabber color={dark ? "rgba(255,255,255,0.22)" : "rgba(0,0,0,0.18)"} />
      <View style={styles.cardHeadRow}>
        {dot && <View style={[styles.askDot, { backgroundColor: dot }]} />}
        <Text style={[styles.kicker, { color: kickerColor, flex: 1 }]} numberOfLines={1}>
          {kicker}
        </Text>
        {asksCount > 1 && <Pager label={`${askIndex + 1} of ${asksCount}`} onPrev={onPrev} onNext={onNext} />}
        <Pressable
          onPress={() => {
            void Haptics.selectionAsync();
            onCollapse();
          }}
          hitSlop={10}
          style={({ pressed }) => [
            styles.collapseBtn,
            { backgroundColor: pressed ? c.surfaceHover : dark ? "rgba(255,255,255,0.07)" : "rgba(0,0,0,0.05)" },
          ]}
          accessibilityRole="button"
          accessibilityLabel="Minimize tray"
        >
          <ChevronDown size={15} color={c.textSecondary} />
        </Pressable>
      </View>
    </View>
  );
}

function Button({
  label,
  onPress,
  primary,
  icon,
  disabled,
}: {
  label: string;
  onPress: () => void;
  primary?: boolean;
  icon?: React.ReactNode;
  disabled?: boolean;
}) {
  const { c, dark } = useTheme();
  const secondaryBg = dark ? "rgba(255,255,255,0.11)" : "rgba(0,0,0,0.065)";
  return (
    <Pressable
      onPress={onPress}
      disabled={disabled}
      style={({ pressed }) => [
        styles.button,
        { backgroundColor: primary ? c.accent : secondaryBg, opacity: disabled ? 0.45 : pressed ? 0.8 : 1 },
      ]}
      accessibilityRole="button"
    >
      {icon}
      {!!label && <Text style={[styles.buttonText, { color: primary ? c.accentForeground : c.text }]}>{label}</Text>}
    </Pressable>
  );
}

// ── Permissions ────────────────────────────────────────────────

function ApprovalCard({
  ask,
  asksCount,
  askIndex,
  onPrev,
  onNext,
  onCollapse,
}: {
  ask: MobileApprovalAsk;
  asksCount: number;
  askIndex: number;
  onPrev?: () => void;
  onNext?: () => void;
  onCollapse: () => void;
}) {
  const { c, dark } = useTheme();
  const link = macLink();
  const [showDetail, setShowDetail] = useState(false);
  const [busy, setBusy] = useState(false);
  const needsFaceId = ask.risk !== null || !ask.allowVia.includes("tap");
  const canVoice = ask.allowVia.includes("voice");
  const voice = useVoiceAllow(ask);
  const allow = async () => {
    setBusy(true);
    void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
    try {
      await link.allowByTap(ask);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Card>
      <CardHeader
        kicker={ask.risk ? RISK_LABEL[ask.risk] : `Wants to use ${ask.toolName}`}
        kickerColor={ask.risk ? c.textSecondary : c.textMuted}
        dot={ask.risk ? c.amber : undefined}
        asksCount={asksCount}
        askIndex={askIndex}
        onPrev={onPrev}
        onNext={onNext}
        onCollapse={onCollapse}
      />
      <Text style={[styles.title, { color: c.text }]}>{ask.readBack}</Text>
      {!!ask.detail && (
        <Pressable onPress={() => setShowDetail(!showDetail)} hitSlop={4}>
          <Text
            style={[
              styles.detail,
              { backgroundColor: dark ? "rgba(0,0,0,0.28)" : "rgba(0,0,0,0.055)", color: c.textSecondary },
            ]}
            numberOfLines={showDetail ? 12 : 2}
          >
            {ask.detail}
          </Text>
        </Pressable>
      )}
      {voice.state !== "idle" && <Text style={[styles.caption, { color: voice.state === "failed" ? c.red : c.textSecondary }]}>{voice.words}</Text>}
      <View style={styles.actions}>
        <Button label="Deny" onPress={() => link.deny(ask, "tap")} disabled={busy} />
        {canVoice &&
          (voice.state === "listening" || voice.state === "reading" ? (
            <Button label="Stop voice" icon={<X size={15} color={c.red} />} onPress={voice.cancel} disabled={busy} />
          ) : (
            <Button label="" icon={<Mic size={16} color={c.text} />} onPress={voice.run} disabled={busy} />
          ))}
        <Button
          label="Allow once"
          primary
          onPress={allow}
          disabled={busy}
          icon={needsFaceId ? <ScanFace size={16} color={c.accentForeground} /> : undefined}
        />
      </View>
      <Text style={[styles.foot, { color: c.textMuted }]}>Always-allow is set on your Mac only.</Text>
    </Card>
  );
}

/**
 * Allow by voice: the Mac hands back the exact words, the phone reads them
 * out, and the person says "confirm". The Mac checks the word itself.
 */
function useVoiceAllow(ask: MobileApprovalAsk): {
  state: "idle" | "reading" | "listening" | "sent" | "failed";
  words: string;
  run: () => void;
  cancel: () => void;
} {
  const [state, setState] = useState<"idle" | "reading" | "listening" | "sent" | "failed">("idle");
  const [words, setWords] = useState("");
  const token = useRef<string | null>(null);
  const heard = useRef("");
  const cancelled = useRef(false);
  const dictation = useDictation((text, final) => {
    heard.current = text;
    setWords(`Heard: ${text}`);
    if (final && token.current) {
      macLink().allowByVoice(ask, token.current, text);
      token.current = null;
      setState("sent");
    }
  });
  useEffect(() => {
    if (state === "listening" && !dictation.listening && token.current) {
      if (heard.current) {
        macLink().allowByVoice(ask, token.current, heard.current);
        setState("sent");
      } else {
        setState("failed");
        setWords("I didn't hear anything, so nothing was allowed.");
      }
      token.current = null;
    }
  }, [dictation.listening, state, ask]);
  useEffect(() => () => void Speech.stop(), []);
  const cancel = () => {
    cancelled.current = true;
    token.current = null;
    heard.current = "";
    void Speech.stop();
    dictation.cancel();
    setState("idle");
    setWords("");
  };
  const run = () => {
    cancelled.current = false;
    setState("reading");
    setWords("Asking your Mac");
    macLink()
      .prepareVoiceAllow(ask)
      .then(({ readBack, token: t }) => {
        if (cancelled.current) return;
        token.current = t;
        heard.current = "";
        setWords(`${readBack}. Say "confirm" to allow.`);
        Speech.speak(`${readBack}. Say confirm to allow.`, {
          onDone: () => {
            if (cancelled.current) return;
            setState("listening");
            void dictation.start().then((ok) => {
              if (!ok && !cancelled.current) {
                setState("failed");
                setWords(dictation.error ?? "The microphone isn't available.");
              }
            });
          },
        });
      })
      .catch((e: Error) => {
        if (cancelled.current) return;
        setState("failed");
        setWords(e.message);
      });
  };
  return { state, words, run, cancel };
}

// ── Questions ──────────────────────────────────────────────────

/** Finished work: what was done and what wasn't checked, "Looks good" to close it, or words to send it back. */
function ReviewCard({
  ask,
  asksCount,
  askIndex,
  onPrev,
  onNext,
  onCollapse,
  onInputFocusChange,
  maxBodyHeight,
  onOpenTask,
}: {
  ask: MobileQuestionAsk;
  asksCount: number;
  askIndex: number;
  onPrev?: () => void;
  onNext?: () => void;
  onCollapse: () => void;
  onInputFocusChange?: (focused: boolean) => void;
  maxBodyHeight: number;
  onOpenTask?: (taskId: string) => void;
}) {
  const { c, dark } = useTheme();
  const task = parseTaskAskId(ask.requestId);
  const detail = useLink((s) => (task ? s.taskDetails[`${task.workdeskId}|${task.taskId}`]?.task : null) ?? null);
  const [back, setBack] = useState(false);
  const [words, setWords] = useState("");
  const taskId = task?.taskId;
  const workdeskId = task?.workdeskId;
  useEffect(() => {
    if (workdeskId && taskId) macLink().loadTaskDetail(workdeskId, taskId);
  }, [workdeskId, taskId]);
  useEffect(() => () => onInputFocusChange?.(false), [onInputFocusChange]);

  const settle = (text: string) => {
    Keyboard.dismiss();
    onInputFocusChange?.(false);
    macLink().answer(ask, Object.fromEntries(ask.questions.map((q) => [q.id, [text]])), "tap");
  };
  const unchecked = detail?.doneWhen.filter((d) => !d.checked) ?? [];
  const report = detail?.report;
  return (
    <Card>
      <CardHeader
        kicker={`${ask.questions[0].header.split(" ")[0]} · Finished`}
        kickerColor={c.textMuted}
        dot={c.green}
        asksCount={asksCount}
        askIndex={askIndex}
        onPrev={onPrev}
        onNext={onNext}
        onCollapse={onCollapse}
      />
      <ScrollView style={{ maxHeight: maxBodyHeight }} contentContainerStyle={{ gap: 7 }} showsVerticalScrollIndicator={false} keyboardShouldPersistTaps="handled">
        {!!detail && <Text style={[styles.caption, { color: c.textSecondary }]}>{detail.title}</Text>}
        {ask.questions.map((q) => (
          <Text key={q.id} style={[styles.title, { color: c.text }]}>
            {stripMarkdown(q.question)}
          </Text>
        ))}
        {!!report?.reasons.length && <Text style={[styles.caption, { color: c.textSecondary }]}>{`Why it came to you: ${report.reasons.join(". ")}.`}</Text>}
        {unchecked.map((d) => (
          <Text key={d.id} style={[styles.caption, { color: c.textSecondary }]}>{`Not checked: ${d.text}`}</Text>
        ))}
        {!!report?.left && <Text style={[styles.caption, { color: c.textSecondary }]}>{`Left: ${stripMarkdown(report.left)}`}</Text>}
      </ScrollView>
      {back && (
        <View style={[styles.otherBar, squircle(15), { backgroundColor: dark ? "rgba(255,255,255,0.08)" : "rgba(255,255,255,0.58)", borderColor: c.accent }]}>
          <TextInput
            value={words}
            onChangeText={setWords}
            autoFocus
            onFocus={() => onInputFocusChange?.(true)}
            onBlur={() => onInputFocusChange?.(false)}
            placeholder="What still needs doing?"
            placeholderTextColor={c.textMuted}
            multiline
            style={[styles.otherInput, { color: c.text }]}
            accessibilityLabel="What still needs doing"
          />
        </View>
      )}
      <View style={styles.actions}>
        {back ? (
          <>
            <Button
              label="Cancel"
              onPress={() => {
                Keyboard.dismiss();
                setBack(false);
              }}
            />
            <View style={{ flex: 1 }} />
            <Button
              label="Send back"
              primary
              disabled={!words.trim()}
              onPress={() => {
                void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
                settle(words.trim());
              }}
            />
          </>
        ) : (
          <>
            {onOpenTask && taskId && <Button label="Open task" onPress={() => onOpenTask(taskId)} />}
            <View style={{ flex: 1 }} />
            <Button label="Send back" onPress={() => setBack(true)} />
            <Button
              label={LOOKS_GOOD}
              primary
              icon={<Check size={15} color={c.accentForeground} />}
              onPress={() => {
                void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
                settle(LOOKS_GOOD);
              }}
            />
          </>
        )}
      </View>
    </Card>
  );
}

/** How long an older Mac's request may take to say what it is, before it's shown as a question. */
const KIND_WAIT_MS = 3_000;

function QuestionCard({
  ask: whole,
  asksCount,
  askIndex,
  onPrev,
  onNext,
  onCollapse,
  onInputFocusChange,
  maxBodyHeight,
  keyboardOpen,
}: {
  ask: MobileQuestionAsk;
  asksCount: number;
  askIndex: number;
  onPrev?: () => void;
  onNext?: () => void;
  onCollapse: () => void;
  onInputFocusChange?: (focused: boolean) => void;
  maxBodyHeight: number;
  keyboardOpen: boolean;
}) {
  const { c, dark } = useTheme();
  const link = macLink();
  // Finished work among questions waits its turn: it gets its own card once these are answered.
  const ask = useMemo(() => ({ ...whole, questions: whole.questions.filter((q) => q.kind !== "check") }), [whole]);
  const reading = kindUnknown(whole);
  const [waited, setWaited] = useState(false);
  useEffect(() => {
    if (!reading) return;
    const t = setTimeout(() => setWaited(true), KIND_WAIT_MS);
    return () => clearTimeout(t);
  }, [reading]);
  const [step, setStep] = useState(0);
  const [picked, setPicked] = useState<Record<string, string[]>>({});
  const [other, setOther] = useState<Record<string, string>>({});
  const [otherFocused, setOtherFocused] = useState(false);

  useEffect(() => {
    setStep(0);
    setPicked({});
    setOther({});
    setOtherFocused(false);
    onInputFocusChange?.(false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ask.terminalId, ask.requestId]);

  useEffect(() => () => onInputFocusChange?.(false), [onInputFocusChange]);

  if (ask.secret) {
    return (
      <Card>
        <CardHeader
          kicker="Question"
          kickerColor={c.textMuted}
          asksCount={asksCount}
          askIndex={askIndex}
          onPrev={onPrev}
          onNext={onNext}
          onCollapse={onCollapse}
        />
        <Text style={[styles.title, { color: c.text }]}>{ask.questions[0]?.question ?? "Your manager has a private question."}</Text>
        <Text style={[styles.caption, { color: c.textSecondary }]}>This one asks for a secret, so it's answered on your Mac.</Text>
      </Card>
    );
  }

  if (reading && !waited) {
    return (
      <Card>
        <CardHeader kicker={ask.questions[0]?.header || "Task"} kickerColor={c.textMuted} asksCount={asksCount} askIndex={askIndex} onPrev={onPrev} onNext={onNext} onCollapse={onCollapse} />
        <Text style={[styles.title, { color: c.text }]} numberOfLines={6}>
          {ask.questions[0]?.question}
        </Text>
        <Text style={[styles.caption, { color: c.textSecondary }]}>Getting the details from your Mac</Text>
      </Card>
    );
  }

  const total = ask.questions.length;
  const safeStep = Math.min(step, Math.max(0, total - 1));
  const q = ask.questions[safeStep];
  if (!q) return null;

  const isSingle = total === 1;
  const tapSends = isSingle && !!q.options?.length && !q.multiSelect && !q.allowOther;
  const hasOtherInput = q.allowOther || !q.options?.length;
  const curOther = other[q.id] ?? "";
  const curPicked = picked[q.id] ?? [];

  const isAnswered = (item: MobileQuestionAsk["questions"][number]) =>
    (picked[item.id]?.length ?? 0) > 0 || !!other[item.id]?.trim();

  const allReady = ask.questions.every(isAnswered);
  const stepReady = isAnswered(q);

  const answers = (): Record<string, string[]> => {
    const out: Record<string, string[]> = {};
    for (const item of ask.questions) {
      const list = [...(picked[item.id] ?? [])];
      const typed = other[item.id]?.trim();
      if (typed) list.push(typed);
      if (list.length) out[item.id] = list;
    }
    return out;
  };

  const submit = () => {
    if (!allReady) return;
    void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
    Keyboard.dismiss();
    onInputFocusChange?.(false);
    link.answer(ask, answers(), "tap");
  };

  const skip = () => {
    void Haptics.selectionAsync();
    Keyboard.dismiss();
    onInputFocusChange?.(false);
    link.answer(ask, null, "tap");
  };

  const toggleOption = (label: string) => {
    void Haptics.selectionAsync();
    if (tapSends) {
      Keyboard.dismiss();
      onInputFocusChange?.(false);
      link.answer(ask, { [q.id]: [label] }, "tap");
      return;
    }
    if (!q.multiSelect) {
      if (otherFocused) Keyboard.dismiss();
      setOther((prev) => (prev[q.id] ? { ...prev, [q.id]: "" } : prev));
      setPicked((p) => ({ ...p, [q.id]: [label] }));
      if (!isSingle && safeStep < total - 1) {
        setTimeout(() => setStep((s) => Math.min(total - 1, s + 1)), 140);
      }
      return;
    }
    setPicked((p) => {
      const cur = p[q.id] ?? [];
      const next = cur.includes(label) ? cur.filter((x) => x !== label) : [...cur, label];
      return { ...p, [q.id]: next };
    });
  };

  const onChangeOther = (text: string) => {
    setOther((prev) => ({ ...prev, [q.id]: text }));
    if (!q.multiSelect && text.trim().length > 0 && curPicked.length > 0) {
      setPicked((prev) => ({ ...prev, [q.id]: [] }));
    }
  };

  const canSendInline = isSingle && stepReady;
  const isTaskAsk = isTaskBoardAsk(ask);

  return (
    <Card>
      <CardHeader
        kicker={total > 1 ? `Question ${safeStep + 1} of ${total}` : q.header || "Question"}
        kickerColor={c.textMuted}
        asksCount={asksCount}
        askIndex={askIndex}
        onPrev={onPrev}
        onNext={onNext}
        onCollapse={onCollapse}
      />

      {total > 1 && (
        <View style={styles.stepRow}>
          {ask.questions.map((item, idx) => {
            const active = idx === safeStep;
            const done = isAnswered(item);
            return (
              <Pressable
                key={item.id}
                onPress={() => {
                  void Haptics.selectionAsync();
                  Keyboard.dismiss();
                  setStep(idx);
                }}
                style={[
                  styles.stepPill,
                  squircle(10),
                  {
                    backgroundColor: active
                      ? c.accent
                      : dark
                        ? "rgba(255,255,255,0.08)"
                        : "rgba(0,0,0,0.06)",
                  },
                ]}
              >
                {done && !active && <Check size={11} color={c.green} strokeWidth={2.6} />}
                <Text
                  style={[
                    styles.stepPillText,
                    { color: active ? c.accentForeground : c.textSecondary },
                  ]}
                  numberOfLines={1}
                >
                  {item.header ? `${idx + 1} · ${item.header}` : `Q${idx + 1}`}
                </Text>
              </Pressable>
            );
          })}
        </View>
      )}

      <Text style={[styles.title, { color: c.text }]} numberOfLines={keyboardOpen ? 3 : 6}>
        {q.question}
      </Text>

      {!!q.options?.length && (
        <ScrollView
          style={{ maxHeight: Math.max(96, maxBodyHeight - (hasOtherInput ? 54 : 0)) }}
          contentContainerStyle={styles.optionsList}
          showsVerticalScrollIndicator={false}
          keyboardShouldPersistTaps="handled"
          keyboardDismissMode="interactive"
        >
          {q.options.map((o) => {
            const on = curPicked.includes(o.label);
            const Icon = q.multiSelect ? (on ? SquareCheck : Square) : on ? Check : CircleDot;
            return (
              <Pressable
                key={o.label}
                onPress={() => toggleOption(o.label)}
                style={({ pressed }) => [
                  styles.option,
                  {
                    borderColor: on ? c.accent : c.borderSubtle,
                    backgroundColor: on
                      ? dark
                        ? "rgba(255,255,255,0.16)"
                        : "rgba(0,0,0,0.08)"
                      : dark
                        ? "rgba(255,255,255,0.06)"
                        : "rgba(255,255,255,0.52)",
                    opacity: pressed ? 0.78 : 1,
                  },
                ]}
                accessibilityRole="button"
              >
                {!tapSends && <Icon size={16} color={on ? c.text : c.textMuted} style={{ marginTop: 1.5 }} />}
                <View style={{ flex: 1, gap: 2 }}>
                  <Text style={[styles.optionLabel, { color: c.text }]}>
                    {o.label}
                    {o.recommended ? <Text style={{ color: c.textMuted, fontWeight: "400" }}>  Suggested</Text> : null}
                  </Text>
                  {!!o.description && !keyboardOpen && (
                    <Text style={[styles.caption, { color: c.textSecondary }]}>
                      {o.description}
                    </Text>
                  )}
                </View>
              </Pressable>
            );
          })}
        </ScrollView>
      )}

      {hasOtherInput && (
        <View
          style={[
            styles.otherBar,
            squircle(15),
            {
              backgroundColor: dark ? "rgba(255,255,255,0.08)" : "rgba(255,255,255,0.58)",
              borderColor: otherFocused || curOther.trim().length > 0 ? c.accent : c.borderSubtle,
            },
          ]}
        >
          <TextInput
            value={curOther}
            onChangeText={onChangeOther}
            onFocus={() => {
              setOtherFocused(true);
              onInputFocusChange?.(true);
            }}
            onBlur={() => {
              setOtherFocused(false);
              onInputFocusChange?.(false);
            }}
            placeholder={q.options?.length ? "Or type your own answer…" : "Type your answer…"}
            placeholderTextColor={c.textMuted}
            multiline
            returnKeyType={isSingle ? "default" : "next"}
            style={[styles.otherInput, { color: c.text }]}
            accessibilityLabel="Custom answer"
          />

          {otherFocused && (
            <Pressable
              onPress={() => {
                void Haptics.selectionAsync();
                Keyboard.dismiss();
              }}
              hitSlop={8}
              style={({ pressed }) => [
                styles.otherIconBtn,
                { backgroundColor: pressed ? c.surfaceHover : dark ? "rgba(255,255,255,0.08)" : "rgba(0,0,0,0.06)" },
              ]}
              accessibilityRole="button"
              accessibilityLabel="Dismiss keyboard"
            >
              <ChevronDown size={16} color={c.textSecondary} />
            </Pressable>
          )}

          {otherFocused && canSendInline && (
            <Pressable
              onPress={submit}
              hitSlop={8}
              style={({ pressed }) => [
                styles.otherSendOrb,
                { backgroundColor: c.accent, opacity: pressed ? 0.8 : 1 },
              ]}
              accessibilityRole="button"
              accessibilityLabel="Send answer"
            >
              <ArrowUp size={16} color={c.accentForeground} strokeWidth={2.5} />
            </Pressable>
          )}
        </View>
      )}

      {!tapSends && !(otherFocused && isSingle) && (
        <View style={styles.actions}>
          {isTaskAsk ? (
            <Button
              label="Later"
              onPress={() => {
                void Haptics.selectionAsync();
                onCollapse();
              }}
            />
          ) : (
            <Button label="Skip" onPress={skip} />
          )}
          <View style={{ flex: 1 }} />
          {!isSingle && safeStep > 0 && (
            <Button
              label="Back"
              onPress={() => {
                void Haptics.selectionAsync();
                Keyboard.dismiss();
                setStep((s) => Math.max(0, s - 1));
              }}
            />
          )}
          {!isSingle && safeStep < total - 1 ? (
            <Button
              label="Next"
              primary={stepReady}
              onPress={() => {
                void Haptics.selectionAsync();
                Keyboard.dismiss();
                setStep((s) => Math.min(total - 1, s + 1));
              }}
            />
          ) : (
            <Button label="Send" primary disabled={!allReady} onPress={submit} />
          )}
        </View>
      )}
    </Card>
  );
}

/** What came of the jobs, once none runs: a failed or stopped one isn't "finished". */
function endedJobs(jobs: MobileActivity["jobs"]): string | null {
  const count = (state: MobileActivity["jobs"][number]["state"]) => jobs.filter((j) => j.state === state).length;
  const done = count("done");
  const failed = count("failed");
  const stopped = jobs.length - done - failed;
  return [failed ? `${failed} failed` : null, done ? `${done} finished` : null, stopped ? `${stopped} stopped` : null].filter(Boolean).join(" · ") || null;
}

function jobState(s: MobileActivity["jobs"][number]["state"]): string {
  return s === "running" ? "Running" : s === "done" ? "Done" : s === "failed" ? "Failed" : "Stopped";
}

function workerProviderName(agent: MobileAgent | string): string {
  switch (agent) {
    case "claude":
      return "Claude Code";
    case "codex":
      return "Codex";
    case "antigravity":
      return "Antigravity";
    case "opencode":
      return "OpenCode";
    case "terminal":
      return "Terminal";
    default:
      return "Agent";
  }
}

const styles = StyleSheet.create({
  dock: { gap: 8, paddingHorizontal: 14, paddingBottom: 8 },
  jobDotSlot: { width: 14, alignItems: "center" },
  grabberWrap: { alignItems: "center", paddingTop: 1, paddingBottom: 5 },
  animatedGrabberWrap: { alignItems: "center", justifyContent: "center", overflow: "hidden" },
  grabber: { width: 34, height: 4, borderRadius: 2 },
  cardGlass: {
    paddingHorizontal: 14,
    paddingTop: 7,
    paddingBottom: 14,
    gap: 9,
  },
  activityGlass: {},
  activityInner: {
    paddingHorizontal: 14,
  },
  cardHeadWrap: { gap: 2 },
  cardHeadRow: { flexDirection: "row", alignItems: "center", gap: 8 },
  collapseBtn: {
    width: 28,
    height: 28,
    borderRadius: 14,
    alignItems: "center",
    justifyContent: "center",
  },
  kicker: { fontSize: type.micro, fontWeight: "700", textTransform: "uppercase", letterSpacing: 0.6 },
  title: { fontSize: 15, lineHeight: 21, fontWeight: "600" },
  detail: {
    fontFamily: type.mono,
    fontSize: 12,
    lineHeight: 17,
    padding: 10,
    borderRadius: 11,
    borderCurve: "continuous",
    overflow: "hidden",
  },
  caption: { fontSize: type.caption, lineHeight: 16 },
  foot: { fontSize: 11, textAlign: "center" },
  actions: { flexDirection: "row", gap: 8, justifyContent: "flex-end", alignItems: "center", marginTop: 2 },
  button: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 6,
    paddingHorizontal: 15,
    paddingVertical: 9,
    borderRadius: 13,
    borderCurve: "continuous",
    minHeight: 40,
  },
  buttonText: { fontSize: type.small, fontWeight: "600" },
  stepRow: { flexDirection: "row", flexWrap: "wrap", gap: 6 },
  stepPill: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    paddingHorizontal: 9,
    paddingVertical: 4,
    maxWidth: 150,
  },
  stepPillText: { fontSize: 11.5, fontWeight: "600" },
  optionsList: { gap: 7 },
  option: {
    flexDirection: "row",
    gap: 9,
    paddingHorizontal: 11,
    paddingVertical: 9.5,
    borderRadius: 13,
    borderCurve: "continuous",
    borderWidth: StyleSheet.hairlineWidth,
  },
  optionLabel: { fontSize: type.small, fontWeight: "500", lineHeight: 19 },
  otherBar: {
    flexDirection: "row",
    alignItems: "flex-end",
    gap: 6,
    paddingLeft: 11,
    paddingRight: 6,
    paddingVertical: 6,
    borderWidth: StyleSheet.hairlineWidth,
  },
  otherInput: {
    flex: 1,
    fontSize: type.small,
    lineHeight: 19,
    minHeight: 28,
    maxHeight: 88,
    paddingTop: 4,
    paddingBottom: 4,
    textAlignVertical: "center",
  },
  otherIconBtn: {
    width: 30,
    height: 30,
    borderRadius: 15,
    alignItems: "center",
    justifyContent: "center",
  },
  otherSendOrb: {
    width: 30,
    height: 30,
    borderRadius: 15,
    alignItems: "center",
    justifyContent: "center",
  },
  pagerRow: { flexDirection: "row", alignItems: "center", gap: 10 },
  pagerArrow: { fontSize: 20, lineHeight: 20 },
  activityHead: { flexDirection: "row", alignItems: "center", gap: 8 },
  activityText: { flex: 1, fontSize: type.caption, fontWeight: "500" },
  askDot: { width: 7.5, height: 7.5, borderRadius: 4 },
  miniDot: { width: 6, height: 6, borderRadius: 3 },
  lipChip: {
    flexDirection: "row",
    alignItems: "center",
    gap: 5,
    paddingHorizontal: 7.5,
    paddingVertical: 2.5,
    borderRadius: 999,
  },
  lipChipText: { fontSize: 11, fontWeight: "600" },
  planRow: { flexDirection: "row", gap: 10 },
  planMark: { width: 14, textAlign: "center" },
  planStep: { fontSize: type.small, lineHeight: 20 },
  job: { flexDirection: "row", gap: 8 },
  jobName: { fontSize: type.small, fontWeight: "500" },
  lipLogos: { flexDirection: "row", alignItems: "center", gap: 4 },
  sectionGroup: { gap: 8 },
  groupHead: { flexDirection: "row", alignItems: "center", gap: 6, paddingBottom: 1 },
  groupHeadTitle: { fontSize: 10.5, fontWeight: "600", letterSpacing: 0.6, textTransform: "uppercase" },
  groupHeadCount: { fontSize: 10.5, fontWeight: "500", fontVariant: ["tabular-nums"] },
  workerRow: { flexDirection: "row", alignItems: "center", gap: 10, paddingVertical: 2 },
  workerOrbitSlot: { width: 28, height: 28, alignItems: "center", justifyContent: "center", overflow: "visible" },
  workerName: { fontSize: type.small, fontWeight: "500", lineHeight: 19 },
  workerMeta: { fontSize: type.caption, lineHeight: 16 },
});
