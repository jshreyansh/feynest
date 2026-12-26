import * as Haptics from "expo-haptics";
import { BarChart3, Flame, Laptop, Plug, UserRound } from "lucide-react-native";
import { useMemo, useState, type ReactNode } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import Svg, { Circle, Defs, LinearGradient, Path, Stop } from "react-native-svg";
import { computeTotalsTokens, formatLocalDateKey, type DeviceUsageBreakdownEntry, type MergedDeviceUsageV1 } from "../../../../../shared/usage-relay";
import { AgentLogo } from "../AgentLogo";
import { GlassSurface, squircle } from "../Glass";
import { ShimmerBox } from "../Skeleton";
import { alpha, type, useTheme, type Palette } from "../theme";
import {
  agentForModel,
  buildAccountRows,
  buildHeatmapGrid,
  buildTrend,
  describeDeviceUsageStatus,
  formatDayLabel,
  formatMobileCost,
  formatMobileModelName,
  formatMobileTokens,
  formatShare,
  trendPaths,
  type AccountRow,
  type LimitRow,
  type MobileUsagePeriod,
  type UsageTone,
} from "./usageViewModel";

/** The cards on the phone's Usage screen, top to bottom. */

const ink = (c: Palette, tone: UsageTone): string => (tone === "ok" ? c.greenInk : tone === "warn" ? c.amberInk : tone === "bad" ? c.red : c.textMuted);
const fill = (c: Palette, tone: UsageTone): string => (tone === "ok" ? c.green : tone === "warn" ? c.amber : tone === "bad" ? c.red : c.textMuted);

export function UsageSection({ title, aside, children }: { title: string; aside?: string | null; children: ReactNode }) {
  const { c } = useTheme();
  return (
    <View style={{ gap: 7 }}>
      <View style={styles.sectionHead}>
        <Text accessibilityRole="header" style={[styles.section, { color: c.textMuted }]}>{title}</Text>
        {aside ? <Text style={[styles.meta, { color: c.textMuted }]} numberOfLines={1}>{aside}</Text> : null}
      </View>
      <GlassSurface radius={22} style={styles.card}>{children}</GlassSurface>
    </View>
  );
}

function Row({ first, children }: { first: boolean; children: ReactNode }) {
  const { c } = useTheme();
  return <View style={[styles.row, !first && [styles.rowLine, { borderTopColor: c.borderSubtle }]]}>{children}</View>;
}

function Bar({ pct, color, height = 6 }: { pct: number; color: string; height?: number }) {
  const { c } = useTheme();
  return (
    <View style={[styles.track, { height, borderRadius: height / 2, backgroundColor: c.accentSoft }]}>
      <View style={{ height, borderRadius: height / 2, width: `${Math.max(0, Math.min(100, pct))}%`, backgroundColor: color }} />
    </View>
  );
}

function Pill({ children, tone }: { children: ReactNode; tone?: string }) {
  const { c } = useTheme();
  return (
    <View style={[styles.pill, squircle(7), { backgroundColor: c.accentSoft }]}>
      <Text style={[styles.pillText, { color: tone ?? c.textSecondary }]} numberOfLines={1}>{children}</Text>
    </View>
  );
}

function Empty({ icon, children }: { icon: ReactNode; children: ReactNode }) {
  const { c } = useTheme();
  return (
    <View style={styles.empty}>
      {icon}
      <Text style={[styles.emptyText, { color: c.textMuted }]}>{children}</Text>
    </View>
  );
}

// ── Accounts ───────────────────────────────────────────────────

function Limit({ row, dim }: { row: LimitRow; dim: boolean }) {
  const { c } = useTheme();
  const color = row.tone === "bad" ? c.red : row.tone === "warn" ? c.amber : c.accent;
  const words = row.leftPct === null ? "Started over" : `${row.leftPct}% left`;
  return (
    <View
      style={styles.limit}
      accessible
      accessibilityLabel={`${row.label === "5h" ? "5-hour" : "7-day"} limit: ${words}${row.resets ? `, resets in ${row.resets}` : ""}`}
    >
      <Text style={[styles.limitName, { color: c.textMuted }]}>{row.label}</Text>
      <View style={{ flex: 1, opacity: dim ? 0.55 : 1 }}>
        <Bar pct={row.leftPct ?? 0} color={color} />
      </View>
      <Text style={[styles.limitLeft, { color: row.leftPct === null ? c.textMuted : row.tone === "bad" ? c.red : c.text }]}>{words}</Text>
      <Text style={[styles.limitReset, { color: c.textMuted }]}>{row.resets ?? ""}</Text>
    </View>
  );
}

