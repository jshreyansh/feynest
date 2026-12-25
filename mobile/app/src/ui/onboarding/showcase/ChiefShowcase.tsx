import { Image } from "expo-image";
import * as Haptics from "expo-haptics";
import { ChevronRight, Glasses, PhoneIncoming, Watch } from "lucide-react-native";
import { useEffect, useState } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import Animated, { cancelAnimation, Easing, useAnimatedStyle, useReducedMotion, useSharedValue, withRepeat, withTiming } from "react-native-reanimated";
import Svg, { Defs, LinearGradient, RadialGradient, Rect, Stop } from "react-native-svg";
import { GlassSurface, squircle } from "../../Glass";
import { palettes, useTheme } from "../../theme";
import { useSvgId } from "../../voice/CompanionLight";
import type { Demo } from "../story";
import type { ShowcaseProps } from "./Fit";

const HERO = require("../../../../assets/onboarding/alina-watch-hero.jpg") as number;
/** The picture is 3:4, on black. */
const RATIO = 3 / 4;
/** The frame is dark whatever the phone's setting, like the picture. */
const DARK = palettes.dark;
/** What the caption card and the gap over it take from the picture. */
const CAPTION_ROOM = 94;
const TALLEST = 340;
const SHORTEST = 220;
/** The watch makes the picture heavy on the right: this centres the two together, and leaves the corner to the pill. */
const SHIFT = -24;
/** How much it grows on a slow breath in, and how long that takes in ms. */
const BREATHE = 0.022;
const BREATH = 9000;
const GROW = 1.12;

/** Where the demo task stands, as the You Decide stop left it. Each runs to two lines. */
function updates({ choice, approved }: Demo): readonly string[] {
  const tests = "Claude finished the checkout. All 64 tests pass, so it’s ready to ship.";
  if (approved) return [`Done. The pricing page is going out with ${choice} leading.`, tests, "Nothing else needs you. I’ll tell you as soon as it’s live."];
  if (choice) return [`Pricing page is ready with ${choice} leading. Want me to deploy?`, tests, "Codex is waiting for your OK to push the pricing page to main."];
  return ["Codex has a question: should Pro or Free lead the pricing page?", tests, "One thing needs you: the pricing question. Everything else can wait."];
}

/** The picture's edges run into the frame's own black. On the right that's where the watch band leaves the picture. */
function SoftEdges() {
  const across = useSvgId("across");
  const down = useSvgId("down");
  return (
    <Svg width="100%" height="100%" style={StyleSheet.absoluteFill}>
      <Defs>
        <LinearGradient id={across} x1="0" y1="0" x2="1" y2="0">
          <Stop offset="0" stopColor={DARK.drawerBg} stopOpacity={1} />
          <Stop offset="0.1" stopColor={DARK.drawerBg} stopOpacity={0} />
          <Stop offset="0.9" stopColor={DARK.drawerBg} stopOpacity={0} />
          <Stop offset="1" stopColor={DARK.drawerBg} stopOpacity={1} />
        </LinearGradient>
        <LinearGradient id={down} x1="0" y1="0" x2="0" y2="1">
          <Stop offset="0" stopColor={DARK.drawerBg} stopOpacity={1} />
          <Stop offset="0.06" stopColor={DARK.drawerBg} stopOpacity={0} />
          <Stop offset="0.92" stopColor={DARK.drawerBg} stopOpacity={0} />
          <Stop offset="1" stopColor={DARK.drawerBg} stopOpacity={1} />
        </LinearGradient>
      </Defs>
      <Rect width="100%" height="100%" fill={`url(#${across})`} />
      <Rect width="100%" height="100%" fill={`url(#${down})`} />
    </Svg>
  );
}

/** Cool from the left and warm from the right, like the light in the picture, so the frame is one scene from side to side. */
function SideLight() {
  const cool = useSvgId("cool");
  const warm = useSvgId("warm");
  return (
    <Svg width="100%" height="100%" style={StyleSheet.absoluteFill}>
      <Defs>
        <RadialGradient id={cool} cx="0%" cy="45%" rx="34%" ry="62%">
          <Stop offset="0" stopColor={DARK.onboardingGlowCool} stopOpacity={0.2} />
          <Stop offset="1" stopColor={DARK.onboardingGlowCool} stopOpacity={0} />
        </RadialGradient>
        <RadialGradient id={warm} cx="100%" cy="60%" rx="34%" ry="62%">
          <Stop offset="0" stopColor={DARK.onboardingGlowWarm} stopOpacity={0.14} />
          <Stop offset="1" stopColor={DARK.onboardingGlowWarm} stopOpacity={0} />
        </RadialGradient>
      </Defs>
      <Rect width="100%" height="100%" fill={`url(#${cool})`} />
      <Rect width="100%" height="100%" fill={`url(#${warm})`} />
    </Svg>
  );
}

