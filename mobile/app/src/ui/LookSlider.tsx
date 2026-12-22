import * as Haptics from "expo-haptics";
import { useCallback, useEffect, useMemo, useRef } from "react";
import { StyleSheet, Text, View } from "react-native";
import { Gesture, GestureDetector } from "react-native-gesture-handler";
import Animated, { runOnJS, useAnimatedStyle, useSharedValue, withSpring, withTiming } from "react-native-reanimated";
import { useTheme } from "./theme";

const THUMB = 24;
const TRACK = 5;

/**
 * A labelled slider in whole numbers. Drag anywhere on it or tap to jump. The
 * thumb follows the finger on the UI thread; `onChange` runs only when the
 * number changes, and `onCommit` once when the finger lifts.
 */
export function LookSlider({
  label,
  value,
  min,
  max,
  display,
  onChange,
  onCommit,
}: {
  label: string;
  value: number;
  min: number;
  max: number;
  display: string;
  onChange: (value: number) => void;
  onCommit: (value: number) => void;
}) {
  const { c } = useTheme();
  const width = useSharedValue(0);
  const at = useSharedValue((value - min) / (max - min));
  const last = useSharedValue(value);
  const held = useSharedValue(false);

  // Reset, or a change from outside: glide there. The finger's own changes are already here.
  useEffect(() => {
    if (held.value || last.value === value) return;
    last.value = value;
    at.value = withTiming((value - min) / (max - min), { duration: 220 });
  }, [value, min, max, at, held, last]);

  // The gesture is made once and always calls the newest handlers.
  const handlers = useRef({ onChange, onCommit });
  useEffect(() => {
    handlers.current = { onChange, onCommit };
  });
  const change = useCallback((v: number, atEnd: boolean) => {
    if (atEnd) void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
    handlers.current.onChange(v);
  }, []);
  const commit = useCallback((v: number) => handlers.current.onCommit(v), []);

  const gesture = useMemo(() => {
    const seek = (x: number) => {
      "worklet";
      const p = Math.max(0, Math.min(1, (x - THUMB / 2) / Math.max(1, width.value - THUMB)));
      const next = Math.round(min + p * (max - min));
      if (next !== last.value) {
        last.value = next;
        runOnJS(change)(next, next === min || next === max);
      }
      return p;
    };
    // Sideways only, so scrolling the page over a slider never moves it.
    const pan = Gesture.Pan()
      .activeOffsetX([-5, 5])
      .failOffsetY([-10, 10])
      .onStart((e) => {
        held.value = true;
        at.value = withTiming(seek(e.x), { duration: 60 });
      })
      .onUpdate((e) => {
        at.value = seek(e.x);
      })
      .onFinalize(() => {
        if (!held.value) return;
        held.value = false;
        runOnJS(commit)(last.value);
      });
    const tap = Gesture.Tap().onEnd((e) => {
      at.value = withTiming(seek(e.x), { duration: 180 });
      runOnJS(commit)(last.value);
    });
    return Gesture.Exclusive(pan, tap);
  }, [min, max, width, at, last, held, change, commit]);

  const fillStyle = useAnimatedStyle(() => ({ width: THUMB / 2 + at.value * Math.max(0, width.value - THUMB) }));
  const thumbStyle = useAnimatedStyle(() => ({
    transform: [
      { translateX: at.value * Math.max(0, width.value - THUMB) },
      { scale: withSpring(held.value ? 1.14 : 1, { damping: 18, stiffness: 320 }) },
    ],
  }));

  const nudge = (by: number) => commit(Math.max(min, Math.min(max, value + by)));
  const step = Math.max(1, Math.round((max - min) / 20));

  return (
    <View
      accessible
      accessibilityRole="adjustable"
      accessibilityLabel={label}
      accessibilityValue={{ text: display }}
      accessibilityActions={[{ name: "increment" }, { name: "decrement" }]}
      onAccessibilityAction={(e) => nudge(e.nativeEvent.actionName === "increment" ? step : -step)}
    >
      <View style={styles.head}>
        <Text style={[styles.label, { color: c.text }]}>{label}</Text>
        <Text style={[styles.value, { color: c.textSecondary }]}>{display}</Text>
      </View>
      <GestureDetector gesture={gesture}>
        <View
          style={styles.hit}
          onLayout={(e) => {
            width.value = e.nativeEvent.layout.width;
          }}
        >
          <View style={[styles.track, { backgroundColor: c.surfaceHover }]} />
          <Animated.View style={[styles.track, { backgroundColor: c.text }, fillStyle]} />
          <Animated.View style={[styles.thumb, { borderColor: c.border }, thumbStyle]} />
        </View>
      </GestureDetector>
    </View>
  );
}

const styles = StyleSheet.create({
  head: { flexDirection: "row", justifyContent: "space-between", alignItems: "baseline" },
  label: { fontSize: 14.5, fontWeight: "500", letterSpacing: -0.15 },
  value: { fontSize: 13, fontVariant: ["tabular-nums"] },
  hit: { height: 38, justifyContent: "center" },
  track: { position: "absolute", left: 0, width: "100%", height: TRACK, borderRadius: TRACK / 2 },
  thumb: {
    width: THUMB,
    height: THUMB,
    borderRadius: THUMB / 2,
    borderWidth: StyleSheet.hairlineWidth,
    backgroundColor: "#ffffff",
    shadowColor: "#000",
    shadowOpacity: 0.22,
    shadowRadius: 5,
    shadowOffset: { width: 0, height: 2 },
  },
});
