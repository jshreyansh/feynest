import { MicOff } from "lucide-react-native";
import type { ReactNode } from "react";
import { Image, StyleSheet, View, type ImageSourcePropType } from "react-native";
import Animated, { useAnimatedStyle } from "react-native-reanimated";
import Svg, { Circle, Defs, LinearGradient, Stop } from "react-native-svg";
import { isNativeAvatarAvailable } from "../../../modules/feynest-avatar";
import { companionShown, type CompanionCharacter, type CompanionChoice } from "../../voice/companion";
import { useGlasses } from "../../voice/glassesSession";
import type { OrbState } from "../../voice/stageState";
import { circle } from "../Glass";
import { alpha, ORB_PALETTES, palettes } from "../theme";
import { useLight, useSvgId } from "./CompanionLight";
import { LiveCompanion, SILVER } from "./LiveCompanion";
import { useCompanionLight } from "./useStage";

/** Dark glass whatever the phone's setting, like the stage. */
const c = palettes.dark;

interface Shot {
  source: ImageSourcePropType;
  /** How much closer than the picture itself, and how far down it the face is (0–1). */
  zoom: number;
  face: number;
}

/** Drawn with the app, so they're there before anything is downloaded. */
const SHOTS: Readonly<Record<CompanionCharacter, Shot>> = {
  her: { source: require("../../../assets/companions/her-portrait.png") as number, zoom: 1.65, face: 0.36 },
  her2: { source: require("../../../assets/companions/her2-portrait.png") as number, zoom: 1.65, face: 0.36 },
};

/** The picture's share of the whole when it has a ring around it. */
const FACE = 0.88;

/** The face, in its circle of dark glass. */
function Face({ shot, size }: { shot: Shot; size: number }) {
  const side = size * shot.zoom;
  // The face goes in the middle, as far as the picture reaches.
  const top = Math.min(0, Math.max(size - side, size / 2 - side * shot.face));
  return (
    <View style={[circle(size), styles.face, { backgroundColor: c.drawerBg }]}>
      <Image source={shot.source} resizeMode="cover" fadeDuration={0} style={{ position: "absolute", width: side, height: side, left: (size - side) / 2, top }} />
      <View style={[StyleSheet.absoluteFill, circle(size), { borderWidth: 1, borderColor: alpha(SILVER.main, 0.22) }]} />
    </View>
  );
}

/** Thick enough to read at 46 points in the bottom bar, and inside the room `FACE` leaves for it. */
const ringWidth = (size: number) => Math.min(3.2, Math.max(2, size * 0.055));

/** Its voice: blue into violet into rose, all from the theme. Green is kept for "online" and "saved". */
const DUSK = ORB_PALETTES.dusk;
const VOICE = [c.blue, DUSK.main, DUSK.depth] as const;

/** One ring in its voice's colours. */
function VoiceRing({ size, stroke }: { size: number; stroke: number }) {
  const id = useSvgId("voice");
  return (
    <Svg width={size} height={size}>
      <Defs>
        <LinearGradient id={id} x1="0" y1="0" x2="1" y2="1">
          <Stop offset="0" stopColor={VOICE[0]} />
          <Stop offset="0.5" stopColor={VOICE[1]} />
          <Stop offset="1" stopColor={VOICE[2]} />
        </LinearGradient>
      </Defs>
      <Circle cx={size / 2} cy={size / 2} r={(size - stroke) / 2} stroke={`url(#${id})`} strokeWidth={stroke} fill="none" />
    </Svg>
  );
}

/**
 * What the call is doing, as a ring: in the bottom bar it's the only thing that says so.
 * Speaking: its voice's colours, turning, and swelling with the voice. Listening: blue, breathing, with a
 * bright arc going round. Connecting or thinking: the same in violet. Muted: dim, and still. Amber, full and
 * still, while an agent needs you or your word is awaited.
 */