function Account({ row, first, showHosts }: { row: AccountRow; first: boolean; showHosts: boolean }) {
  const { c } = useTheme();
  const [group, setGroup] = useState(0);
  const open = row.groups[Math.min(group, row.groups.length - 1)];
  const limits = open?.limits ?? row.limits;
  return (
    <Row first={first}>
      <View style={styles.accountHead}>
        <AgentLogo agent={row.agent} size={34} framed />
        <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
          <View style={styles.inline}>
            <Text style={[styles.name, { color: c.text }]} numberOfLines={1}>{row.name}</Text>
            {row.plan ? <Pill>{row.plan}</Pill> : null}
            {row.isDefault ? <Pill>Default</Pill> : null}
          </View>
          {row.who ? <Text style={[styles.meta, { color: c.textMuted }]} numberOfLines={1}>{row.who}</Text> : null}
          {showHosts ? (
            <View style={[styles.inline, { gap: 4 }]} accessible accessibilityLabel={`On ${row.hosts.join(", ")}`}>
              <Laptop size={11} color={c.textMuted} strokeWidth={1.9} />
              <Text style={[styles.meta, { color: c.textMuted, flexShrink: 1 }]} numberOfLines={1}>{row.hosts.join(", ")}</Text>
            </View>
          ) : null}
        </View>
        <View style={{ alignItems: "flex-end", gap: 2 }}>
          <View style={styles.inline}>
            <View style={[styles.dot, { backgroundColor: fill(c, row.status.tone) }]} />
            <Text style={[styles.status, { color: ink(c, row.status.tone) }]}>{row.status.label}</Text>
          </View>
          {row.asOf ? <Text style={[styles.meta, { color: c.textMuted }]}>{row.asOf}</Text> : null}
        </View>
      </View>
      {row.groups.length > 1 ? (
        <View style={styles.groups}>
          {row.groups.map((g, i) => {
            const on = g === open;
            return (
              <Pressable
                key={g.name}
                hitSlop={6}
                onPress={() => {
                  void Haptics.selectionAsync();
                  setGroup(i);
                }}
                accessibilityRole="tab"
                accessibilityState={{ selected: on }}
                style={[styles.group, squircle(9), { backgroundColor: on ? c.accent : c.accentSoft }]}
              >
                <Text style={[styles.pillText, { color: on ? c.accentForeground : c.textSecondary }]} numberOfLines={1}>{g.name}</Text>
              </Pressable>
            );
          })}
        </View>
      ) : null}
      {limits.map((l) => <Limit key={l.label} row={l} dim={row.asOf !== null} />)}
    </Row>
  );
}

