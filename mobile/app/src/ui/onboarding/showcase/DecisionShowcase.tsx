import * as Haptics from "expo-haptics";
import { Check, CircleDot, RotateCcw, ScanFace } from "lucide-react-native";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import Animated, { cancelAnimation, Easing, runOnJS, useAnimatedProps, useAnimatedStyle, useReducedMotion, useSharedValue, withSpring, withTiming } from "react-native-reanimated";
import Svg, { Circle } from "react-native-svg";
import { AgentLogo } from "../../AgentLogo";
import { GlassSurface, squircle } from "../../Glass";
import { type, useTheme } from "../../theme";
import type { Demo, DemoPlan } from "../story";

const AnimatedCircle = Animated.createAnimatedComponent(Circle);
const HOLD_MS = 700;
/** Long enough to see the option take its check before the card folds. */
const PICK_MS = 260;
const RING = 26;
const RADIUS = 11.5;
const ROUND = 2 * Math.PI * RADIUS;

const PLANS: readonly { label: DemoPlan; note: string; suggested?: boolean }[] = [
  { label: "Pro", note: "Most teams pick this one", suggested: true },
  { label: "Free", note: "Lead with the no-cost start" },
];

/** Comes up into place with a spring. Movement only: a fade would take the backdrop out of the glass inside. */
function Rise({ children }: { children: ReactNode }) {
  const still = useReducedMotion();
  const up = useSharedValue(still ? 1 : 0);
  useEffect(() => {
    up.value = withSpring(1, { damping: 20, stiffness: 240, mass: 0.8 });
  }, [up]);
  const style = useAnimatedStyle(() => ({ transform: [{ translateY: 26 * (1 - up.value) }, { scale: 0.95 + 0.05 * up.value }] }));
  return <Animated.View style={style}>{children}</Animated.View>;
}

/** The dock's card: frosted glass, its grabber, and a header line. */
function Card({ kicker, dot, right, children }: { kicker: string; dot?: string; right: ReactNode; children: ReactNode }) {
  const { c } = useTheme();
  return (
    <GlassSurface radius={24} effect="regular" style={styles.card}>
      <View style={[styles.grabber, { backgroundColor: c.textMuted }]} />
      <View style={styles.head}>
        {dot && <View style={[styles.dot, { backgroundColor: dot }]} />}
        <Text style={[styles.kicker, { color: c.textSecondary }]} numberOfLines={1}>
          {kicker}
        </Text>
        {right}
      </View>
      {children}
    </GlassSurface>
  );
}

/** Fills while it's held. It stands in for Face ID and never asks for it. */
function HoldToConfirm({ onConfirm }: { onConfirm: () => void }) {
  const { c } = useTheme();
  const fill = useSharedValue(0);
  const done = useRef(false);
  useEffect(() => () => cancelAnimation(fill), [fill]);
  const ring = useAnimatedProps(() => ({ strokeDashoffset: ROUND * (1 - fill.value) }));
  const confirm = () => {
    if (done.current) return;
    done.current = true;
    onConfirm();
  };
  const run = (duration: number) => {
    fill.value = withTiming(1, { duration, easing: Easing.linear }, (finished) => {
      if (finished) runOnJS(confirm)();
    });
  };
  return (
    <Pressable
      onPressIn={() => {
        void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
        run(HOLD_MS);
      }}
      onPressOut={() => {
        if (!done.current) fill.value = withTiming(0, { duration: 180 });
      }}
      accessibilityRole="button"
      accessibilityLabel="Hold to confirm"
      accessibilityHint="A demo. Nothing is sent."
      accessibilityActions={[{ name: "activate" }]}
      onAccessibilityAction={() => run(200)}
      style={[styles.button, styles.flex, { backgroundColor: c.accent }]}
    >
      <View style={styles.ring}>
        <Svg width={RING} height={RING} style={styles.ringTurn}>
          <Circle cx={RING / 2} cy={RING / 2} r={RADIUS} stroke={c.accentForeground} strokeOpacity={0.22} strokeWidth={2.4} fill="none" />
          <AnimatedCircle cx={RING / 2} cy={RING / 2} r={RADIUS} stroke={c.accentForeground} strokeWidth={2.4} strokeLinecap="round" strokeDasharray={[ROUND, ROUND]} fill="none" animatedProps={ring} />
        </Svg>
        <ScanFace size={14} color={c.accentForeground} strokeWidth={2.2} />
      </View>
      <Text style={[styles.buttonText, { color: c.accentForeground }]}>Hold to confirm</Text>
    </Pressable>
  );
}

