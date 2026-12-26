import * as Application from "expo-application";
import * as Haptics from "expo-haptics";
import { router, type Href } from "expo-router";
import { BarChart3, Check, ChevronRight, Compass, ExternalLink, Laptop, RefreshCw, RotateCw, ShieldCheck, X } from "lucide-react-native";
import { useRef, useState } from "react";
import { ActivityIndicator, Linking, Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { macLink, useLink } from "../link/app";
import { GlassSurface, squircle } from "../ui/Glass";
import { type, useTheme } from "../ui/theme";
import { useConciergeStatus } from "../ui/voice/GlassesSettings";
import { LiveCompanion } from "../ui/voice/LiveCompanion";
import { useGlassesConfig } from "../voice/glassesConfig";
import { WallpaperSettings } from "../ui/WallpaperSettings";
import { checkForUpdateNow, restartToApplyUpdate, runningUpdate, useUpdatesState } from "../updates";

export default function SettingsScreen() {
  const { c } = useTheme();
  const insets = useSafeAreaInsets();
  const devices = useLink((s) => s.devices);
  const activeDevice = useLink((s) => s.activeDevice);
  const macOnline = useLink((s) => s.macOnline);
  const demoMode = useLink((s) => !!s.demoMode);
  const update = runningUpdate();
  const updatesState = useUpdatesState();
  const conciergeStatus = useConciergeStatus();
  const { companionName } = useGlassesConfig();
  const [showBuildDetails, setShowBuildDetails] = useState(false);
  const versionTaps = useRef(0);

  const onTapVersion = () => {
    versionTaps.current += 1;
    if (versionTaps.current >= 5) {
      versionTaps.current = 0;
      void Haptics.selectionAsync();
      setShowBuildDetails((v) => !v);
    }
  };

  const exitDemoAndPair = () => {
    void Haptics.selectionAsync();
    macLink().exitDemoMode();
    router.replace("/pair");
  };

  const openDevices = () => {
    void Haptics.selectionAsync();
    router.back();
    setTimeout(() => macLink().openDevicesSheet(), 180);
  };

  const busyChecking = updatesState.phase === "checking" || updatesState.phase === "downloading";

  const otaLabel = update.shortId
    ? `OTA #${update.otaNumber} · ${update.shortId}`
    : __DEV__
      ? `OTA #${update.otaNumber} · Dev`
      : update.embedded
        ? `OTA #${update.otaNumber} · Build`
        : `OTA #${update.otaNumber}`;

  const publishedLabel = update.createdAt
    ? update.createdAt.toLocaleString([], { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })
    : update.otaDate;

  const statusHint =
    updatesState.phase === "checking"
      ? "Checking for updates..."
      : updatesState.phase === "downloading"
        ? "Downloading update..."
        : updatesState.ready
          ? "Update downloaded — tap Restart to apply"
          : updatesState.phase === "up-to-date"
            ? "You're up to date"
            : updatesState.phase === "dev"
              ? "Running in local dev mode"
              : updatesState.phase === "error"
                ? updatesState.error ?? "Couldn't check for updates"
                : null;

  const versionText = `${Application.nativeApplicationVersion ?? "1.0.0"} (${Application.nativeBuildVersion ?? "1"})`;
  const diagnosticsRows: Array<[string, string]> = [
    ["Build", otaLabel],
    ["Channel", update.channel || (__DEV__ ? "development" : "release")],
    ["Updated", publishedLabel],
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
      <ScrollView contentContainerStyle={{ gap: 18, paddingBottom: insets.bottom + 28 }} showsVerticalScrollIndicator={false}>
        {demoMode && (
          <View style={{ gap: 6 }}>
            <Text style={[styles.section, { color: c.textMuted }]}>Sample Workdesk</Text>
            <GlassSurface radius={20} style={styles.group}>
              <View style={styles.macRow}>
                <View style={[styles.macIcon, squircle(11), { backgroundColor: c.surface }]}>
                  <Compass size={18} color={c.textSecondary} />
                </View>
                <View style={{ flex: 1 }}>
                  <Text style={[styles.value, { color: c.text, fontWeight: "600" }]}>Exploring Sample Workdesk</Text>
                  <Text style={[styles.meta, { color: c.textMuted, marginTop: 2 }]}>
                    Pair Feynest on your Mac to connect your real agents.
                  </Text>
                </View>
              </View>
              <Pressable
                onPress={exitDemoAndPair}
                style={({ pressed }) => [
                  styles.primaryActionBtn,
                  squircle(14),
                  { backgroundColor: c.accent, opacity: pressed ? 0.82 : 1 },
                ]}
                accessibilityRole="button"
                accessibilityLabel="Connect Your Mac"
              >
                <Laptop size={15} color={c.accentForeground} />
                <Text style={[styles.primaryActionText, { color: c.accentForeground }]}>Connect Your Mac</Text>
              </Pressable>
            </GlassSurface>
          </View>
        )}

        <View style={{ gap: 6 }}>
          <Text style={[styles.section, { color: c.textMuted }]}>Devices</Text>
          <Pressable
            onPress={openDevices}
            accessibilityRole="button"
            accessibilityLabel="Manage paired devices"
            style={({ pressed }) => ({ opacity: pressed ? 0.78 : 1 })}
          >
            <GlassSurface radius={20} style={styles.group}>
              <View style={styles.macRow}>
                <View style={[styles.macIcon, squircle(11), { backgroundColor: c.surface }]}>
                  <Laptop size={18} color={c.textSecondary} />
                </View>
                <View style={{ flex: 1 }}>
                  <Text style={[styles.value, { color: c.text, fontWeight: "600" }]}>
                    Paired Devices ({devices.length})
                  </Text>
                  <View style={styles.onlineRow}>
                    <View
                      style={[
                        styles.dot,
                        { backgroundColor: activeDevice ? (macOnline ? c.green : c.amber) : c.textMuted },
                      ]}
                    />
                    <Text style={[styles.meta, { color: c.textMuted }]} numberOfLines={1}>
                      {!activeDevice
                        ? "Scan a QR code from Feynest on your Mac"
                        : `${activeDevice.displayName} · ${macOnline ? "Online" : "Away"}`}
                    </Text>
                  </View>
                </View>
                <ChevronRight size={17} color={c.textMuted} />
              </View>
            </GlassSurface>
          </Pressable>
        </View>

        <View style={{ gap: 6 }}>
          <Text style={[styles.section, { color: c.textMuted }]}>Usage</Text>
          <Pressable
            onPress={() => {
              void Haptics.selectionAsync();
              router.push("/usage" as Href);
            }}
            accessibilityRole="button"
            accessibilityLabel="Unified multi-device usage"
            style={({ pressed }) => ({ opacity: pressed ? 0.78 : 1 })}
          >
            <GlassSurface radius={20} style={styles.group}>
              <View style={styles.macRow}>
                <View style={[styles.macIcon, squircle(11), { backgroundColor: c.surface }]}>
                  <BarChart3 size={18} color={c.textSecondary} />
                </View>
                <View style={{ flex: 1 }}>
                  <Text style={[styles.value, { color: c.text, fontWeight: "600" }]}>Usage</Text>
                  <Text style={[styles.meta, { color: c.textMuted, marginTop: 2 }]} numberOfLines={1}>
                    {devices.length > 1
                      ? `Across ${devices.length} devices · spend & quotas`
                      : "Spend, tokens & provider quotas"}
                  </Text>
                </View>
                <ChevronRight size={17} color={c.textMuted} />
              </View>
            </GlassSurface>
          </Pressable>
        </View>

        <View style={{ gap: 6 }}>
          <Text style={[styles.section, { color: c.textMuted }]}>Voice</Text>
          <Pressable
            onPress={() => {
              void Haptics.selectionAsync();
              router.push("/concierge" as Href);
            }}
            accessibilityRole="button"
            accessibilityLabel={`${companionName}. ${conciergeStatus}`}
            style={({ pressed }) => ({ opacity: pressed ? 0.78 : 1 })}
          >
            <GlassSurface radius={20} style={styles.group}>
              <View style={styles.macRow}>
                <View style={[styles.macIcon, squircle(11), { backgroundColor: c.surface }]}>
                  <LiveCompanion size={26} />
                </View>
                <View style={{ flex: 1 }}>
                  <Text style={[styles.value, { color: c.text, fontWeight: "600" }]} numberOfLines={1}>{companionName}</Text>
                  <Text style={[styles.meta, { color: c.textMuted, marginTop: 2 }]} numberOfLines={1}>
                    {conciergeStatus}
                  </Text>
                </View>
                <ChevronRight size={17} color={c.textMuted} />
              </View>
            </GlassSurface>
          </Pressable>
        </View>

        <View style={{ gap: 6 }}>
          <Text style={[styles.section, { color: c.textMuted }]}>Explore</Text>
          <Pressable
            onPress={() => {
              void Haptics.selectionAsync();
              router.push("/pair?tour=1" as Href);
            }}
            accessibilityRole="button"
            accessibilityLabel="Live Tour. Walk through Feynest’s features"
            style={({ pressed }) => ({ transform: [{ scale: pressed ? 0.98 : 1 }] })}
          >
            <GlassSurface radius={20} style={styles.group}>
              <View style={styles.macRow}>
                <View style={[styles.macIcon, squircle(11), { backgroundColor: c.surface }]}>
                  <Compass size={18} color={c.textSecondary} />
                </View>
                <View style={{ flex: 1 }}>
                  <Text style={[styles.value, { color: c.text, fontWeight: "600" }]}>Live Tour</Text>
                  <Text style={[styles.meta, { color: c.textMuted, marginTop: 2 }]}>Walk through Feynest’s features</Text>
                </View>
                <ChevronRight size={17} color={c.textMuted} />
              </View>
            </GlassSurface>
          </Pressable>
        </View>

        <WallpaperSettings />

        <View style={{ gap: 6 }}>
          <Text style={[styles.section, { color: c.textMuted }]}>About</Text>
          <GlassSurface radius={20} style={styles.group}>
            <Pressable
              onPress={() => void Linking.openURL("https://feynest.si/privacy")}
              style={({ pressed }) => [styles.row, { paddingVertical: 2, opacity: pressed ? 0.72 : 1 }]}
              accessibilityRole="link"
              accessibilityLabel="Privacy Policy"
            >
              <Text style={[styles.value, { color: c.text }]}>Privacy Policy</Text>
              <ExternalLink size={15} color={c.textMuted} />
            </Pressable>

            <View style={[styles.sep, { backgroundColor: c.borderSubtle }]} />

            <Pressable
              onPress={() => void Linking.openURL("https://feynest.si")}
              style={({ pressed }) => [styles.row, { paddingVertical: 2, opacity: pressed ? 0.72 : 1 }]}
              accessibilityRole="link"
              accessibilityLabel="Support and Website"
            >
              <Text style={[styles.value, { color: c.text }]}>Support & Website</Text>
              <ExternalLink size={15} color={c.textMuted} />
            </Pressable>

            <View style={[styles.sep, { backgroundColor: c.borderSubtle }]} />

            <Pressable onPress={onTapVersion} style={styles.row} accessibilityLabel={`Version ${versionText}`}>
              <Text style={[styles.value, { color: c.text }]}>Version</Text>
              <Text style={[styles.meta, { color: c.textSecondary }]} numberOfLines={1}>
                {versionText}
              </Text>
            </Pressable>

            {showBuildDetails && (
              <>
                {updatesState.ready && (
                  <>
                    <View style={[styles.sep, { backgroundColor: c.borderSubtle }]} />
                    <Pressable
                      onPress={() => {
                        void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
                        void restartToApplyUpdate();
                      }}
                      style={({ pressed }) => [
                        styles.primaryActionBtn,
                        squircle(14),
                        { backgroundColor: c.accent, opacity: pressed ? 0.82 : 1 },
                      ]}
                      accessibilityRole="button"
                      accessibilityLabel="Restart to apply update"
                    >
                      <RotateCw size={15} color={c.accentForeground} strokeWidth={2.3} />
                      <Text style={[styles.primaryActionText, { color: c.accentForeground }]}>Restart to update</Text>
                    </Pressable>
                  </>
                )}

                {diagnosticsRows.map(([k, v]) => (
                  <View key={k}>
                    <View style={[styles.sep, { backgroundColor: c.borderSubtle, marginBottom: 10 }]} />
                    <View style={styles.row}>
                      <Text style={[styles.value, { color: c.text }]}>{k}</Text>
                      <Text style={[styles.meta, { color: c.textSecondary }]} numberOfLines={1}>
                        {v}
                      </Text>
                    </View>
                  </View>
                ))}

                <View style={[styles.sep, { backgroundColor: c.borderSubtle }]} />

                <Pressable
                  onPress={() => {
                    void Haptics.selectionAsync();
                    void checkForUpdateNow();
                  }}
                  disabled={busyChecking}
                  style={({ pressed }) => [
                    styles.checkBtn,
                    squircle(14),
                    {
                      backgroundColor: c.surface,
                      borderColor: c.borderSubtle,
                      opacity: busyChecking ? 0.7 : pressed ? 0.78 : 1,
                    },
                  ]}
                  accessibilityRole="button"
                  accessibilityLabel="Check for updates"
                >
                  {busyChecking ? (
                    <ActivityIndicator size="small" color={c.textSecondary} />
                  ) : updatesState.phase === "up-to-date" ? (
                    <Check size={15} color={c.green} strokeWidth={2.4} />
                  ) : (
                    <RefreshCw size={15} color={c.text} strokeWidth={2} />
                  )}
                  <Text style={[styles.checkBtnText, { color: c.text }]}>
                    {updatesState.phase === "checking"
                      ? "Checking..."
                      : updatesState.phase === "downloading"
                        ? "Downloading..."
                        : "Check for updates"}
                  </Text>
                </Pressable>

                {statusHint && (
                  <Text
                    style={[
                      styles.statusHint,
                      {
                        color:
                          updatesState.phase === "error"
                            ? c.red
                            : updatesState.ready || updatesState.phase === "up-to-date"
                              ? c.green
                              : c.textMuted,
                      },
                    ]}
                  >
                    {statusHint}
                  </Text>
                )}

                {update.updateId && (
                  <>
                    <View style={[styles.sep, { backgroundColor: c.borderSubtle }]} />
                    <Text style={[styles.mono, { color: c.textMuted }]} selectable>
                      ID: {update.updateId}
                    </Text>
                  </>
                )}
              </>
            )}
          </GlassSurface>
        </View>

        <View style={[styles.noteCard, squircle(14), { backgroundColor: c.surface, borderColor: c.borderSubtle }]}>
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
  macIcon: { width: 38, height: 38, alignItems: "center", justifyContent: "center" },
  onlineRow: { flexDirection: "row", alignItems: "center", gap: 6, marginTop: 2 },
  dot: { width: 7, height: 7, borderRadius: 3.5 },
  sep: { height: StyleSheet.hairlineWidth },
  value: { fontSize: type.body },
  meta: { fontSize: type.small, flexShrink: 1 },
  mono: { fontFamily: type.mono, fontSize: 11 },
  row: { flexDirection: "row", justifyContent: "space-between", alignItems: "center", gap: 12 },
  danger: { paddingVertical: 2 },
  dangerText: { fontSize: type.body, fontWeight: "500" },
  primaryActionBtn: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 8,
    paddingVertical: 12,
  },
  primaryActionText: { fontSize: 14.5, fontWeight: "700" },
  checkBtn: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 8,
    paddingVertical: 11,
    borderWidth: StyleSheet.hairlineWidth,
  },
  checkBtnText: { fontSize: 14, fontWeight: "600" },
  statusHint: { fontSize: 12, textAlign: "center" },
  noteCard: { flexDirection: "row", gap: 10, borderWidth: StyleSheet.hairlineWidth, padding: 12 },
  foot: { flex: 1, fontSize: type.caption, lineHeight: 17 },
});
