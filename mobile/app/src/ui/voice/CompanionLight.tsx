import { useEffect, useId, useState } from "react";
import { StyleSheet, View } from "react-native";
import Animated, {
  cancelAnimation,
  Easing,
  useAnimatedStyle,
  useReducedMotion,
  useSharedValue,
  withRepeat,
  withSpring,
  withTiming,
  type SharedValue,
} from "react-native-reanimated";
import Svg, { Circle, Defs, Ellipse, LinearGradient, RadialGradient, Stop } from "react-native-svg";
import { LIGHT } from "../../voice/companion";
import { onVoiceLevel } from "../../voice/glassesSession";
import type { OrbState } from "../../voice/stageState";
import { circle } from "../Glass";
import type { OrbPalette, Palette } from "../theme";

/**
 * The companion's light: one palette, moved by the state and the voice.
 * It all runs on the UI thread; React only renders when the state changes.
 */

/** The voice level on the UI thread: no React render happens for it. */
export function useVoiceLevel(): SharedValue<number> {
  const level = useSharedValue(0);
  useEffect(
    () =>
      onVoiceLevel(({ value }) => {
        // Up fast like a voice, down soft.
        level.value = value > level.value ? withSpring(value, { damping: 15, stiffness: 280, mass: 0.55 }) : withTiming(value, { duration: 240 });
      }),
    [level],
  );
  return level;
}

export interface LightValues {
  level: SharedValue<number>;
  reach: SharedValue<number>;
  lift: SharedValue<number>;
  glow: SharedValue<number>;
  breath: SharedValue<number>;
  swirlA: SharedValue<number>;
  swirlB: SharedValue<number>;
  swirlC: SharedValue<number>;
}

export function useLight(state: OrbState, externalLevel?: SharedValue<number>): LightValues {
  const still = useReducedMotion();
  const look = LIGHT[state];
  const liveLevel = useVoiceLevel();
  const level = externalLevel ?? liveLevel;
  const reach = useSharedValue(still ? 0 : look.reach);
  const lift = useSharedValue(look.lift);
  const glow = useSharedValue(look.glow);
  const breath = useSharedValue(0);
  const swirlA = useSharedValue(0);
  const swirlB = useSharedValue(0);
  const swirlC = useSharedValue(0);

  useEffect(() => {
    const ease = { duration: 420, easing: Easing.out(Easing.cubic) };
    // Reduce Motion: the voice still brightens the light, and nothing grows or turns.
    reach.value = withTiming(still ? 0 : look.reach, ease);
    lift.value = withTiming(look.lift, ease);
    glow.value = withTiming(look.glow, ease);
    breath.value =
      look.breath && !still
        ? withRepeat(withTiming(breath.value > 0.5 ? 0 : 1, { duration: look.breath, easing: Easing.inOut(Easing.sin) }), -1, true)
        : withTiming(0, ease);
    if (look.swirl > 0 && !still) {
      // On from where it is: a new state changes the pace, never the place.
      const spin = (v: SharedValue<number>, ms: number) => {
        const from = v.value % 1;
        v.value = from;
        v.value = withRepeat(withTiming(from + 1, { duration: Math.round(ms / look.swirl), easing: Easing.linear }), -1, false);
      };
      spin(swirlA, 5200);
      spin(swirlB, 7600);
      spin(swirlC, 10800);
    }
    return () => {
      for (const v of [breath, swirlA, swirlB, swirlC]) cancelAnimation(v);
    };
  }, [look, still, reach, lift, glow, breath, swirlA, swirlB, swirlC]);

  return { level, reach, lift, glow, breath, swirlA, swirlB, swirlC };
}

export interface Hues {
  main: string;
  depth: string;
  highlight: string;
}

/** The palette, or its grey when the companion can't hear or talk. */
export const huesOf = (state: OrbState, palette: OrbPalette, c: Palette): Hues =>
  state === "muted" || state === "hold" ? { main: c.textMuted, depth: c.textFaint, highlight: c.textSecondary } : palette;

/** The glass ball, as a share of `size`; the aura reaches past it. */
export const CORE = 0.88;
const AURA = 1.5;