/**
 * A question, then the risky step it leads to, in the dock's own look.
 * Both are a demo: nothing reaches a Mac, and iOS is never asked for Face ID.
 */
export function DecisionShowcase({ demo, onChoose, onApprove, onReset }: { demo: Demo; onChoose: (plan: DemoPlan) => void; onApprove: () => void; onReset: () => void }) {
  const { c } = useTheme();
  const [picking, setPicking] = useState<DemoPlan | null>(null);
  const [denied, setDenied] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(
    () => () => {
      if (timer.current) clearTimeout(timer.current);
    },
    [],
  );

  const pick = (plan: DemoPlan) => {
    if (picking) return;
    void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Rigid);
    setPicking(plan);
    timer.current = setTimeout(() => {
      setPicking(null);
      onChoose(plan);
    }, PICK_MS);
  };
  const approve = () => {
    void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
    onApprove();
  };
  const deny = () => {
    void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
    setDenied(true);
  };
  const replay = () => {
    void Haptics.selectionAsync();
    setPicking(null);
    setDenied(false);
    onReset();
  };

  const demoPill = (
    <View style={[styles.pill, { backgroundColor: c.accentSoft }]}>
      <Text style={[styles.pillText, { color: c.textSecondary }]}>Interactive demo</Text>
    </View>
  );

  if (!demo.choice) {
    return (
      <Rise key="question">
        <Card kicker="Question · Codex" right={demoPill}>
          <View style={styles.ask}>
            <AgentLogo agent="codex" size={20} />
            <Text style={[styles.title, { color: c.text }]}>Pricing page — which plan should lead?</Text>
          </View>
          <View style={styles.options}>
            {PLANS.map((plan) => {
              const on = picking === plan.label;
              const Icon = on ? Check : CircleDot;
              return (
                <Pressable
                  key={plan.label}
                  onPress={() => pick(plan.label)}
                  accessibilityRole="button"
                  accessibilityState={{ selected: on }}
                  accessibilityLabel={`${plan.label}${plan.suggested ? ", suggested" : ""}. ${plan.note}`}
                  style={({ pressed }) => [styles.option, squircle(14), { borderColor: on ? c.accent : c.border, backgroundColor: on || pressed ? c.surfaceHover : c.accentSoft }]}
                >
                  <Icon size={17} color={on ? c.text : c.textSecondary} strokeWidth={on ? 2.6 : 2} />
                  <View style={styles.flex}>
                    <Text style={[styles.optionLabel, { color: c.text }]}>
                      {plan.label}
                      {plan.suggested && <Text style={[styles.suggested, { color: c.textSecondary }]}>{"  Suggested"}</Text>}
                    </Text>
                    <Text style={[styles.caption, { color: c.textSecondary }]}>{plan.note}</Text>
                  </View>
                </Pressable>
              );
            })}
          </View>
        </Card>
      </Rise>
    );
  }

  const settled = demo.approved || denied;
  return (
    <View style={styles.stack}>
      <GlassSurface radius={18} effect="regular" style={styles.sent}>
        <AgentLogo agent="codex" size={17} />
        <Text style={[styles.sentText, { color: c.text }]}>Sent to Codex · {demo.choice}</Text>
        <Check size={16} color={c.green} strokeWidth={2.8} />
      </GlassSurface>
      <Rise key="approval">
        <Card kicker="Approval · Deploy" dot={demo.approved ? c.green : denied ? c.textMuted : c.amber} right={demoPill}>
          <Text style={[styles.title, { color: c.text }]}>Push the pricing page to main?</Text>
          <Text style={[styles.command, squircle(11), { backgroundColor: c.codeBg, color: c.text }]} numberOfLines={1}>
            <Text style={{ color: c.textMuted }}>$ </Text>git push origin main
          </Text>
          {settled ? (
            <View style={styles.actions}>
              <View accessibilityLiveRegion="polite" style={[styles.button, styles.flex, { backgroundColor: demo.approved ? c.greenSoft : c.accentSoft }]}>
                {demo.approved && <Check size={17} color={c.greenInk} strokeWidth={2.8} />}
                <Text style={[styles.buttonText, { color: demo.approved ? c.greenInk : c.textSecondary }]}>{demo.approved ? "Allowed · Demo" : "Denied · Demo"}</Text>
              </View>
              <Pressable onPress={replay} accessibilityRole="button" accessibilityLabel="Replay the demo" style={({ pressed }) => [styles.button, { backgroundColor: pressed ? c.surfaceHover : c.accentSoft }]}>
                <RotateCcw size={15} color={c.text} strokeWidth={2.2} />
                <Text style={[styles.buttonText, { color: c.text }]}>Replay</Text>
              </Pressable>
            </View>
          ) : (
            <View style={styles.actions}>
              <Pressable onPress={deny} accessibilityRole="button" style={({ pressed }) => [styles.button, { backgroundColor: pressed ? c.surfaceHover : c.accentSoft }]}>
                <Text style={[styles.buttonText, { color: c.text }]}>Deny</Text>
              </Pressable>
              <HoldToConfirm onConfirm={approve} />
            </View>
          )}
          <Text style={[styles.foot, { color: c.textSecondary }]}>In the app, Face ID confirms a step like this.</Text>
        </Card>
      </Rise>
    </View>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  stack: { gap: 10 },
  card: { paddingHorizontal: 16, paddingTop: 8, paddingBottom: 16, gap: 12 },
  grabber: { alignSelf: "center", width: 34, height: 4, borderRadius: 2, opacity: 0.5 },
  head: { flexDirection: "row", alignItems: "center", gap: 8 },
  dot: { width: 7.5, height: 7.5, borderRadius: 4 },
  kicker: { flex: 1, fontSize: type.micro, fontWeight: "700", textTransform: "uppercase", letterSpacing: 0.6 },
  pill: { borderRadius: 999, paddingHorizontal: 9, paddingVertical: 4 },
  pillText: { fontSize: 11, fontWeight: "600" },
  ask: { flexDirection: "row", alignItems: "center", gap: 10 },
  title: { flexShrink: 1, fontSize: 17, lineHeight: 23, fontWeight: "600", letterSpacing: -0.3 },
  options: { gap: 8 },
  option: { flexDirection: "row", alignItems: "center", gap: 11, paddingHorizontal: 13, paddingVertical: 11, borderWidth: StyleSheet.hairlineWidth },
  optionLabel: { fontSize: 15.5, lineHeight: 20, fontWeight: "600" },
  suggested: { fontSize: 13, fontWeight: "400" },
  caption: { fontSize: 12.5, lineHeight: 17 },
  sent: { flexDirection: "row", alignItems: "center", gap: 9, paddingHorizontal: 15, paddingVertical: 12 },
  sentText: { flex: 1, fontSize: 14, fontWeight: "600" },
  command: { overflow: "hidden", fontFamily: type.mono, fontSize: 13, lineHeight: 18, paddingHorizontal: 12, paddingVertical: 10 },
  actions: { flexDirection: "row", gap: 8 },
  button: { minHeight: 46, flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 8, paddingHorizontal: 16, borderRadius: 14, borderCurve: "continuous" },
  buttonText: { fontSize: 15, fontWeight: "600", letterSpacing: -0.2 },
  ring: { width: RING, height: RING, alignItems: "center", justifyContent: "center" },
  ringTurn: { position: "absolute", transform: [{ rotate: "-90deg" }] },
  foot: { fontSize: 12, textAlign: "center" },
});
