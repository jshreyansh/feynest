import { router } from "expo-router";
import { ChevronLeft, X } from "lucide-react-native";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { KeyboardAwareScrollView } from "react-native-keyboard-controller";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { GlassSurface } from "../ui/Glass";
import { type, useTheme } from "../ui/theme";
import { GlassesSettings } from "../ui/voice/GlassesSettings";

/** Settings → Concierge: when it speaks up, whose voice it has, and what it may do. */
export default function ConciergeScreen() {
  const { c } = useTheme();
  const insets = useSafeAreaInsets();
  return (
    <View style={[styles.screen, { backgroundColor: c.bg, paddingTop: insets.top + 12 }]}>
      <View style={styles.head}>
        <Pressable
          onPress={() => router.back()}
          hitSlop={12}
          accessibilityRole="button"
          accessibilityLabel="Back to Settings"
          style={({ pressed }) => [styles.side, styles.back, pressed && styles.pressed]}
        >
          <ChevronLeft size={20} color={c.text} />
          <Text style={[styles.backText, { color: c.text }]}>Settings</Text>
        </Pressable>
        <Text style={[styles.title, { color: c.text }]} accessibilityRole="header">
          Concierge
        </Text>
        <View style={[styles.side, styles.end]}>
          <Pressable
            // This page and Settings under it: straight back to the chat.
            onPress={() => router.dismiss(2)}
            hitSlop={12}
            accessibilityRole="button"
            accessibilityLabel="Close"
            style={({ pressed }) => ({ transform: [{ scale: pressed ? 0.94 : 1 }] })}
          >
            <GlassSurface radius={20} interactive style={styles.close}>
              <X size={18} color={c.text} />
            </GlassSurface>
          </Pressable>
        </View>
      </View>
      <KeyboardAwareScrollView
        contentContainerStyle={{ paddingBottom: insets.bottom + 28 }}
        bottomOffset={96}
        keyboardShouldPersistTaps="handled"
        showsVerticalScrollIndicator={false}
      >
        <GlassesSettings />
      </KeyboardAwareScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, paddingHorizontal: 16 },
  head: { flexDirection: "row", alignItems: "center", paddingBottom: 18 },
  side: { flex: 1 },
  back: { flexDirection: "row", alignItems: "center", gap: 2, minHeight: 40, marginLeft: -5 },
  backText: { fontSize: type.body, fontWeight: "500" },
  end: { alignItems: "flex-end" },
  title: { fontSize: type.title, fontWeight: "600", letterSpacing: -0.2 },
  close: { width: 40, height: 40, alignItems: "center", justifyContent: "center" },
  pressed: { transform: [{ scale: 0.97 }] },
});
