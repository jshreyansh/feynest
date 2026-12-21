import * as Haptics from "expo-haptics";
import { Layers, Square, SlidersHorizontal } from "lucide-react-native";
import { useEffect, useState, type ReactNode } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import Svg, { Defs, LinearGradient, Rect, Stop } from "react-native-svg";
import Animated, {
  Easing,
  FadeIn,
  FadeInUp,
  FadeOut,
  FadeOutUp,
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
import { agentLabel, type, useTheme } from "./theme";

/**
 * Floating center Liquid Glass squircle emblem in the chat header (Apple HIG):
 * - Physically reactive on touch (spring compression + specular rim flare + light haptic)
 * - Tap → opens the Agent Context Sheet (live jobs, plan, tasks, workdesk details)
 * - Long-press (hold) → medium haptic + Dynamic Island-style Live Peek Card
 *   with agent identity, live status, and 1-tap quick actions (Details / Stop / Switch)
 * - Idle: Feynest `ManagerMark` (for managers) or crisp `AgentLogo` (for worker threads)
 * - Working / Waiting: morphs into Feynest's animated 3D `AgentOrbit` + warm breathing aura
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

  const ringScale = useSharedValue(1);
  const ringOpacity = useSharedValue(0);
  const pressScale = useSharedValue(1);
  const sheen = useSharedValue(0);

  useEffect(() => {
    if (!active) {
      ringScale.value = withTiming(1, { duration: 220 });
      ringOpacity.value = withTiming(0, { duration: 220 });
      return;
    }
    ringScale.value = 1;
    ringOpacity.value = 0.44;
    ringScale.value = withRepeat(
      withSequence(
        withTiming(1.16, { duration: 1200, easing: Easing.out(Easing.quad) }),
        withTiming(1, { duration: 1200, easing: Easing.inOut(Easing.quad) }),
      ),
      -1,
      false,
    );
    ringOpacity.value = withRepeat(
      withSequence(
        withTiming(0.08, { duration: 1200, easing: Easing.out(Easing.quad) }),
        withTiming(0.44, { duration: 1200, easing: Easing.inOut(Easing.quad) }),
      ),
      -1,
      false,
    );
  }, [active, ringScale, ringOpacity]);

  const haloStyle = useAnimatedStyle(() => ({
    transform: [{ scale: ringScale.value }],
    opacity: ringOpacity.value,
  }));

  const pressStyle = useAnimatedStyle(() => ({
    transform: [{ scale: pressScale.value }],
  }));

  const sheenStyle = useAnimatedStyle(() => ({
    opacity: sheen.value * (dark ? 0.24 : 0.38),
  }));

  const haloBorder = dark ? "rgba(255, 255, 255, 0.34)" : "rgba(9, 9, 11, 0.24)";
  const haloFill = dark ? "rgba(255, 255, 255, 0.08)" : "rgba(9, 9, 11, 0.06)";
  const liveDotColor = !macOnline ? c.textMuted : waiting ? c.amber : c.green;

  const handlePressIn = () => {
    void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
    pressScale.value = withSpring(0.9, { damping: 14, stiffness: 380, mass: 0.7 });
    sheen.value = withTiming(1, { duration: 130 });
  };

  const handlePressOut = () => {
    pressScale.value = withSpring(1, { damping: 12, stiffness: 320, mass: 0.7 });
    sheen.value = withTiming(0, { duration: 220 });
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
            squircle(21),
            { borderColor: haloBorder, backgroundColor: haloFill },
            haloStyle,
          ]}
        />
        <Animated.View style={[styles.orbWrap, pressStyle]}>
          <GlassSurface
            radius={19}
            interactive
            style={[
              styles.orbGlass,
              {
                borderColor: dark ? "rgba(255,255,255,0.16)" : "rgba(0,0,0,0.09)",
              },
            ]}
          >
            {/* Delicate specular highlight along upper rim */}
            <Animated.View
              pointerEvents="none"
              style={[
                styles.sheenOverlay,
                squircle(19),
                { backgroundColor: "#ffffff" },
                sheenStyle,
              ]}
            />
            {active ? (
              <Animated.View key="orbit" entering={FadeIn.duration(220)} exiting={FadeOut.duration(160)}>
                <AgentOrbit agent={agent} size={38} still={waiting} tileColor={c.text} />
              </Animated.View>
            ) : isManager ? (
              <Animated.View key="mark" entering={FadeIn.duration(220)} exiting={FadeOut.duration(160)}>
                <ManagerMark agent={agent} size={28} ringColor={dark ? "#18181b" : "#f5f5f7"} />
              </Animated.View>
            ) : (
              <Animated.View key="logo" entering={FadeIn.duration(220)} exiting={FadeOut.duration(160)}>
                <AgentLogo agent={agent} size={27} />
              </Animated.View>
            )}
          </GlassSurface>

          {/* Subtle status micro-dot anchored on lower-right corner of the squircle */}
          <View
            pointerEvents="none"
            style={[
              styles.statusDotOuter,
              { backgroundColor: c.bg },
            ]}
          >
            <View style={[styles.statusDotInner, { backgroundColor: liveDotColor }]} />
          </View>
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

            <Text style={[styles.peekStatus, { color: waiting ? c.amber : c.textMuted }]} numberOfLines={1}>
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
                    { backgroundColor: c.redSoft, opacity: pressed ? 0.72 : 1 },
                  ]}
                >
                  <Square size={11} color={c.red} fill={c.red} />
                  <Text style={[styles.peekActionText, { color: c.red }]}>Stop</Text>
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

  const textStyle = useAnimatedStyle(() => ({ opacity: shimmer.value }));
  const dotColor = waiting ? c.amber : c.textSecondary;

  return (
    <Animated.View entering={FadeIn.duration(200)} exiting={FadeOut.duration(150)} style={{ alignSelf: "flex-start" }}>
      <Pressable
        onPress={onPress}
        disabled={!onPress}
        accessibilityRole="button"
        accessibilityLabel={label}
        style={({ pressed }) => [styles.thinkingRow, { opacity: pressed ? 0.72 : 1 }]}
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
        <Animated.Text style={[styles.thinkingText, { color: waiting ? c.amber : c.textSecondary }, textStyle]} numberOfLines={1}>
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
  return (
    <Animated.View
      entering={FadeIn.duration(180)}
      exiting={FadeOut.duration(120)}
      style={styles.typingInline}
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
  }, [delay, progress]);

  const anim = useAnimatedStyle(() => ({
    opacity: 0.3 + progress.value * 0.7,
    transform: [{ translateY: -progress.value * 2.2 }, { scale: 0.85 + progress.value * 0.25 }],
  }));

  return <Animated.View style={[{ width: size, height: size, borderRadius: size / 2, backgroundColor: color }, anim]} />;
}

