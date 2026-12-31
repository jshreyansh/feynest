import * as Haptics from "expo-haptics";
import { Image } from "expo-image";
import { ImageOff, Trash2, X } from "lucide-react-native";
import { useEffect, useState, type ReactNode } from "react";
import { Pressable, StyleSheet, Text, useWindowDimensions, View } from "react-native";
import { Gesture, GestureDetector } from "react-native-gesture-handler";
import Animated, {
  interpolate,
  runOnJS,
  useAnimatedStyle,
  useReducedMotion,
  useSharedValue,
  withSpring,
  withTiming,
  type SharedValue,
} from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { alpha, palettes, type } from "./theme";

export const MAX_ZOOM = 5;
export const DOUBLE_TAP_ZOOM = 2.5;
const SWIPE = 56;
/** How far down a whole photo is pulled before letting go closes it. */
const DISMISS = 110;
const SPRING = { damping: 22, stiffness: 240, mass: 0.7 };
/** A photo is always looked at on a dark ground, so its controls use the dark palette in both themes. */
const ink = palettes.dark;

function clampW(v: number, lo: number, hi: number): number {
  "worklet";
  return Math.min(hi, Math.max(lo, v));
}

export interface PhotoZoom {
  gesture: ReturnType<typeof Gesture.Race>;
  /** Put on the view that holds the image. */
  imageStyle: ReturnType<typeof useAnimatedStyle>;
  scale: SharedValue<number>;
  /** How far a whole photo is pulled down, for fading what's behind it. */
  pull: SharedValue<number>;
}

/**
 * Pinch to zoom (to 5×) about the point between the fingers, drag when zoomed,
 * double-tap to zoom to 2.5× where you tapped or back out. On a whole photo a
 * sideways fling moves to the next one (`onSwipe`) and a pull down closes it
 * (`onDismiss`). Shared by the stage above the composer and the full-screen viewer.
 */