export function AccountsCard({ merged, now, waiting, deviceCount }: { merged: MergedDeviceUsageV1; now: Date; waiting: boolean; deviceCount: number }) {
  const { c } = useTheme();
  const rows = useMemo(() => buildAccountRows(merged, now), [merged, now]);
  const others = merged.readOnlyHarnesses.filter((h) => h.connected);
  const total = rows.length + others.length + merged.apiConnections.length;
  const showHosts = deviceCount > 1;
  if (total === 0) {
    return (
      <UsageSection title="Connected Agents & Accounts">
        {waiting ? (
          [0, 1].map((i) => (
            <Row key={i} first={i === 0}>
              <View style={styles.accountHead} accessibilityLabel="Loading accounts">
                <ShimmerBox width={34} height={34} radius={11} delay={i * 90} />
                <View style={{ flex: 1, gap: 7 }}>
                  <ShimmerBox width="46%" height={13} radius={6} delay={40 + i * 90} />
                  <ShimmerBox width="64%" height={10} radius={5} delay={80 + i * 90} />
                </View>
              </View>
              <ShimmerBox height={6} radius={3} delay={120 + i * 90} />
              <ShimmerBox height={6} radius={3} delay={160 + i * 90} />
            </Row>
          ))
        ) : (
          <Empty icon={<UserRound size={20} color={c.textMuted} />}>
            {deviceCount === 0 ? "Pair a Mac to view live end-to-end encrypted usage." : "Your accounts show here once your Mac is awake."}
          </Empty>
        )}
      </UsageSection>
    );
  }
  const counting = rows.some((row) => [row, ...row.groups].some((g) => g.limits.some((l) => l.resets)));
  return (
    <UsageSection title="Connected Agents & Accounts" aside={counting ? "Resets in" : null}>
      {rows.map((row, i) => <Account key={row.key} row={row} first={i === 0} showHosts={showHosts} />)}
      {others.map((h, i) => (
        <Row key={`${h.hostId}:${h.harness}`} first={rows.length + i === 0}>
          <View style={styles.accountHead}>
            <AgentLogo agent={h.harness} size={34} framed />
            <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
              <View style={styles.inline}>
                <Text style={[styles.name, { color: c.text }]} numberOfLines={1}>{h.title}</Text>
                <Pill>Read-only</Pill>
              </View>
              <Text style={[styles.meta, { color: c.textMuted }]} numberOfLines={1}>
                {[h.detail, showHosts ? h.hostName : null].filter(Boolean).join(" · ")}
              </Text>
            </View>
          </View>
        </Row>
      ))}
      {merged.apiConnections.map((a, i) => (
        <Row key={`${a.hostId}:${a.id}`} first={rows.length + others.length + i === 0}>
          <View style={styles.accountHead}>
            <View style={[styles.apiMark, squircle(11), { backgroundColor: c.accentSoft }]}>
              <Plug size={16} color={c.textSecondary} strokeWidth={1.9} />
            </View>
            <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
              <View style={styles.inline}>
                <Text style={[styles.name, { color: c.text }]} numberOfLines={1}>{a.name}</Text>
                <Pill>API</Pill>
              </View>
              <Text style={[styles.meta, { color: c.textMuted }]} numberOfLines={1}>
                {[a.defaultModel, showHosts ? a.hostName : null].filter(Boolean).join(" · ") || "Connected by API key"}
              </Text>
            </View>
          </View>
        </Row>
      ))}
    </UsageSection>
  );
}

// ── Activity ───────────────────────────────────────────────────

const GAP = 4;