/**
 * Micro delivery receipt beneath the newest user bubble:
 * `● Sending` → `● Seen` (warm terracotta dot) → `Seen` (calm muted once settled).
 */
export function DeliveryReceipt({ state }: { state: "sending" | "waiting" | "sent" | "seen" }) {
  const { c } = useTheme();
  const dotColor = state === "waiting" ? c.text : state === "sent" ? c.textSecondary : state === "sending" ? c.textMuted : null;
  const label = state === "sending" ? "Sending" : state === "waiting" ? "Waiting for Mac" : "Seen";

  return (
    <Animated.View entering={FadeIn.duration(180)} style={styles.receiptRow}>
      {dotColor && <View style={[styles.receiptDot, { backgroundColor: dotColor }]} />}
      <Text style={[styles.receiptText, { color: state === "waiting" ? c.textSecondary : c.textMuted }]}>{label}</Text>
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
      <Text style={[styles.userText, { color }]} selectable>
        {text}
      </Text>
    );
  }

  return (
    <View style={{ gap: 6 }}>
      <Text style={[styles.userText, { color }]} numberOfLines={expanded ? undefined : 6} selectable>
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
 * Claude Duet-style collapsible container for long assistant replies & task updates:
 * clips tall content cleanly with a smooth bottom fade and a crisp "Show more / Show less" toggle.
 */
export function ExpandableContent({
  children,
  fadeColor,
  collapsedHeight = 230,
  shouldCollapse = true,
}: {
  children: ReactNode;
  fadeColor: string;
  collapsedHeight?: number;
  shouldCollapse?: boolean;
}) {
  const { c } = useTheme();
  const [expanded, setExpanded] = useState(false);
  const [measuredHeight, setMeasuredHeight] = useState(0);

  const overflow = shouldCollapse && measuredHeight > collapsedHeight + 28;
  const clamped = overflow && !expanded;
  const gradId = `exp-fade-${fadeColor.replace(/[^a-zA-Z0-9]/g, "")}`;

  return (
    <View>
      <View style={clamped ? { maxHeight: collapsedHeight, overflow: "hidden" } : undefined}>
        <View
          onLayout={(e) => {
            const h = e.nativeEvent.layout.height;
            if (h > measuredHeight || !clamped) {
              setMeasuredHeight(h);
            }
          }}
        >
          {children}
        </View>
        {clamped && (
          <View pointerEvents="none" style={styles.expandFade}>
            <Svg width="100%" height="100%" preserveAspectRatio="none">
              <Defs>
                <LinearGradient id={gradId} x1="0" y1="0" x2="0" y2="1">
                  <Stop offset="0%" stopColor={fadeColor} stopOpacity={0} />
                  <Stop offset="45%" stopColor={fadeColor} stopOpacity={0.62} />
                  <Stop offset="80%" stopColor={fadeColor} stopOpacity={0.94} />
                  <Stop offset="100%" stopColor={fadeColor} stopOpacity={1} />
                </LinearGradient>
              </Defs>
              <Rect x="0" y="0" width="100%" height="100%" fill={`url(#${gradId})`} />
            </Svg>
          </View>
        )}
      </View>
      {overflow && (
        <Pressable
          onPress={() => {
            void Haptics.selectionAsync();
            setExpanded((v) => !v);
          }}
          hitSlop={10}
          style={({ pressed }) => [styles.expandToggle, { opacity: pressed ? 0.65 : 1 }]}
          accessibilityRole="button"
          accessibilityLabel={expanded ? "Show less" : "Show more"}
        >
          <Text style={[styles.showMore, { color: c.textSecondary }]}>{expanded ? "Show less" : "Show more"}</Text>
        </Pressable>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  orbColumn: { alignItems: "center" },
  orbHit: { width: 54, height: 54, alignItems: "center", justifyContent: "center" },
  orbWrap: { width: 52, height: 52, alignItems: "center", justifyContent: "center" },
  halo: {
    position: "absolute",
    width: 54,
    height: 54,
    borderWidth: 1.5,
  },
  orbGlass: {
    width: 52,
    height: 52,
    alignItems: "center",
    justifyContent: "center",
    borderWidth: StyleSheet.hairlineWidth,
  },
  sheenOverlay: {
    position: "absolute",
    top: 0,
    right: 0,
    bottom: 0,
    left: 0,
  },
  statusDotOuter: {
    position: "absolute",
    bottom: -1,
    right: -1,
    width: 13,
    height: 13,
    borderRadius: 6.5,
    alignItems: "center",
    justifyContent: "center",
  },
  statusDotInner: {
    width: 7.5,
    height: 7.5,
    borderRadius: 3.75,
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
  orbBadgeWrap: { marginTop: -5, zIndex: 2 },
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
  receiptRow: { flexDirection: "row", alignItems: "center", gap: 5, paddingRight: 6, paddingTop: 1 },
  receiptDot: { width: 5.5, height: 5.5, borderRadius: 3 },
  receiptText: { fontSize: 11.5, fontWeight: "500" },
  userText: { fontSize: type.body, lineHeight: 22 },
  showMore: { fontSize: 13.5, fontWeight: "600" },
  expandFade: {
    position: "absolute",
    left: 0,
    right: 0,
    bottom: 0,
    height: 62,
  },
  expandToggle: {
    alignSelf: "flex-start",
    paddingTop: 6,
    paddingBottom: 2,
  },
});
