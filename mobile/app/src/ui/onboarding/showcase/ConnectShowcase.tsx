import { Image } from "expo-image";
import { LockKeyhole } from "lucide-react-native";
import { useEffect } from "react";
import { StyleSheet, Text, View } from "react-native";
import Animated, { cancelAnimation, Easing, useAnimatedStyle, useReducedMotion, useSharedValue, withRepeat, withTiming } from "react-native-reanimated";
import Svg, { Defs, LinearGradient, Path, Rect, Stop } from "react-native-svg";
import { GlassSurface, squircle } from "../../Glass";
import { alpha, palettes, useTheme } from "../../theme";
import { useSvgId } from "../../voice/CompanionLight";
import type { ShowcaseProps } from "./Fit";

const FEYNEST_MARK = require("../../../../assets/agents/feynest-mark.png") as number;
/** A code is dark on white in either theme, or cameras can’t read it. */
const PAPER = palettes.light;

/**
 * A real code for https://feynest.si, not a pairing code (those are made on the Mac).
 * Level H: it still reads with the mark over its middle.
 */
const CODE: readonly string[] = [
  "1111111001000001001111111",
  "1000001011001100001000001",
  "1011101010010110101011101",
  "1011101010000001101011101",
  "1011101011101000101011101",
  "1000001011000111001000001",
  "1111111010101010101111111",
  "0000000000011111000000000",
  "0010011110110110110111110",
  "0010010100011011000101001",
  "1100111001100101010100101",
  "0010000011011011101011001",
  "1100101010111010110101110",
  "0000000010100010101001001",
  "1110111111101000111101010",
  "0011010101010101110000010",
  "1101011000111110111110011",
  "0000000011111000100011111",
  "1111111010000011101010111",
  "1000001011011000100011110",
  "1011101000000011111110110",
  "1011101001010000011000000",
  "1011101011101001111001011",
  "1000001001111010111100101",
  "1111111000000010000110011",
];
const N = CODE.length;
const FINDERS = [[0, 0], [N - 7, 0], [0, N - 7]] as const;
/** Modules cleared in the middle for the mark. */
const HOLE = 7;

const inFinder = (x: number, y: number) => FINDERS.some(([fx, fy]) => x >= fx && x < fx + 7 && y >= fy && y < fy + 7);
const inHole = (x: number, y: number) => Math.abs(x - (N - 1) / 2) < HOLE / 2 && Math.abs(y - (N - 1) / 2) < HOLE / 2;

const BLOCKS = CODE.flatMap((row, y) => [...row].map((bit, x) => (bit === "1" && !inFinder(x, y) && !inHole(x, y) ? `M${x} ${y}h1v1h-1z` : ""))).join("");

function Code({ size, active }: { size: number; active: boolean }) {
  const id = useSvgId("beam");
  const still = useReducedMotion();
  const sweep = useSharedValue(0);
  useEffect(() => {
    if (!active || still) return;
    sweep.value = 0;
    sweep.value = withRepeat(withTiming(1, { duration: 2400, easing: Easing.inOut(Easing.quad) }), -1, true);
    return () => cancelAnimation(sweep);
  }, [active, still, sweep]);
  const beamHeight = size * 0.3;
  const beam = useAnimatedStyle(() => ({ transform: [{ translateY: -beamHeight + sweep.value * size }] }));
  const pad = Math.round(size * 0.07);
  const inner = size - pad * 2;
  const badge = Math.round((inner / N) * (HOLE - 1));
  return (
    <View style={[styles.code, squircle(22), { width: size, height: size, backgroundColor: PAPER.surface }]}>
      <Svg width={inner} height={inner} viewBox={`0 0 ${N} ${N}`}>
        <Path d={BLOCKS} fill={PAPER.text} />
        {FINDERS.map(([x, y]) => (
          <Rect key={`ring-${x}-${y}`} x={x + 0.5} y={y + 0.5} width={6} height={6} rx={1.7} stroke={PAPER.text} strokeWidth={1} fill="none" />
        ))}
        {FINDERS.map(([x, y]) => (
          <Rect key={`eye-${x}-${y}`} x={x + 2} y={y + 2} width={3} height={3} rx={0.8} fill={PAPER.text} />
        ))}
      </Svg>
      <View style={[styles.badge, squircle(badge * 0.28), { width: badge, height: badge, backgroundColor: PAPER.text }]}>
        <Image source={FEYNEST_MARK} style={{ width: badge * 0.56, height: badge * 0.56 }} contentFit="contain" tintColor={PAPER.surface} transition={0} />
      </View>
      {!still && (
        <Animated.View pointerEvents="none" style={[styles.beam, { height: beamHeight }, beam]}>
          <Svg width="100%" height="100%">
            <Defs>
              <LinearGradient id={id} x1="0" y1="0" x2="0" y2="1">
                <Stop offset="0" stopColor={PAPER.blue} stopOpacity={0} />
                <Stop offset="0.5" stopColor={PAPER.blue} stopOpacity={0.34} />
                <Stop offset="1" stopColor={PAPER.blue} stopOpacity={0} />
              </LinearGradient>
            </Defs>
            <Rect width="100%" height="100%" fill={`url(#${id})`} />
          </Svg>
        </Animated.View>
      )}
    </View>
  );
}