export function ActivityCard({ merged, now, waiting }: { merged: MergedDeviceUsageV1; now: Date; waiting: boolean }) {
  const { c } = useTheme();
  const today = formatLocalDateKey(now);
  const [picked, setPicked] = useState<string | null>(null);
  const [width, setWidth] = useState(0);
  const grid = useMemo(() => buildHeatmapGrid(merged.heatmap, now), [merged.heatmap, today]);
  const streaks = merged.streaks;

  if (!streaks) {
    return (
      <UsageSection title="Activity & Streak">
        {waiting ? (
          <View style={{ gap: 14 }} accessibilityLabel="Loading activity">
            <View style={styles.stats}>
              {[0, 1, 2].map((i) => <ShimmerBox key={i} width="29%" height={34} radius={9} delay={i * 70} />)}
            </View>
            <ShimmerBox height={150} radius={12} delay={160} />
          </View>
        ) : (
          <Empty icon={<Flame size={20} color={c.textMuted} />}>Your activity shows here once your Mac is awake.</Empty>
        )}
      </UsageSection>
    );
  }

  const cell = width > 0 ? (width - GAP * (grid.weeks.length - 1)) / grid.weeks.length : 0;
  const shown = grid.weeks.flat().find((d) => d.date === (picked ?? today));
  const shades = [c.accentSoft, alpha(c.accent, 0.26), alpha(c.accent, 0.46), alpha(c.accent, 0.7), c.accent];
  const days = (n: number) => `${n} ${n === 1 ? "day" : "days"}`;
  const stats = [
    { label: "Current streak", value: days(streaks.current), flame: true },
    { label: "Longest", value: days(streaks.longest), flame: false },
    { label: "Active days", value: String(streaks.activeDays), flame: false },
  ];
  return (
    <UsageSection title="Activity & Streak">
      <View style={styles.stats}>
        {stats.map((s) => (
          <View key={s.label} style={{ gap: 2 }} accessible accessibilityLabel={`${s.label}: ${s.value}`}>
            <View style={styles.inline}>
              {s.flame ? <Flame size={16} color={streaks.current > 0 ? c.text : c.textMuted} fill={streaks.current > 0 ? c.text : "transparent"} /> : null}
              <Text style={[styles.stat, { color: c.text }]}>{s.value}</Text>
            </View>
            <Text style={[styles.meta, { color: c.textMuted }]}>{s.label}</Text>
          </View>
        ))}
      </View>

      <View onLayout={(e) => setWidth(e.nativeEvent.layout.width)} style={{ gap: 5 }}>
        <View style={{ height: 13 }}>
          {cell > 0 && grid.months.map((m) => (
            <Text key={m.week} style={[styles.month, { color: c.textMuted, left: m.week * (cell + GAP) }]}>{m.label}</Text>
          ))}
        </View>
        {cell > 0 && (
          <View style={{ flexDirection: "row", gap: GAP }}>
            {grid.weeks.map((week) => (
              <View key={week[0].date} style={{ gap: GAP }}>
                {week.map((d) => {
                  const box = { width: cell, height: cell, borderRadius: Math.min(6, cell * 0.26) };
                  if (d.outside) return <View key={d.date} style={box} />;
                  const on = d.date === shown?.date;
                  return (
                    <Pressable
                      key={d.date}
                      hitSlop={GAP / 2}
                      onPress={() => {
                        void Haptics.selectionAsync();
                        setPicked(d.date);
                      }}
                      accessibilityRole="button"
                      accessibilityState={{ selected: on }}
                      accessibilityLabel={`${formatDayLabel(d.date, now)}: ${d.tokens > 0 ? `${formatMobileCost(d.cost)}, ${formatMobileTokens(d.tokens)} tokens` : "no activity"}`}
                      style={[box, { backgroundColor: shades[d.level] }, on && { borderWidth: 1.5, borderColor: d.level >= 3 ? c.textMuted : c.text }]}
                    />
                  );
                })}
              </View>
            ))}
          </View>
        )}
      </View>

      {shown ? (
        <View style={[styles.dayRow, squircle(12), { backgroundColor: c.accentSoft }]}>
          <Text style={[styles.dayName, { color: c.text }]}>{formatDayLabel(shown.date, now)}</Text>
          <Text style={[styles.dayValue, { color: c.textSecondary }]}>
            {shown.tokens > 0 ? `${formatMobileCost(shown.cost)} · ${formatMobileTokens(shown.tokens)} tokens` : "No activity"}
          </Text>
        </View>
      ) : null}
    </UsageSection>
  );
}

// ── Overview ───────────────────────────────────────────────────

const TREND_HEIGHT = 64;

function Trend({ merged, period, now }: { merged: MergedDeviceUsageV1; period: MobileUsagePeriod; now: Date }) {
  const { c } = useTheme();
  const [width, setWidth] = useState(0);
  const points = useMemo(() => buildTrend(merged.buckets, period, now), [merged.buckets, period, now]);
  const paths = trendPaths(points, width, TREND_HEIGHT);
  const peak = points.reduce((a, b) => (b.cost > a.cost ? b : a), points[0]);
  if (!peak || peak.cost <= 0) return null;
  return (
    <View style={{ gap: 5 }} accessible accessibilityLabel={`Busiest: ${peak.label}, ${formatMobileCost(peak.cost)}`}>
      <View style={{ height: TREND_HEIGHT }} onLayout={(e) => setWidth(e.nativeEvent.layout.width)}>
        {paths ? (
          <Svg width={width} height={TREND_HEIGHT}>
            <Defs>
              <LinearGradient id="usage-trend" x1="0" y1="0" x2="0" y2="1">
                <Stop offset="0%" stopColor={c.accent} stopOpacity={0.2} />
                <Stop offset="100%" stopColor={c.accent} stopOpacity={0} />
              </LinearGradient>
            </Defs>
            <Path d={paths.area} fill="url(#usage-trend)" />
            <Path d={paths.line} stroke={c.accent} strokeWidth={1.75} strokeLinejoin="round" strokeLinecap="round" fill="none" />
            <Circle cx={paths.end.x} cy={paths.end.y} r={2.75} fill={c.accent} />
          </Svg>
        ) : null}
      </View>
      <View style={styles.trendLabels}>
        <Text style={[styles.meta, { color: c.textMuted }]}>{points[0].label}</Text>
        <Text style={[styles.meta, { color: c.textMuted }]}>Busiest {peak.label} · {formatMobileCost(peak.cost)}</Text>
        <Text style={[styles.meta, { color: c.textMuted }]}>{period === "today" ? "Now" : "Today"}</Text>
      </View>
    </View>
  );
}

