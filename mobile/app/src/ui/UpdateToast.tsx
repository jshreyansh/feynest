import * as Haptics from "expo-haptics";
import { RotateCw, X } from "lucide-react-native";
import { Pressable, StyleSheet, Text, View } from "react-native";
import Animated, { FadeInUp, FadeOutUp } from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { dismissUpdateToast, restartToApplyUpdate, useUpdatesState } from "../updates";
import { GlassSurface, squircle } from "./Glass";
import { useTheme } from "./theme";

/**
 * Floating Liquid Glass toast that appears automatically as soon as an Expo OTA
 * bundle finishes downloading, so the user can restart in one tap instead of
 * manually force-closing the app.
 */
export function UpdateToast() {
  const { c } = useTheme();
  const insets = useSafeAreaInsets();
  const updates = useUpdatesState();

  if (!updates.ready || updates.dismissedToast) return null;

  return (
    <Animated.View
      entering={FadeInUp.springify().damping(22).stiffness(260)}
      exiting={FadeOutUp.duration(180)}
      pointerEvents="box-none"
      style={[styles.anchor, { top: insets.top + 8 }]}
    >
      <GlassSurface radius={20} effect="regular" style={[styles.pill, { borderColor: c.border }]}>
        <View style={[styles.dot, { backgroundColor: c.green }]} />
        <View style={{ flex: 1 }}>
          <Text style={[styles.title, { color: c.text }]} numberOfLines={1}>
            Update ready
          </Text>
          <Text style={[styles.sub, { color: c.textMuted }]} numberOfLines={1}>
            Restart to load the latest OTA
          </Text>
        </View>

        <Pressable
          onPress={() => {
            void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
            void restartToApplyUpdate();
          }}
          style={({ pressed }) => [
            styles.restartBtn,
            squircle(12),
            { backgroundColor: c.accent, opacity: pressed ? 0.8 : 1 },
          ]}
          accessibilityRole="button"
          accessibilityLabel="Restart to apply update"
        >
          <RotateCw size={13} color={c.accentForeground} strokeWidth={2.3} />
          <Text style={[styles.restartText, { color: c.accentForeground }]}>Restart</Text>
        </Pressable>

        <Pressable
          onPress={() => {
            void Haptics.selectionAsync();
            dismissUpdateToast();
          }}
          hitSlop={10}
          style={({ pressed }) => [styles.dismissBtn, { opacity: pressed ? 0.6 : 1 }]}
          accessibilityRole="button"
          accessibilityLabel="Dismiss update notice"
        >
          <X size={15} color={c.textMuted} />
        </Pressable>
      </GlassSurface>
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  anchor: {
    position: "absolute",
    left: 14,
    right: 14,
    zIndex: 9999,
    alignItems: "center",
  },
  pill: {
    width: "100%",
    maxWidth: 420,
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    paddingLeft: 14,
    paddingRight: 10,
    paddingVertical: 10,
    borderWidth: StyleSheet.hairlineWidth,
    shadowColor: "#000",
    shadowOpacity: 0.28,
    shadowRadius: 16,
    shadowOffset: { width: 0, height: 8 },
  },
  dot: {
    width: 8,
    height: 8,
    borderRadius: 4,
  },
  title: {
    fontSize: 13.5,
    fontWeight: "700",
    letterSpacing: -0.15,
  },
  sub: {
    fontSize: 11.5,
  },
  restartBtn: {
    flexDirection: "row",
    alignItems: "center",
    gap: 5,
    paddingHorizontal: 11,
    paddingVertical: 7,
  },
  restartText: {
    fontSize: 12.5,
    fontWeight: "700",
  },
  dismissBtn: {
    width: 28,
    height: 28,
    alignItems: "center",
    justifyContent: "center",
  },
});
