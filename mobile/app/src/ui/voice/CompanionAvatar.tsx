import { Image } from "expo-image";
import { MicOff, ShieldCheck } from "lucide-react-native";
import { StyleSheet, View } from "react-native";
import Animated, { useAnimatedStyle } from "react-native-reanimated";
import type { CompanionLook, OrbPaletteId } from "../../voice/companion";
import { useGlassesConfig } from "../../voice/glassesConfig";
import type { OrbState } from "../../voice/stageState";
import { circle } from "../Glass";
import { ORB_PALETTES, palettes, type OrbPalette, type Palette } from "../theme";
import { Aura, Ball, Cloud, CORE, GlassDome, huesOf, SteadyRing, useLight } from "./CompanionLight";
import { ObsidianBird } from "./ObsidianBird";
import { VoiceOrb } from "./VoiceOrb";

/** Your photo, still, with the light alive around it. A real face is never moved or changed. */
function PhotoPortrait({ uri, state, size, palette, working, c }: { uri: string; state: OrbState; size: number; palette: OrbPalette; working: boolean; c: Palette }) {
  const busy = working && (state === "idle" || state === "listening");
  const light = useLight(busy ? "thinking" : state);
  const hues = huesOf(state, palette, c);
  const quiet = state === "muted" || state === "hold";
  const core = size * CORE;
  const box = size * 1.5;
  const badge = Math.max(13, size * 0.27);
  const { swirlA, swirlB, glow } = light;
  // Two lights going round behind it: that's what shows it thinking.
  const a = useAnimatedStyle(() => ({ opacity: Math.min(1, glow.value * 1.3), transform: [{ rotate: `${swirlA.value * 360}deg` }] }));
  const b = useAnimatedStyle(() => ({ opacity: Math.min(1, glow.value * 1.2), transform: [{ rotate: `${-swirlB.value * 360}deg` }] }));
  return (
    <View style={[styles.box, { width: size, height: size }]} pointerEvents="none" accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
      <Aura size={size} light={light} hues={hues} />
      <Animated.View style={[styles.layer, styles.box, { width: box, height: box }, a]}>
        <Cloud box={box} d={size * 0.7} dx={size * 0.3} color={hues.highlight} />
      </Animated.View>
      <Animated.View style={[styles.layer, styles.box, { width: box, height: box }, b]}>
        <Cloud box={box} d={size * 0.7} dx={-size * 0.3} color={hues.depth} />
      </Animated.View>
      <Ball size={core} light={light} c={c}>
        <Image source={{ uri }} style={[circle(core), quiet && styles.dim]} contentFit="cover" />
        <GlassDome size={core} hues={hues} quiet={quiet} glint={0.2} c={c} />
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

export interface CompanionAvatarProps {
  look: CompanionLook;
  palette: OrbPaletteId;
  photoUri: string | null;
  state: OrbState;
  /** A tool is running for you right now. */
  working?: boolean;
  size: number;
  /** Its own tokens: it's dark glass whatever the phone's setting. */
  c?: Palette;
}

/** The companion, whichever look it has. */
export function CompanionAvatar({ look, palette, photoUri, state, working = false, size, c = palettes.dark }: CompanionAvatarProps) {
  const light = ORB_PALETTES[palette];
  if (look === "bird") return <ObsidianBird state={state} size={size} palette={light} working={working} c={c} />;
  if (look === "photo" && photoUri) return <PhotoPortrait uri={photoUri} state={state} size={size} palette={light} working={working} c={c} />;
  // The orb has no hands to busy: a running tool is its thinking light.
  return <VoiceOrb state={working && (state === "idle" || state === "listening") ? "thinking" : state} size={size} palette={light} c={c} />;
}

/** The companion as the person set it up. */
export function MyCompanion({ state, working, size }: { state: OrbState; working?: boolean; size: number }) {
  const { companionLook, orbPalette, photoUri } = useGlassesConfig();
  return <CompanionAvatar look={companionLook} palette={orbPalette} photoUri={photoUri} state={state} working={working} size={size} />;
}

const styles = StyleSheet.create({
  box: { alignItems: "center", justifyContent: "center" },
  layer: { position: "absolute" },
  dim: { opacity: 0.45 },
  badge: { position: "absolute", right: 0, bottom: 0, borderWidth: StyleSheet.hairlineWidth, alignItems: "center", justifyContent: "center" },
});
