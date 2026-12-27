import * as Haptics from "expo-haptics";
import { router } from "expo-router";
import {
  Check,
  ChevronDown,
  Laptop,
  RefreshCw,
  X,
} from "lucide-react-native";
import { useEffect, useMemo, useState } from "react";
import {
  ActivityIndicator,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { formatAsOfLabel, formatLocalDateKey } from "../../../../shared/usage-relay";
import { macLink, useLink } from "../link/app";
import { GlassSurface, squircle } from "../ui/Glass";
import { LiquidBottomSheet } from "../ui/LiquidBottomSheet";
import { useTheme } from "../ui/theme";
import { AccountsCard, ActivityCard, DevicesCard, ModelsCard, OverviewCard, ProjectsCard } from "../ui/workdesk/UsageCards";
import {
  describeDeviceUsageStatus,
  formatMobileUsageScopePill,
  hasUsageNumbers,
  isAnyUsageLoading,
  isUsageOnItsWay,
  type MobileUsagePeriod,
} from "../ui/workdesk/usageViewModel";

const PERIODS: ReadonlyArray<{ id: MobileUsagePeriod; label: string }> = [
  { id: "today", label: "Today" },
  { id: "7d", label: "7d" },
  { id: "30d", label: "30d" },
];

export default function UsageScreen() {
  const { c, dark } = useTheme();
  const insets = useSafeAreaInsets();
  const devices = useLink((s) => s.devices);
  const activeDeviceId = useLink((s) => s.activeDeviceId);
  const usageScopeHostIds = useLink((s) => s.usageScopeHostIds);
  const usagePeriod = useLink((s) => s.usagePeriod);
  const [scopeOpen, setScopeOpen] = useState(false);

  // A Mac that wakes while this is open is asked too.
  const onlineIds = devices.filter((d) => d.online).map((d) => d.macId).join(",");

  // Countdowns and "as of" move on while this is open.
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const t = setInterval(() => setNow(new Date()), 30_000);
    return () => clearInterval(t);
  }, []);

  // Changing the period asks for it already (setUsagePeriod). A new day is a new range.
  const today = formatLocalDateKey(now);
  useEffect(() => {
    macLink().loadAllUsage();
  }, [devices.length, onlineIds, today]);

  const merged = useMemo(
    () => macLink().mergedUsage({ period: usagePeriod, includeHeatmap: true, includeQuotas: true }),
    // Recompute whenever any device's usageByRange, online state, scope, or period changes
    [devices, usageScopeHostIds, usagePeriod, now],
  );

  const loading = useMemo(
    () => isAnyUsageLoading(devices, usagePeriod),
    [devices, usagePeriod],
  );

  const scopePillLabel = useMemo(
    () => formatMobileUsageScopePill(devices, usageScopeHostIds),
    [devices, usageScopeHostIds],
  );

  const inScope = usageScopeHostIds.length > 0 ? devices.filter((d) => usageScopeHostIds.includes(d.macId)) : devices;
  const numbersComing = isUsageOnItsWay(inScope, usagePeriod);
  const activityComing = isUsageOnItsWay(inScope, usagePeriod, "activity");
  const focusedId = usageScopeHostIds.length === 1 ? usageScopeHostIds[0] : null;
  const isAllSelected =
    usageScopeHostIds.length === 0 || usageScopeHostIds.length >= devices.length;

  const refresh = () => {
    void Haptics.selectionAsync();
    macLink().loadAllUsage();
  };

  return (
    <View style={[styles.screen, { backgroundColor: c.bg, paddingTop: insets.top + 12 }]}>
      {/* Top Bar */}
      <View style={styles.head}>
        <Text style={[styles.title, { color: c.text }]}>Usage</Text>
        <View style={styles.headRight}>
          <Pressable
            onPress={() => {
              void Haptics.selectionAsync();
              setScopeOpen(true);
            }}
            hitSlop={6}
            accessibilityRole="button"
            accessibilityLabel={`Filter devices: ${scopePillLabel}`}
            style={({ pressed }) => ({ opacity: pressed ? 0.76 : 1 })}
          >
            <GlassSurface radius={15} interactive style={styles.scopePill}>
              <Laptop size={13} color={c.textSecondary} strokeWidth={1.9} />
              <Text style={[styles.scopeText, { color: c.text }]} numberOfLines={1}>
                {scopePillLabel}
              </Text>
              <ChevronDown size={13} color={c.textSecondary} />
            </GlassSurface>
          </Pressable>
          <Pressable
            onPress={refresh}
            hitSlop={8}
            accessibilityRole="button"
            accessibilityLabel="Refresh usage"
            style={({ pressed }) => ({ opacity: pressed ? 0.72 : 1 })}
          >
            <GlassSurface radius={20} interactive style={styles.iconBtn}>
              {loading ? (
                <ActivityIndicator size="small" color={c.textSecondary} />
              ) : (
                <RefreshCw size={16} color={c.text} strokeWidth={2} />
              )}
            </GlassSurface>
          </Pressable>
          <Pressable
            onPress={() => router.back()}
            hitSlop={8}
            accessibilityRole="button"
            accessibilityLabel="Close usage"
            style={({ pressed }) => ({ opacity: pressed ? 0.76 : 1 })}
          >
            <GlassSurface radius={20} interactive style={styles.iconBtn}>
              <X size={18} color={c.text} />
            </GlassSurface>
          </Pressable>
        </View>
      </View>

      {/* Period Segmented Control */}
      <View
        style={[
          styles.segmented,
          squircle(14),
          {
            backgroundColor: dark ? "rgba(255,255,255,0.06)" : "rgba(0,0,0,0.05)",
            borderColor: c.borderSubtle,
          },
        ]}
      >
        {PERIODS.map((p) => {
          const active = usagePeriod === p.id;
          return (
            <Pressable
              key={p.id}
              onPress={() => {
                void Haptics.selectionAsync();
                macLink().setUsagePeriod(p.id);
              }}
              accessibilityRole="tab"
              accessibilityState={{ selected: active }}
              style={[
                styles.segBtn,
                squircle(11),
                active && {
                  backgroundColor: c.surface,
                  borderColor: c.borderSubtle,
                  borderWidth: StyleSheet.hairlineWidth,
                },
              ]}
            >
              <Text
                style={[
                  styles.segLabel,
                  { color: active ? c.text : c.textSecondary, fontWeight: active ? "700" : "500" },
                ]}
              >
                {p.label}
              </Text>
            </Pressable>
          );
        })}
      </View>

      <ScrollView
        contentContainerStyle={{ gap: 18, paddingBottom: insets.bottom + 28, paddingTop: 12 }}
        showsVerticalScrollIndicator={false}
      >
        <AccountsCard merged={merged} now={now} waiting={numbersComing} deviceCount={devices.length} />
        <ActivityCard merged={merged} now={now} waiting={activityComing} />
        <OverviewCard merged={merged} period={usagePeriod} now={now} state={hasUsageNumbers(merged) ? "ready" : numbersComing ? "waiting" : "none"} />
        <ModelsCard merged={merged} />
        <ProjectsCard merged={merged} />
        <DevicesCard
          merged={merged}
          waiting={numbersComing}
          focusedId={focusedId}
          onPress={(hostId) => (focusedId === hostId ? macLink().setUsageScopeAll() : macLink().setUsageScopeDevice(hostId))}
        />
      </ScrollView>

      {/* Multi-Device Scope Bottom Sheet */}
      <LiquidBottomSheet
        visible={scopeOpen}
        onClose={() => setScopeOpen(false)}
        maxHeightRatio={0.72}
        accessibilityLabel="Close device filter"
        contentStyle={{ gap: 0 }}
      >
        <View style={[styles.sheetHead, { borderBottomColor: c.borderSubtle }]}>
          <View style={{ flex: 1 }}>
            <Text style={[styles.sheetTitle, { color: c.text }]}>Filter Devices</Text>
            <Text style={[styles.sheetSub, { color: c.textMuted }]}>
              Choose which Macs to include in Usage
            </Text>
          </View>
          <View style={styles.sheetPresets}>
            <Pressable
              onPress={() => {
                void Haptics.selectionAsync();
                macLink().setUsageScopeAll();
              }}
              hitSlop={6}
            >
              <Text style={[styles.presetText, { color: c.textSecondary }]}>All</Text>
            </Pressable>
            {activeDeviceId && devices.length > 1 && (
              <Pressable
                onPress={() => {
                  void Haptics.selectionAsync();
                  macLink().setUsageScopeDevice(activeDeviceId);
                }}
                hitSlop={6}
              >
                <Text style={[styles.presetText, { color: c.textSecondary }]}>Current</Text>
              </Pressable>
            )}
            <Pressable
              onPress={() => {
                void Haptics.selectionAsync();
                setScopeOpen(false);
              }}
              style={({ pressed }) => [
                styles.doneBtn,
                squircle(14),
                { backgroundColor: c.accent, opacity: pressed ? 0.8 : 1 },
              ]}
            >
              <Text style={[styles.doneText, { color: c.accentForeground }]}>Done</Text>
            </Pressable>
          </View>
        </View>

        <ScrollView
          style={{ maxHeight: 340 }}
          contentContainerStyle={{ paddingTop: 10, paddingBottom: 8, gap: 6 }}
          showsVerticalScrollIndicator={false}
        >
          {devices.map((dev) => {
            const checked = isAllSelected || usageScopeHostIds.includes(dev.macId);
            // The same word as in the list behind this, which leaves out devices that aren't chosen.
            const entry = merged.devices.find((d) => d.hostId === dev.macId);
            const status = entry ? describeDeviceUsageStatus(entry) : null;
            const statusText = status?.label ?? (dev.online ? "Online" : formatAsOfLabel(dev.lastSeenAt) ?? "Offline");

            return (
              <Pressable
                key={dev.macId}
                onPress={() => {
                  void Haptics.selectionAsync();
                  macLink().toggleUsageHost(dev.macId);
                }}
                style={({ pressed }) => [
                  styles.sheetRow,
                  squircle(14),
                  {
                    backgroundColor: pressed
                      ? dark
                        ? "rgba(255,255,255,0.07)"
                        : "rgba(0,0,0,0.05)"
                      : "transparent",
                  },
                ]}
              >
                <View
                  style={[
                    styles.cb,
                    squircle(6),
                    checked
                      ? { backgroundColor: c.accent, borderColor: c.accent }
                      : { backgroundColor: "transparent", borderColor: c.border },
                  ]}
                >
                  {checked && <Check size={12} color={c.accentForeground} strokeWidth={3} />}
                </View>
                <Laptop size={15} color={c.textSecondary} strokeWidth={1.85} />
                <View style={{ flex: 1, minWidth: 0 }}>
                  <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
                    <Text style={[styles.sheetDevName, { color: c.text }]} numberOfLines={1}>
                      {dev.displayName}
                    </Text>
                    {dev.channel === "dev" && (
                      <View style={[styles.devBadge, squircle(5), { backgroundColor: c.accentSoft }]}>
                        <Text style={[styles.devBadgeText, { color: c.textSecondary }]}>DEV</Text>
                      </View>
                    )}
                  </View>
                  <View style={styles.statusRow}>
                    <View
                      style={[
                        styles.dot,
                        { backgroundColor: (status ? status.tone === "ok" : dev.online) ? c.green : status?.tone === "muted" ? c.textMuted : c.amber },
                      ]}
                    />
                    <Text style={[styles.statusText, { color: c.textMuted }]}>{statusText}</Text>
                  </View>
                </View>
              </Pressable>
            );
          })}
        </ScrollView>
      </LiquidBottomSheet>
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, paddingHorizontal: 16 },
  head: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 8,
    paddingBottom: 14,
  },
  title: { fontSize: 26, fontWeight: "700", letterSpacing: -0.4 },
  headRight: { flexDirection: "row", alignItems: "center", gap: 8 },
  scopePill: {
    flexDirection: "row",
    alignItems: "center",
    gap: 5,
    paddingHorizontal: 11,
    paddingVertical: 8,
    maxWidth: 164,
  },
  scopeText: { fontSize: 12.5, fontWeight: "600", flexShrink: 1 },
  iconBtn: { width: 38, height: 38, alignItems: "center", justifyContent: "center" },
  segmented: {
    flexDirection: "row",
    padding: 3,
    borderWidth: StyleSheet.hairlineWidth,
  },
  segBtn: { flex: 1, alignItems: "center", justifyContent: "center", paddingVertical: 7 },
  segLabel: { fontSize: 13 },
  statusRow: { flexDirection: "row", alignItems: "center", gap: 5 },
  dot: { width: 6.5, height: 6.5, borderRadius: 3.5 },
  statusText: { fontSize: 11.5, fontWeight: "500" },
  devBadge: { paddingHorizontal: 5, paddingVertical: 1 },
  devBadgeText: { fontSize: 9, fontWeight: "800", letterSpacing: 0.4 },
  sheetHead: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 10,
    paddingBottom: 12,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  sheetTitle: { fontSize: 17, fontWeight: "700", letterSpacing: -0.25 },
  sheetSub: { fontSize: 12, marginTop: 2 },
  sheetPresets: { flexDirection: "row", alignItems: "center", gap: 12 },
  presetText: { fontSize: 13, fontWeight: "600" },
  doneBtn: { paddingHorizontal: 13, paddingVertical: 6 },
  doneText: { fontSize: 12.5, fontWeight: "700" },
  sheetRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    paddingHorizontal: 8,
    paddingVertical: 10,
  },
  sheetDevName: { fontSize: 14.5, fontWeight: "600", flexShrink: 1 },
  cb: {
    width: 19,
    height: 19,
    borderWidth: 1.5,
    alignItems: "center",
    justifyContent: "center",
  },
});
