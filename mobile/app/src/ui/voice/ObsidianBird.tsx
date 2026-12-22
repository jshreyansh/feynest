import { MicOff, ShieldCheck } from "lucide-react-native";
import { useEffect, type ReactNode } from "react";
import { StyleSheet, View, type StyleProp, type ViewStyle } from "react-native";
import Animated, {
  cancelAnimation,
  Easing,
  useAnimatedStyle,
  useReducedMotion,
  useSharedValue,
  withDelay,
  withRepeat,
  withSequence,
  withSpring,
  withTiming,
} from "react-native-reanimated";
import Svg, { Circle, Defs, Ellipse, G, LinearGradient, Path, RadialGradient, Rect, Stop } from "react-native-svg";
import { poseOf } from "../../voice/companion";
import type { OrbState } from "../../voice/stageState";
import { circle } from "../Glass";
import type { OrbPalette, Palette } from "../theme";
import { Aura, Ball, Cloud, CORE, GlassDome, huesOf, SteadyRing, Temperature, useLight, useSvgId } from "./CompanionLight";

/**
 * A small round bird cut from obsidian, sitting in the orb's own light. Every
 * part is a still drawing on a 100×100 board; only transforms and opacity move,
 * on the UI thread. What it does is what's true: the headphones and laptop are
 * out only while it thinks or uses a tool, and the beak moves with its voice.
 */

const BODY = "M50 44C78 44 91 70 92 106H8C9 70 22 44 50 44Z";
const HEAD = "M50 17C68.5 17 81 29 81 45C81 61 68 71 50 71C32 71 19 61 19 45C19 29 31.5 17 50 17Z";
/** Three feathers, swept back. */
const TUFT = "M43 21C40.5 14.5 42 9 46.5 5.5C46.8 9 48 11 49.5 12.5C50.5 8.5 53.5 5.5 58 5C56.5 8.3 56.6 10.6 57.4 12.6C59.8 10.9 62.4 10.4 65.2 11.2C61.4 13.6 59.4 16.6 58.2 21Z";
const WING_L = "M17 66C6 74 4 90 10 104C20 102 27.5 90 26.5 76C26 69 22 64 17 66Z";
const WING_R = "M83 66C94 74 96 90 90 104C80 102 72.5 90 73.5 76C74 69 78 64 83 66Z";
const BEAK_TOP = "M44.6 50.6C46.6 47.8 53.4 47.8 55.4 50.6C54.4 54.4 52.2 57 50 58.6C47.8 57 45.6 54.4 44.6 50.6Z";
const BEAK_LOW = "M46 52.4H54C53.4 56 52 58.4 50 59.8C48 58.4 46.6 56 46 52.4Z";
const BAND = "M20.4 43C18 8.5 82 8.5 79.6 43";
const EYES = [37, 63];
const EYE_Y = 44;

/** One full-board drawing that can be moved as a whole, around the point it turns on. */
function Part({ size, style, pivot = [50, 50], children }: { size: number; style?: StyleProp<ViewStyle>; pivot?: readonly [number, number]; children: ReactNode }) {
  return (
    <Animated.View style={[styles.part, { width: size, height: size, transformOrigin: [`${pivot[0]}%`, `${pivot[1]}%`, 0] }, style]}>
      <Svg width={size} height={size} viewBox="0 0 100 100">
        {children}
      </Svg>
    </Animated.View>
  );
}

const SOFT = { damping: 15, stiffness: 130, mass: 0.8 };

