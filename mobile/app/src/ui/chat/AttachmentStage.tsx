import * as Haptics from "expo-haptics";
import { Image } from "expo-image";
import { ChevronDown, ChevronLeft, ChevronRight, Trash2 } from "lucide-react-native";
import { useEffect, useState, type ReactNode } from "react";
import { Pressable, StyleSheet, Text, useWindowDimensions, View, type LayoutChangeEvent } from "react-native";
import { Gesture, GestureDetector } from "react-native-gesture-handler";
import Animated, {
  FadeIn,
  FadeOut,
  runOnJS,
  useAnimatedStyle,
  useReducedMotion,
  useSharedValue,
  withSpring,
  withTiming,
} from "react-native-reanimated";
import type { OutPicture } from "../../link/macLink";
import { GlassSurface, squircle } from "../Glass";
import { alpha, palettes } from "../theme";

const MIN_STAGE = 120;
const FLOOR_STAGE = 96;
const MAX_ZOOM = 5;
const DOUBLE_TAP_ZOOM = 2.5;
const SWIPE = 56;
const SPRING = { damping: 22, stiffness: 240, mass: 0.7 };
/** The stage is always a dark photo ground, so its controls use the dark palette in both themes. */
const ink = palettes.dark;

function clampW(v: number, lo: number, hi: number): number {
  "worklet";
  return Math.min(hi, Math.max(lo, v));
}

/**
 * The photos on an unsent message, opened large right above the composer. It is not a
 * modal: the text field, the keyboard and dictation stay live underneath while you look.
 * Pinch to zoom, drag when zoomed, double-tap to zoom in or back out. With more than
 * one photo, swipe sideways or use the `‹ 1 / N ›` pill to move between them.
 */