/** The pairing card, after the one in Feynest on the Mac. */
export function ConnectShowcase({ active, room }: ShowcaseProps) {
  const { c } = useTheme();
  const size = Math.round(Math.max(132, Math.min(216, room - 136)));
  return (
    <GlassSurface radius={28} effect="regular" style={styles.card}>
      <View style={styles.head}>
        <View style={[styles.mark, squircle(10), { backgroundColor: c.accentSoft, borderColor: c.borderSubtle }]}>
          <Image source={FEYNEST_MARK} style={styles.markImage} contentFit="contain" tintColor={c.text} transition={0} />
        </View>
        <View style={styles.flex}>
          <Text style={[styles.title, { color: c.text }]} numberOfLines={1}>
            Feynest on Mac
          </Text>
          <Text style={[styles.sub, { color: c.textSecondary }]} numberOfLines={1}>
            Settings → Phone
          </Text>
        </View>
        <View accessible accessibilityLabel="End-to-end encrypted" style={[styles.pill, { backgroundColor: c.greenSoft }]}>
          <LockKeyhole size={12} color={c.greenInk} strokeWidth={2.4} />
          <Text style={[styles.pillText, { color: c.greenInk }]}>E2EE</Text>
        </View>
      </View>
      <View accessible accessibilityRole="image" accessibilityLabel="An example QR code. Yours is on your Mac.">
        <Code size={size} active={active} />
      </View>
      <View style={[styles.strip, { borderTopColor: alpha(c.text, 0.1) }]}>
        <Text style={[styles.stripText, { color: c.textSecondary }]} numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.8}>
          Keys stay on your Mac & iPhone · End-to-end encrypted
        </Text>
      </View>
    </GlassSurface>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  card: { alignItems: "center", paddingTop: 14, gap: 14 },
  head: { alignSelf: "stretch", flexDirection: "row", alignItems: "center", gap: 10, paddingHorizontal: 16 },
  mark: { width: 34, height: 34, alignItems: "center", justifyContent: "center", borderWidth: StyleSheet.hairlineWidth },
  markImage: { width: 18, height: 18 },
  title: { fontSize: 15, fontWeight: "600", letterSpacing: -0.25 },
  sub: { fontSize: 12.5, marginTop: 1 },
  pill: { flexDirection: "row", alignItems: "center", gap: 4, borderRadius: 999, paddingHorizontal: 9, paddingVertical: 4.5 },
  pillText: { fontSize: 11, fontWeight: "700", letterSpacing: 0.3 },
  code: { overflow: "hidden", alignItems: "center", justifyContent: "center" },
  badge: { position: "absolute", alignItems: "center", justifyContent: "center" },
  beam: { position: "absolute", left: 0, right: 0, top: 0 },
  strip: { alignSelf: "stretch", borderTopWidth: StyleSheet.hairlineWidth, paddingHorizontal: 16, paddingVertical: 11 },
  stripText: { fontSize: 12, fontWeight: "500", textAlign: "center" },
});
