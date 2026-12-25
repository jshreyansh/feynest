import * as Haptics from "expo-haptics";
import { useCallback, useEffect, useRef, type ReactNode } from "react";
import {
  KeyboardAvoidingView,
  Modal,
  Platform,
  Pressable,
  StyleSheet,
  useWindowDimensions,
  View,
  type StyleProp,
  type ViewStyle,
} from "react-native";
import { Gesture, GestureDetector, GestureHandlerRootView } from "react-native-gesture-handler";
import Animated, {
  Easing,
  runOnJS,
  useAnimatedStyle,
  useReducedMotion,
  useSharedValue,
  withSpring,
  withTiming,
} from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { GlassSurface } from "./Glass";
import { alpha, useTheme } from "./theme";

const SHEET_RADIUS = 30;
const ENTER_SPRING = { damping: 28, stiffness: 320, mass: 0.88 };
const EXIT_MS = 185;
const DISMISS_DISTANCE = 96;
const DISMISS_VELOCITY = 680;

/**
 * Canonical Apple iOS 26 floating Liquid Glass bottom sheet:
 * - Uses `animationType="none"` so the dark backdrop fades in place instead of
 *   sliding up from the bottom like a black curtain.
 * - Moves the `<GlassSurface>` strictly via `translateY` (never animated `opacity`),
 *   keeping native Liquid Glass refraction intact.
 * - Supports drag-down dismissal from the grabber/top bar and optional keyboard avoidance.
 */
export function LiquidBottomSheet({
  visible,
  onClose,
  children,
  maxHeightRatio = 0.84,
  keyboardAvoiding = false,
  accessibilityLabel = "Close sheet",
  contentStyle,
}: {
  visible: boolean;
  onClose: () => void;
  children: ReactNode;
  maxHeightRatio?: number;
  keyboardAvoiding?: boolean;
  accessibilityLabel?: string;
  contentStyle?: StyleProp<ViewStyle>;
}) {
  if (!visible) return null;
  return (
    <SheetFrame
      onClose={onClose}
      maxHeightRatio={maxHeightRatio}
      keyboardAvoiding={keyboardAvoiding}
      accessibilityLabel={accessibilityLabel}
      contentStyle={contentStyle}
    >
      {children}
    </SheetFrame>
  );
}

function SheetFrame({
  onClose,
  children,
  maxHeightRatio,
  keyboardAvoiding,
  accessibilityLabel,
  contentStyle,
}: {
  onClose: () => void;
  children: ReactNode;
  maxHeightRatio: number;
  keyboardAvoiding: boolean;
  accessibilityLabel: string;
  contentStyle?: StyleProp<ViewStyle>;
}) {
  const { c, dark } = useTheme();
  const insets = useSafeAreaInsets();
  const { height } = useWindowDimensions();
  const reduced = useReducedMotion();
  const offscreen = Math.max(height * 0.65, 420);

  const backdrop = useSharedValue(0);
  const translateY = useSharedValue(reduced ? 0 : offscreen);
  const closing = useRef(false);

  useEffect(() => {
    backdrop.value = withTiming(1, { duration: reduced ? 0 : 180, easing: Easing.out(Easing.quad) });
    translateY.value = reduced ? 0 : withSpring(0, ENTER_SPRING);
  }, [backdrop, translateY, reduced]);

  const dismiss = useCallback(() => {
    if (closing.current) return;
    closing.current = true;
    if (reduced) {
      onClose();
      return;
    }
    backdrop.value = withTiming(0, { duration: EXIT_MS, easing: Easing.in(Easing.quad) });
    translateY.value = withTiming(
      offscreen,
      { duration: EXIT_MS, easing: Easing.in(Easing.cubic) },
      (done) => {
        if (done) runOnJS(onClose)();
      },
    );
  }, [backdrop, translateY, offscreen, onClose, reduced]);

  const hapticDismiss = useCallback(() => {
    void Haptics.selectionAsync();
    dismiss();
  }, [dismiss]);

  const grabberPan = Gesture.Pan()
    .activeOffsetY(6)
    .onUpdate((e) => {
      translateY.value = e.translationY > 0 ? e.translationY : e.translationY * 0.14;
    })
    .onEnd((e) => {
      if (e.translationY > DISMISS_DISTANCE || e.velocityY > DISMISS_VELOCITY) {
        runOnJS(hapticDismiss)();
      } else {
        translateY.value = withSpring(0, ENTER_SPRING);
      }
    });

  const backdropStyle = useAnimatedStyle(() => ({
    opacity: backdrop.value,
  }));

  const sheetMotion = useAnimatedStyle(() => ({
    transform: [{ translateY: translateY.value }],
  }));

  const bottomMargin = Math.max(insets.bottom - 2, 10);
  const maxHeight = Math.round(height * maxHeightRatio);

  const card = (
    <Animated.View
      style={[
        styles.sheetWrap,
        { marginBottom: bottomMargin, maxHeight },
        sheetMotion,
      ]}
      accessibilityViewIsModal
    >
      <GlassSurface
        radius={SHEET_RADIUS}
        effect="regular"
        style={[
          styles.glassCard,
          { borderColor: c.border, maxHeight },
        ]}
      >
        <View
          pointerEvents="none"
          style={[
            StyleSheet.absoluteFill,
            { backgroundColor: alpha(c.surfaceElevated, dark ? 0.32 : 0.42) },
          ]}
        />
        <GestureDetector gesture={grabberPan}>
          <View style={styles.grabberHit}>
            <View style={[styles.grabber, { backgroundColor: c.textFaint }]} />
          </View>
        </GestureDetector>
        <View style={[styles.body, contentStyle]}>{children}</View>
      </GlassSurface>
    </Animated.View>
  );

  return (
    <Modal visible transparent animationType="none" statusBarTranslucent onRequestClose={dismiss}>
      <GestureHandlerRootView style={styles.root}>
        <Animated.View
          style={[
            StyleSheet.absoluteFill,
            { backgroundColor: alpha(c.bg, dark ? 0.46 : 0.24) },
            backdropStyle,
          ]}
        >
          <Pressable
            style={StyleSheet.absoluteFill}
            onPress={dismiss}
            accessibilityRole="button"
            accessibilityLabel={accessibilityLabel}
          />
        </Animated.View>

        {keyboardAvoiding ? (
          <KeyboardAvoidingView
            behavior={Platform.OS === "ios" ? "padding" : undefined}
            pointerEvents="box-none"
            style={styles.anchor}
          >
            {card}
          </KeyboardAvoidingView>
        ) : (
          <View pointerEvents="box-none" style={styles.anchor}>
            {card}
          </View>
        )}
      </GestureHandlerRootView>
    </Modal>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1 },
  anchor: {
    flex: 1,
    justifyContent: "flex-end",
  },
  sheetWrap: {
    marginHorizontal: 10,
  },
  glassCard: {
    borderWidth: StyleSheet.hairlineWidth,
  },
  grabberHit: {
    paddingTop: 9,
    paddingBottom: 6,
    alignItems: "center",
    justifyContent: "center",
  },
  grabber: {
    width: 36,
    height: 4.5,
    borderRadius: 2.5,
    opacity: 0.45,
  },
  body: {
    paddingHorizontal: 18,
    paddingBottom: 18,
    gap: 13,
  },
});
