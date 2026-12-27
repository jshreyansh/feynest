import * as Haptics from "expo-haptics";
import { ArrowUpRight, Check, ChevronDown, ChevronRight, ChevronUp, Layers, Square, SlidersHorizontal } from "lucide-react-native";
import { useEffect, useId, useState, type ReactNode } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import Svg, { Defs, LinearGradient, Rect, Stop } from "react-native-svg";
import Animated, {
  cancelAnimation,
  Easing,
  Extrapolation,
  FadeIn,
  FadeInUp,
  FadeOut,
  FadeOutUp,
  interpolate,
  useAnimatedStyle,
  useSharedValue,
  withDelay,
  withRepeat,
  withSequence,
  withSpring,
  withTiming,
} from "react-native-reanimated";
import type { MobileAgent } from "../../../../shared/mobile-protocol";
import { AgentLogo, AgentOrbit, ManagerMark } from "./AgentLogo";
import { GlassSurface, squircle } from "./Glass";
import { useFold } from "./fold";
import { agentLabel, alpha, stripMarkdown, type, useTheme } from "./theme";
import { useElapsed } from "./useElapsed";
import { useOnWallpaper } from "./wallpaper";
import { useTextBacking } from "./WallpaperLayers";

const ORB_SIZE = 54;
/** Side padding of the panel a reply sits on over a wallpaper. */
export const REPLY_PANEL_PAD = 13;

/**
 * Floating center emblem in the chat header (Apple HIG):
 * - Physically reactive on touch (spring compression + light haptic)
 * - Tap → opens the Agent Context Sheet (live jobs, plan, tasks, workdesk details)
 * - Long-press (hold) → medium haptic + Dynamic Island-style Live Peek Card
 *   with agent identity, live status, and 1-tap quick actions (Details / Stop / Switch)
 * - Threads: one circular Liquid Glass orb, always. The logo rests in it; when work starts it
 *   eases down while Feynest's 3D `AgentOrbit` blooms out of it, and the reverse when it ends
 * - Managers: the bare Feynest + agent lockup at rest, dissolving into that same orb for work
 * - Both follow one shared value (`work`, 0 → 1). Nothing mounts or unmounts. No status dot
 */
