import * as Haptics from "expo-haptics";
import { Image } from "expo-image";
import { ChevronDown, ChevronLeft, ChevronRight, Trash2 } from "lucide-react-native";
import { useState, type ReactNode } from "react";
import { Pressable, StyleSheet, Text, useWindowDimensions, View, type LayoutChangeEvent } from "react-native";
import { GestureDetector } from "react-native-gesture-handler";
import Animated, { FadeIn, FadeOut, useAnimatedStyle, useReducedMotion, withTiming } from "react-native-reanimated";
import type { OutPicture } from "../../link/macLink";
import { GlassSurface, squircle } from "../Glass";
import { usePhotoZoom } from "../PhotoViewer";
import { alpha, palettes } from "../theme";

const MIN_STAGE = 120;
const FLOOR_STAGE = 96;
/** The stage is always a dark photo ground, so its controls use the dark palette in both themes. */
const ink = palettes.dark;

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

  const ceiling = Math.max(FLOOR_STAGE, Math.round(maxHeight));
  const floor = Math.min(MIN_STAGE, ceiling);
  const natural = picture ? Math.round((width * picture.height) / Math.max(1, picture.width)) : ceiling;
  const height = Math.min(ceiling, Math.max(floor, natural));

  const go = (dir: 1 | -1) => {
    if (count < 2) return;
    void Haptics.selectionAsync();
    onIndexChange((index + dir + count) % count);
  };

  // A new photo always opens whole. Sideways flings move between photos when there's more than one.
  const { gesture, imageStyle } = usePhotoZoom({ width, height, resetKey: picture?.uri, onSwipe: count > 1 ? go : undefined });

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
