import { Reply } from "lucide-react-native";
import { useMemo, type ReactNode } from "react";
import { StyleSheet, View } from "react-native";
import { Gesture, GestureDetector } from "react-native-gesture-handler";
import Animated, {
  Extrapolation,
  interpolate,
  runOnJS,
  useAnimatedStyle,
  useReducedMotion,
  useSharedValue,
  withSpring,
  withTiming,
} from "react-native-reanimated";
import { haptic } from "../haptics";
import { useTheme } from "../theme";

/** Where the swipe commits: the bubble locks here with a light tick. */
const DETENT = 52;
/** Past the detent it keeps moving, ever more reluctantly, up to about this far. */
const MAX = 78;
/** Touches that start this close to the left edge belong to the workdesk drawer. */
const EDGE = 48;
const ACTIVATE_X = 14;
const FAIL_Y = 10;
const RETURN = { damping: 22, stiffness: 320, mass: 0.7 } as const;

/** Linear to the detent, then a rubber band that never quite reaches MAX. */
function band(dx: number): number {
  "worklet";
  if (dx <= 0) return 0;
  if (dx <= DETENT) return dx;
  const over = dx - DETENT;
  const room = MAX - DETENT;
  return DETENT + room * (1 - 1 / (over / room + 1));
}

/**
 * Swipe a message right to quote it in the composer.
 *
 * It activates by hand, only for a clearly sideways move to the right, so it never takes
 * a scroll (any vertical drift fails it), a leftward swipe, the drawer's edge swipe (it
 * stands aside for touches that start in the left edge), or the long-press that opens the
 * message focus view (a still finger never moves it).
 */
export function SwipeToQuote({
  children,
  onQuote,
  enabled = true,
}: {
  children: ReactNode;
  onQuote: () => void;
  enabled?: boolean;
}) {
  const { c } = useTheme();
  const reduceMotion = useReducedMotion();
  const x = useSharedValue(0);
  const startX = useSharedValue(0);
  const startY = useSharedValue(0);
  const armed = useSharedValue(false);

  const gesture = useMemo(
    () =>
      Gesture.Pan()
        .enabled(enabled)
        .manualActivation(true)
        .onTouchesDown((e, state) => {
          const t = e.allTouches[0];
          if (!t || e.allTouches.length > 1 || t.absoluteX <= EDGE) {
            state.fail();
            return;
          }
          startX.value = t.absoluteX;
          startY.value = t.absoluteY;
        })
        .onTouchesMove((e, state) => {
          const t = e.allTouches[0];
          if (!t || e.allTouches.length > 1) {
            state.fail();
            return;
          }
          const dx = t.absoluteX - startX.value;
          const dy = t.absoluteY - startY.value;
          if (Math.abs(dy) > FAIL_Y || dx < -8) state.fail();
          else if (dx > ACTIVATE_X && dx > Math.abs(dy) * 1.6) state.activate();
        })
        .onUpdate((e) => {
          const next = band(e.translationX - ACTIVATE_X);
          x.value = next;
          const past = next >= DETENT - 0.5;
          if (past !== armed.value) {
            armed.value = past;
            if (past) runOnJS(haptic)("detent");
          }
        })
        .onEnd(() => {
          if (armed.value) runOnJS(onQuote)();
        })
        .onFinalize(() => {
          armed.value = false;
          x.value = reduceMotion ? withTiming(0, { duration: 120 }) : withSpring(0, RETURN);
        }),
    [armed, enabled, onQuote, reduceMotion, startX, startY, x],
  );

  const rowStyle = useAnimatedStyle(() => ({ transform: [{ translateX: x.value }] }));
  const iconStyle = useAnimatedStyle(() => {
    const p = interpolate(x.value, [10, DETENT], [0, 1], Extrapolation.CLAMP);
    return {
      opacity: p,
      transform: [{ scale: armed.value ? 1.08 : 0.6 + p * 0.36 }],
    };
  });
  const wellStyle = useAnimatedStyle(() => ({
    backgroundColor: armed.value ? c.text : "transparent",
    borderColor: armed.value ? c.text : c.border,
  }));
  const glyphStyle = useAnimatedStyle(() => ({ opacity: armed.value ? 0 : 1 }));
  const glyphOnStyle = useAnimatedStyle(() => ({ opacity: armed.value ? 1 : 0 }));

  return (
    <GestureDetector gesture={gesture}>
      <View style={styles.wrap}>
        <Animated.View pointerEvents="none" style={[styles.iconSlot, iconStyle]}>
          <Animated.View style={[styles.well, wellStyle]}>
            <Animated.View style={[StyleSheet.absoluteFill, styles.center, glyphStyle]}>
              <Reply size={15} color={c.textSecondary} strokeWidth={2.2} />
            </Animated.View>
            <Animated.View style={[StyleSheet.absoluteFill, styles.center, glyphOnStyle]}>
              <Reply size={15} color={c.bg} strokeWidth={2.4} />
            </Animated.View>
          </Animated.View>
        </Animated.View>
        <Animated.View style={rowStyle}>{children}</Animated.View>
      </View>
    </GestureDetector>
  );
}

const styles = StyleSheet.create({
  wrap: { maxWidth: "100%" },
  iconSlot: { position: "absolute", left: 2, top: 0, bottom: 0, justifyContent: "center" },
  well: { width: 30, height: 30, borderRadius: 15, borderWidth: StyleSheet.hairlineWidth * 2, overflow: "hidden" },
  center: { alignItems: "center", justifyContent: "center" },
});