export function AgentOrb({
  agent,
  name,
  workdeskName,
  isManager = true,
  running,
  waiting = false,
  macOnline = true,
  statusLabel,
  showStatusBadge = false,
  onPress,
  onStop,
  onSwitch,
}: {
  agent: MobileAgent | string;
  name?: string;
  workdeskName?: string;
  isManager?: boolean;
  running: boolean;
  waiting?: boolean;
  macOnline?: boolean;
  statusLabel?: string | null;
  showStatusBadge?: boolean;
  onPress?: () => void;
  onStop?: () => void;
  onSwitch?: () => void;
}) {
  const { c, dark } = useTheme();
  const active = running || waiting;
  const [peekOpen, setPeekOpen] = useState(false);

  /** 0 at rest, 1 at work. Everything in the orb follows it. */
  const work = useSharedValue(active ? 1 : 0);
  const breath = useSharedValue(0);
  const pressScale = useSharedValue(1);

  useEffect(() => {
    work.value = withTiming(active ? 1 : 0, { duration: active ? 520 : 460, easing: Easing.inOut(Easing.cubic) });
    if (!active) {
      const stop = setTimeout(() => cancelAnimation(breath), 480);
      return () => clearTimeout(stop);
    }
    const beat = { duration: 1200, easing: Easing.inOut(Easing.quad) };
    breath.value = withSequence(withTiming(1, beat), withRepeat(withTiming(0, beat), -1, true));
  }, [active, work, breath]);

  const haloStyle = useAnimatedStyle(() => ({
    transform: [{ scale: 1 + 0.16 * breath.value * work.value }],
    opacity: (0.44 - 0.36 * breath.value) * work.value,
  }));

  // A thread's glass is always there. A manager's opens as its mark gives way.
  const glassStyle = useAnimatedStyle(() => {
    const k = isManager ? interpolate(work.value, [0.15, 0.8], [0, 1], Extrapolation.CLAMP) : 1;
    return { opacity: k, transform: [{ scale: 0.8 + 0.2 * k }] };
  });
  const markStyle = useAnimatedStyle(() => {
    const k = interpolate(work.value, [0, 0.6], [0, 1], Extrapolation.CLAMP);
    return { opacity: 1 - k, transform: [{ scale: 1 - 0.32 * k }] };
  });

  const pressStyle = useAnimatedStyle(() => ({
    transform: [{ scale: pressScale.value }],
  }));

  const haloBorder = dark ? "rgba(255, 255, 255, 0.34)" : "rgba(9, 9, 11, 0.24)";
  const haloFill = dark ? "rgba(255, 255, 255, 0.08)" : "rgba(9, 9, 11, 0.06)";
  const liveDotColor = !macOnline ? c.textMuted : waiting ? c.amber : c.green;

  const handlePressIn = () => {
    void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
    pressScale.value = withSpring(0.9, { damping: 14, stiffness: 380, mass: 0.7 });
  };

  const handlePressOut = () => {
    pressScale.value = withSpring(1, { damping: 12, stiffness: 320, mass: 0.7 });
  };

  const handlePress = () => {
    if (peekOpen) {
      setPeekOpen(false);
      return;
    }
    void Haptics.selectionAsync();
    onPress?.();
  };

  const handleLongPress = () => {
    void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
    pressScale.value = withSequence(
      withSpring(1.06, { damping: 10, stiffness: 360 }),
      withSpring(1, { damping: 14, stiffness: 320 }),
    );
    setPeekOpen((prev) => !prev);
  };

  const agentTitle = name?.trim() || (isManager ? "Manager" : agentLabel(agent as MobileAgent));
  const statusCopy = !macOnline
    ? "Mac away"
    : waiting
      ? "Waiting for your reply"
      : statusLabel || (running ? "Working on it" : "Ready · Connected");

  return (
    <View style={styles.orbColumn} pointerEvents="box-none">
      <Pressable
        onPressIn={handlePressIn}
        onPressOut={handlePressOut}
        onPress={handlePress}
        onLongPress={handleLongPress}
        delayLongPress={260}
        hitSlop={10}
        accessibilityRole="button"
        accessibilityLabel={`${agentTitle}, ${statusCopy}. Tap for details, hold for quick actions.`}
        style={styles.orbHit}
      >
        <Animated.View
          pointerEvents="none"
          style={[
            styles.halo,
            { borderColor: haloBorder, backgroundColor: haloFill },
            haloStyle,
          ]}
        />
        <Animated.View style={[styles.orbWrap, pressStyle]}>
          <Animated.View style={[styles.orbStateLayer, glassStyle]}>
            <GlassSurface radius={ORB_SIZE / 2} shape="circle" effect="clear" interactive style={styles.orbGlass}>
              <AgentOrbit
                agent={agent}
                size={40}
                restIcon={28}
                active={active}
                still={waiting}
                mix={work}
                tileColor={c.text}
              />
            </GlassSurface>
          </Animated.View>
          {isManager && (
            <Animated.View style={[styles.orbStateLayer, markStyle]}>
              <ManagerMark agent={agent} size={36} bare ringColor={c.bg} />
            </Animated.View>
          )}
        </Animated.View>
      </Pressable>

      {/* Hold-triggered Dynamic Peek Card */}
      {peekOpen ? (
        <Animated.View
          entering={FadeInUp.springify().damping(18).stiffness(280)}
          exiting={FadeOutUp.duration(140)}
          style={styles.peekWrap}
        >
          <GlassSurface radius={22} effect="regular" style={[styles.peekCard, { borderColor: c.border }]}>
            <View style={styles.peekHeader}>
              <View style={[styles.peekIconWell, squircle(11), { backgroundColor: c.accentSoft }]}>
                <AgentLogo agent={agent} size={18} />
              </View>
              <View style={{ flex: 1 }}>
                <Text style={[styles.peekTitle, { color: c.text }]} numberOfLines={1}>
                  {agentTitle}
                </Text>
                <Text style={[styles.peekSub, { color: c.textSecondary }]} numberOfLines={1}>
                  {agentLabel(agent as MobileAgent)}
                  {workdeskName ? ` · ${workdeskName}` : ""}
                </Text>
              </View>
              <View style={[styles.peekLiveDot, { backgroundColor: liveDotColor }]} />
            </View>

            <Text style={[styles.peekStatus, { color: waiting ? c.textSecondary : c.textMuted }]} numberOfLines={1}>
              {statusCopy}
            </Text>

            <View style={styles.peekActions}>
              {onPress && (
                <Pressable
                  onPress={() => {
                    void Haptics.selectionAsync();
                    setPeekOpen(false);
                    onPress();
                  }}
                  style={({ pressed }) => [
                    styles.peekActionBtn,
                    squircle(12),
                    { backgroundColor: c.accentSoft, opacity: pressed ? 0.72 : 1 },
                  ]}
                >
                  <SlidersHorizontal size={13} color={c.text} />
                  <Text style={[styles.peekActionText, { color: c.text }]}>Details</Text>
                </Pressable>
              )}
              {running && onStop && (
                <Pressable
                  onPress={() => {
                    void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Warning);
                    setPeekOpen(false);
                    onStop();
                  }}
                  style={({ pressed }) => [
                    styles.peekActionBtn,
                    squircle(12),
                    { backgroundColor: c.surfaceHover, opacity: pressed ? 0.72 : 1 },
                  ]}
                >
                  <Square size={11} color={c.red} fill={c.red} />
                  <Text style={[styles.peekActionText, { color: c.text }]}>Stop</Text>
                </Pressable>
              )}
              {onSwitch && (
                <Pressable
                  onPress={() => {
                    void Haptics.selectionAsync();
                    setPeekOpen(false);
                    onSwitch();
                  }}
                  style={({ pressed }) => [
                    styles.peekActionBtn,
                    squircle(12),
                    { backgroundColor: c.accentSoft, opacity: pressed ? 0.72 : 1 },
                  ]}
                >
                  <Layers size={13} color={c.text} />
                  <Text style={[styles.peekActionText, { color: c.text }]}>Threads</Text>
                </Pressable>
              )}
            </View>
          </GlassSurface>
        </Animated.View>
      ) : (
        showStatusBadge &&
        !!statusLabel && (
          <Animated.View entering={FadeIn.duration(180)} exiting={FadeOut.duration(140)} style={styles.orbBadgeWrap}>
            <Pressable onPress={handlePress}>
              <View
                style={[
                  styles.orbBadge,
                  squircle(12),
                  {
                    backgroundColor: dark ? "rgba(24, 23, 21, 0.94)" : "rgba(250, 249, 247, 0.96)",
                    borderColor: waiting ? c.amberSoft : c.border,
                  },
                ]}
              >
                <Text style={[styles.orbBadgeText, { color: waiting ? c.amber : c.text }]} numberOfLines={1}>
                  {statusLabel}
                </Text>
              </View>
            </Pressable>
          </Animated.View>
        )
      )}
    </View>
  );
}