export function OverviewCard({ merged, period, now, state }: { merged: MergedDeviceUsageV1; period: MobileUsagePeriod; now: Date; state: "ready" | "waiting" | "none" }) {
  const { c } = useTheme();
  if (state === "waiting") {
    return (
      <UsageSection title="Usage Overview">
        <View style={{ gap: 14 }} accessibilityLabel="Loading usage">
          <View style={styles.heroHead}>
            <ShimmerBox width={138} height={38} radius={11} />
            <ShimmerBox width={86} height={28} radius={9} delay={70} />
          </View>
          <ShimmerBox height={TREND_HEIGHT} radius={12} delay={130} />
          <View style={styles.pills}>
            {[0, 1, 2, 3, 4].map((i) => <ShimmerBox key={i} width={84} height={26} radius={9} delay={180 + i * 50} />)}
          </View>
        </View>
      </UsageSection>
    );
  }
  if (state === "none") {
    return (
      <UsageSection title="Usage Overview">
        <Empty icon={<BarChart3 size={20} color={c.textMuted} />}>
          {merged.allHostIds.length === 0 ? "Pair a Mac to view live end-to-end encrypted usage." : "No numbers for this range yet. They come once your Mac is awake."}
        </Empty>
      </UsageSection>
    );
  }
  const t = merged.totals;
  const metrics: Array<[string, string]> = [
    ["Sessions", String(t.sessions)],
    ["Input", formatMobileTokens(t.input)],
    ["Output", formatMobileTokens(t.output)],
    ["Cache read", formatMobileTokens(t.cacheRead)],
    ["Cache write", formatMobileTokens(t.cacheCreate5m + t.cacheCreate1h)],
    ["Devices", `${merged.onlineCount}/${merged.devices.length} live`],
  ];
  return (
    <UsageSection title="Usage Overview">
      <View style={styles.heroHead}>
        <View style={{ gap: 2 }}>
          <Text style={[styles.meta, { color: c.textMuted }]}>API-equivalent value</Text>
          <Text style={[styles.hero, { color: c.text }]}>{formatMobileCost(t.cost)}</Text>
        </View>
        <View style={{ gap: 2, alignItems: "flex-end" }}>
          <Text style={[styles.meta, { color: c.textMuted }]}>Tokens</Text>
          <Text style={[styles.heroSide, { color: c.text }]}>{formatMobileTokens(t.totalTokens)}</Text>
        </View>
      </View>
      <Trend merged={merged} period={period} now={now} />
      <View style={styles.pills}>
        {metrics.map(([label, value]) => (
          <View key={label} style={[styles.metric, squircle(9), { backgroundColor: c.accentSoft }]} accessible accessibilityLabel={`${label}: ${value}`}>
            <Text style={[styles.meta, { color: c.textMuted }]}>{label}</Text>
            <Text style={[styles.metricValue, { color: c.text }]}>{value}</Text>
          </View>
        ))}
      </View>
    </UsageSection>
  );
}

// ── Models, projects, devices ──────────────────────────────────

export function ModelsCard({ merged }: { merged: MergedDeviceUsageV1 }) {
  const { c } = useTheme();
  if (merged.models.length === 0) return null;
  const whole = merged.totals.cost;
  return (
    <UsageSection title="Models & Agents">
      {merged.models.slice(0, 8).map((m, i) => (
        <Row key={m.model} first={i === 0}>
          <View style={styles.modelRow}>
            <AgentLogo agent={agentForModel(m.model)} size={20} />
            <View style={{ flex: 1, minWidth: 0, gap: 6 }}>
              <View style={styles.between}>
                <Text style={[styles.name, { color: c.text }]} numberOfLines={1}>{formatMobileModelName(m.model)}</Text>
                <Text style={[styles.cost, { color: c.text }]}>{formatMobileCost(m.cost)}</Text>
              </View>
              <Bar pct={whole > 0 ? (m.cost / whole) * 100 : 0} color={c.accent} height={5} />
              <View style={styles.between}>
                <Text style={[styles.meta, { color: c.textMuted }]}>
                  {formatMobileTokens(computeTotalsTokens(m))} tokens · {m.calls} calls
                </Text>
                <Text style={[styles.meta, { color: c.textMuted }]}>{formatShare(m.cost, whole)}</Text>
              </View>
            </View>
          </View>
        </Row>
      ))}
    </UsageSection>
  );
}

