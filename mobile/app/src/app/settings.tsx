import * as Application from "expo-application";
import { router } from "expo-router";
import { Laptop, ShieldCheck, X } from "lucide-react-native";
import { Alert, Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { macLink, useLink } from "../link/app";
import { GlassSurface } from "../ui/Glass";
import { type, useTheme } from "../ui/theme";
import { runningUpdate } from "../updates";

export default function SettingsScreen() {
  const { c } = useTheme();
  const insets = useSafeAreaInsets();
  const paired = useLink((s) => s.paired);
  const macOnline = useLink((s) => s.macOnline);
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
    ["Update channel", update.channel || (__DEV__ ? "development" : "None")],
    [
      "Running",
      update.embedded
        ? "Build bundle"
        : update.createdAt
          ? `OTA · ${update.createdAt.toLocaleString()}`
          : __DEV__
            ? "Metro dev server"
            : "Build bundle",
    ],
  ];

  return (
    <View style={[styles.screen, { backgroundColor: c.bg, paddingTop: insets.top + 12 }]}>
      <View style={styles.head}>
        <Text style={[styles.title, { color: c.text }]}>Settings</Text>
        <Pressable onPress={() => router.back()} hitSlop={12} accessibilityLabel="Close" style={({ pressed }) => ({ opacity: pressed ? 0.78 : 1 })}>
          <GlassSurface radius={20} interactive style={styles.closeBtn}>
            <X size={18} color={c.text} />
          </GlassSurface>
        </Pressable>
      </View>
      <ScrollView contentContainerStyle={{ gap: 18, paddingBottom: insets.bottom + 28 }}>
        <View style={{ gap: 6 }}>
          <Text style={[styles.section, { color: c.textMuted }]}>Paired Mac</Text>
          <GlassSurface radius={20} style={styles.group}>
            <View style={styles.macRow}>
              <View style={[styles.macIcon, { backgroundColor: c.surface }]}>
                <Laptop size={18} color={c.textSecondary} />
              </View>
              <View style={{ flex: 1 }}>
                <Text style={[styles.value, { color: c.text, fontWeight: "600" }]}>{paired?.macName ?? "Not connected"}</Text>
                <View style={styles.onlineRow}>
                  <View style={[styles.dot, { backgroundColor: paired ? (macOnline ? c.green : c.amber) : c.textMuted }]} />
                  <Text style={[styles.meta, { color: c.textMuted }]}>
                    {!paired ? "Scan a QR code from Feynest on your Mac" : macOnline ? "Online · end-to-end sealed" : "Away"}
                  </Text>
                </View>
              </View>
            </View>
            {paired && (
              <>
                <View style={[styles.sep, { backgroundColor: c.borderSubtle }]} />
                <Pressable onPress={unpair} style={styles.danger} accessibilityRole="button">
                  <Text style={[styles.dangerText, { color: c.red }]}>Disconnect this iPhone</Text>
                </Pressable>
              </>
            )}
          </GlassSurface>
        </View>

        <View style={{ gap: 6 }}>
          <Text style={[styles.section, { color: c.textMuted }]}>App</Text>
          <GlassSurface radius={20} style={styles.group}>
            {rows.map(([k, v], i) => (
              <View key={k}>
                {i > 0 && <View style={[styles.sep, { backgroundColor: c.borderSubtle, marginBottom: 10 }]} />}
                <View style={styles.row}>
                  <Text style={[styles.value, { color: c.text }]}>{k}</Text>
                  <Text style={[styles.meta, { color: c.textSecondary }]} numberOfLines={1}>
                    {v}
                  </Text>
                </View>
              </View>
            ))}
            {update.updateId && (
              <>
                <View style={[styles.sep, { backgroundColor: c.borderSubtle }]} />
                <Text style={[styles.mono, { color: c.textMuted }]} selectable>
                  {update.updateId}
                </Text>
              </>
            )}
          </GlassSurface>
        </View>

        <View style={[styles.noteCard, { backgroundColor: c.surface, borderColor: c.borderSubtle }]}>
          <ShieldCheck size={16} color={c.textMuted} style={{ marginTop: 1 }} />
          <Text style={[styles.foot, { color: c.textMuted }]}>
            Permissions allowed from your iPhone apply once. Always-allow rules and secret answers stay on your Mac only.
          </Text>
        </View>
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, paddingHorizontal: 16 },
  head: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", paddingBottom: 18, paddingHorizontal: 2 },
  title: { fontSize: 26, fontWeight: "700", letterSpacing: -0.4 },
  closeBtn: { width: 40, height: 40, alignItems: "center", justifyContent: "center" },
  section: { fontSize: type.micro, fontWeight: "600", textTransform: "uppercase", letterSpacing: 0.7, paddingHorizontal: 4 },
  group: { padding: 14, gap: 10 },
  macRow: { flexDirection: "row", alignItems: "center", gap: 12 },
  macIcon: { width: 38, height: 38, borderRadius: 11, alignItems: "center", justifyContent: "center" },
  onlineRow: { flexDirection: "row", alignItems: "center", gap: 6, marginTop: 2 },
  dot: { width: 7, height: 7, borderRadius: 3.5 },
  sep: { height: StyleSheet.hairlineWidth },
  value: { fontSize: type.body },
  meta: { fontSize: type.small, flexShrink: 1 },
  mono: { fontFamily: type.mono, fontSize: 11 },
  row: { flexDirection: "row", justifyContent: "space-between", alignItems: "center", gap: 12 },
  danger: { paddingVertical: 2 },
  dangerText: { fontSize: type.body, fontWeight: "500" },
  noteCard: { flexDirection: "row", gap: 10, borderRadius: 14, borderWidth: StyleSheet.hairlineWidth, padding: 12 },
  foot: { flex: 1, fontSize: type.caption, lineHeight: 17 },
});
