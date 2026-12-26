import * as Haptics from "expo-haptics";
import { router } from "expo-router";
import {
  BarChart3,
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
import { formatAsOfLabel } from "../../../../shared/usage-relay";
import { macLink, useLink } from "../link/app";
import { GlassSurface, squircle } from "../ui/Glass";
import { LiquidBottomSheet } from "../ui/LiquidBottomSheet";
import { type, useTheme } from "../ui/theme";
import {
  describeDeviceUsageStatus,
  formatMobileCost,
  formatMobileModelName,
  formatMobileTokens,
  formatMobileUsageScopePill,
  formatQuotaProviderTitle,
  groupQuotasByDevice,
  isAnyUsageLoading,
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

  // Fetch usage snapshots from all paired devices when opening or switching period
  useEffect(() => {
    macLink().loadAllUsage({
      period: usagePeriod,
      includeHeatmap: true,
      includeQuotas: true,
    });
  }, [usagePeriod, devices.length, onlineIds]);

  const merged = useMemo(
    () => macLink().mergedUsage({ period: usagePeriod, includeHeatmap: true, includeQuotas: true }),
    // Recompute whenever any device's usageByRange, online state, scope, or period changes
    [devices, usageScopeHostIds, usagePeriod],
  );

  const loading = useMemo(
    () => isAnyUsageLoading(devices, usagePeriod),
    [devices, usagePeriod],
  );

  const scopePillLabel = useMemo(
    () => formatMobileUsageScopePill(devices, usageScopeHostIds),
    [devices, usageScopeHostIds],
  );

  const quotaGroups = useMemo(() => groupQuotasByDevice(merged.quotas), [merged.quotas]);
  const maxDeviceCost = Math.max(...merged.devices.map((d) => d.cost), 0.001);
  const maxModelCost = Math.max(...merged.models.map((m) => m.cost), 0.001);
  const maxProjectCost = Math.max(...merged.projects.map((p) => p.cost), 0.001);
  const cacheWrite = merged.totals.cacheCreate5m + merged.totals.cacheCreate1h;
  const isAllSelected =
    usageScopeHostIds.length === 0 || usageScopeHostIds.length >= devices.length;

  const refresh = () => {
    void Haptics.selectionAsync();
    macLink().loadAllUsage({
      period: usagePeriod,
      includeHeatmap: true,
      includeQuotas: true,
    });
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
        contentContainerStyle={{ gap: 14, paddingBottom: insets.bottom + 28, paddingTop: 12 }}
        showsVerticalScrollIndicator={false}
      >
        {/* Hero Combined Totals */}
        <GlassSurface radius={22} style={styles.card}>
          <View style={styles.heroHeader}>
            <View style={{ gap: 2 }}>
              <Text style={[styles.microLabel, { color: c.textMuted }]}>API-EQUIVALENT</Text>
              <Text style={[styles.heroStat, { color: c.text }]}>
                {formatMobileCost(merged.totals.cost)}
              </Text>
            </View>
            <View style={{ alignItems: "flex-end", gap: 2 }}>
              <Text style={[styles.microLabel, { color: c.textMuted }]}>TOKENS</Text>
              <Text style={[styles.heroStatSub, { color: c.text }]}>
                {formatMobileTokens(merged.totals.totalTokens)}
              </Text>
            </View>
          </View>

          <View style={[styles.sep, { backgroundColor: c.borderSubtle }]} />

          <View style={styles.metricGrid}>
            <View style={styles.metricCell}>
              <Text style={[styles.metricLabel, { color: c.textMuted }]}>Sessions</Text>
              <Text style={[styles.metricVal, { color: c.text }]}>{merged.totals.sessions}</Text>
            </View>
            <View style={styles.metricCell}>
              <Text style={[styles.metricLabel, { color: c.textMuted }]}>Input</Text>
              <Text style={[styles.metricVal, { color: c.text }]}>
                {formatMobileTokens(merged.totals.input)}
              </Text>
            </View>
            <View style={styles.metricCell}>
              <Text style={[styles.metricLabel, { color: c.textMuted }]}>Output</Text>
              <Text style={[styles.metricVal, { color: c.text }]}>
                {formatMobileTokens(merged.totals.output)}
              </Text>
            </View>
            <View style={styles.metricCell}>
              <Text style={[styles.metricLabel, { color: c.textMuted }]}>Cache read</Text>
              <Text style={[styles.metricVal, { color: c.text }]}>
                {formatMobileTokens(merged.totals.cacheRead)}
              </Text>
            </View>
            <View style={styles.metricCell}>
              <Text style={[styles.metricLabel, { color: c.textMuted }]}>Cache write</Text>
              <Text style={[styles.metricVal, { color: c.text }]}>
                {formatMobileTokens(cacheWrite)}
              </Text>
            </View>
            <View style={styles.metricCell}>
              <Text style={[styles.metricLabel, { color: c.textMuted }]}>Devices</Text>
              <Text style={[styles.metricVal, { color: c.text }]}>
                {merged.onlineCount}/{merged.devices.length} live
              </Text>
            </View>
          </View>
        </GlassSurface>

        {/* Per-Device Breakdown */}
        <View style={{ gap: 6 }}>
          <Text style={[styles.section, { color: c.textMuted }]}>Devices</Text>
          <GlassSurface radius={20} style={styles.card}>
            {merged.devices.length === 0 ? (
              <View style={styles.emptyWrap}>
                <BarChart3 size={20} color={c.textMuted} />
                <Text style={[styles.emptyText, { color: c.textMuted }]}>
                  Pair a Mac to view live end-to-end encrypted usage.
                </Text>
              </View>
            ) : (
              merged.devices.map((dev, idx) => {
                const status = describeDeviceUsageStatus(dev);
                const statusColor =
                  status.tone === "ok"
                    ? c.greenInk
                    : status.tone === "warn"
                      ? c.amberInk
                      : c.textMuted;
                const dotColor =
                  status.tone === "ok"
                    ? c.green
                    : status.tone === "warn"
                      ? c.amber
                      : c.textMuted;
                const widthPct = Math.max(0, Math.min(100, (dev.cost / maxDeviceCost) * 100));
                const focused =
                  usageScopeHostIds.length === 1 && usageScopeHostIds[0] === dev.hostId;

                return (
                  <Pressable
                    key={dev.hostId}
                    onPress={() => {
                      void Haptics.selectionAsync();
                      if (focused) macLink().setUsageScopeAll();
                      else macLink().setUsageScopeDevice(dev.hostId);
                    }}
                    style={({ pressed }) => [
                      styles.rowBlock,
                      idx > 0 && {
                        borderTopWidth: StyleSheet.hairlineWidth,
                        borderTopColor: c.borderSubtle,
                        paddingTop: 11,
                      },
                      { opacity: pressed ? 0.78 : 1 },
                    ]}
                    accessibilityRole="button"
                    accessibilityLabel={`${dev.hostName}, ${formatMobileCost(dev.cost)}, ${status.label}`}
                  >
                    <View style={styles.rowTop}>
                      <View style={styles.rowTitleWrap}>
                        <Laptop size={14} color={c.textSecondary} strokeWidth={1.9} />
                        <Text style={[styles.rowTitle, { color: c.text }]} numberOfLines={1}>
                          {dev.hostName}
                        </Text>
                        {dev.channel === "dev" && (
                          <View style={[styles.devBadge, squircle(5), { backgroundColor: c.accentSoft }]}>
                            <Text style={[styles.devBadgeText, { color: c.textSecondary }]}>DEV</Text>
                          </View>
                        )}
                      </View>
                      <Text style={[styles.rowCost, { color: c.text }]}>
                        {formatMobileCost(dev.cost)}
                      </Text>
                    </View>

                    <View style={styles.barRow}>
                      <View style={[styles.barTrack, { backgroundColor: c.accentSoft }]}>
                        <View
                          style={[
                            styles.barFill,
                            {
                              width: `${widthPct}%`,
                              backgroundColor: c.accent,
                              opacity: dev.status === "live" ? 0.85 : 0.45,
                            },
                          ]}
                        />
                      </View>
                      <Text style={[styles.rowMeta, { color: c.textSecondary }]}>
                        {formatMobileTokens(dev.totalTokens)} · {dev.sessions}s
                      </Text>
                    </View>

                    <View style={styles.statusRow}>
                      <View style={[styles.dot, { backgroundColor: dotColor }]} />
                      <Text style={[styles.statusText, { color: statusColor }]}>
                        {status.label}
                      </Text>
                      {dev.sharePct > 0 && (
                        <Text style={[styles.statusText, { color: c.textMuted }]}>
                          · {dev.sharePct}%
                        </Text>
                      )}
                    </View>
                  </Pressable>
                );
              })
            )}
          </GlassSurface>
        </View>

        {/* Top Models */}
        {merged.models.length > 0 && (
          <View style={{ gap: 6 }}>
            <Text style={[styles.section, { color: c.textMuted }]}>Top Models</Text>
            <GlassSurface radius={20} style={styles.card}>
              {merged.models.slice(0, 8).map((m, idx) => {
                const widthPct = Math.max(0, Math.min(100, (m.cost / maxModelCost) * 100));
                const totalTokens =
                  m.input + m.output + m.cacheRead + m.cacheCreate5m + m.cacheCreate1h;
                return (
                  <View
                    key={m.model}
                    style={[
                      styles.rowBlock,
                      idx > 0 && {
                        borderTopWidth: StyleSheet.hairlineWidth,
                        borderTopColor: c.borderSubtle,
                        paddingTop: 10,
                      },
                    ]}
                  >
                    <View style={styles.rowTop}>
                      <Text style={[styles.rowTitle, { color: c.text, flex: 1 }]} numberOfLines={1}>
                        {formatMobileModelName(m.model)}
                      </Text>
                      <Text style={[styles.rowCost, { color: c.text }]}>
                        {formatMobileCost(m.cost)}
                      </Text>
                    </View>
                    <View style={styles.barRow}>
                      <View style={[styles.barTrack, { backgroundColor: c.accentSoft }]}>
                        <View
                          style={[
                            styles.barFill,
                            { width: `${widthPct}%`, backgroundColor: c.textSecondary },
                          ]}
                        />
                      </View>
                      <Text style={[styles.rowMeta, { color: c.textMuted }]}>
                        {formatMobileTokens(totalTokens)} · {m.calls} calls
                      </Text>
                    </View>
                  </View>
                );
              })}
            </GlassSurface>
          </View>
        )}

        {/* Top Projects */}
        {merged.projects.length > 0 && (
          <View style={{ gap: 6 }}>
            <Text style={[styles.section, { color: c.textMuted }]}>Top Projects</Text>
            <GlassSurface radius={20} style={styles.card}>
              {merged.projects.slice(0, 6).map((p, idx) => {
                const widthPct = Math.max(0, Math.min(100, (p.cost / maxProjectCost) * 100));
                return (
                  <View
                    key={p.key}
                    style={[
                      styles.rowBlock,
                      idx > 0 && {
                        borderTopWidth: StyleSheet.hairlineWidth,
                        borderTopColor: c.borderSubtle,
                        paddingTop: 10,
                      },
                    ]}
                  >
                    <View style={styles.rowTop}>
                      <Text style={[styles.rowTitle, { color: c.text, flex: 1 }]} numberOfLines={1}>
                        {p.name}
                      </Text>
                      <Text style={[styles.rowCost, { color: c.text }]}>
                        {formatMobileCost(p.cost)}
                      </Text>
                    </View>
                    <View style={styles.barRow}>
                      <View style={[styles.barTrack, { backgroundColor: c.accentSoft }]}>
                        <View
                          style={[
                            styles.barFill,
                            { width: `${widthPct}%`, backgroundColor: c.textSecondary },
                          ]}
                        />
                      </View>
                      <Text style={[styles.rowMeta, { color: c.textMuted }]}>
                        {p.calls} calls
                      </Text>
                    </View>
                  </View>
                );
              })}
            </GlassSurface>
          </View>
        )}

        {/* Provider Quotas */}
        {quotaGroups.length > 0 && (
          <View style={{ gap: 6 }}>
            <Text style={[styles.section, { color: c.textMuted }]}>Provider Quotas</Text>
            <GlassSurface radius={20} style={styles.card}>
              {quotaGroups.map((group, gIdx) => (
                <View
                  key={group.hostId}
                  style={[
                    { gap: 10 },
                    gIdx > 0 && {
                      borderTopWidth: StyleSheet.hairlineWidth,
                      borderTopColor: c.borderSubtle,
                      paddingTop: 12,
                    },
                  ]}
                >
                  {quotaGroups.length > 1 && (
                    <Text style={[styles.quotaHost, { color: c.textSecondary }]}>
                      {group.hostName}
                    </Text>
                  )}
                  {group.entries.map((q) => {
                    const pct5 = q.fiveHourPct ?? 0;
                    const pct7 = q.sevenDayPct ?? 0;
                    const tone5 = pct5 >= 95 ? c.red : pct5 >= 80 ? c.amber : c.accent;
                    const tone7 = pct7 >= 95 ? c.red : pct7 >= 80 ? c.amber : c.textSecondary;
                    return (
                      <View key={`${q.hostId}-${q.provider}`} style={{ gap: 5 }}>
                        <View style={styles.rowTop}>
                          <Text style={[styles.rowTitle, { color: c.text }]}>
                            {formatQuotaProviderTitle(q.provider)}
                          </Text>
                          <Text style={[styles.rowMeta, { color: q.rateLimited ? c.red : c.textMuted }]}>
                            {q.rateLimited ? "Rate limited" : q.stale ? "Cached" : "Live"}
                          </Text>
                        </View>
                        {q.fiveHourPct !== undefined && (
                          <View style={styles.barRow}>
                            <Text style={[styles.quotaWinLabel, { color: c.textMuted }]}>5h</Text>
                            <View style={[styles.barTrack, { backgroundColor: c.accentSoft }]}>
                              <View
                                style={[
                                  styles.barFill,
                                  { width: `${Math.min(100, pct5)}%`, backgroundColor: tone5 },
                                ]}
                              />
                            </View>
                            <Text style={[styles.rowMeta, { color: c.text, minWidth: 34, textAlign: "right" }]}>
                              {pct5}%
                            </Text>
                          </View>
                        )}
                        {q.sevenDayPct !== undefined && (
                          <View style={styles.barRow}>
                            <Text style={[styles.quotaWinLabel, { color: c.textMuted }]}>7d</Text>
                            <View style={[styles.barTrack, { backgroundColor: c.accentSoft }]}>
                              <View
                                style={[
                                  styles.barFill,
                                  { width: `${Math.min(100, pct7)}%`, backgroundColor: tone7 },
                                ]}
                              />
                            </View>
                            <Text style={[styles.rowMeta, { color: c.textSecondary, minWidth: 34, textAlign: "right" }]}>
                              {pct7}%
                            </Text>
                          </View>
                        )}
                      </View>
                    );
                  })}
                </View>
              ))}
            </GlassSurface>
          </View>
        )}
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
  section: {
    fontSize: type.micro,
    fontWeight: "600",
    textTransform: "uppercase",
    letterSpacing: 0.7,
    paddingHorizontal: 4,
  },
  card: { padding: 15, gap: 11 },
  heroHeader: { flexDirection: "row", justifyContent: "space-between", alignItems: "flex-end" },
  microLabel: { fontSize: 10.5, fontWeight: "600", letterSpacing: 0.6 },
  heroStat: { fontSize: 30, fontWeight: "700", letterSpacing: -0.6, fontVariant: ["tabular-nums"] },
  heroStatSub: { fontSize: 22, fontWeight: "700", letterSpacing: -0.4, fontVariant: ["tabular-nums"] },
  sep: { height: StyleSheet.hairlineWidth },
  metricGrid: { flexDirection: "row", flexWrap: "wrap", rowGap: 10, columnGap: 12 },
  metricCell: { width: "30%", gap: 2 },
  metricLabel: { fontSize: 11 },
  metricVal: { fontSize: 13.5, fontWeight: "600", fontVariant: ["tabular-nums"] },
  emptyWrap: { alignItems: "center", gap: 8, paddingVertical: 14 },
  emptyText: { fontSize: 13, textAlign: "center" },
  rowBlock: { gap: 6 },
  rowTop: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 8 },
  rowTitleWrap: { flex: 1, flexDirection: "row", alignItems: "center", gap: 6, minWidth: 0 },
  rowTitle: { fontSize: 14, fontWeight: "600", flexShrink: 1 },
  rowCost: { fontSize: 14, fontWeight: "700", fontVariant: ["tabular-nums"] },
  barRow: { flexDirection: "row", alignItems: "center", gap: 8 },
  barTrack: { flex: 1, height: 6, borderRadius: 3, overflow: "hidden" },
  barFill: { height: "100%", borderRadius: 3 },
  rowMeta: { fontSize: 11.5, fontVariant: ["tabular-nums"] },
  statusRow: { flexDirection: "row", alignItems: "center", gap: 5 },
  dot: { width: 6.5, height: 6.5, borderRadius: 3.5 },
  statusText: { fontSize: 11.5, fontWeight: "500" },
  devBadge: { paddingHorizontal: 5, paddingVertical: 1 },
  devBadgeText: { fontSize: 9, fontWeight: "800", letterSpacing: 0.4 },
  quotaHost: { fontSize: 12, fontWeight: "600" },
  quotaWinLabel: { fontSize: 11, fontWeight: "600", width: 20 },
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