export function AttachmentStage({
  pictures,
  index,
  maxHeight,
  onIndexChange,
  onRemove,
  onClose,
}: {
  pictures: readonly OutPicture[];
  index: number;
  /** Room between the header and the composer; the stage never grows past it. */
  maxHeight: number;
  onIndexChange: (index: number) => void;
  onRemove: (index: number) => void;
  onClose: () => void;
}) {
  const reduceMotion = useReducedMotion();
  const { width: screenWidth } = useWindowDimensions();
  const [measured, setMeasured] = useState(0);
  // Until it has laid out, assume the composer's usual width so it opens at its final height.
  const width = measured || screenWidth - 32;
  const picture = pictures[index];
  const count = pictures.length;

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

  const ceiling = Math.max(FLOOR_STAGE, Math.round(maxHeight));
  const floor = Math.min(MIN_STAGE, ceiling);
  const natural = picture ? Math.round((width * picture.height) / Math.max(1, picture.width)) : ceiling;
  const height = Math.min(ceiling, Math.max(floor, natural));

  useEffect(() => {
    w.value = width;
    h.value = height;
  }, [width, height, w, h]);

  // A new photo always opens whole.
  const uri = picture?.uri;
  useEffect(() => {
    scale.value = 1;
    tx.value = 0;
    ty.value = 0;
  }, [uri, scale, tx, ty]);

  const go = (dir: 1 | -1) => {
    if (count < 2) return;
    void Haptics.selectionAsync();
    onIndexChange((index + dir + count) % count);
  };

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
      } else if (count > 1) {
        // Whole photo: a sideways drag previews the switch, damped.
        tx.value = e.translationX * 0.45;
      }
    })
    .onEnd((e) => {
      if (scale.value > 1.01) return;
      const flung = Math.abs(e.translationX) > SWIPE || Math.abs(e.velocityX) > 650;
      tx.value = withSpring(0, SPRING);
      ty.value = withSpring(0, SPRING);
      if (count > 1 && flung && Math.abs(e.translationX) > Math.abs(e.translationY)) {
        runOnJS(go)(e.translationX < 0 ? 1 : -1);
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
    transform: [{ translateX: tx.value }, { translateY: ty.value }, { scale: scale.value }],
  }));

  const heightStyle = useAnimatedStyle(() => ({
    height: reduceMotion ? height : withTiming(height, { duration: 200 }),
  }));

  if (!picture) return null;

  const onLayout = (e: LayoutChangeEvent) => {
    const next = Math.round(e.nativeEvent.layout.width);
    if (next !== measured) setMeasured(next);
  };

  return (
    <Animated.View
      entering={reduceMotion ? undefined : FadeIn.duration(180)}
      exiting={reduceMotion ? undefined : FadeOut.duration(140)}
      onLayout={onLayout}
      style={[styles.stage, squircle(24), { backgroundColor: alpha(ink.drawerBg, 0.96), borderColor: ink.border }, heightStyle]}
      accessibilityLabel={count > 1 ? `Photo ${index + 1} of ${count}` : "Photo"}
    >
      <GestureDetector gesture={gesture}>
        <Animated.View style={[StyleSheet.absoluteFill, imageStyle]}>
          <Image
            key={picture.uri}
            source={{ uri: picture.uri }}
            style={StyleSheet.absoluteFill}
            contentFit="contain"
            transition={140}
            accessibilityIgnoresInvertColors
          />
        </Animated.View>
      </GestureDetector>

      <View style={styles.topBar} pointerEvents="box-none">
        <StageButton label="Collapse photo" onPress={onClose}>
          <ChevronDown size={19} color={ink.text} strokeWidth={2.3} />
        </StageButton>
        <StageButton
          label="Remove photo"
          onPress={() => {
            void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
            onRemove(index);
          }}
        >
          <Trash2 size={16} color={ink.text} strokeWidth={2.1} />
        </StageButton>
      </View>

      {count > 1 && (
        <View style={styles.bottomBar} pointerEvents="box-none">
          <GlassSurface radius={16} effect="clear" interactive tintColor={alpha(ink.bg, 0.34)} style={styles.counter}>
            <Pressable onPress={() => go(-1)} hitSlop={8} style={styles.counterStep} accessibilityRole="button" accessibilityLabel="Previous photo">
              <ChevronLeft size={15} color={ink.text} strokeWidth={2.4} />
            </Pressable>
            <Text style={styles.counterText}>
              {index + 1} / {count}
            </Text>
            <Pressable onPress={() => go(1)} hitSlop={8} style={styles.counterStep} accessibilityRole="button" accessibilityLabel="Next photo">
              <ChevronRight size={15} color={ink.text} strokeWidth={2.4} />
            </Pressable>
          </GlassSurface>
        </View>
      )}
    </Animated.View>
  );
}

function StageButton({ label, onPress, children }: { label: string; onPress: () => void; children: ReactNode }) {
  return (
    <Pressable
      onPress={onPress}
      hitSlop={4}
      style={({ pressed }) => ({ opacity: pressed ? 0.72 : 1, transform: [{ scale: pressed ? 0.94 : 1 }] })}
      accessibilityRole="button"
      accessibilityLabel={label}
    >
      <GlassSurface radius={18} shape="circle" effect="clear" interactive tintColor={alpha(ink.bg, 0.34)} style={styles.stageBtn}>
        {children}
      </GlassSurface>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  stage: {
    width: "100%",
    overflow: "hidden",
    borderWidth: StyleSheet.hairlineWidth,
  },
  topBar: {
    position: "absolute",
    top: 10,
    left: 10,
    right: 10,
    flexDirection: "row",
    justifyContent: "space-between",
  },
  stageBtn: { width: 36, height: 36, alignItems: "center", justifyContent: "center" },
  bottomBar: { position: "absolute", left: 0, right: 0, bottom: 10, alignItems: "center" },
  counter: { flexDirection: "row", alignItems: "center", height: 32, paddingHorizontal: 4, gap: 2 },
  counterStep: { width: 28, height: 28, alignItems: "center", justifyContent: "center" },
  counterText: {
    color: ink.text,
    fontSize: 13,
    fontWeight: "600",
    letterSpacing: -0.1,
    minWidth: 38,
    textAlign: "center",
    fontVariant: ["tabular-nums"],
  },
});