function Halo({ state, asking, size }: { state: OrbState; asking: boolean; size: number }) {
  const { level, breath, swirlA } = useLight(state);
  const waiting = asking || state === "confirming";
  const quiet = !waiting && (state === "muted" || state === "hold");
  const speaking = !waiting && state === "speaking";
  const stroke = ringWidth(size);
  const color = waiting ? c.amber : quiet ? SILVER.depth : state === "listening" ? c.blue : DUSK.main;
  const steady = waiting || quiet;
  const turn = useAnimatedStyle(() => ({ transform: [{ rotate: `${swirlA.value * 360}deg` }, { scale: 1 + 0.03 * Math.min(1, level.value) }] }));
  const swell = useAnimatedStyle(() => ({ opacity: 0.2 + 0.4 * Math.min(1, level.value), transform: [{ scale: 1.03 + 0.11 * Math.min(1, level.value) }] }));
  const base = useAnimatedStyle(() => ({ opacity: steady ? 1 : 0.6 + 0.4 * breath.value }));
  const sweep = useAnimatedStyle(() => ({ transform: [{ rotate: `${swirlA.value * 360}deg` }] }));
  if (speaking) {
    return (
      <>
        <Animated.View style={[StyleSheet.absoluteFill, swell]}>
          <VoiceRing size={size} stroke={stroke} />
        </Animated.View>
        <Animated.View style={[StyleSheet.absoluteFill, turn]}>
          <VoiceRing size={size} stroke={stroke} />
        </Animated.View>
      </>
    );
  }
  const r = (size - stroke) / 2;
  const round = 2 * Math.PI * r;
  return (
    <>
      {waiting && <View style={[StyleSheet.absoluteFill, circle(size), { borderWidth: stroke, borderColor: alpha(c.amber, 0.32), transform: [{ scale: 1.1 }] }]} />}
      <Animated.View style={[StyleSheet.absoluteFill, circle(size), { borderWidth: stroke, borderColor: alpha(color, waiting ? 1 : 0.7) }, base]} />
      {!steady && (
        <Animated.View style={[StyleSheet.absoluteFill, sweep]}>
          <Svg width={size} height={size}>
            <Circle cx={size / 2} cy={size / 2} r={r} stroke={color} strokeWidth={stroke} strokeLinecap="round" strokeDasharray={[round * 0.28, round * 0.72]} fill="none" />
          </Svg>
        </Animated.View>
      )}
    </>
  );
}

/** Who it is, with the conversation around it. The ring lies on dark glass, so it reads on a light bar too. */
function Live({ size, children }: { size: number; children: ReactNode }) {
  const state = useCompanionLight();
  const asking = useGlasses((v) => v.live && v.askKey !== null);
  const quiet = state === "muted" || state === "hold";
  return (
    <>
      <View style={[StyleSheet.absoluteFill, circle(size), { backgroundColor: c.drawerBg }]} />
      <Halo state={state} asking={asking} size={size} />
      {children}
      {quiet && (
        <View style={[circle(size * FACE), styles.quiet, { backgroundColor: alpha(c.bg, 0.55) }]}>
          <MicOff size={size * 0.28} color={c.text} />
        </View>
      )}
    </>
  );
}

/**
 * Who you're talking to, small: a character as a picture, or the orb itself. `live`
 * puts the conversation around it as a ring. A build without 3D shows the orb,
 * as its stage does.
 */
export function CompanionPortrait({ choice, size, live }: { choice: CompanionChoice; size: number; live?: boolean }) {
  const shown = companionShown(choice, isNativeAvatarAvailable());
  if (shown === "orb" && !live) return <LiveCompanion size={size} />;
  const inner = live ? size * FACE : size;
  const who = shown === "orb" ? <LiveCompanion size={inner} /> : <Face shot={SHOTS[shown]} size={inner} />;
  return (
    <View pointerEvents="none" accessibilityElementsHidden importantForAccessibility="no-hide-descendants" style={[styles.middle, { width: size, height: size }]}>
      {live ? <Live size={size}>{who}</Live> : who}
    </View>
  );
}

const styles = StyleSheet.create({
  middle: { alignItems: "center", justifyContent: "center" },
  face: { overflow: "hidden" },
  quiet: { position: "absolute", alignItems: "center", justifyContent: "center" },
});