export function ProjectsCard({ merged }: { merged: MergedDeviceUsageV1 }) {
  const { c } = useTheme();
  if (merged.projects.length === 0) return null;
  const whole = merged.totals.cost;
  return (
    <UsageSection title="Projects">
      {merged.projects.slice(0, 6).map((p, i) => (
        <Row key={p.key} first={i === 0}>
          <View style={styles.between}>
            <Text style={[styles.name, { color: c.text }]} numberOfLines={1}>{p.name}</Text>
            <Text style={[styles.cost, { color: c.text }]}>{formatMobileCost(p.cost)}</Text>
          </View>
          <View style={styles.inlineWide}>
            <View style={{ flex: 1 }}><Bar pct={whole > 0 ? (p.cost / whole) * 100 : 0} color={c.textSecondary} height={5} /></View>
            <Text style={[styles.meta, { color: c.textMuted }]}>{formatShare(p.cost, whole)} · {p.calls} calls</Text>
          </View>
        </Row>
      ))}
    </UsageSection>
  );
}

function DeviceName({ dev }: { dev: DeviceUsageBreakdownEntry }) {
  const { c } = useTheme();
  return (
    <View style={[styles.inline, { flex: 1, minWidth: 0 }]}>
      <Laptop size={14} color={c.textSecondary} strokeWidth={1.9} />
      <Text style={[styles.name, { color: c.text }]} numberOfLines={1}>{dev.hostName}</Text>
      {dev.channel === "dev" ? <Pill>DEV</Pill> : null}
    </View>
  );
}

/** One line for the only device; with more, what each one did, and a tap to look at just that one. */
export function DevicesCard({ merged, waiting, focusedId, onPress }: { merged: MergedDeviceUsageV1; waiting: boolean; focusedId: string | null; onPress: (hostId: string) => void }) {
  const { c } = useTheme();
  if (merged.devices.length === 0) return null;
  const statusOf = (dev: DeviceUsageBreakdownEntry) => {
    const s = describeDeviceUsageStatus(dev);
    return waiting && dev.status === "unavailable" ? { ...s, label: "Loading" } : s;
  };
  if (merged.allHostIds.length === 1) {
    const dev = merged.devices[0];
    const status = statusOf(dev);
    return (
      <UsageSection title="Devices">
        <View style={styles.between}>
          <DeviceName dev={dev} />
          <View style={styles.inline}>
            <View style={[styles.dot, { backgroundColor: fill(c, status.tone) }]} />
            <Text style={[styles.status, { color: ink(c, status.tone) }]}>{status.label}</Text>
          </View>
        </View>
      </UsageSection>
    );
  }
  return (
    <UsageSection title="Devices">
      {merged.devices.map((dev, i) => {
        const status = statusOf(dev);
        const known = dev.capturedAt !== null;
        return (
          <Pressable
            key={dev.hostId}
            onPress={() => {
              void Haptics.selectionAsync();
              onPress(dev.hostId);
            }}
            style={({ pressed }) => ({ opacity: pressed ? 0.76 : 1 })}
            accessibilityRole="button"
            accessibilityState={{ selected: focusedId === dev.hostId }}
            accessibilityLabel={`${dev.hostName}, ${known ? `${formatMobileCost(dev.cost)}, ` : ""}${status.label}`}
          >
            <Row first={i === 0}>
              <View style={styles.between}>
                <DeviceName dev={dev} />
                <Text style={[styles.cost, { color: known ? c.text : c.textMuted }]}>{known ? formatMobileCost(dev.cost) : "—"}</Text>
              </View>
              <Bar pct={dev.sharePct} color={dev.status === "live" ? c.accent : c.textMuted} height={5} />
              <View style={styles.between}>
                <View style={styles.inline}>
                  <View style={[styles.dot, { backgroundColor: fill(c, status.tone) }]} />
                  <Text style={[styles.status, { color: ink(c, status.tone) }]}>{status.label}</Text>
                </View>
                {known ? (
                  <Text style={[styles.meta, { color: c.textMuted }]}>
                    {formatMobileTokens(dev.totalTokens)} tokens · {dev.sessions} {dev.sessions === 1 ? "session" : "sessions"}{dev.sharePct > 0 ? ` · ${dev.sharePct}%` : ""}
                  </Text>
                ) : null}
              </View>
            </Row>
          </Pressable>
        );
      })}
    </UsageSection>
  );
}

