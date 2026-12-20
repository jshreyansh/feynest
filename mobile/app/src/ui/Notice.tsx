import { useEffect } from "react";
import { Pressable, StyleSheet, Text } from "react-native";
import Animated, { FadeInDown, FadeOutDown } from "react-native-reanimated";
import { macLink, useLink } from "../link/app";
import { type, useTheme } from "./theme";

/** The one-line notice ("Face ID didn't go through"), shown for a few seconds, or until tapped. */
export function Notice() {
  const { c } = useTheme();
  const notice = useLink((s) => s.notice);
  useEffect(() => {
    if (!notice) return;
    const t = setTimeout(() => macLink().clearNotice(), 5000);
    return () => clearTimeout(t);
  }, [notice]);
  if (!notice) return null;
  return (
    <Animated.View entering={FadeInDown.duration(180)} exiting={FadeOutDown.duration(160)} style={styles.wrap}>
      <Pressable onPress={() => macLink().clearNotice()} style={[styles.pill, { backgroundColor: c.text }]} accessibilityRole="alert">
        <Text style={[styles.text, { color: c.bg }]}>{notice}</Text>
      </Pressable>
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  wrap: { alignItems: "center", paddingHorizontal: 16, paddingBottom: 8 },
  pill: { borderRadius: 14, paddingHorizontal: 14, paddingVertical: 10, maxWidth: "100%" },
  text: { fontSize: type.small, lineHeight: 19, textAlign: "center" },
});