/** Gradient ids are looked up by name: each drawing needs its own, and React's ids hold characters `url()` can't. */
export const useSvgId = (name: string): string => `${name}-${useId().replace(/[^a-zA-Z0-9]/g, "")}`;

/** One feathered cloud: bright in the middle, nothing at the edge. */
function CloudShape({ box, d, dx, dy, color }: { box: number; d: number; dx: number; dy: number; color: string }) {
  const id = useSvgId("cloud");
  return (
    <Svg width={box} height={box}>
      <Defs>
        <RadialGradient id={id} cx="50%" cy="50%" r="50%">
          <Stop offset="0%" stopColor={color} stopOpacity={0.85} />
          <Stop offset="45%" stopColor={color} stopOpacity={0.38} />
          <Stop offset="100%" stopColor={color} stopOpacity={0} />
        </RadialGradient>
      </Defs>
      <Circle cx={box / 2 + dx} cy={box / 2 + dy} r={d / 2} fill={`url(#${id})`} />
    </Svg>
  );
}

/**
 * A cloud that melts from one hue into the next. A gradient's colours can't be
 * animated, so there are two: a new hue goes into the hidden one, then they
 * trade places.
 */
export function Cloud({ box, d, dx = 0, dy = 0, color }: { box: number; d: number; dx?: number; dy?: number; color: string }) {
  const [hue, setHue] = useState({ a: color, b: color, onB: false });
  if ((hue.onB ? hue.b : hue.a) !== color) setHue(hue.onB ? { ...hue, a: color, onB: false } : { ...hue, b: color, onB: true });
  const mix = useSharedValue(0);
  useEffect(() => {
    mix.value = withTiming(hue.onB ? 1 : 0, { duration: 480, easing: Easing.inOut(Easing.quad) });
  }, [hue.onB, mix]);
  const first = useAnimatedStyle(() => ({ opacity: 1 - mix.value }));
  const second = useAnimatedStyle(() => ({ opacity: mix.value }));
  return (
    <>
      <Animated.View style={[styles.layer, first]}>
        <CloudShape box={box} d={d} dx={dx} dy={dy} color={hue.a} />
      </Animated.View>
      <Animated.View style={[styles.layer, second]}>
        <CloudShape box={box} d={d} dx={dx} dy={dy} color={hue.b} />
      </Animated.View>
    </>
  );
}

/** Light that lies over the ball's edge and on past it, so there's no line where the glass ends. */
function HazeShape({ d, edge, color }: { d: number; edge: number; color: string }) {
  const id = useSvgId("haze");
  return (
    <Svg width={d} height={d}>
      <Defs>
        <RadialGradient id={id} cx="50%" cy="50%" r="50%">
          <Stop offset={edge * 0.5} stopColor={color} stopOpacity={0} />
          <Stop offset={edge * 0.86} stopColor={color} stopOpacity={0.3} />
          <Stop offset={edge} stopColor={color} stopOpacity={0.33} />
          <Stop offset={edge + (1 - edge) * 0.42} stopColor={color} stopOpacity={0.13} />
          <Stop offset={1} stopColor={color} stopOpacity={0} />
        </RadialGradient>
      </Defs>
      <Circle cx={d / 2} cy={d / 2} r={d / 2} fill={`url(#${id})`} />
    </Svg>
  );
}

/** The feathered glow around the companion: behind its glass, or `over` its edge to melt it into the dark. */
export function Aura({ size, light, hues, over }: { size: number; light: LightValues; hues: Hues; over?: boolean }) {
  const d = size * AURA;
  const style = useAnimatedStyle(() => ({
    opacity: Math.min(1, light.glow.value * (0.75 + 0.25 * light.breath.value) + 0.45 * light.level.value * light.lift.value),
    transform: [{ scale: 0.94 + 0.05 * light.breath.value + 0.15 * light.level.value * light.reach.value }],
  }));
  return (
    <Animated.View style={[styles.layer, styles.middle, { width: d, height: d }, style]}>
      {over ? <HazeShape d={d} edge={CORE / AURA} color={hues.main} /> : <Cloud box={d} d={d} color={hues.main} />}
    </Animated.View>
  );
}