/** All of the picture, breathing slowly. It's sized so that even fully grown it stays inside the frame. */
function Portrait({ height, active }: { height: number; active: boolean }) {
  const still = useReducedMotion();
  const breath = useSharedValue(0);
  useEffect(() => {
    if (!active || still) return;
    breath.value = withRepeat(withTiming(1, { duration: BREATH, easing: Easing.inOut(Easing.sin) }), -1, true);
    return () => {
      cancelAnimation(breath);
      breath.value = withTiming(0, { duration: 600 });
    };
  }, [active, breath, still]);
  const living = useAnimatedStyle(() => ({ transform: [{ translateX: SHIFT }, { scale: 1 + BREATHE * breath.value }] }));
  const tall = height / (1 + BREATHE);
  return (
    <Animated.View style={[{ width: tall * RATIO, height: tall }, living]}>
      <Image source={HERO} style={StyleSheet.absoluteFill} contentFit="contain" transition={0} />
      <SoftEdges />
    </Animated.View>
  );
}

/** The Chief of Staff and the watch, with the latest update underneath. A silent preview: no microphone, no call. */
export function ChiefShowcase({ active, room, demo }: ShowcaseProps & { demo: Demo }) {
  const { c } = useTheme();
  const [seen, setSeen] = useState({ demo, line: 0 });
  // A new answer in the demo is news, so it starts from the top.
  const line = seen.demo === demo ? seen.line : 0;
  const lines = updates(demo);
  const height = Math.min(TALLEST, Math.max(SHORTEST, room - CAPTION_ROOM));
  const next = () => {
    void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
    setSeen({ demo, line: (line + 1) % lines.length });
  };
  return (
    <View style={styles.stack}>
      <Pressable
        onPress={next}
        accessibilityRole="button"
        accessibilityLabel="Your Chief of Staff, also on Apple Watch and Meta Glasses"
        accessibilityHint="Shows the next update"
        style={[styles.hero, squircle(28), { height, borderColor: c.border, backgroundColor: DARK.drawerBg }]}
      >
        <Portrait height={height} active={active} />
        <SideLight />
        <GlassSurface radius={16} effect="regular" scheme="dark" style={styles.callPill}>
          <PhoneIncoming size={13} color={DARK.green} strokeWidth={2.2} />
          <Text allowFontScaling={false} numberOfLines={1} style={[styles.pillText, { color: DARK.text }]}>
            Calls you
          </Text>
        </GlassSurface>
        <GlassSurface radius={16} effect="regular" scheme="dark" style={styles.pill}>
          <Watch size={14} color={DARK.text} strokeWidth={2} />
          <Glasses size={15} color={DARK.text} strokeWidth={2} />
          <Text allowFontScaling={false} numberOfLines={1} style={[styles.pillText, { color: DARK.text }]}>
            Watch & Glasses
          </Text>
        </GlassSurface>
      </Pressable>
      <Pressable onPress={next} accessibilityRole="button" accessibilityLabel={`Chief of Staff: ${lines[line]}`} accessibilityHint="Shows the next update">
        <GlassSurface radius={20} effect="regular" style={styles.card}>
          <View style={styles.head}>
            <Text maxFontSizeMultiplier={GROW} style={[styles.who, { color: c.textSecondary }]}>
              Chief of Staff
            </Text>
            <Text maxFontSizeMultiplier={GROW} style={[styles.hint, { color: c.textSecondary }]}>
              Tap for next
            </Text>
            <ChevronRight size={13} color={c.textSecondary} strokeWidth={2.2} />
          </View>
          <Text maxFontSizeMultiplier={GROW} accessibilityLiveRegion="polite" numberOfLines={2} style={[styles.caption, { color: c.text }]}>
            {lines[line]}
          </Text>
        </GlassSurface>
      </Pressable>
    </View>
  );
}

const styles = StyleSheet.create({
  stack: { gap: 12 },
  hero: { width: "100%", overflow: "hidden", alignItems: "center", justifyContent: "center", borderWidth: StyleSheet.hairlineWidth },
  callPill: { position: "absolute", top: 10, left: 10, height: 32, paddingHorizontal: 10, flexDirection: "row", alignItems: "center", gap: 5 },
  pill: { position: "absolute", top: 10, right: 10, height: 32, paddingHorizontal: 10, flexDirection: "row", alignItems: "center", gap: 5 },
  pillText: { fontSize: 12, fontWeight: "600", letterSpacing: -0.1 },
  card: { paddingHorizontal: 16, paddingTop: 10, paddingBottom: 11, gap: 3 },
  head: { flexDirection: "row", alignItems: "center", gap: 2 },
  who: { flex: 1, fontSize: 12, lineHeight: 16, fontWeight: "600" },
  hint: { fontSize: 12, lineHeight: 16 },
  // Two lines are always kept, so the picture doesn't move from one update to the next.
  caption: { minHeight: 40, fontSize: 15, lineHeight: 20, fontWeight: "500", letterSpacing: -0.2 },
});
