import * as Application from "expo-application";
import { router } from "expo-router";
import { X } from "lucide-react-native";
import { Alert, Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { macLink, useLink } from "../link/app";
import { type, useTheme } from "../ui/theme";
import { runningUpdate } from "../updates";

export default function SettingsScreen() {
  const { c } = useTheme();
  const insets = useSafeAreaInsets();
  const paired = useLink((s) => s.paired);
  const update = runningUpdate();

  const unpair = () =>
    Alert.alert("Disconnect this iPhone?", `It stops reaching ${paired?.macName ?? "your Mac"} until you scan a new code.`, [
      { text: "Cancel", style: "cancel" },
      {
        text: "Disconnect",
        style: "destructive",
        onPress: () => {
          void macLink()
            .unpair()
            .then(() => router.replace("/pair"));
        },
      },
    ]);

  const rows: Array<[string, string]> = [
    ["Version", `${Application.nativeApplicationVersion ?? "?"} (${Application.nativeBuildVersion ?? "?"})`],
    ["Update channel", update.channel ?? "None"],
    ["Running", update.embedded ? "The build's own code" : `Update from ${update.createdAt?.toLocaleString() ?? "?"}`],
  ];

  return (
    <View style={[styles.screen, { backgroundColor: c.bg, paddingTop: insets.top + 8 }]}>
      <View style={styles.head}>
        <Text style={[styles.title, { color: c.text }]}>Settings</Text>
        <Pressable onPress={() => router.back()} hitSlop={12} accessibilityLabel="Close">
          <X size={22} color={c.textSecondary} />
        </Pressable>
      </View>
      <ScrollView contentContainerStyle={{ gap: 22, paddingBottom: insets.bottom + 24 }}>
        <View style={[styles.group, { backgroundColor: c.surface, borderColor: c.border }]}>
          <Text style={[styles.label, { color: c.textMuted }]}>Mac</Text>
          <Text style={[styles.value, { color: c.text }]}>{paired?.macName ?? "Not connected"}</Text>
          {paired && (
            <Pressable onPress={unpair} style={styles.danger} accessibilityRole="button">
              <Text style={[styles.dangerText, { color: c.red }]}>Disconnect this iPhone</Text>
            </Pressable>
          )}
        </View>
        <View style={[styles.group, { backgroundColor: c.surface, borderColor: c.border }]}>
          {rows.map(([k, v]) => (
            <View key={k} style={styles.row}>
              <Text style={[styles.value, { color: c.text }]}>{k}</Text>
              <Text style={[styles.meta, { color: c.textSecondary }]} numberOfLines={1}>
                {v}
              </Text>
            </View>
          ))}
          {update.updateId && <Text style={[styles.mono, { color: c.textMuted }]}>{update.updateId}</Text>}
        </View>
        <Text style={[styles.foot, { color: c.textMuted }]}>Permissions you allow here are allowed once. Always-allow is set on your Mac only.</Text>
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, paddingHorizontal: 16 },
  head: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", paddingBottom: 16, paddingHorizontal: 4 },
  title: { fontSize: 24, fontWeight: "700" },
  group: { borderRadius: 16, borderWidth: StyleSheet.hairlineWidth, padding: 14, gap: 10 },
  label: { fontSize: type.caption, fontWeight: "600", textTransform: "uppercase", letterSpacing: 0.4 },
  value: { fontSize: type.body },
  meta: { fontSize: type.small, flexShrink: 1 },
  mono: { fontFamily: type.mono, fontSize: 11 },
  row: { flexDirection: "row", justifyContent: "space-between", gap: 12 },
  danger: { paddingTop: 4 },
  dangerText: { fontSize: type.body, fontWeight: "500" },
  foot: { fontSize: type.caption, textAlign: "center", paddingHorizontal: 20 },
});
