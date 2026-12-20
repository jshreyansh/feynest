import { useEffect, type ReactNode } from "react";
import { View, type StyleProp, type ViewStyle } from "react-native";
import Animated, { cancelAnimation, Easing, useAnimatedStyle, useSharedValue, withRepeat, withTiming } from "react-native-reanimated";

/** Breathes while something is happening; plain View otherwise so idle rows don't mount worklets. */
export function Pulse({ on, children, style }: { on: boolean; children: ReactNode; style?: StyleProp<ViewStyle> }) {
  if (!on) return <View style={style}>{children}</View>;
  return <ActivePulse style={style}>{children}</ActivePulse>;
}

function ActivePulse({ children, style }: { children: ReactNode; style?: StyleProp<ViewStyle> }) {
  const v = useSharedValue(1);
  useEffect(() => {
    v.value = withRepeat(withTiming(0.45, { duration: 900, easing: Easing.inOut(Easing.quad) }), -1, true);
    return () => cancelAnimation(v);
  }, [v]);
  const animated = useAnimatedStyle(() => ({ opacity: v.value }));
  return <Animated.View style={[style, animated]}>{children}</Animated.View>;
}

/** The mark beside the live line: three dots that take turns, like Claude's. */
export function WorkingMark({ color, size = 6 }: { color: string; size?: number }) {
  return (
    <Animated.View style={{ flexDirection: "row", gap: size / 2, alignItems: "center" }}>
      {[0, 1, 2].map((i) => (
        <Dot key={i} delay={i * 180} color={color} size={size} />
      ))}
    </Animated.View>
  );
}

function Dot({ delay, color, size }: { delay: number; color: string; size: number }) {
  const v = useSharedValue(0.3);
  useEffect(() => {
    const t = setTimeout(() => {
      v.value = withRepeat(withTiming(1, { duration: 520, easing: Easing.inOut(Easing.quad) }), -1, true);
    }, delay);
    return () => {
      clearTimeout(t);
      cancelAnimation(v);
    };
  }, [delay, v]);
  const style = useAnimatedStyle(() => ({ opacity: v.value, transform: [{ scale: 0.75 + v.value * 0.25 }] }));
  return <Animated.View style={[{ width: size, height: size, borderRadius: size / 2, backgroundColor: color }, style]} />;
}