/** One crisp ring that holds still while a permission waits for your word. */
export function SteadyRing({ size, shown, color }: { size: number; shown: boolean; color: string }) {
  const on = useSharedValue(shown ? 1 : 0);
  useEffect(() => {
    on.value = withTiming(shown ? 1 : 0, { duration: 260, easing: Easing.out(Easing.cubic) });
  }, [shown, on]);
  const style = useAnimatedStyle(() => ({ opacity: on.value, transform: [{ scale: 0.95 + 0.05 * on.value }] }));
  const stroke = Math.max(1.3, size * 0.018);
  return (
    <Animated.View style={[styles.layer, style]}>
      <Svg width={size} height={size}>
        <Circle cx={size / 2} cy={size / 2} r={size / 2 - stroke / 2} stroke={color} strokeWidth={stroke} fill="none" />
      </Svg>
    </Animated.View>
  );
}

/**
 * The dome, glint and lit rim that make a flat circle a ball of glass.
 * Seamless, it has no rim: its edge melts into the background instead.
 */
export function GlassDome({ size, hues, quiet, seamless, c }: { size: number; hues: Hues; quiet: boolean; seamless?: boolean; c: Palette }) {
  const domeId = useSvgId("dome");
  const glintId = useSvgId("glint");
  const rimId = useSvgId("rim");
  const shine = quiet ? 0.36 : 1;
  const edge = seamless ? c.bg : c.drawerBg;
  return (
    <Svg style={StyleSheet.absoluteFill} width={size} height={size}>
      <Defs>
        <RadialGradient id={domeId} cx="50%" cy={seamless ? "50%" : "42%"} r={seamless ? "50%" : "58%"}>
          <Stop offset="0%" stopColor={edge} stopOpacity={0} />
          <Stop offset={seamless ? "52%" : "68%"} stopColor={edge} stopOpacity={0.06} />
          <Stop offset="80%" stopColor={edge} stopOpacity={seamless ? 0.62 : 0.24} />
          <Stop offset={seamless ? "98%" : "100%"} stopColor={edge} stopOpacity={seamless ? 1 : 0.55} />
        </RadialGradient>
        <RadialGradient id={glintId} cx="50%" cy="38%" r="55%">
          <Stop offset="0%" stopColor={c.accent} stopOpacity={0.72 * shine} />
          <Stop offset="55%" stopColor={c.accent} stopOpacity={0.2 * shine} />
          <Stop offset="100%" stopColor={c.accent} stopOpacity={0} />
        </RadialGradient>
        <LinearGradient id={rimId} x1="0%" y1="0%" x2="100%" y2="100%">
          <Stop offset="0%" stopColor={c.accent} stopOpacity={quiet ? 0.2 : 0.55} />
          <Stop offset="48%" stopColor={c.accent} stopOpacity={0.05} />
          <Stop offset="100%" stopColor={hues.main} stopOpacity={quiet ? 0.1 : 0.4} />
        </LinearGradient>
      </Defs>
      <Circle cx={size / 2} cy={size / 2} r={size / 2} fill={`url(#${domeId})`} />
      <Ellipse cx={size * 0.34} cy={size * 0.24} rx={size * 0.23} ry={size * 0.13} fill={`url(#${glintId})`} transform={`rotate(-32 ${size * 0.34} ${size * 0.24})`} />
      {!seamless && <Circle cx={size / 2} cy={size / 2} r={size / 2 - 0.6} stroke={`url(#${rimId})`} strokeWidth={1.2} fill="none" />}
    </Svg>
  );
}

/** The ball itself: dark glass with whatever lives in it, breathing. */
export function Ball({ size, light, seamless, c, children }: { size: number; light: LightValues; seamless?: boolean; c: Palette; children: React.ReactNode }) {
  const style = useAnimatedStyle(() => ({ transform: [{ scale: 1 + 0.02 * light.breath.value + 0.05 * light.level.value * light.reach.value }] }));
  return (
    <Animated.View style={[styles.layer, circle(size), style]}>
      <View style={[styles.ball, circle(size), { backgroundColor: seamless ? c.bg : c.drawerBg }]}>{children}</View>
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  layer: { position: "absolute" },
  middle: { alignItems: "center", justifyContent: "center" },
  ball: { overflow: "hidden", alignItems: "center", justifyContent: "center" },
});
