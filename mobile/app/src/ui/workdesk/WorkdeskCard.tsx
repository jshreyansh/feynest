import * as Haptics from "expo-haptics";
import { Check, Folder, Layers, ListChecks, StickyNote } from "lucide-react-native";
import { Pressable, StyleSheet, Text, View } from "react-native";
import type { MobileFolder, MobileThread, MobileWorkdesk } from "../../../../../shared/mobile-protocol";
import { isWorking, threadAge } from "../../chat/threadInboxModel";
import { AgentLogo, AgentOrbit, ManagerMark } from "../AgentLogo";
import { squircle } from "../Glass";
import { useTheme } from "../theme";

/**
 * Formats a workdesk's folders without repeating the same repo name across worktrees
 * (e.g. `tacit · 2 worktrees` instead of `tacit · tacit`).
 */
export function formatWorkdeskFolders(folders: readonly MobileFolder[]): string {
  const names = folders.map((f) => f.projectName?.trim()).filter((n): n is string => !!n);
  if (names.length === 0) {
    const count = folders.length || 1;
    return `${count} ${count === 1 ? "folder" : "folders"}`;
  }
  const unique = [...new Set(names)];
  if (unique.length === 1) {
    return names.length > 1 ? `${unique[0]} · ${names.length} worktrees` : unique[0];
  }
  return unique.length <= 2 ? unique.join(" · ") : `${unique.slice(0, 2).join(" · ")} +${unique.length - 2}`;
}

/**
 * Picks the best thread to land on when jumping into a workdesk with one tap:
 * its seated Manager first, else its most recently active chat thread, else first thread.
 */
export function pickWorkdeskEntryThread(wd: MobileWorkdesk): MobileThread | null {
  const mgr =
    wd.threads.find((t) => t.terminalId === wd.managerId) ??
    wd.threads.find((t) => t.isManager) ??
    null;
  if (mgr) return mgr;
  const chats = wd.threads.filter((t) => t.chat !== false);
  const pool = chats.length > 0 ? chats : wd.threads;
  if (pool.length === 0) return null;
  let best = pool[0];
  let bestMs = Date.parse(best.lastAt ?? "") || 0;
  for (const t of pool) {
    if (t.openAsks > 0 && best.openAsks === 0) {
      best = t;
      bestMs = Date.parse(t.lastAt ?? "") || 0;
      continue;
    }
    const ms = Date.parse(t.lastAt ?? "") || 0;
    if (ms > bestMs && !(best.openAsks > 0 && t.openAsks === 0)) {
      best = t;
      bestMs = ms;
    }
  }
  return best;
}

/**
 * Shared Workdesk card used in both the Sidebar switcher (full) and the
 * bottom-right Devices & Workdesks sheet (compact, 1-thumb fast switch).
 */