/**
 * Calm inline live-status line in the chat area (Claude Duet style):
 * no second rotating orb, no tag/pill border, no timer clutter — just 3 softly
 * pulsating dots + gently shimmering status text while the top AgentOrb animates.
 */
export function ThinkingPill({
  label,
  waiting = false,
  onPress,
}: {
  label: string;
  waiting?: boolean;
  onPress?: () => void;
}) {
  const { c } = useTheme();
  const shimmer = useSharedValue(0.46);

  useEffect(() => {
    shimmer.value = withRepeat(
      withSequence(
        withTiming(0.96, { duration: 850, easing: Easing.inOut(Easing.ease) }),
        withTiming(0.42, { duration: 850, easing: Easing.inOut(Easing.ease) }),
      ),
      -1,
      false,
    );
  }, [shimmer]);

  const backing = useTextBacking();
  const textStyle = useAnimatedStyle(() => ({ opacity: shimmer.value }));
  const dotColor = waiting ? c.amber : c.textSecondary;

  return (
    <Animated.View entering={FadeIn.duration(200)} exiting={FadeOut.duration(150)} style={{ alignSelf: "flex-start" }}>
      <Pressable
        onPress={onPress}
        disabled={!onPress}
        accessibilityRole="button"
        accessibilityLabel={label}
        style={({ pressed }) => [styles.thinkingRow, backing, { opacity: pressed ? 0.72 : 1 }]}
      >
        <View style={styles.thinkingDots}>
          {waiting ? (
            <View style={[styles.waitDot, { backgroundColor: dotColor }]} />
          ) : (
            <>
              <CascadeDot delay={0} color={dotColor} size={5} />
              <CascadeDot delay={150} color={dotColor} size={5} />
              <CascadeDot delay={300} color={dotColor} size={5} />
            </>
          )}
        </View>
        <Animated.Text style={[styles.thinkingText, { color: waiting ? c.text : c.textSecondary }, textStyle]} numberOfLines={1}>
          {label}
        </Animated.Text>
      </Pressable>
    </Animated.View>
  );
}

