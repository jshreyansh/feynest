import * as Haptics from "expo-haptics";
import { router } from "expo-router";
import { Bell, Check, Laptop, MoreHorizontal, Pencil, Plus, Trash2, X } from "lucide-react-native";
import { useState } from "react";
import {
  Alert,
  KeyboardAvoidingView,
  Modal,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Switch,
  Text,
  TextInput,
  View,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { macLink, useLink } from "../../link/app";
import type { DeviceSummary } from "../../link/multiHostManager";
import { squircle } from "../Glass";
import { type, useTheme } from "../theme";

function formatAsOf(iso?: string): string {
  if (!iso) return "Away";
  const d = new Date(iso);
  if (!Number.isFinite(d.getTime())) return "Away";
  return `As of ${d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}`;
}

/**
 * Single Devices hub sheet — opened from the bottom-right Devices button,
 * or the compact "Paired Devices ›" row in Settings.
 *
 * - 1-tap switch active Mac
 * - Per-device inline controls: Rename, Push alerts toggle (Dev defaults Off), two-sided Disconnect
 * - Crisp Apple HIG 48px "+ Pair another device" CTA (non-destructive QR pairing)
 * - Zero PROD tags (only subtle DEV badge on local dev builds)
 */
export function DevicesSheet() {
  const { c, dark } = useTheme();
  const insets = useSafeAreaInsets();
  const visible = useLink((s) => s.devicesSheetOpen);
  const devices = useLink((s) => s.devices);
  const activeDeviceId = useLink((s) => s.activeDeviceId);

  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [renameDraft, setRenameDraft] = useState("");

  if (!visible) return null;

  const close = () => {
    setExpandedId(null);
    setRenamingId(null);
    macLink().closeDevicesSheet();
  };

  const handleSwitch = (dev: DeviceSummary) => {
    void Haptics.selectionAsync();
    const changed = dev.macId !== activeDeviceId;
    macLink().switchDevice(dev.macId);
    close();
    if (changed) {
      router.replace("/");
    }
  };

  const handlePairAnother = () => {
    void Haptics.selectionAsync();
    close();
    router.push("/pair");
  };

  const startRename = (dev: DeviceSummary) => {
    void Haptics.selectionAsync();
    setRenamingId(dev.macId);
    setRenameDraft(dev.displayName);
  };

  const saveRename = (macId: string) => {
    macLink().renameDevice(macId, renameDraft);
    setRenamingId(null);
  };

  const confirmDisconnect = (dev: DeviceSummary) => {
    Alert.alert(
      `Disconnect ${dev.displayName}?`,
      "This iPhone stops reaching that Mac and clears its push alerts until you scan a new QR code.",
      [
        { text: "Cancel", style: "cancel" },
        {
          text: "Disconnect",
          style: "destructive",
          onPress: () => {
            void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Warning);
            const remainingCount = devices.length - 1;
            void macLink()
              .disconnectDevice(dev.macId)
              .then(() => {
                setExpandedId(null);
                if (remainingCount <= 0) {
                  close();
                  router.replace("/pair");
                }
              });
          },
        },
      ],
    );
  };

  return (
    <Modal visible transparent animationType="slide" onRequestClose={close}>
      <KeyboardAvoidingView behavior={Platform.OS === "ios" ? "padding" : undefined} style={styles.backdrop}>
        <Pressable style={StyleSheet.absoluteFill} onPress={close} />
        <View
          style={[
            styles.sheet,
            squircle(28),
            {
              backgroundColor: dark ? "#121215" : "#ffffff",
              borderColor: c.border,
              paddingBottom: Math.max(insets.bottom, 18),
            },
          ]}
        >
          <View style={[styles.grabber, { backgroundColor: c.textFaint }]} />

          {/* Header */}
          <View style={styles.head}>
            <View style={{ flex: 1 }}>
              <Text style={[styles.title, { color: c.text }]}>Devices</Text>
              <Text style={[styles.subtitle, { color: c.textMuted }]}>
                Switch which Mac drives your chat &amp; sidebar
              </Text>
            </View>
            <Pressable
              onPress={close}
              hitSlop={10}
              accessibilityLabel="Close devices"
              style={({ pressed }) => [
                styles.closeBtn,
                squircle(14),
                { backgroundColor: c.accentSoft, opacity: pressed ? 0.72 : 1 },
              ]}
            >
              <X size={16} color={c.textSecondary} />
            </Pressable>
          </View>

          {/* Paired Devices List */}
          <ScrollView
            style={styles.listScroll}
            contentContainerStyle={styles.listContent}
            showsVerticalScrollIndicator={false}
            keyboardShouldPersistTaps="handled"
          >
            {devices.length === 0 ? (
              <View style={[styles.emptyCard, squircle(18), { backgroundColor: c.surface, borderColor: c.borderSubtle }]}>
                <Laptop size={22} color={c.textMuted} />
                <Text style={[styles.emptyTitle, { color: c.text }]}>No devices paired yet</Text>
                <Text style={[styles.emptySub, { color: c.textMuted }]}>
                  Scan a QR code from Feynest Settings → Phone on any Mac.
                </Text>
              </View>
            ) : (
              devices.map((dev) => {
                const selected = dev.macId === activeDeviceId;
                const expanded = expandedId === dev.macId;
                const isRenaming = renamingId === dev.macId;
                const wdCount = dev.workdesks.length;
                const statusText = dev.online
                  ? `${wdCount} ${wdCount === 1 ? "workdesk" : "workdesks"} · Online`
                  : dev.connection.kind === "connecting"
                    ? "Connecting…"
                    : `Asleep · ${formatAsOf(dev.lastSeenAt)}`;

                return (
                  <View
                    key={dev.macId}
                    style={[
                      styles.card,
                      squircle(18),
                      {
                        backgroundColor: selected
                          ? dark
                            ? "#1b1b20"
                            : "#f4f4f6"
                          : c.surface,
                        borderColor: selected ? c.border : c.borderSubtle,
                      },
                    ]}
                  >
                    <View style={styles.rowMain}>
                      <Pressable
                        onPress={() => handleSwitch(dev)}
                        style={({ pressed }) => [styles.rowTap, { opacity: pressed ? 0.76 : 1 }]}
                        accessibilityRole="button"
                        accessibilityLabel={`Switch to ${dev.displayName}`}
                      >
                        <View
                          style={[
                            styles.iconWell,
                            squircle(12),
                            { backgroundColor: dark ? "rgba(255,255,255,0.06)" : "rgba(0,0,0,0.05)" },
                          ]}
                        >
                          <Laptop size={18} color={c.text} strokeWidth={1.85} />
                        </View>
                        <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
                          <View style={styles.nameLine}>
                            <Text style={[styles.devName, { color: c.text }]} numberOfLines={1}>
                              {dev.displayName}
                            </Text>
                            {dev.channel === "dev" && (
                              <View style={[styles.devBadge, squircle(6), { backgroundColor: c.accentSoft }]}>
                                <Text style={[styles.devBadgeText, { color: c.textSecondary }]}>DEV</Text>
                              </View>
                            )}
                          </View>
                          <View style={styles.statusLine}>
                            <View
                              style={[
                                styles.dot,
                                {
                                  backgroundColor: dev.online
                                    ? c.green
                                    : dev.connection.kind === "connecting"
                                      ? c.amber
                                      : c.textMuted,
                                },
                              ]}
                            />
                            <Text style={[styles.devMeta, { color: c.textMuted }]} numberOfLines={1}>
                              {statusText}
                            </Text>
                          </View>
                        </View>

                        <View style={styles.rowRight}>
                          {dev.waitingCount > 0 && (
                            <View style={[styles.waitBadge, { backgroundColor: c.accent }]}>
                              <Text style={[styles.waitBadgeText, { color: c.accentForeground }]}>{dev.waitingCount}</Text>
                            </View>
                          )}
                          {selected && <Check size={16} color={c.text} strokeWidth={2.4} />}
                        </View>
                      </Pressable>

                      <Pressable
                        onPress={() => {
                          void Haptics.selectionAsync();
                          setExpandedId(expanded ? null : dev.macId);
                          if (expanded && isRenaming) setRenamingId(null);
                        }}
                        hitSlop={8}
                        accessibilityLabel={`Manage ${dev.displayName}`}
                        style={({ pressed }) => [
                          styles.moreBtn,
                          squircle(10),
                          {
                            backgroundColor: expanded
                              ? dark
                                ? "rgba(255,255,255,0.1)"
                                : "rgba(0,0,0,0.08)"
                              : "transparent",
                            opacity: pressed ? 0.7 : 1,
                          },
                        ]}
                      >
                        <MoreHorizontal size={16} color={c.textSecondary} />
                      </Pressable>
                    </View>

                    {/* Expanded per-device management: Rename · Alerts · Disconnect */}
                    {expanded && (
                      <View style={[styles.manageArea, { borderTopColor: c.borderSubtle }]}>
                        {isRenaming ? (
                          <View style={styles.renameRow}>
                            <TextInput
                              value={renameDraft}
                              onChangeText={setRenameDraft}
                              placeholder={dev.macName}
                              placeholderTextColor={c.textMuted}
                              maxLength={64}
                              autoFocus
                              returnKeyType="done"
                              onSubmitEditing={() => saveRename(dev.macId)}
                              style={[
                                styles.renameInput,
                                squircle(11),
                                {
                                  color: c.text,
                                  backgroundColor: dark ? "rgba(255,255,255,0.06)" : "rgba(0,0,0,0.05)",
                                  borderColor: c.border,
                                },
                              ]}
                            />
                            <Pressable
                              onPress={() => saveRename(dev.macId)}
                              style={[styles.renameSaveBtn, squircle(11), { backgroundColor: c.accent }]}
                            >
                              <Text style={[styles.renameSaveText, { color: c.accentForeground }]}>Save</Text>
                            </Pressable>
                          </View>
                        ) : (
                          <Pressable
                            onPress={() => startRename(dev)}
                            style={({ pressed }) => [styles.manageRow, { opacity: pressed ? 0.72 : 1 }]}
                          >
                            <Pencil size={14} color={c.textSecondary} />
                            <Text style={[styles.manageLabel, { color: c.text }]}>Rename label</Text>
                            <Text style={[styles.manageValue, { color: c.textMuted }]} numberOfLines={1}>
                              {dev.alias ? dev.alias : "Default"}
                            </Text>
                          </Pressable>
                        )}

                        <View style={styles.manageRow}>
                          <Bell size={14} color={c.textSecondary} />
                          <Text style={[styles.manageLabel, { color: c.text }]}>Push alerts</Text>
                          <Switch
                            value={dev.alertsEnabled}
                            onValueChange={(next) => {
                              void Haptics.selectionAsync();
                              macLink().setDeviceAlerts(dev.macId, next);
                            }}
                          />
                        </View>

                        <Pressable
                          onPress={() => confirmDisconnect(dev)}
                          style={({ pressed }) => [styles.manageRow, { opacity: pressed ? 0.72 : 1 }]}
                        >
                          <Trash2 size={14} color={c.red} />
                          <Text style={[styles.manageLabel, { color: c.red }]}>Disconnect this Mac</Text>
                        </Pressable>
                      </View>
                    )}
                  </View>
                );
              })
            )}
          </ScrollView>

          {/* Crisp fixed-height Apple HIG Primary CTA (never flex-stretched) */}
          <Pressable
            onPress={handlePairAnother}
            accessibilityRole="button"
            accessibilityLabel="Pair another device"
            style={({ pressed }) => [
              styles.pairBtn,
              squircle(15),
              { backgroundColor: c.accent, opacity: pressed ? 0.84 : 1 },
            ]}
          >
            <Plus size={16} color={c.accentForeground} strokeWidth={2.4} />
            <Text style={[styles.pairBtnText, { color: c.accentForeground }]}>Pair another device · Scan QR</Text>
          </Pressable>

          <Text style={[styles.tip, { color: c.textMuted }]}>
            Name each Mac once in Desktop Settings → Phone. Zero accounts — every device keeps its own end-to-end encrypted relay room.
          </Text>
        </View>
      </KeyboardAvoidingView>
    </Modal>
  );
}

