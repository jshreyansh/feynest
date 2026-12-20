import { Redirect, router } from "expo-router";
import { ChevronRight, Download, Settings, TerminalSquare } from "lucide-react-native";
import { useMemo } from "react";
import { FlatList, Pressable, RefreshControl, StyleSheet, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import type { MobileManager } from "../../../../shared/mobile-protocol";
import { macLink, useLink } from "../link/app";
import { Notice } from "../ui/Notice";
import { WorkingMark } from "../ui/Pulse";
import { type, useTheme } from "../ui/theme";
import { useUpdates } from "../updates";

/** The managers on your Mac, the ones waiting on you first. */
export default function Managers() {
  const { c } = useTheme();
  const insets = useSafeAreaInsets();
  const paired = useLink((s) => s.paired);
  const managers = useLink((s) => s.managers);
  const connection = useLink((s) => s.connection);
  const macOnline = useLink((s) => s.macOnline);
  const update = useUpdates();
  const sorted = useMemo(() => [...managers].sort(order), [managers]);
  if (!paired) return <Redirect href="/pair" />;

  const line =
    connection.kind === "failed"
      ? connection.why
      : connection.kind !== "live"
        ? "Connecting"
        : macOnline
          ? `Connected to ${paired.macName}`
          : `${paired.macName} is away. Open Feynest on it to carry on.`;
  const tone = connection.kind === "failed" ? c.red : connection.kind === "live" && macOnline ? c.green : c.amber;

  return (
    <View style={[styles.screen, { backgroundColor: c.bg, paddingTop: insets.top + 6 }]}>
      <View style={styles.head}>
        <Text style={[styles.title, { color: c.text }]}>Feynest</Text>
        <Pressable onPress={() => router.push("/settings")} hitSlop={12} accessibilityLabel="Settings">
          <Settings size={22} color={c.textSecondary} />
        </Pressable>
      </View>
      <View style={styles.status}>
        <View style={[styles.dot, { backgroundColor: tone }]} />
        <Text style={[styles.statusText, { color: c.textSecondary }]} numberOfLines={2}>
          {line}
        </Text>
      </View>
      {update.ready && (
        <Pressable onPress={update.restart} style={[styles.update, { backgroundColor: c.surface, borderColor: c.border }]} accessibilityRole="button">
          <Download size={16} color={c.text} />
          <Text style={[styles.updateText, { color: c.text }]}>An update is ready. Tap to restart.</Text>
        </Pressable>
      )}
      <FlatList
        data={sorted}
        keyExtractor={(m) => m.terminalId}
        contentContainerStyle={{ paddingBottom: insets.bottom + 24 }}
        refreshControl={<RefreshControl refreshing={false} onRefresh={() => macLink().refresh()} tintColor={c.textMuted} />}
        ItemSeparatorComponent={() => <View style={[styles.sep, { backgroundColor: c.border }]} />}
        renderItem={({ item }) => <Row m={item} />}
        ListEmptyComponent={
          <Text style={[styles.empty, { color: c.textMuted }]}>{macOnline ? "No managers are running on your Mac yet." : "Your managers show here once your Mac is online."}</Text>
        }
      />
      <Notice />
    </View>
  );
}

function order(a: MobileManager, b: MobileManager): number {
  if (!!a.openAsks !== !!b.openAsks) return a.openAsks ? -1 : 1;
  if (a.busy !== b.busy) return a.busy ? -1 : 1;
  return (b.lastAt ?? "").localeCompare(a.lastAt ?? "");
}

function Row({ m }: { m: MobileManager }) {
  const { c } = useTheme();
  return (
    <Pressable onPress={() => router.push({ pathname: "/chat/[id]", params: { id: m.terminalId } })} style={({ pressed }) => [styles.row, { backgroundColor: pressed ? c.surfaceHover : "transparent" }]} accessibilityRole="button">
      <View style={[styles.avatar, { backgroundColor: c.surface, borderColor: c.border }]}>
        {m.chat ? <Text style={[styles.avatarText, { color: c.text }]}>{initials(m.name)}</Text> : <TerminalSquare size={18} color={c.textSecondary} />}
      </View>
      <View style={{ flex: 1, gap: 2 }}>
        <View style={styles.rowTop}>
          <Text style={[styles.name, { color: c.text }]} numberOfLines={1}>
            {m.name}
          </Text>
          {!!m.lastAt && <Text style={[styles.time, { color: c.textMuted }]}>{when(m.lastAt)}</Text>}
        </View>
        <View style={styles.rowTop}>
          {m.busy ? (
            <View style={styles.busy}>
              <WorkingMark color={c.textSecondary} size={4} />
              <Text style={[styles.preview, { color: c.textSecondary }]}>Working</Text>
            </View>
          ) : (
            <Text style={[styles.preview, { color: c.textMuted, flex: 1 }]} numberOfLines={2}>
              {m.lastReply || m.workdeskName}
            </Text>
          )}
          {m.openAsks > 0 && (
            <View style={[styles.badge, { backgroundColor: c.amber }]}>
              <Text style={styles.badgeText}>{m.openAsks}</Text>
            </View>
          )}
        </View>
      </View>
      <ChevronRight size={16} color={c.textFaint} />
    </Pressable>
  );
}

function initials(name: string): string {
  return name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((w) => w[0]!.toUpperCase())
    .join("");
}

function when(at: string): string {
  const d = new Date(at);
  if (Number.isNaN(d.getTime())) return "";
  const now = new Date();
  if (d.toDateString() === now.toDateString()) return d.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
  return d.toLocaleDateString([], { month: "short", day: "numeric" });
}

const styles = StyleSheet.create({
  screen: { flex: 1 },
  head: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", paddingHorizontal: 20, paddingBottom: 4 },
  title: { fontSize: 30, fontWeight: "700" },
  status: { flexDirection: "row", alignItems: "center", gap: 8, paddingHorizontal: 20, paddingBottom: 12 },
  dot: { width: 8, height: 8, borderRadius: 4 },
  statusText: { fontSize: type.small, flex: 1 },
  update: { flexDirection: "row", alignItems: "center", gap: 10, marginHorizontal: 16, marginBottom: 10, padding: 12, borderRadius: 14, borderWidth: StyleSheet.hairlineWidth },
  updateText: { fontSize: type.small, fontWeight: "500" },
  row: { flexDirection: "row", alignItems: "center", gap: 12, paddingHorizontal: 20, paddingVertical: 12 },
  avatar: { width: 44, height: 44, borderRadius: 22, alignItems: "center", justifyContent: "center", borderWidth: StyleSheet.hairlineWidth },
  avatarText: { fontSize: type.small, fontWeight: "600" },
  rowTop: { flexDirection: "row", alignItems: "center", gap: 8 },
  name: { flex: 1, fontSize: type.body, fontWeight: "600" },
  time: { fontSize: type.caption },
  busy: { flex: 1, flexDirection: "row", alignItems: "center", gap: 8 },
  preview: { fontSize: type.small, lineHeight: 19 },
  badge: { minWidth: 20, height: 20, borderRadius: 10, paddingHorizontal: 6, alignItems: "center", justifyContent: "center" },
  badgeText: { color: "#fff", fontSize: 12, fontWeight: "700" },
  sep: { height: StyleSheet.hairlineWidth, marginLeft: 76 },
  empty: { fontSize: type.small, textAlign: "center", padding: 40 },
});