/**
 * Claude Duet-style 3-dot cascading typing indicator right as a reply starts arriving.
 */
export function TypingDots() {
  const { c } = useTheme();
  const backing = useTextBacking();
  return (
    <Animated.View
      entering={FadeIn.duration(180)}
      exiting={FadeOut.duration(120)}
      style={[styles.typingInline, backing && { ...backing, paddingTop: 9, paddingBottom: 9 }]}
      accessibilityLabel="Writing reply"
    >
      <CascadeDot delay={0} color={c.textSecondary} size={6} />
      <CascadeDot delay={160} color={c.textSecondary} size={6} />
      <CascadeDot delay={320} color={c.textSecondary} size={6} />
    </Animated.View>
  );
}

function CascadeDot({ delay, color, size = 6 }: { delay: number; color: string; size?: number }) {
  const progress = useSharedValue(0);
  useEffect(() => {
    progress.value = withDelay(
      delay,
      withRepeat(
        withSequence(
          withTiming(1, { duration: 380, easing: Easing.out(Easing.quad) }),
          withTiming(0, { duration: 460, easing: Easing.in(Easing.quad) }),
          withTiming(0, { duration: 240 }),
        ),
        -1,
        false,
      ),
    );
    return () => cancelAnimation(progress);
  }, [delay, progress]);

  const anim = useAnimatedStyle(() => ({
    opacity: 0.3 + progress.value * 0.7,
    transform: [{ translateY: -progress.value * 2.2 }, { scale: 0.85 + progress.value * 0.25 }],
  }));

  return <Animated.View style={[{ width: size, height: size, borderRadius: size / 2, backgroundColor: color }, anim]} />;
}

export type ReceiptState = "sending" | "waiting" | "delivered" | "working" | "sent" | "seen" | "queued" | "steered";

/**
 * Micro delivery receipt beneath the newest user bubble, three honest states:
 * `Sending` (on its way) → `Delivered` (the Mac has it) → `Working` (the agent took it up).
 * `Steered`: it went into the turn already running. `queued` (saved on the Mac, waiting there)
 * says why it waits in the words given. Each change crossfades in place. `sent`/`seen` are older names, read as `delivered`.
 */
export function DeliveryReceipt({ state, words }: { state: ReceiptState; words?: string }) {
  const { c } = useTheme();
  const onWallpaper = useOnWallpaper();
  const s = state === "sent" || state === "seen" ? "delivered" : state;
  const label = words ? words : s === "queued" ? "Saved" : s === "steered" ? "Steered" : s === "sending" ? "Sending" : s === "waiting" ? "Waiting for Mac" : s === "working" ? "Working" : "Delivered";
  const tone = s === "waiting" || onWallpaper ? c.textSecondary : c.textMuted;

  // Its own capsule on a wallpaper (symmetric, hairline rim); off it, a bare centred line
  // whose right edge sits flush with the bubble above.
  return (
    <Animated.View
      entering={FadeIn.duration(180)}
      style={[
        styles.receiptRow,
        onWallpaper ? [styles.receiptPill, { backgroundColor: alpha(c.bg, 0.62), borderColor: c.borderSubtle }] : styles.receiptBare,
      ]}
      accessibilityLabel={label}
    >
      <Animated.View key={s} entering={FadeIn.duration(220)} exiting={FadeOut.duration(120)} style={styles.receiptMark}>
        {s === "delivered" || s === "queued" || s === "steered" ? (
          <Check size={11} color={tone} strokeWidth={2.6} />
        ) : s === "working" ? (
          <CascadeDot delay={0} color={c.warmAccent} size={5.5} />
        ) : (
          <View style={[styles.receiptDot, { backgroundColor: s === "waiting" ? c.text : c.textMuted, opacity: s === "sending" ? 0.7 : 1 }]} />
        )}
      </Animated.View>
      <Animated.Text key={`t-${label}`} entering={FadeIn.duration(220)} style={[styles.receiptText, { color: tone }]}>
        {label}
      </Animated.Text>
    </Animated.View>
  );
}

