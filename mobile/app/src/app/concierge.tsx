import { router, useLocalSearchParams } from "expo-router";
import { ChevronLeft, X } from "lucide-react-native";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { KeyboardAwareScrollView } from "react-native-keyboard-controller";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { GlassSurface } from "../ui/Glass";
import { glassesSession } from "../voice/glassesSession";
import { type, useTheme } from "../ui/theme";
import { CompanionHub } from "../ui/voice/CompanionHub";
import { CompanionSetup } from "../ui/voice/CompanionSetup";
import { GlassesSettings } from "../ui/voice/GlassesSettings";

/** The companion's page: who it is, what needs you, and its voice. Opened from Settings, or from a conversation. */
export default function ConciergeScreen() {
  const { c } = useTheme();
  const insets = useSafeAreaInsets();
  const fromVoice = useLocalSearchParams<{ from?: string }>().from === "voice";
  const back = () => {
    router.back();
    if (fromVoice) glassesSession().backFromPage();
  };
  return (
    <View style={[styles.screen, { backgroundColor: c.bg, paddingTop: insets.top + 12 }]}>
      <View style={styles.head}>
        <Pressable
          onPress={back}
          hitSlop={12}
          accessibilityRole="button"
          accessibilityLabel={fromVoice ? "Back to the conversation" : "Back to Settings"}
          style={({ pressed }) => [styles.side, styles.back, pressed && styles.pressed]}
        >
          <ChevronLeft size={20} color={c.text} />
          <Text style={[styles.backText, { color: c.text }]}>{fromVoice ? "Back" : "Settings"}</Text>
        </Pressable>
        <View style={[styles.side, styles.end]}>
          <Pressable
            // Straight back to the chat: from Settings that goes too, and a conversation stays minimized.
            onPress={() => (fromVoice ? router.back() : router.dismiss(2))}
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
        contentContainerStyle={{ gap: 20, paddingBottom: insets.bottom + 28 }}
        bottomOffset={96}
        keyboardShouldPersistTaps="handled"
        showsVerticalScrollIndicator={false}
      >
        <CompanionHub />
        <GlassesSettings />
      </KeyboardAwareScrollView>
      <CompanionSetup />
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, paddingHorizontal: 16 },
  head: { flexDirection: "row", alignItems: "center", paddingBottom: 8 },
  side: { flex: 1 },
  back: { flexDirection: "row", alignItems: "center", gap: 2, minHeight: 40, marginLeft: -5 },
  backText: { fontSize: type.body, fontWeight: "500" },
  end: { alignItems: "flex-end" },
  close: { width: 40, height: 40, alignItems: "center", justifyContent: "center" },
  pressed: { transform: [{ scale: 0.97 }] },
});