export function usePhotoZoom({
  width,
  height,
  resetKey,
  onSwipe,
  onDismiss,
}: {
  width: number;
  height: number;
  /** A new value opens the photo whole again. */
  resetKey: unknown;
  onSwipe?: (dir: 1 | -1) => void;
  onDismiss?: () => void;
}): PhotoZoom {
  const scale = useSharedValue(1);
  const startScale = useSharedValue(1);
  const tx = useSharedValue(0);
  const ty = useSharedValue(0);
  const startX = useSharedValue(0);
  const startY = useSharedValue(0);
  const focalX = useSharedValue(0);
  const focalY = useSharedValue(0);
  const w = useSharedValue(0);
  const h = useSharedValue(0);
  const pull = useSharedValue(0);

  useEffect(() => {
    w.value = width;
    h.value = height;
  }, [width, height, w, h]);

  useEffect(() => {
    scale.value = 1;
    tx.value = 0;
    ty.value = 0;
    pull.value = 0;
  }, [resetKey, scale, tx, ty, pull]);

  const swipes = !!onSwipe;
  const pulls = !!onDismiss;
  const swipe = (dir: 1 | -1) => onSwipe?.(dir);
  const dismiss = () => onDismiss?.();

  const pinch = Gesture.Pinch()
    .onStart((e) => {
      startScale.value = scale.value;
      startX.value = tx.value;
      startY.value = ty.value;
      focalX.value = e.focalX - w.value / 2;
      focalY.value = e.focalY - h.value / 2;
    })
    .onUpdate((e) => {
      const next = clampW(startScale.value * e.scale, 1, MAX_ZOOM);
      const k = next / startScale.value;
      // Keep the point between the fingers where it was.
      const maxX = (w.value * (next - 1)) / 2;
      const maxY = (h.value * (next - 1)) / 2;
      tx.value = clampW(focalX.value - (focalX.value - startX.value) * k, -maxX, maxX);
      ty.value = clampW(focalY.value - (focalY.value - startY.value) * k, -maxY, maxY);
      scale.value = next;
    })
    .onEnd(() => {
      if (scale.value < 1.04) {
        scale.value = withSpring(1, SPRING);
        tx.value = withSpring(0, SPRING);
        ty.value = withSpring(0, SPRING);
      }
    });

  const pan = Gesture.Pan()
    .averageTouches(true)
    .activeOffsetX([-10, 10])
    .activeOffsetY([-10, 10])
    .onStart(() => {
      startX.value = tx.value;
      startY.value = ty.value;
    })
    .onUpdate((e) => {
      if (scale.value > 1.01) {
        const maxX = (w.value * (scale.value - 1)) / 2;
        const maxY = (h.value * (scale.value - 1)) / 2;
        tx.value = clampW(startX.value + e.translationX, -maxX, maxX);
        ty.value = clampW(startY.value + e.translationY, -maxY, maxY);
        return;
      }
      const downward = e.translationY > 0 && Math.abs(e.translationY) > Math.abs(e.translationX);
      if (pulls && (downward || pull.value > 0)) {
        // Whole photo: it follows the finger down, and what's behind it shows through.
        ty.value = Math.max(0, e.translationY);
        tx.value = e.translationX * 0.3;
        pull.value = clampW(ty.value / (DISMISS * 2.4), 0, 1);
      } else if (swipes) {
        // Whole photo: a sideways drag previews the switch, damped.
        tx.value = e.translationX * 0.45;
      }
    })
    .onEnd((e) => {
      if (scale.value > 1.01) return;
      if (pulls && pull.value > 0) {
        if (e.translationY > DISMISS || e.velocityY > 900) {
          runOnJS(dismiss)();
          return;
        }
        pull.value = withTiming(0, { duration: 180 });
      }
      const flung = Math.abs(e.translationX) > SWIPE || Math.abs(e.velocityX) > 650;
      tx.value = withSpring(0, SPRING);
      ty.value = withSpring(0, SPRING);
      if (swipes && flung && Math.abs(e.translationX) > Math.abs(e.translationY)) {
        runOnJS(swipe)(e.translationX < 0 ? 1 : -1);
      }
    });

  const doubleTap = Gesture.Tap()
    .numberOfTaps(2)
    .onEnd((e, ok) => {
      if (!ok) return;
      if (scale.value > 1.01) {
        scale.value = withSpring(1, SPRING);
        tx.value = withSpring(0, SPRING);
        ty.value = withSpring(0, SPRING);
      } else {
        const maxX = (w.value * (DOUBLE_TAP_ZOOM - 1)) / 2;
        const maxY = (h.value * (DOUBLE_TAP_ZOOM - 1)) / 2;
        const fx = e.x - w.value / 2;
        const fy = e.y - h.value / 2;
        scale.value = withSpring(DOUBLE_TAP_ZOOM, SPRING);
        tx.value = withSpring(clampW(-fx * (DOUBLE_TAP_ZOOM - 1), -maxX, maxX), SPRING);
        ty.value = withSpring(clampW(-fy * (DOUBLE_TAP_ZOOM - 1), -maxY, maxY), SPRING);
      }
    });

  const gesture = Gesture.Race(doubleTap, Gesture.Simultaneous(pinch, pan));

  const imageStyle = useAnimatedStyle(() => ({
    transform: [{ translateX: tx.value }, { translateY: ty.value }, { scale: scale.value * (1 - pull.value * 0.18) }],
  }));

  return { gesture, imageStyle, scale, pull };
}

/**
 * One photo, full screen on black: pinch, drag and double-tap to look closely,
 * pull it down or tap ✕ to close. It is an overlay, not a modal: put it in the
 * topmost layer of the screen that opens it (for the voice stage, inside its
 * `FullWindowOverlay`, so it is above the sheet).
 */