/**
 * The live line in the agent's own turn (Claude Duet style), never a pill over the orb:
 * `··· Searching references · 33s ›`, the current file or command quietly beneath it,
 * and whatever the agent last said between steps kept on screen as a muted checkpoint
 * so interim words never vanish when the next tool starts. No step numbers. Tapping it
 * opens the live steps. The timer ticks inside this row only.
 */
export function LiveTurnRow({
  label,
  startedAt,
  waiting = false,
  detail,
  checkpoint,
  onPress,
}: {
  label: string;
  startedAt: number | null;
  waiting?: boolean;
  detail?: string | null;
  checkpoint?: string | null;
  onPress?: () => void;
}) {
  const { c } = useTheme();
  const onWallpaper = useOnWallpaper();
  const time = useElapsed(startedAt, !waiting);
  const shimmer = useSharedValue(0.5);

  useEffect(() => {
    if (waiting) {
      cancelAnimation(shimmer);
      shimmer.value = withTiming(1, { duration: 200 });
      return;
    }
    shimmer.value = withRepeat(
      withSequence(
        withTiming(1, { duration: 900, easing: Easing.inOut(Easing.ease) }),
        withTiming(0.5, { duration: 900, easing: Easing.inOut(Easing.ease) }),
      ),
      -1,
      false,
    );
    return () => cancelAnimation(shimmer);
  }, [shimmer, waiting]);

  const textStyle = useAnimatedStyle(() => ({ opacity: shimmer.value }));
  const dotColor = waiting ? c.amber : c.textSecondary;
  const quiet = onWallpaper ? c.textSecondary : c.textMuted;
  const cleanCheckpoint = checkpoint ? stripMarkdown(checkpoint).replace(/\s+/g, " ").trim() : "";

  // Hold the last tool detail briefly (~380ms) across rapid tool-to-tool gaps so the live
  // pill doesn't collapse and re-expand by 18px on every step and jitter the chat list.
  const [shownDetail, setShownDetail] = useState<string | null>(detail ?? null);
  useEffect(() => {
    if (detail) {
      setShownDetail(detail);
      return;
    }
    if (waiting) {
      setShownDetail(null);
      return;
    }
    const timer = setTimeout(() => setShownDetail(null), 380);
    return () => clearTimeout(timer);
  }, [detail, waiting]);

  return (
    <Animated.View
      entering={FadeIn.duration(200)}
      exiting={FadeOut.duration(150)}
      style={[
        styles.liveStrip,
        onWallpaper && [styles.liveStripPanel, squircle(14), { backgroundColor: alpha(c.bg, 0.6), borderColor: c.borderSubtle }],
      ]}
    >
      <Pressable
        onPress={
          onPress
            ? () => {
                void Haptics.selectionAsync();
                onPress();
              }
            : undefined
        }
        disabled={!onPress}
        hitSlop={8}
        accessibilityRole="button"
        accessibilityLabel={`${label}${!waiting && time ? `, ${time}` : ""}. Show the live steps.`}
        style={({ pressed }) => [styles.liveTop, { opacity: pressed ? 0.62 : 1 }]}
      >
        <View style={styles.thinkingDots}>
          {waiting ? (
            <View style={[styles.waitDot, { backgroundColor: dotColor }]} />
          ) : (
            <>
              <CascadeDot delay={0} color={dotColor} size={5} />
              <CascadeDot delay={150} color={dotColor} size={5} />
              <CascadeDot delay={300} color={dotColor} size={5} />
            </>
          )}
        </View>
        <Animated.Text
          style={[styles.liveAction, { color: waiting ? c.text : onWallpaper ? c.text : c.textSecondary }, textStyle]}
          numberOfLines={1}
        >
          {label}
        </Animated.Text>
        {!waiting && !!time && (
          <>
            <Text style={[styles.liveSep, { color: quiet }]}>·</Text>
            <Text style={[styles.liveTimer, { color: quiet }]}>{time}</Text>
          </>
        )}
        {!!onPress && <ChevronRight size={13} color={quiet} style={styles.liveChev} />}
      </Pressable>
      {!!shownDetail && (
        <Text
          style={[styles.liveSub, { color: quiet, opacity: detail ? 1 : 0.55 }]}
          numberOfLines={1}
          ellipsizeMode="middle"
        >
          {shownDetail}
        </Text>
      )}
      {!!cleanCheckpoint && (
        <Animated.View entering={FadeIn.duration(200)} style={[styles.checkpoint, { borderLeftColor: c.border }]}>
          <Text style={[styles.checkpointText, { color: onWallpaper ? c.textSecondary : c.textMuted }]} numberOfLines={3}>
            {cleanCheckpoint}
          </Text>
        </Animated.View>
      )}
    </Animated.View>
  );
}