const styles = StyleSheet.create({
  sectionHead: { flexDirection: "row", justifyContent: "space-between", alignItems: "center", paddingLeft: 4, paddingRight: 15, gap: 8 },
  section: { fontSize: type.micro, fontWeight: "600", textTransform: "uppercase", letterSpacing: 0.7 },
  card: { padding: 15, gap: 13 },
  row: { gap: 9 },
  rowLine: { borderTopWidth: StyleSheet.hairlineWidth, paddingTop: 13 },
  inline: { flexDirection: "row", alignItems: "center", gap: 6 },
  inlineWide: { flexDirection: "row", alignItems: "center", gap: 10 },
  between: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 10 },
  track: { overflow: "hidden" },
  pill: { paddingHorizontal: 6, paddingVertical: 2, flexShrink: 0 },
  pillText: { fontSize: 11, fontWeight: "600" },
  empty: { alignItems: "center", gap: 8, paddingVertical: 14 },
  emptyText: { fontSize: 13, lineHeight: 18, textAlign: "center" },
  accountHead: { flexDirection: "row", alignItems: "center", gap: 11 },
  apiMark: { width: 34, height: 34, alignItems: "center", justifyContent: "center" },
  name: { fontSize: 14.5, fontWeight: "600", flexShrink: 1 },
  meta: { fontSize: 11.5, fontVariant: ["tabular-nums"] },
  status: { fontSize: 11.5, fontWeight: "600" },
  dot: { width: 6.5, height: 6.5, borderRadius: 3.5 },
  groups: { flexDirection: "row", flexWrap: "wrap", gap: 6 },
  group: { paddingHorizontal: 9, paddingVertical: 5 },
  limit: { flexDirection: "row", alignItems: "center", gap: 8 },
  limitName: { fontSize: 11.5, fontWeight: "600", width: 19 },
  limitLeft: { fontSize: 12, fontWeight: "600", fontVariant: ["tabular-nums"], minWidth: 58, textAlign: "right" },
  limitReset: { fontSize: 11.5, fontVariant: ["tabular-nums"], minWidth: 48, textAlign: "right" },
  stats: { flexDirection: "row", justifyContent: "space-between", gap: 10 },
  stat: { fontSize: 18, fontWeight: "700", letterSpacing: -0.3, fontVariant: ["tabular-nums"] },
  month: { position: "absolute", fontSize: 10.5 },
  dayRow: { flexDirection: "row", justifyContent: "space-between", alignItems: "center", gap: 10, paddingHorizontal: 11, paddingVertical: 9 },
  dayName: { fontSize: 12.5, fontWeight: "600" },
  dayValue: { fontSize: 12.5, fontVariant: ["tabular-nums"] },
  heroHead: { flexDirection: "row", justifyContent: "space-between", alignItems: "flex-end", gap: 12 },
  hero: { fontSize: 32, fontWeight: "700", letterSpacing: -0.7, fontVariant: ["tabular-nums"] },
  heroSide: { fontSize: 22, fontWeight: "700", letterSpacing: -0.4, fontVariant: ["tabular-nums"] },
  trendLabels: { flexDirection: "row", justifyContent: "space-between", gap: 8 },
  pills: { flexDirection: "row", flexWrap: "wrap", gap: 7 },
  metric: { flexDirection: "row", alignItems: "center", gap: 6, paddingHorizontal: 9, paddingVertical: 6 },
  metricValue: { fontSize: 12, fontWeight: "700", fontVariant: ["tabular-nums"] },
  modelRow: { flexDirection: "row", gap: 11 },
  cost: { fontSize: 14.5, fontWeight: "700", fontVariant: ["tabular-nums"] },
});
