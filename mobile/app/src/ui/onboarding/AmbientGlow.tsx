import { StyleSheet, View } from "react-native";
import Animated, { Extrapolation, interpolate, useAnimatedStyle, type SharedValue } from "react-native-reanimated";
import Svg, { Defs, RadialGradient, Rect, Stop } from "react-native-svg";
import { useTheme } from "../theme";
import { useSvgId } from "../voice/CompanionLight";

const STOPS = [0, 1, 2, 3, 4, 5];
const COOL = [1, 0.85, 0.9, 0.25, 0.8, 0.7];
const WARM = [0.25, 0.4, 0.45, 1, 0.5, 0.35];

function Light({ color, strength }: { color: string; strength: number }) {
  const id = useSvgId("glow");
  return (
    <Svg width="100%" height="100%">
      <Defs>
        <RadialGradient id={id} cx="50%" cy="50%" r="50%">
          <Stop offset="0" stopColor={color} stopOpacity={strength} />
          <Stop offset="0.5" stopColor={color} stopOpacity={strength * 0.36} />
          <Stop offset="1" stopColor={color} stopOpacity={0} />
        </RadialGradient>
      </Defs>
      <Rect width="100%" height="100%" fill={`url(#${id})`} />
    </Svg>
  );
}

/** Two soft lights behind the pages, for the glass to bend. They cross as the story moves. A sibling of the glass, never its parent. */
export function AmbientGlow({ position, width }: { position: SharedValue<number>; width: number }) {
  const { c, dark } = useTheme();
  const size = width * 1.35;
  const strength = dark ? 0.42 : 0.5;
  const cool = useAnimatedStyle(() => ({
    opacity: interpolate(position.value, STOPS, COOL, Extrapolation.CLAMP),
    transform: [{ translateX: -position.value * width * 0.045 }],
  }));
  const warm = useAnimatedStyle(() => ({
    opacity: interpolate(position.value, STOPS, WARM, Extrapolation.CLAMP),
    transform: [{ translateX: position.value * width * -0.065 }],
  }));
  return (
    <View pointerEvents="none" style={[StyleSheet.absoluteFill, styles.clip]}>
      <Animated.View style={[styles.light, { width: size, height: size, left: -width * 0.3, top: -width * 0.02 }, cool]}>
        <Light color={c.onboardingGlowCool} strength={strength} />
      </Animated.View>
      <Animated.View style={[styles.light, { width: size, height: size, left: width * 0.18, top: width * 0.28 }, warm]}>
        <Light color={c.onboardingGlowWarm} strength={strength} />
      </Animated.View>
    </View>
  );
}

const styles = StyleSheet.create({
  clip: { overflow: "hidden" },
  light: { position: "absolute" },
});