export function WorkdeskCard({
  workdesk,
  selected,
  now,
  compact = false,
  onPress,
}: {
  workdesk: MobileWorkdesk;
  selected: boolean;
  now: number;
  /** Compact variant nests cleanly inside a Mac card in DevicesSheet. */
  compact?: boolean;
  onPress: () => void;
}) {
  const { c, dark } = useTheme();
  const waiting = workdesk.openAsks + workdesk.taskCounts.needs;
  const workingThreads = workdesk.threads.filter((t) => isWorking(t));
  const busyCount = workingThreads.length;
  const mgr =
    workdesk.threads.find((t) => t.terminalId === workdesk.managerId) ??
    workdesk.threads.find((t) => t.isManager) ??
    null;
  const folderLabel = formatWorkdeskFolders(workdesk.folders);
  const distinctAgents = [...new Set(workdesk.threads.map((t) => t.agent))].slice(0, 4);
  const openTasks = workdesk.taskCounts.needs + workdesk.taskCounts.working + workdesk.taskCounts.next;

  let latestMs = 0;
  let latestIso: string | undefined;
  for (const t of workdesk.threads) {
    const ms = Date.parse(t.lastAt ?? "");
    if (Number.isFinite(ms) && ms > latestMs) {
      latestMs = ms;
      latestIso = t.lastAt;
    }
  }
  const latestAge = latestIso ? threadAge(latestIso, now) : "";

  const cardBg = compact
    ? selected
      ? dark
        ? "rgba(255,255,255,0.09)"
        : "rgba(0,0,0,0.06)"
      : dark
        ? "rgba(255,255,255,0.035)"
        : "rgba(0,0,0,0.025)"
    : selected
      ? dark
        ? "#17171c"
        : "#ffffff"
      : dark
        ? "#101014"
        : "rgba(255,255,255,0.72)";

  const cardBorder = selected
    ? dark
      ? "rgba(255,255,255,0.18)"
      : "rgba(0,0,0,0.14)"
    : compact
      ? dark
        ? "rgba(255,255,255,0.06)"
        : "rgba(0,0,0,0.06)"
      : c.borderSubtle;

  const badgeRing = compact ? (dark ? "#1b1b20" : "#f4f4f6") : cardBg;

  return (
    <Pressable
      onPress={() => {
        void Haptics.selectionAsync();
        onPress();
      }}
      style={({ pressed }) => [
        compact ? styles.cardCompact : styles.card,
        squircle(compact ? 14 : 18),
        {
          backgroundColor: cardBg,
          borderColor: cardBorder,
          opacity: pressed ? 0.76 : 1,
        },
        !compact && !dark && styles.lightCardShadow,
      ]}
      accessibilityRole="button"
      accessibilityLabel={`${workdesk.name}, ${folderLabel}, ${workdesk.threads.length} threads${selected ? ", active" : ""}`}
    >
      <View style={compact ? styles.topCompact : styles.top}>
        <View style={compact ? styles.markCompact : styles.mark}>
          {busyCount > 0 ? (
            <AgentOrbit agent={workingThreads[0].agent} size={compact ? 28 : 32} active />
          ) : mgr ? (
            <ManagerMark agent={mgr.agent} size={compact ? 24 : 27} ringColor={badgeRing} />
          ) : (
            <View
              style={[
                compact ? styles.monogramCompact : styles.monogram,
                squircle(compact ? 9 : 11),
                {
                  backgroundColor: dark ? "rgba(255,255,255,0.07)" : "rgba(0,0,0,0.05)",
                  borderColor: c.borderSubtle,
                },
              ]}
            >
              <Layers size={compact ? 13.5 : 15} color={c.textSecondary} />
            </View>
          )}
        </View>

        <View style={{ flex: 1, minWidth: 0, gap: compact ? 2 : 3 }}>
          <View style={styles.titleRow}>
            <Text style={[compact ? styles.nameCompact : styles.name, { color: c.text }]} numberOfLines={1}>
              {workdesk.name}
            </Text>
            {waiting > 0 ? (
              <View style={[styles.statusChip, { backgroundColor: c.amberSoft }]}>
                <View style={[styles.statusDot, { backgroundColor: c.amber }]} />
                <Text style={[styles.statusText, { color: c.amberInk }]}>{waiting}</Text>
              </View>
            ) : busyCount > 0 ? (
              <View style={[styles.statusChip, { backgroundColor: c.greenSoft }]}>
                <View style={[styles.statusDot, { backgroundColor: c.green }]} />
                <Text style={[styles.statusText, { color: c.greenInk }]}>
                  {busyCount === 1 ? "Working" : `${busyCount} working`}
                </Text>
              </View>
            ) : null}
          </View>

          {compact ? (
            <View style={styles.compactMetaRow}>
              <Folder size={11} color={c.textMuted} strokeWidth={1.9} />
              <Text style={[styles.compactMetaText, { color: c.textSecondary }]} numberOfLines={1}>
                {folderLabel}
              </Text>
              <Text style={[styles.compactMetaSep, { color: c.textFaint }]}>·</Text>
              <Text style={[styles.compactMetaCount, { color: c.textMuted }]} numberOfLines={1}>
                {workdesk.threads.length} {workdesk.threads.length === 1 ? "thread" : "threads"}
              </Text>
            </View>
          ) : (
            <View style={styles.folderRow}>
              <Folder size={11.5} color={c.textMuted} strokeWidth={1.9} />
              <Text style={[styles.folderText, { color: c.textSecondary }]} numberOfLines={1}>
                {folderLabel}
              </Text>
            </View>
          )}
        </View>

        {compact && !selected && distinctAgents.length > 0 && (
          <View style={styles.avatarStack}>
            {distinctAgents.slice(0, 3).map((agent, idx) => (
              <View
                key={`${workdesk.workdeskId}:c:${agent}`}
                style={[
                  styles.agentChipCompact,
                  squircle(6),
                  {
                    backgroundColor: dark ? "#24242b" : "#efeff3",
                    borderColor: badgeRing,
                    marginLeft: idx === 0 ? 0 : -4,
                  },
                ]}
              >
                <AgentLogo agent={agent} size={10.5} />
              </View>
            ))}
          </View>
        )}

        {selected ? (
          <View
            style={[
              compact ? styles.selectedBadgeCompact : styles.selectedBadge,
              { backgroundColor: dark ? "rgba(255,255,255,0.14)" : "rgba(0,0,0,0.09)" },
            ]}
          >
            <Check size={compact ? 12 : 13} color={c.text} strokeWidth={2.6} />
          </View>
        ) : !compact && latestAge ? (
          <Text style={[styles.age, { color: c.textMuted }]}>{latestAge}</Text>
        ) : null}
      </View>

      {!compact && (
        <View
          style={[
            styles.foot,
            { borderTopColor: dark ? "rgba(255,255,255,0.06)" : "rgba(0,0,0,0.06)" },
          ]}
        >
          <View style={styles.footLeft}>
            {distinctAgents.length > 0 && (
              <View style={styles.avatarStack}>
                {distinctAgents.map((agent, idx) => (
                  <View
                    key={`${workdesk.workdeskId}:${agent}`}
                    style={[
                      styles.agentChip,
                      squircle(7),
                      {
                        backgroundColor: dark ? "#222228" : "#f2f2f5",
                        borderColor: cardBg,
                        marginLeft: idx === 0 ? 0 : -5,
                      },
                    ]}
                  >
                    <AgentLogo agent={agent} size={11.5} />
                  </View>
                ))}
              </View>
            )}
            <Text style={[styles.footLabel, { color: c.textMuted }]} numberOfLines={1}>
              {workdesk.threads.length} {workdesk.threads.length === 1 ? "thread" : "threads"}
            </Text>
          </View>

          <View style={styles.footStats}>
            {openTasks > 0 && (
              <View style={styles.statPill}>
                <ListChecks
                  size={11.5}
                  color={workdesk.taskCounts.needs > 0 ? c.amberInk : c.textMuted}
                  strokeWidth={2}
                />
                <Text
                  style={[
                    styles.statText,
                    { color: workdesk.taskCounts.needs > 0 ? c.amberInk : c.textMuted },
                  ]}
                >
                  {openTasks}
                </Text>
              </View>
            )}
            {workdesk.artifactCount > 0 && (
              <View style={styles.statPill}>
                <Layers size={11.5} color={c.textMuted} strokeWidth={2} />
                <Text style={[styles.statText, { color: c.textMuted }]}>{workdesk.artifactCount}</Text>
              </View>
            )}
            {workdesk.noteCount > 0 && (
              <View style={styles.statPill}>
                <StickyNote size={11.5} color={c.textMuted} strokeWidth={2} />
                <Text style={[styles.statText, { color: c.textMuted }]}>{workdesk.noteCount}</Text>
              </View>
            )}
          </View>
        </View>
      )}
    </Pressable>
  );
}

