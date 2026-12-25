import { BlurView } from "expo-blur";
import { MicOff, ShieldCheck } from "lucide-react-native";
import { StyleSheet, View } from "react-native";
import Animated, { useAnimatedStyle, type SharedValue } from "react-native-reanimated";
import type { OrbState } from "../../voice/stageState";
import type { OrbPalette, Palette } from "../theme";
import { circle } from "../Glass";
import { Aura, Ball, Cloud, CORE, GlassDome, huesOf, SteadyRing, useLight, useVoiceLevel } from "./CompanionLight";

/** Room around a cloud's drawing, so it's never cut where it's still visible. */
const CLOUD_BOX = 1.6;

/**
 * The living orb: clouds of light drifting inside a ball of dark glass, moved
 * on the UI thread by the voice. Its palette never changes with the state:
 * light gathers in when it listens, goes round when it thinks, pushes out when
 * it talks, and holds still under one ring when it waits for your word.
 * `seamless` gives it no rim, so it comes out of the dark it's on.
 */
export function VoiceOrb({
  state,
  size,
  palette,
  c,
  seamless,
  level: externalLevel,
}: {
  state: OrbState;
  size: number;
  palette: OrbPalette;
  c: Palette;
  seamless?: boolean;
  level?: SharedValue<number>;
}) {
  const light = useLight(state, externalLevel);
  const { level, reach, lift, glow, breath, swirlA, swirlB, swirlC } = light;
  const hues = huesOf(state, palette, c);
  const core = size * CORE;
  const box = core * CLOUD_BOX;
  const quiet = state === "muted" || state === "hold";

  const cloudA = useAnimatedStyle(() => ({ transform: [{ rotate: `${swirlA.value * 360}deg` }, { scale: 1 + 0.08 * breath.value + 0.22 * level.value * reach.value }] }));
  const cloudB = useAnimatedStyle(() => ({ transform: [{ rotate: `${-swirlB.value * 360}deg` }, { scale: 1.06 - 0.08 * breath.value + 0.26 * level.value * reach.value }] }));
  const cloudC = useAnimatedStyle(() => ({ transform: [{ rotate: `${swirlC.value * 360}deg` }, { scale: 0.94 + 0.1 * breath.value + 0.34 * level.value * reach.value }] }));
  // Gathered in, the heart gets brighter and tighter; pushed out, it fills the ball.
  const heart = useAnimatedStyle(() => ({
    opacity: Math.min(0.95, glow.value * 0.75 + 0.5 * level.value * lift.value),
    transform: [{ scale: 0.82 + 0.1 * breath.value + 0.38 * level.value * reach.value }],
  }));

  return (
    <View style={[styles.orb, { width: size, height: size }]} pointerEvents="none" accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
      {!seamless && <Aura size={size} light={light} hues={hues} />}
      <Ball size={core} light={light} seamless={seamless} c={c}>
        <Animated.View style={[styles.layer, styles.middle, { width: box, height: box }, cloudA]}>
          <Cloud box={box} d={core * 1.02} dx={core * 0.2} color={hues.main} />
        </Animated.View>
        <Animated.View style={[styles.layer, styles.middle, { width: box, height: box }, cloudB]}>
          <Cloud box={box} d={core * 0.94} dy={core * 0.22} color={hues.depth} />
        </Animated.View>
        <Animated.View style={[styles.layer, styles.middle, { width: box, height: box }, cloudC]}>
          <Cloud box={box} d={core * 0.74} dx={-core * 0.18} dy={-core * 0.16} color={hues.highlight} />
        </Animated.View>

        <BlurView intensity={28} tint="dark" style={[StyleSheet.absoluteFill, circle(core), styles.blur]} />

        {/* The light at its heart, over the blur so it stays bright. */}
        <Animated.View style={[styles.layer, styles.middle, { width: core, height: core }, heart]}>
          <Cloud box={core} d={core * 0.72} color={hues.main} />
        </Animated.View>
        <GlassDome size={core} hues={hues} quiet={quiet} seamless={seamless} c={c} />
      </Ball>
      {seamless && <Aura size={size} light={light} hues={hues} over />}
      <SteadyRing size={size} shown={state === "confirming"} color={hues.highlight} />
      {quiet && <MicOff size={size * 0.32} color={c.text} />}
      {state === "confirming" && <ShieldCheck size={size * 0.36} color={c.text} />}
    </View>
  );
}

function Bar({ k, level, color }: { k: number; level: SharedValue<number>; color: string }) {
  const style = useAnimatedStyle(() => ({ transform: [{ scaleY: 0.22 + 0.78 * Math.min(1, level.value * k) }] }));
  return <Animated.View style={[styles.bar, { backgroundColor: color }, style]} />;
}

/** Four bars that move with the voice. */
export function MiniWave({ color }: { color: string }) {
  const level = useVoiceLevel();
  return (
    <View style={styles.wave} pointerEvents="none">
      {[0.7, 1.3, 1, 0.6].map((k, i) => (
        <Bar key={i} k={k} level={level} color={color} />
      ))}
    </View>
  );
}

const styles = StyleSheet.create({
  orb: { alignItems: "center", justifyContent: "center" },
  layer: { position: "absolute" },
  middle: { alignItems: "center", justifyContent: "center" },
  wave: { flexDirection: "row", alignItems: "center", gap: 2.5, height: 18 },
  blur: { overflow: "hidden" },
  bar: { width: 3, height: 18, borderRadius: 1.5 },
});