/**
 * Long user messages (like pasted build logs) collapse cleanly to 6 lines with a
 * subtle "Show more" toggle, just like Claude Duet iOS.
 */
export function ExpandableUserText({ text, color }: { text: string; color: string }) {
  const { c } = useTheme();
  const [expanded, setExpanded] = useState(false);
  const isLong = text.length > 260 || text.split("\n").length > 6;

  if (!isLong) {
    return (
      <Text style={[styles.userText, { color }]}>
        {text}
      </Text>
    );
  }

  return (
    <View style={{ gap: 6 }}>
      <Text style={[styles.userText, { color }]} numberOfLines={expanded ? undefined : 6}>
        {text}
      </Text>
      <Pressable
        onPress={() => {
          void Haptics.selectionAsync();
          setExpanded((e) => !e);
        }}
        hitSlop={8}
        accessibilityRole="button"
      >
        <Text style={[styles.showMore, { color: c.textSecondary }]}>{expanded ? "Show less" : "Show more"}</Text>
      </Pressable>
    </View>
  );
}

/**
 * Collapsible container for long replies & task updates. Folds to `collapsedHeight` once
 * its content passes `collapseAbove`, and opens and closes with a Reanimated clip instead
 * of a snap.
 *
 * - `estimatedHeight` lets it start folded on frame one (no full-height flash).
 * - `shouldCollapse` is read when it mounts: content that's already on screen is never
 *   folded under the reader later. Turning it off unfolds at once.
 * - Off a wallpaper the cut fades into the solid background. On a wallpaper (no masks in
 *   the binary) a light veil softens the cut and lets go again under the toggle, at the
 *   panel's own tint, so there's no dark band.
 */
