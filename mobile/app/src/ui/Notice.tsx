import { useEffect } from "react";
import { Pressable, StyleSheet, Text } from "react-native";
import Animated, { FadeInDown, FadeOutDown } from "react-native-reanimated";
import { macLink, useLink } from "../link/app";
import { squircle } from "./Glass";
import { type, useTheme } from "./theme";

/** The one-line notice ("Face ID didn't go through"), shown for a few seconds, or until tapped. */
export function Notice() {
  const { dark } = useTheme();
  const notice = useLink((s) => s.notice);
  useEffect(() => {
    if (!notice) return;
    const t = setTimeout(() => macLink().clearNotice(), 4000);
    return () => clearTimeout(t);
  }, [notice]);
  if (!notice) return null;
  return (
    <Animated.View entering={FadeInDown.duration(180)} exiting={FadeOutDown.duration(160)} style={styles.wrap}>
      <Pressable
        onPress={() => macLink().clearNotice()}
        style={[
          styles.pill,
          squircle(14),
          {
            backgroundColor: dark ? "#1f1f24" : "#18181b",
            borderColor: dark ? "rgba(255,255,255,0.12)" : "rgba(0,0,0,0.08)",
          },
        ]}
        accessibilityRole="alert"
      >
        <Text style={styles.text}>{notice}</Text>
      </Pressable>
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  wrap: { alignItems: "center", paddingHorizontal: 16, paddingBottom: 8 },
  pill: { borderWidth: StyleSheet.hairlineWidth, paddingHorizontal: 14, paddingVertical: 9, maxWidth: "100%" },
  text: { fontSize: type.small, lineHeight: 19, textAlign: "center", color: "#f4f4f6" },
});