export function ObsidianBird({ state, size, palette, c, working = false }: { state: OrbState; size: number; palette: OrbPalette; c: Palette; working?: boolean }) {
  const still = useReducedMotion();
  const pose = poseOf(state, working);
  // The room's light goes round while it works, whatever else it's doing.
  const light = useLight(pose.desk && state !== "speaking" ? "thinking" : state);
  const { level, breath, glow, reach, lift, swirlA, swirlB } = light;
  const hues = huesOf(state, palette, c);
  const core = size * CORE;
  /** Under this, feather lines and facets are only noise. */
  const fine = size >= 40;
  /** In a list row it comes closer, so its face still reads. */
  const near = size < 34 ? 1.3 : 1;
  const stone = useSvgId("stone");
  const wingId = useSvgId("wing");
  const wingRim = useSvgId("wingrim");
  const rim = useSvgId("rim");
  const eye = useSvgId("eye");
  const beak = useSvgId("beak");
  const lid = useSvgId("lid");
  const spill = useSvgId("spill");

  const tilt = useSharedValue(0);
  const blink = useSharedValue(1);
  const glance = useSharedValue(0);
  const desk = useSharedValue(pose.desk ? 1 : 0);
  const typing = useSharedValue(0);
  const rest = useSharedValue(pose.rests ? 1 : 0);
  const talk = useSharedValue(pose.talks ? 1 : 0);

  useEffect(() => {
    const to = pose.tilt ? 7 : 0;
    tilt.value = still ? to : withSpring(to, SOFT);
  }, [pose.tilt, still, tilt]);

  useEffect(() => {
    desk.value = still ? (pose.desk ? 1 : 0) : pose.desk ? withSpring(1, SOFT) : withTiming(0, { duration: 220, easing: Easing.in(Easing.cubic) });
    if (pose.desk && !still) {
      typing.value = 0;
      typing.value = withRepeat(withTiming(1, { duration: 1500, easing: Easing.linear }), -1, false);
    }
    return () => cancelAnimation(typing);
  }, [pose.desk, still, desk, typing]);

  useEffect(() => {
    rest.value = withTiming(pose.rests ? 1 : 0, { duration: still ? 0 : 320 });
  }, [pose.rests, still, rest]);

  useEffect(() => {
    talk.value = withTiming(pose.talks && !still ? 1 : 0, { duration: 140 });
  }, [pose.talks, still, talk]);

  useEffect(() => {
    if (!pose.lively || still) {
      blink.value = withTiming(1, { duration: 120 });
      return;
    }
    const shut = (after: number) => withDelay(after, withTiming(0.06, { duration: 75 }));
    const open = () => withTiming(1, { duration: 140 });
    // Uneven on purpose, with one quick double: a steady blink looks like a machine.
    blink.value = withRepeat(withSequence(shut(2600), open(), shut(4300), open(), shut(170), open(), shut(5200), open()), -1, false);
    return () => cancelAnimation(blink);
  }, [pose.lively, still, blink]);

  const looksAround = state === "idle" && !pose.desk && !still;
  useEffect(() => {
    if (!looksAround) {
      glance.value = withTiming(0, { duration: 200 });
      return;
    }
    const look = (after: number, to: number) => withDelay(after, withTiming(to, { duration: 260, easing: Easing.out(Easing.cubic) }));
    glance.value = withRepeat(withSequence(look(3800, 1), look(1300, 0), look(5200, -1), look(1000, -0.5), look(700, 0)), -1, false);
    return () => cancelAnimation(glance);
  }, [looksAround, glance]);

  const u = core / 100;
  const all = useAnimatedStyle(() => ({ transform: [{ translateY: u * (1.6 * rest.value - 1.4 * breath.value) }, { scale: near }] }));
  const headStyle = useAnimatedStyle(() => {
    const peck = Math.sin(typing.value * Math.PI * 4) * desk.value;
    return {
      transform: [
        { translateX: u * 0.8 * glance.value },
        { translateY: u * (1.6 * desk.value + 0.8 * peck + 3 * rest.value - 0.8 * level.value * talk.value) },
        { rotate: `${tilt.value + 2 * glance.value}deg` },
      ],
    };
  });
  // The face slides further than the head it's on, so the head seems to turn.
  const face = useAnimatedStyle(() => ({ transform: [{ translateX: u * 3 * glance.value }, { translateY: u * 1.8 * desk.value }] }));
  const eyesOpen = useAnimatedStyle(() => ({ opacity: 1 - rest.value, transform: [{ scaleY: blink.value * (1 - 0.9 * rest.value) }] }));
  const eyesShut = useAnimatedStyle(() => ({ opacity: rest.value }));
  const low = useAnimatedStyle(() => {
    const open = Math.min(1, level.value * 1.25) * talk.value;
    return { transform: [{ translateY: u * 4.6 * open }, { scaleX: 1 - 0.1 * open }] };
  });
  const top = useAnimatedStyle(() => ({ transform: [{ translateY: -u * 0.9 * Math.min(1, level.value * 1.25) * talk.value }] }));
  const phones = useAnimatedStyle(() => ({ opacity: Math.min(1, desk.value * 1.6), transform: [{ translateY: -u * 16 * (1 - desk.value) }] }));
  const laptop = useAnimatedStyle(() => ({ opacity: Math.min(1, desk.value * 2), transform: [{ translateY: u * 34 * (1 - desk.value) }] }));
  const screen = useAnimatedStyle(() => ({ opacity: desk.value * (0.82 + 0.18 * Math.sin(typing.value * Math.PI * 2)) }));
  // Two quick taps, a pause, then the other wing.
  const wingL = useAnimatedStyle(() => {
    const hit = Math.max(0, Math.sin(typing.value * Math.PI * 10)) * (typing.value < 0.55 ? 1 : 0.15);
    return { transform: [{ translateX: u * 6 * desk.value }, { translateY: -u * (3.4 * hit + 1) * desk.value }, { rotate: `${-14 * desk.value - 4 * hit * desk.value}deg` }] };
  });
  const wingR = useAnimatedStyle(() => {
    const hit = Math.max(0, Math.sin(typing.value * Math.PI * 10 + Math.PI)) * (typing.value > 0.4 ? 1 : 0.15);
    return { transform: [{ translateX: -u * 6 * desk.value }, { translateY: -u * (3.4 * hit + 1) * desk.value }, { rotate: `${14 * desk.value + 4 * hit * desk.value}deg` }] };
  });
  const backA = useAnimatedStyle(() => ({
    opacity: Math.min(1, 0.55 + glow.value * 0.8 + 0.4 * level.value * lift.value),
    transform: [{ rotate: `${swirlA.value * 360}deg` }, { scale: 1 + 0.06 * breath.value + 0.2 * level.value * reach.value }],
  }));
  const backB = useAnimatedStyle(() => ({
    opacity: Math.min(1, 0.45 + glow.value * 0.7),
    transform: [{ rotate: `${-swirlB.value * 360}deg` }, { scale: 1.04 - 0.06 * breath.value + 0.2 * level.value * reach.value }],
  }));

  const quiet = pose.rests;
  const badge = Math.max(13, size * 0.27);
  const wing = (d: string) => (
    <>
      <Defs>
        <LinearGradient id={wingId} x1="0" y1="0" x2="0" y2="1">
          <Stop offset="0%" stopColor={c.surfaceHover} />
          <Stop offset="100%" stopColor={c.drawerBg} />
        </LinearGradient>
        <LinearGradient id={wingRim} x1="0" y1="0" x2="0" y2="1">
          <Stop offset="0%" stopColor={hues.main} stopOpacity={quiet ? 0.25 : 0.85} />
          <Stop offset="75%" stopColor={hues.main} stopOpacity={0.05} />
        </LinearGradient>
      </Defs>
      <Path d={d} fill={`url(#${wingId})`} stroke={`url(#${wingRim})`} strokeWidth={1.3} />
    </>
  );

  return (
    <View style={[styles.box, { width: size, height: size }]} pointerEvents="none" accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
      <Aura size={size} light={light} hues={hues} />
      <Ball size={core} light={light} c={c}>
        <Animated.View style={[styles.part, styles.middle, { width: core * 1.6, height: core * 1.6 }, backA]}>
          <Cloud box={core * 1.6} d={core * 1.15} dx={core * 0.14} dy={-core * 0.1} color={hues.main} />
        </Animated.View>
        <Animated.View style={[styles.part, styles.middle, { width: core * 1.6, height: core * 1.6 }, backB]}>
          <Cloud box={core * 1.6} d={core * 0.95} dx={-core * 0.2} dy={core * 0.12} color={hues.depth} />
        </Animated.View>
        <Temperature size={core} light={light} c={c} />

        <Animated.View style={[styles.part, { width: core, height: core, transformOrigin: ["50%", "38%", 0] }, all]}>
          <Part size={core}>
            <Defs>
              <LinearGradient id={stone} x1="0.2" y1="0" x2="0.75" y2="1">
                <Stop offset="0%" stopColor={c.surfaceHover} />
                <Stop offset="38%" stopColor={c.surface} />
                <Stop offset="100%" stopColor={c.drawerBg} />
              </LinearGradient>
              <LinearGradient id={rim} x1="0" y1="0" x2="1" y2="0.7">
                <Stop offset="0%" stopColor={hues.highlight} stopOpacity={quiet ? 0.3 : 0.85} />
                <Stop offset="42%" stopColor={hues.highlight} stopOpacity={0.06} />
                <Stop offset="100%" stopColor={hues.main} stopOpacity={quiet ? 0.25 : 0.8} />
              </LinearGradient>
            </Defs>
            <Path d={BODY} fill={`url(#${stone})`} stroke={`url(#${rim})`} strokeWidth={1.3} />
            {fine && (
              <G fill={hues.highlight}>
                <Path d="M30 78L42 74L47 92L36 100Z" fillOpacity={0.07} />
                <Path d="M42 74L58 74L53 90L47 92Z" fillOpacity={0.035} />
              </G>
            )}
          </Part>
          {/* The screen's light on its chest and chin. */}
          <Part size={core} style={screen}>
            <Defs>
              <RadialGradient id={spill} cx="50%" cy="50%" r="50%">
                <Stop offset="0%" stopColor={hues.highlight} stopOpacity={0.75} />
                <Stop offset="50%" stopColor={hues.main} stopOpacity={0.28} />
                <Stop offset="100%" stopColor={hues.main} stopOpacity={0} />
              </RadialGradient>
            </Defs>
            <Ellipse cx={50} cy={74} rx={36} ry={24} fill={`url(#${spill})`} />
          </Part>

          <Animated.View style={[styles.part, { width: core, height: core, transformOrigin: ["50%", "66%", 0] }, headStyle]}>
            <Part size={core}>
              <Path d={TUFT} fill={c.surface} stroke={hues.main} strokeOpacity={quiet ? 0.25 : 0.7} strokeWidth={1.1} strokeLinejoin="round" />
              <Path d={HEAD} fill={`url(#${stone})`} stroke={`url(#${rim})`} strokeWidth={fine ? 1.6 : 2.4} />
              {fine && (
                <G fill={hues.highlight}>
                  {/* Where the stone was cut: three flat planes that catch the light. */}
                  <Path d="M30 27L45 20.5L40 33L26.5 38Z" fillOpacity={0.13} />
                  <Path d="M45 20.5L60 21.5L52 32L40 33Z" fillOpacity={0.055} />
                  <Path d="M73 52L64 64.5L58.5 62L67 52Z" fillOpacity={0.06} />
                </G>
              )}
            </Part>
            <Animated.View style={[styles.part, { width: core, height: core }, face]}>
              <Part size={core} style={eyesOpen} pivot={[50, EYE_Y]}>
                <Defs>
                  <RadialGradient id={eye} cx="50%" cy="40%" r="60%">
                    <Stop offset="0%" stopColor={hues.highlight} />
                    <Stop offset="72%" stopColor={hues.highlight} />
                    <Stop offset="100%" stopColor={hues.main} />
                  </RadialGradient>
                </Defs>
                {EYES.map((x) => (
                  <G key={x}>
                    <Circle cx={x} cy={EYE_Y} r={7.4} fill={`url(#${eye})`} />
                    <Circle cx={x} cy={EYE_Y + 0.3} r={fine ? 5 : 4.4} fill={c.drawerBg} />
                    <Circle cx={x - 1.7} cy={EYE_Y - 1.9} r={1.75} fill={c.accent} />
                    {fine && <Circle cx={x + 1.9} cy={EYE_Y + 2} r={0.8} fill={c.accent} fillOpacity={0.7} />}
                  </G>
                ))}
              </Part>
              <Part size={core} style={eyesShut}>
                <G stroke={hues.highlight} strokeWidth={2.4} strokeLinecap="round" fill="none">
                  {EYES.map((x) => (
                    <Path key={x} d={`M${x - 6} ${EYE_Y}Q${x} ${EYE_Y + 5.4} ${x + 6} ${EYE_Y}`} />
                  ))}
                </G>
              </Part>
              <Part size={core} style={low} pivot={[50, 53]}>
                <Path d={BEAK_LOW} fill={hues.main} />
                <Path d={BEAK_LOW} fill={c.drawerBg} fillOpacity={0.38} />
              </Part>
              <Part size={core} style={top}>
                <Defs>
                  <LinearGradient id={beak} x1="0" y1="0" x2="0" y2="1">
                    <Stop offset="0%" stopColor={hues.highlight} />
                    <Stop offset="100%" stopColor={hues.main} />
                  </LinearGradient>
                </Defs>
                <Path d={BEAK_TOP} fill={`url(#${beak})`} stroke={c.drawerBg} strokeOpacity={0.55} strokeWidth={0.7} />
              </Part>
            </Animated.View>
            <Part size={core} style={phones}>
              <Path d={BAND} stroke={c.drawerBg} strokeWidth={6.4} fill="none" strokeLinecap="round" />
              <Path d={BAND} stroke={hues.main} strokeWidth={3.4} fill="none" strokeLinecap="round" />
              {[13, 77].map((x) => (
                <G key={x}>
                  <Rect x={x} y={34} width={10} height={20} rx={4.8} fill={c.surfaceHover} stroke={hues.highlight} strokeWidth={1.3} />
                  <Rect x={x + 4} y={39.5} width={2} height={9} rx={1} fill={hues.main} />
                </G>
              ))}
            </Part>
          </Animated.View>

          <Part size={core} style={wingL} pivot={[22, 68]}>
            {wing(WING_L)}
          </Part>
          <Part size={core} style={wingR} pivot={[78, 68]}>
            {wing(WING_R)}
          </Part>
          <Part size={core} style={laptop}>
            <Defs>
              <LinearGradient id={lid} x1="0" y1="0" x2="0" y2="1">
                <Stop offset="0%" stopColor={c.surfaceHover} />
                <Stop offset="100%" stopColor={c.surface} />
              </LinearGradient>
            </Defs>
            <Rect x={24} y={76} width={52} height={34} rx={4.5} fill={`url(#${lid})`} stroke={hues.highlight} strokeOpacity={0.55} strokeWidth={0.9} />
            {/* The screen's edge, lit from the other side. */}
            <Rect x={28} y={75.2} width={44} height={1.9} rx={0.95} fill={hues.highlight} />
            <Circle cx={50} cy={87} r={2.6} fill={hues.main} />
          </Part>
        </Animated.View>
        <GlassDome size={core} hues={hues} quiet={quiet} glint={0.28} c={c} />
      </Ball>
      <SteadyRing size={size} shown={state === "confirming"} color={hues.highlight} />
      {(quiet || state === "confirming") && (
        <View style={[styles.badge, circle(badge), { backgroundColor: c.bg, borderColor: hues.main }]}>
          {quiet ? <MicOff size={badge * 0.58} color={c.text} /> : <ShieldCheck size={badge * 0.62} color={c.text} />}
        </View>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  box: { alignItems: "center", justifyContent: "center" },
  middle: { alignItems: "center", justifyContent: "center" },
  part: { position: "absolute" },
  badge: { position: "absolute", right: 0, bottom: 0, borderWidth: StyleSheet.hairlineWidth, alignItems: "center", justifyContent: "center" },
});