export function PhotoViewer({
  uri,
  width,
  height,
  caption,
  onRemove,
  onClose,
}: {
  uri: string;
  /** The photo's own size, for its first frame before it has loaded. */
  width?: number;
  height?: number;
  /** A short line under the photo, e.g. "Shown to Chief of Staff · Sent to Claude". */
  caption?: string | null;
  onRemove?: () => void;
  onClose: () => void;
}) {
  const reduceMotion = useReducedMotion();
  const insets = useSafeAreaInsets();
  const screen = useWindowDimensions();
  const [failed, setFailed] = useState(false);
  useEffect(() => setFailed(false), [uri]);

  // The image fills the screen; `contain` keeps the whole photo in it.
  const zoom = usePhotoZoom({ width: screen.width, height: screen.height, resetKey: uri, onDismiss: onClose });

  // Comes up from nothing; the ground darkens as it does, and lightens as it's pulled away.
  const shown = useSharedValue(reduceMotion ? 1 : 0);
  useEffect(() => {
    shown.value = withTiming(1, { duration: reduceMotion ? 0 : 200 });
  }, [shown, reduceMotion]);
  const groundStyle = useAnimatedStyle(() => ({ opacity: shown.value * interpolate(zoom.pull.value, [0, 1], [1, 0.15]) }));
  const photoStyle = useAnimatedStyle(() => ({ opacity: shown.value, transform: [{ scale: interpolate(shown.value, [0, 1], [0.96, 1]) }] }));
  const chromeStyle = useAnimatedStyle(() => ({ opacity: shown.value * interpolate(zoom.pull.value, [0, 0.3], [1, 0], "clamp") }));

  const placeholderRatio = width && height ? width / height : 4 / 3;

  return (
    <View style={StyleSheet.absoluteFill} accessibilityViewIsModal>
      <Animated.View pointerEvents="none" style={[StyleSheet.absoluteFill, { backgroundColor: ink.bg }, groundStyle]} />
      {failed ? (
        <View style={[StyleSheet.absoluteFill, styles.center]}>
          <View style={[styles.gone, { aspectRatio: placeholderRatio, borderColor: ink.borderSubtle, backgroundColor: ink.surface }]}>
            <ImageOff size={26} color={ink.textMuted} strokeWidth={1.8} />
            <Text style={[styles.goneText, { color: ink.textSecondary }]}>Photo no longer available</Text>
          </View>
        </View>
      ) : (
        <GestureDetector gesture={zoom.gesture}>
          <Animated.View style={[StyleSheet.absoluteFill, photoStyle]}>
            <Animated.View style={[StyleSheet.absoluteFill, zoom.imageStyle]}>
              <Image
                source={{ uri }}
                style={StyleSheet.absoluteFill}
                contentFit="contain"
                transition={140}
                onError={() => setFailed(true)}
                accessible
                accessibilityLabel={caption ? `Photo. ${caption}` : "Photo"}
                accessibilityIgnoresInvertColors
              />
            </Animated.View>
          </Animated.View>
        </GestureDetector>
      )}

      <Animated.View pointerEvents="box-none" style={[styles.top, { top: insets.top + 8 }, chromeStyle]}>
        {onRemove ? (
          <ViewerButton
            label="Remove photo"
            onPress={() => {
              void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
              onRemove();
            }}
          >
            <Trash2 size={17} color={ink.text} strokeWidth={2.1} />
          </ViewerButton>
        ) : (
          <View />
        )}
        <ViewerButton label="Close photo" onPress={onClose}>
          <X size={19} color={ink.text} strokeWidth={2.3} />
        </ViewerButton>
      </Animated.View>

      {caption ? (
        <Animated.View pointerEvents="none" style={[styles.bottom, { bottom: insets.bottom + 16 }, chromeStyle]}>
          <View style={[styles.caption, { backgroundColor: alpha(ink.bg, 0.62), borderColor: ink.borderSubtle }]}>
            <Text style={[styles.captionText, { color: ink.text }]} numberOfLines={2}>
              {caption}
            </Text>
          </View>
        </Animated.View>
      ) : null}
    </View>
  );
}

/** A round control over the photo. Plain, not glass: it fades with the viewer, and glass never fades. */
function ViewerButton({ label, onPress, children }: { label: string; onPress: () => void; children: ReactNode }) {
  return (
    <Pressable
      onPress={onPress}
      hitSlop={8}
      accessibilityRole="button"
      accessibilityLabel={label}
      style={({ pressed }) => [
        styles.button,
        { backgroundColor: alpha(ink.text, pressed ? 0.24 : 0.14), borderColor: alpha(ink.text, 0.12), transform: [{ scale: pressed ? 0.94 : 1 }] },
      ]}
    >
      {children}
    </Pressable>
  );
}

const styles = StyleSheet.create({
  center: { alignItems: "center", justifyContent: "center", padding: 32 },
  gone: { width: "100%", maxWidth: 360, alignItems: "center", justifyContent: "center", gap: 10, borderRadius: 20, borderCurve: "continuous", borderWidth: StyleSheet.hairlineWidth },
  goneText: { fontSize: type.small, fontWeight: "500" },
  top: { position: "absolute", left: 16, right: 16, flexDirection: "row", justifyContent: "space-between" },
  button: { width: 38, height: 38, borderRadius: 19, alignItems: "center", justifyContent: "center", borderWidth: StyleSheet.hairlineWidth },
  bottom: { position: "absolute", left: 24, right: 24, alignItems: "center" },
  caption: { maxWidth: "100%", paddingHorizontal: 14, paddingVertical: 8, borderRadius: 16, borderCurve: "continuous", borderWidth: StyleSheet.hairlineWidth },
  captionText: { fontSize: type.caption, fontWeight: "600", textAlign: "center" },
});