export function ExpandableContent({
  children,
  fadeColor,
  collapsedHeight = 230,
  collapseAbove,
  shouldCollapse = true,
  estimatedHeight,
  onOpenReader,
  readerAbove = 620,
}: {
  children: ReactNode;
  fadeColor: string;
  collapsedHeight?: number;
  /** Only content taller than this folds. Default: a little over `collapsedHeight`. */
  collapseAbove?: number;
  shouldCollapse?: boolean;
  estimatedHeight?: number;
  /** Shows `Open Reader ↗` beside the toggle once the content is long enough to want it. */
  onOpenReader?: () => void;
  readerAbove?: number;
}) {
  const { c } = useTheme();
  const onWallpaper = useOnWallpaper();
  const [expanded, setExpanded] = useState(false);

  const limit = collapseAbove ?? collapsedHeight + 28;
  // `folded` reads the measurement as useFold reports it; before that, the estimate.
  const [knownHeight, setKnownHeight] = useState(0);
  const height = knownHeight || estimatedHeight || 0;
  const overflow = shouldCollapse && height > limit;
  const folded = overflow && !expanded;
  const { measured, onContentLayout, clipStyle, fadeStyle } = useFold({ folded, collapsedHeight });
  useEffect(() => {
    if (measured) setKnownHeight(measured);
  }, [measured]);

  const uid = useId().replace(/[^a-zA-Z0-9]/g, "");
  const gradId = `exp-fade-${uid}`;
  const hiddenLines = Math.max(1, Math.round((height - collapsedHeight) / 23.5));
  const showReader = !!onOpenReader && height > readerAbove;

  const toggle = () => {
    void Haptics.selectionAsync();
    setExpanded((v) => !v);
  };

  return (
    <View>
      <Animated.View style={[{ overflow: "hidden" }, overflow ? clipStyle : null]}>
        <View onLayout={onContentLayout}>{children}</View>
        {overflow && !onWallpaper && (
          <Animated.View pointerEvents="none" style={[styles.expandFade, fadeStyle]}>
            <Svg width="100%" height="100%" preserveAspectRatio="none">
              <Defs>
                <LinearGradient id={gradId} x1="0" y1="0" x2="0" y2="1">
                  <Stop offset="0%" stopColor={fadeColor} stopOpacity={0} />
                  <Stop offset="38%" stopColor={fadeColor} stopOpacity={0.55} />
                  <Stop offset="72%" stopColor={fadeColor} stopOpacity={0.93} />
                  <Stop offset="90%" stopColor={fadeColor} stopOpacity={1} />
                  <Stop offset="100%" stopColor={fadeColor} stopOpacity={1} />
                </LinearGradient>
              </Defs>
              <Rect x="0" y="0" width="100%" height="100%" fill={`url(#${gradId})`} />
            </Svg>
          </Animated.View>
        )}
      </Animated.View>
      {/* On a wallpaper: dissolve the last ~2 lines to ~96% right at the clip edge so no half-sliced letters show, then taper softly behind the footer. */}
      {overflow && onWallpaper && (
        <Animated.View pointerEvents="none" style={[styles.expandVeil, { top: collapsedHeight - 68 }, fadeStyle]}>
          <Svg width="100%" height="100%" preserveAspectRatio="none">
            <Defs>
              <LinearGradient id={`${gradId}-veil`} x1="0" y1="0" x2="0" y2="1">
                <Stop offset="0%" stopColor={fadeColor} stopOpacity={0} />
                <Stop offset="34%" stopColor={fadeColor} stopOpacity={0.44} />
                <Stop offset="60%" stopColor={fadeColor} stopOpacity={0.88} />
                <Stop offset="72%" stopColor={fadeColor} stopOpacity={0.96} />
                <Stop offset="85%" stopColor={fadeColor} stopOpacity={0.48} />
                <Stop offset="100%" stopColor={fadeColor} stopOpacity={0} />
              </LinearGradient>
            </Defs>
            <Rect x="0" y="0" width="100%" height="100%" fill={`url(#${gradId}-veil)`} />
          </Svg>
        </Animated.View>
      )}
      {(overflow || showReader) && (
        <View style={styles.expandFooter}>
          {overflow && (
            <Pressable
              onPress={toggle}
              hitSlop={10}
              style={({ pressed }) => [styles.expandToggle, { opacity: pressed ? 0.6 : 1 }]}
              accessibilityRole="button"
              accessibilityState={{ expanded }}
              accessibilityLabel={expanded ? "Show less" : `Show ${hiddenLines} more lines`}
            >
              {expanded ? <ChevronUp size={14} color={c.textSecondary} /> : <ChevronDown size={14} color={c.textSecondary} />}
              <Text style={[styles.showMore, { color: c.textSecondary }]}>
                {expanded ? "Show less" : `Show more · ${hiddenLines} ${hiddenLines === 1 ? "line" : "lines"}`}
              </Text>
            </Pressable>
          )}
          {showReader && (
            <Pressable
              onPress={() => {
                void Haptics.selectionAsync();
                onOpenReader?.();
              }}
              hitSlop={10}
              style={({ pressed }) => [styles.expandToggle, { opacity: pressed ? 0.6 : 1 }]}
              accessibilityRole="button"
              accessibilityLabel="Open in Reader"
            >
              <Text style={[styles.showMore, { color: c.textSecondary }]}>Open Reader</Text>
              <ArrowUpRight size={13} color={c.textSecondary} />
            </Pressable>
          )}
        </View>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  orbColumn: { alignItems: "center" },
  orbHit: { width: ORB_SIZE, height: ORB_SIZE, alignItems: "center", justifyContent: "center" },
  orbWrap: { width: ORB_SIZE, height: ORB_SIZE, alignItems: "center", justifyContent: "center" },
  orbStateLayer: {
    position: "absolute",
    top: 0,
    right: 0,
    bottom: 0,
    left: 0,
    alignItems: "center",
    justifyContent: "center",
  },
  halo: {
    position: "absolute",
    width: ORB_SIZE + 2,
    height: ORB_SIZE + 2,
    borderRadius: (ORB_SIZE + 2) / 2,
    borderWidth: 1.5,
  },
  orbGlass: {
    width: ORB_SIZE,
    height: ORB_SIZE,
    alignItems: "center",
    justifyContent: "center",
  },
  peekWrap: {
    marginTop: 8,
    width: 248,
    zIndex: 30,
  },
  peekCard: {
    padding: 13,
    gap: 8,
    borderWidth: StyleSheet.hairlineWidth,
    shadowColor: "#000",
    shadowOpacity: 0.28,
    shadowRadius: 18,
    shadowOffset: { width: 0, height: 8 },
  },
  peekHeader: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
  },
  peekIconWell: {
    width: 32,
    height: 32,
    alignItems: "center",
    justifyContent: "center",
  },
  peekTitle: { fontSize: 14, fontWeight: "700", letterSpacing: -0.2 },
  peekSub: { fontSize: 11.5, fontWeight: "500" },
  peekLiveDot: { width: 7.5, height: 7.5, borderRadius: 4 },
  peekStatus: { fontSize: 12, fontWeight: "500", paddingHorizontal: 2 },
  peekActions: { flexDirection: "row", gap: 6, marginTop: 2 },
  peekActionBtn: {
    flex: 1,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 5,
    paddingVertical: 7.5,
    paddingHorizontal: 8,
  },
  peekActionText: { fontSize: 12, fontWeight: "600" },
  orbBadgeWrap: { marginTop: 2, zIndex: 2 },
  orbBadge: {
    paddingHorizontal: 11,
    paddingVertical: 4,
    borderWidth: StyleSheet.hairlineWidth,
    maxWidth: 210,
    shadowColor: "#000",
    shadowOpacity: 0.2,
    shadowRadius: 6,
    shadowOffset: { width: 0, height: 2 },
  },
  orbBadgeText: { fontSize: 11.5, fontWeight: "600", letterSpacing: -0.1 },
  thinkingRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    paddingHorizontal: 6,
    paddingVertical: 5,
  },
  thinkingDots: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    paddingTop: 1,
  },
  waitDot: { width: 6, height: 6, borderRadius: 3 },
  thinkingText: { fontSize: 13.5, fontWeight: "500", letterSpacing: -0.1 },
  typingInline: {
    alignSelf: "flex-start",
    flexDirection: "row",
    alignItems: "center",
    gap: 5,
    paddingHorizontal: 8,
    paddingVertical: 8,
  },
  receiptRow: { flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 5, alignSelf: "flex-end" },
  receiptPill: {
    paddingHorizontal: 9,
    paddingVertical: 4,
    borderRadius: 12,
    borderCurve: "continuous",
    borderWidth: StyleSheet.hairlineWidth,
  },
  receiptBare: { paddingHorizontal: 2, paddingVertical: 2 },
  receiptMark: { width: 11, height: 11, alignItems: "center", justifyContent: "center" },
  receiptDot: { width: 5.5, height: 5.5, borderRadius: 3 },
  receiptText: { fontSize: 11.5, lineHeight: 14, fontWeight: "500", letterSpacing: -0.05, includeFontPadding: false },
  liveStrip: { alignSelf: "flex-start", maxWidth: "100%", gap: 4, paddingHorizontal: 6, paddingVertical: 4 },
  liveStripPanel: { minWidth: 132, paddingHorizontal: 11, paddingVertical: 8, borderWidth: StyleSheet.hairlineWidth },
  liveTop: { flexDirection: "row", alignItems: "center", gap: 8, alignSelf: "flex-start", maxWidth: "100%" },
  liveAction: { fontSize: 13.5, fontWeight: "500", letterSpacing: -0.1, flexShrink: 1 },
  liveSep: { fontSize: 13, marginHorizontal: -2, opacity: 0.7 },
  liveTimer: { fontFamily: type.mono, fontSize: 12, fontVariant: ["tabular-nums"] },
  liveChev: { marginLeft: -2 },
  liveSub: { fontFamily: type.mono, fontSize: 11.5, paddingLeft: 27, marginTop: -1 },
  checkpoint: { marginLeft: 27, marginTop: 3, paddingLeft: 9, borderLeftWidth: 2 },
  checkpointText: { fontSize: 13, lineHeight: 18.5, letterSpacing: -0.05 },
  userText: { fontSize: type.body, lineHeight: 22 },
  showMore: { fontSize: 13.5, fontWeight: "600" },
  expandFade: {
    position: "absolute",
    left: 0,
    right: 0,
    bottom: 0,
    height: 76,
  },
  /** Peaks at the cut (72% down = collapsedHeight) to dissolve sliced lines, then clears behind the footer. */
  expandVeil: { position: "absolute", left: -REPLY_PANEL_PAD, right: -REPLY_PANEL_PAD, height: 94 },
  expandFooter: { flexDirection: "row", alignItems: "center", gap: 18, paddingTop: 10, paddingBottom: 3 },
  expandToggle: { flexDirection: "row", alignItems: "center", gap: 4 },
});