const styles = StyleSheet.create({
  card: {
    paddingHorizontal: 13,
    paddingTop: 12,
    paddingBottom: 10,
    gap: 10,
    borderWidth: StyleSheet.hairlineWidth,
  },
  cardCompact: {
    paddingHorizontal: 11,
    paddingVertical: 9,
    borderWidth: StyleSheet.hairlineWidth,
  },
  lightCardShadow: {
    shadowColor: "#000",
    shadowOpacity: 0.06,
    shadowRadius: 12,
    shadowOffset: { width: 0, height: 4 },
  },
  top: { flexDirection: "row", alignItems: "center", gap: 11 },
  topCompact: { flexDirection: "row", alignItems: "center", gap: 10 },
  mark: { width: 34, height: 34, alignItems: "center", justifyContent: "center" },
  markCompact: { width: 30, height: 30, alignItems: "center", justifyContent: "center" },
  monogram: {
    width: 32,
    height: 32,
    alignItems: "center",
    justifyContent: "center",
    borderWidth: StyleSheet.hairlineWidth,
  },
  monogramCompact: {
    width: 28,
    height: 28,
    alignItems: "center",
    justifyContent: "center",
    borderWidth: StyleSheet.hairlineWidth,
  },
  titleRow: { flexDirection: "row", alignItems: "center", gap: 6 },
  name: { fontSize: 15.5, fontWeight: "600", letterSpacing: -0.25, flexShrink: 1 },
  nameCompact: { fontSize: 14.5, fontWeight: "600", letterSpacing: -0.2, flexShrink: 1 },
  statusChip: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    paddingHorizontal: 6.5,
    paddingVertical: 2,
    borderRadius: 999,
  },
  statusDot: { width: 5.5, height: 5.5, borderRadius: 3 },
  statusText: { fontSize: 10.5, fontWeight: "600", fontVariant: ["tabular-nums"] },
  folderRow: { flexDirection: "row", alignItems: "center", gap: 5 },
  folderText: { fontSize: 12, flexShrink: 1 },
  compactMetaRow: { flexDirection: "row", alignItems: "center", gap: 4 },
  compactMetaText: { fontSize: 11.5, flexShrink: 1 },
  compactMetaSep: { fontSize: 11 },
  compactMetaCount: { fontSize: 11.5, flexShrink: 0 },
  selectedBadge: {
    width: 24,
    height: 24,
    borderRadius: 12,
    alignItems: "center",
    justifyContent: "center",
  },
  selectedBadgeCompact: {
    width: 22,
    height: 22,
    borderRadius: 11,
    alignItems: "center",
    justifyContent: "center",
  },
  age: { fontSize: 11.5, fontVariant: ["tabular-nums"] },
  foot: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingTop: 8,
    borderTopWidth: StyleSheet.hairlineWidth,
    gap: 8,
  },
  footLeft: { flexDirection: "row", alignItems: "center", gap: 7, flexShrink: 1 },
  avatarStack: { flexDirection: "row", alignItems: "center" },
  agentChip: {
    width: 19,
    height: 19,
    alignItems: "center",
    justifyContent: "center",
    borderWidth: 1.5,
  },
  agentChipCompact: {
    width: 17,
    height: 17,
    alignItems: "center",
    justifyContent: "center",
    borderWidth: 1.5,
  },
  footLabel: { fontSize: 11.5, fontWeight: "500" },
  footStats: { flexDirection: "row", alignItems: "center", gap: 9 },
  statPill: { flexDirection: "row", alignItems: "center", gap: 3.5 },
  statText: { fontSize: 11.5, fontWeight: "500", fontVariant: ["tabular-nums"] },
});