const styles = StyleSheet.create({
  backdrop: {
    flex: 1,
    justifyContent: "flex-end",
    backgroundColor: "rgba(0,0,0,0.52)",
  },
  sheet: {
    paddingHorizontal: 18,
    paddingTop: 10,
    gap: 12,
    borderTopWidth: StyleSheet.hairlineWidth,
    maxHeight: "82%",
  },
  grabber: {
    width: 38,
    height: 4.5,
    borderRadius: 2.5,
    alignSelf: "center",
    opacity: 0.45,
  },
  head: {
    flexDirection: "row",
    alignItems: "flex-start",
    justifyContent: "space-between",
    gap: 12,
  },
  title: { fontSize: 20, fontWeight: "700", letterSpacing: -0.35 },
  subtitle: { fontSize: 12.5, marginTop: 2 },
  closeBtn: { width: 34, height: 34, alignItems: "center", justifyContent: "center" },
  listScroll: { maxHeight: 340 },
  listContent: { gap: 8, paddingBottom: 4 },
  emptyCard: {
    padding: 22,
    alignItems: "center",
    gap: 6,
    borderWidth: StyleSheet.hairlineWidth,
  },
  emptyTitle: { fontSize: 15, fontWeight: "700" },
  emptySub: { fontSize: 12.5, textAlign: "center", lineHeight: 18 },
  card: {
    borderWidth: StyleSheet.hairlineWidth,
    overflow: "hidden",
  },
  rowMain: {
    flexDirection: "row",
    alignItems: "center",
    paddingVertical: 10,
    paddingLeft: 12,
    paddingRight: 8,
    gap: 6,
  },
  rowTap: {
    flex: 1,
    flexDirection: "row",
    alignItems: "center",
    gap: 11,
    minWidth: 0,
  },
  iconWell: {
    width: 38,
    height: 38,
    alignItems: "center",
    justifyContent: "center",
  },
  nameLine: { flexDirection: "row", alignItems: "center", gap: 6 },
  devName: { fontSize: 15, fontWeight: "600", letterSpacing: -0.2, flexShrink: 1 },
  devBadge: { paddingHorizontal: 6, paddingVertical: 1.5 },
  devBadgeText: { fontSize: 9.5, fontWeight: "800", letterSpacing: 0.5 },
  statusLine: { flexDirection: "row", alignItems: "center", gap: 6 },
  dot: { width: 7, height: 7, borderRadius: 3.5 },
  devMeta: { fontSize: 12, flexShrink: 1 },
  rowRight: { flexDirection: "row", alignItems: "center", gap: 7 },
  waitBadge: {
    minWidth: 20,
    height: 20,
    borderRadius: 10,
    paddingHorizontal: 6,
    alignItems: "center",
    justifyContent: "center",
  },
  waitBadgeText: { fontSize: 11, fontWeight: "800" },
  moreBtn: { width: 32, height: 32, alignItems: "center", justifyContent: "center" },
  manageArea: {
    borderTopWidth: StyleSheet.hairlineWidth,
    paddingHorizontal: 14,
    paddingVertical: 10,
    gap: 10,
  },
  manageRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    minHeight: 32,
  },
  manageLabel: { flex: 1, fontSize: 13.5, fontWeight: "500" },
  manageValue: { fontSize: 12.5, maxWidth: 120 },
  renameRow: { flexDirection: "row", alignItems: "center", gap: 8 },
  renameInput: {
    flex: 1,
    height: 38,
    paddingHorizontal: 11,
    fontSize: 14,
    borderWidth: StyleSheet.hairlineWidth,
  },
  renameSaveBtn: {
    height: 38,
    paddingHorizontal: 14,
    alignItems: "center",
    justifyContent: "center",
  },
  renameSaveText: { fontSize: 13, fontWeight: "700" },
  pairBtn: {
    height: 48,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 7,
  },
  pairBtnText: { fontSize: 14.5, fontWeight: "700", letterSpacing: -0.15 },
  tip: {
    fontSize: type.micro,
    lineHeight: 16,
    textAlign: "center",
    paddingHorizontal: 8,
  },
});
