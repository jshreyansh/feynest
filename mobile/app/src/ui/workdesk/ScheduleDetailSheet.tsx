import * as Haptics from "expo-haptics";
import {
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  FileText,
  FolderGit2,
  LayoutList,
  Monitor,
  PauseCircle,
  Play,
  ShieldCheck,
  SquareTerminal,
  X,
  type LucideIcon,
} from "lucide-react-native";
import { memo, useEffect, useMemo, useState } from "react";
import {
  ActivityIndicator,
  FlatList,
  Modal,
  Pressable,
  ScrollView,
  StyleSheet,
  Switch,
  Text,
  View,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import type {
  MobileScheduleDetail,
  MobileScheduleRun,
  MobileScheduleRunStatus,
  MobileScheduleSummary,
} from "../../../../../shared/mobile-protocol";
import { macLink, useLink } from "../../link/app";
import { ExpandableContent } from "../ChatMotion";
import { GlassSurface, squircle } from "../Glass";
import { Markdown } from "../Markdown";
import { ShimmerBox } from "../Skeleton";
import { type, useTheme } from "../theme";

/** A schedule opened from the board, with where it lives. */
export interface HubSelectedSchedule {
  id: string;
  workdeskId: string;
  macId?: string;
}

export type ScheduleTone = "green" | "amber" | "red" | "active" | "muted";

const EMPTY_RUNS: readonly MobileScheduleRun[] = [];

const RUN_STATUS: Record<MobileScheduleRunStatus, { label: string; tone: ScheduleTone }> = {
  clean: { label: "Clean", tone: "green" },
  needs_review: { label: "Needs review", tone: "amber" },
  running: { label: "Running", tone: "active" },
  failed: { label: "Failed", tone: "red" },
  timed_out: { label: "Timed out", tone: "red" },
  preflight_skipped: { label: "Skipped", tone: "muted" },
};

const RUN_TRIGGER: Record<MobileScheduleRun["trigger"], string> = {
  cron: "On schedule",
  catch_up: "Ran late",
  manual_run_now: "Run now",
  on_done: "After a task",
};

/** What a schedule row says about itself: what needs a look wins over paused, paused over active. */
export function scheduleState(
  s: Pick<MobileScheduleSummary, "enabled" | "lastRunStatus">,
): { label: string; tone: ScheduleTone } {
  if (s.lastRunStatus === "running") return { label: "Running", tone: "active" };
  if (s.lastRunStatus === "needs_review") return { label: "Needs review", tone: "amber" };
  if (!s.enabled) return { label: "Paused", tone: "muted" };
  if (s.lastRunStatus === "failed") return { label: "Failed", tone: "red" };
  if (s.lastRunStatus === "timed_out") return { label: "Timed out", tone: "red" };
  return { label: "Active", tone: "green" };
}

export function agoFromEpoch(at: number | null | undefined): string {
  if (!at) return "";
  const mins = Math.floor((Date.now() - at) / 60_000);
  if (mins < 1) return "just now";
  if (mins < 60) return `${mins}m ago`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return `${hrs}h ago`;
  const days = Math.floor(hrs / 24);
  if (days < 14) return `${days}d ago`;
  return new Date(at).toLocaleDateString([], { month: "short", day: "numeric" });
}

/** "Today 9:00 AM", "Tomorrow 9:00 AM", "Fri 9:00 AM" or "Jan 3, 9:00 AM", in this phone's time. */
export function nextRunLabel(at: number | null | undefined): string {
  if (!at) return "No next run";
  if (at <= Date.now()) return "Due now";
  const when = new Date(at);
  const time = when.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
  const midnight = new Date();
  midnight.setHours(0, 0, 0, 0);
  const whenDay = new Date(at);
  whenDay.setHours(0, 0, 0, 0);
  const days = Math.round((whenDay.getTime() - midnight.getTime()) / 86_400_000);
  if (days === 0) return `Today ${time}`;
  if (days === 1) return `Tomorrow ${time}`;
  if (days < 7) return `${when.toLocaleDateString([], { weekday: "short" })} ${time}`;
  return `${when.toLocaleDateString([], { month: "short", day: "numeric" })}, ${time}`;
}

function durationLabel(ms: number | null): string {
  if (ms === null || ms < 0) return "";
  const secs = Math.round(ms / 1000);
  if (secs < 60) return `${secs}s`;
  const mins = Math.floor(secs / 60);
  if (mins < 60) return secs % 60 ? `${mins}m ${secs % 60}s` : `${mins}m`;
  return mins % 60 ? `${Math.floor(mins / 60)}h ${mins % 60}m` : `${Math.floor(mins / 60)}h`;
}

export function useToneColors(tone: ScheduleTone): { dot: string; ink: string; soft: string } {
  const { c } = useTheme();
  if (tone === "green") return { dot: c.green, ink: c.greenInk, soft: c.greenSoft };
  if (tone === "amber") return { dot: c.amber, ink: c.amberInk, soft: c.amberSoft };
  if (tone === "red") return { dot: c.red, ink: c.red, soft: c.redSoft };
  if (tone === "active") return { dot: c.text, ink: c.text, soft: c.accentSoft };
  return { dot: c.textMuted, ink: c.textSecondary, soft: c.accentSoft };
}

export function TonePill({ label, tone }: { label: string; tone: ScheduleTone }) {
  const colors = useToneColors(tone);
  return (
    <View style={[styles.pill, squircle(9), { backgroundColor: colors.soft }]}>
      <View style={[styles.pillDot, { backgroundColor: colors.dot }]} />
      <Text style={[styles.pillText, { color: colors.ink }]} numberOfLines={1}>
        {label}
      </Text>
    </View>
  );
}

/** True once `waiting` has lasted `ms`: an old or sleeping Mac never answers, so stop the skeleton. */
function useGaveUp(waiting: boolean, ms: number, attempt: number): boolean {
  const [gaveUp, setGaveUp] = useState(false);
  useEffect(() => {
    setGaveUp(false);
    if (!waiting) return;
    const timer = setTimeout(() => setGaveUp(true), ms);
    return () => clearTimeout(timer);
  }, [waiting, ms, attempt]);
  return gaveUp;
}

/**
 * One scheduled task: Run now, Active or Paused, its prompt, the guardrails it runs
 * under and every run with its findings and log. A full page; the caller owns the Modal.
 */
export function ScheduleDetailSheet({
  workdeskId,
  scheduleId,
  macId,
  onClose,
}: {
  workdeskId: string;
  scheduleId: string;
  macId?: string;
  onClose: () => void;
}) {
  const { c } = useTheme();
  const insets = useSafeAreaInsets();
  const key = `${workdeskId}|${scheduleId}`;
  const device = useLink((s) => (macId ? s.devices.find((d) => d.macId === macId) : undefined) ?? s.activeDevice);
  const online = useLink((s) => (macId ? s.devices.find((d) => d.macId === macId)?.online : undefined) ?? s.macOnline);
  const bucket = useLink(
    (s) => (macId ? s.devices.find((d) => d.macId === macId)?.scheduleDetails[key] : undefined) ?? s.scheduleDetails[key],
  );
  const listed = useLink(
    (s) =>
      ((macId ? s.devices.find((d) => d.macId === macId)?.schedulesByWorkdesk[workdeskId] : undefined) ??
        s.schedulesByWorkdesk[workdeskId])?.items.find((it) => it.id === scheduleId),
  );
  const detail: MobileScheduleDetail | null = bucket?.schedule ?? null;
  // The list is refreshed on every change, so it wins for the switch, the state and the next run.
  const summary: MobileScheduleSummary | null = listed ?? detail;
  const deviceName = device?.displayName ?? "your Mac";

  const [attempt, setAttempt] = useState(0);
  const [openRunId, setOpenRunId] = useState<string | null>(null);
  const [logRunId, setLogRunId] = useState<string | null>(null);
  const [wantEnabled, setWantEnabled] = useState<boolean | null>(null);
  const [starting, setStarting] = useState(false);

  // Also when the row moves on (a run started or ended), so the history keeps up with it.
  const lastRunAt = listed?.lastRunAt;
  const lastRunStatus = listed?.lastRunStatus;
  useEffect(() => {
    macLink().loadScheduleDetail(workdeskId, scheduleId, macId);
  }, [workdeskId, scheduleId, macId, online, attempt, lastRunAt, lastRunStatus]);

  const enabled = summary?.enabled ?? false;
  useEffect(() => {
    if (wantEnabled === null) return;
    if (wantEnabled === enabled) {
      setWantEnabled(null);
      return;
    }
    const timer = setTimeout(() => setWantEnabled(null), 6000);
    return () => clearTimeout(timer);
  }, [wantEnabled, enabled]);

  const runs = detail?.runs ?? EMPTY_RUNS;
  const running = summary?.lastRunStatus === "running" || runs.some((r) => r.status === "running");
  const newestRunId = runs[0]?.id;
  useEffect(() => {
    setStarting(false);
  }, [running, newestRunId]);
  useEffect(() => {
    if (!starting) return;
    const timer = setTimeout(() => setStarting(false), 6000);
    return () => clearTimeout(timer);
  }, [starting]);

  const gaveUp = useGaveUp(!detail, 9000, attempt);
  const shownEnabled = wantEnabled ?? enabled;
  const logRun = logRunId ? runs.find((r) => r.id === logRunId) ?? null : null;
  const autoPaused = !!summary && !summary.enabled && /^auto-paused/i.test(summary.pausedReason ?? "");

  const setEnabled = (next: boolean) => {
    void Haptics.selectionAsync();
    if (macLink().toggleSchedule(workdeskId, scheduleId, next, macId)) setWantEnabled(next);
  };

  const runNow = () => {
    void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
    if (macLink().runScheduleNow(workdeskId, scheduleId, macId)) setStarting(true);
  };

  const busy = running || starting;
  const canRun = !!summary && online && !busy;

  return (
    <View style={[StyleSheet.absoluteFill, { backgroundColor: c.bg, paddingTop: insets.top + 6 }]}>
      <View style={styles.header}>
        <Pressable
          onPress={() => {
            void Haptics.selectionAsync();
            onClose();
          }}
          hitSlop={10}
          style={({ pressed }) => ({ opacity: pressed ? 0.72 : 1 })}
          accessibilityRole="button"
          accessibilityLabel="Back to tasks board"
        >
          <GlassSurface radius={20} interactive style={styles.headerBtn}>
            <ChevronLeft size={20} color={c.text} />
          </GlassSurface>
        </Pressable>
        <View style={styles.headerCenter}>
          <Text style={[styles.headerTitle, { color: c.text }]} numberOfLines={1}>
            {summary?.title ?? "Scheduled task"}
          </Text>
          <Text style={[styles.headerSub, { color: c.textSecondary }]} numberOfLines={1}>
            Runs on {deviceName}
          </Text>
        </View>
        <View style={styles.headerBtn} />
      </View>

      <ScrollView
        style={{ flex: 1 }}
        contentContainerStyle={{
          paddingHorizontal: 18,
          paddingTop: 12,
          paddingBottom: Math.max(insets.bottom, 20) + 24,
          gap: 18,
        }}
        showsVerticalScrollIndicator={false}
      >
        {summary && (
          <>
            {/* When it runs */}
            <View style={{ gap: 7 }}>
              <Text style={[styles.cadence, { color: c.text }]}>{summary.cadenceLabel}</Text>
              <View style={styles.metaRow}>
                <TonePill {...scheduleState(summary)} />
                <Text style={[styles.metaText, { color: c.textSecondary }]}>
                  {summary.enabled
                    ? `Next: ${nextRunLabel(summary.nextRunAt)}`
                    : summary.lastRunAt
                      ? `Last run ${agoFromEpoch(summary.lastRunAt)}`
                      : "Has not run yet"}
                </Text>
              </View>
            </View>

            {/* Run now + Active / Paused */}
            <View style={styles.actionRow}>
              <Pressable
                onPress={runNow}
                disabled={!canRun}
                style={({ pressed }) => [
                  styles.runBtn,
                  squircle(22),
                  { backgroundColor: canRun ? c.accent : c.accentSoft, opacity: pressed ? 0.85 : 1 },
                ]}
                accessibilityRole="button"
                accessibilityState={{ disabled: !canRun, busy }}
                accessibilityLabel="Run now"
              >
                {busy ? (
                  <ActivityIndicator size="small" color={c.textSecondary} />
                ) : (
                  <Play
                    size={14}
                    color={canRun ? c.accentForeground : c.textMuted}
                    fill={canRun ? c.accentForeground : c.textMuted}
                  />
                )}
                <Text style={[styles.runBtnText, { color: canRun ? c.accentForeground : c.textSecondary }]}>
                  {running ? "Running" : starting ? "Starting..." : "Run now"}
                </Text>
              </Pressable>
              <View style={[styles.switchCard, squircle(22), { backgroundColor: c.surface, borderColor: c.borderSubtle }]}>
                <Text style={[styles.switchLabel, { color: c.text }]}>{shownEnabled ? "Active" : "Paused"}</Text>
                <Switch
                  value={shownEnabled}
                  disabled={!online}
                  onValueChange={setEnabled}
                  accessibilityLabel={shownEnabled ? "Schedule is active" : "Schedule is paused"}
                />
              </View>
            </View>

            {!online && (
              <Text style={[styles.note, { color: c.textSecondary }]}>
                {deviceName} is offline. Its schedules run when it is awake.
              </Text>
            )}

            {autoPaused && (
              <View style={[styles.banner, squircle(18), { backgroundColor: c.amberSoft }]}>
                <PauseCircle size={17} color={c.amberInk} style={{ marginTop: 1 }} />
                <View style={{ flex: 1, gap: 2 }}>
                  <Text style={[styles.bannerTitle, { color: c.text }]}>This schedule paused itself</Text>
                  <Text style={[styles.bannerBody, { color: c.textSecondary }]}>
                    {summary.pausedReason}. Switch it back to Active when it is ready to try again.
                  </Text>
                </View>
              </View>
            )}
          </>
        )}

        {detail && summary ? (
          <>
            <View style={{ gap: 8 }}>
              <Text style={[styles.section, { color: c.textSecondary }]}>Prompt</Text>
              <View style={[styles.card, squircle(20), { backgroundColor: c.surface, borderColor: c.borderSubtle }]}>
                <ExpandableContent fadeColor={c.surface} collapsedHeight={150}>
                  <Markdown text={detail.prompt} />
                </ExpandableContent>
              </View>
            </View>

            <Guardrails detail={detail} deviceName={deviceName} />

            <View style={{ gap: 8 }}>
              <Text style={[styles.section, { color: c.textSecondary }]}>
                Run history{runs.length > 0 ? ` · ${runs.length}` : ""}
              </Text>
              {runs.length === 0 ? (
                <View style={[styles.card, squircle(20), { backgroundColor: c.surface, borderColor: c.borderSubtle }]}>
                  <Text style={[styles.note, { color: c.textSecondary }]}>
                    No runs yet. Use Run now to try it.
                  </Text>
                </View>
              ) : (
                <View style={[styles.runList, squircle(20), { backgroundColor: c.surface, borderColor: c.borderSubtle }]}>
                  {runs.map((run, idx) => (
                    <RunRow
                      key={run.id}
                      run={run}
                      first={idx === 0}
                      open={openRunId === run.id}
                      onToggle={() => {
                        void Haptics.selectionAsync();
                        setOpenRunId((cur) => (cur === run.id ? null : run.id));
                      }}
                      onOpenLog={() => {
                        void Haptics.selectionAsync();
                        setLogRunId(run.id);
                      }}
                    />
                  ))}
                </View>
              )}
            </View>
          </>
        ) : gaveUp || !online ? (
          <View style={[styles.card, squircle(20), { backgroundColor: c.surface, borderColor: c.borderSubtle, gap: 10 }]}>
            <Text style={[styles.note, { color: c.textSecondary }]}>
              {online
                ? "The details did not arrive. The schedule may have been deleted, or the Mac needs an update."
                : `The prompt and run history load when ${deviceName} is back online.`}
            </Text>
            {online && (
              <Pressable
                onPress={() => {
                  void Haptics.selectionAsync();
                  setAttempt((n) => n + 1);
                }}
                hitSlop={8}
                style={({ pressed }) => [
                  styles.smallBtn,
                  squircle(13),
                  { backgroundColor: c.accentSoft, opacity: pressed ? 0.75 : 1 },
                ]}
                accessibilityRole="button"
              >
                <Text style={[styles.smallBtnText, { color: c.text }]}>Try again</Text>
              </Pressable>
            )}
          </View>
        ) : (
          <View style={{ gap: 14 }}>
            <ShimmerBox width="100%" height={110} radius={20} />
            <ShimmerBox width="100%" height={84} radius={20} />
            <ShimmerBox width="100%" height={150} radius={20} />
          </View>
        )}
      </ScrollView>

      {logRun && (
        <RunLogViewer
          workdeskId={workdeskId}
          scheduleId={scheduleId}
          macId={macId}
          run={logRun}
          onClose={() => setLogRunId(null)}
        />
      )}
    </View>
  );
}

function Guardrails({ detail, deviceName }: { detail: MobileScheduleDetail; deviceName: string }) {
  const { c } = useTheme();
  const failures = detail.maxConsecutiveFailures;
  const chips: Array<{ icon: LucideIcon; label: string }> = [
    { icon: Monitor, label: `Runs on ${deviceName}` },
    { icon: SquareTerminal, label: "Fresh session" },
    { icon: FolderGit2, label: detail.workspaceMode === "worktree" ? "Isolated worktree" : "Read-only" },
    {
      icon: ShieldCheck,
      label:
        detail.permissionProfile === "full_access"
          ? "Full access"
          : detail.permissionProfile === "edit_in_worktree"
            ? "Edit in worktree"
            : "Read-only & report",
    },
    {
      icon: PauseCircle,
      label: failures === 1 ? "Auto-pause after 1 failure" : `Auto-pause after ${failures} failures in a row`,
    },
    {
      icon: LayoutList,
      label: detail.boardRule === "always_post" ? "Always posts to the board" : "Quiet unless findings",
    },
  ];
  return (
    <View style={{ gap: 8 }}>
      <Text style={[styles.section, { color: c.textSecondary }]}>Guardrails</Text>
      <View style={styles.chipWrap}>
        {chips.map(({ icon: Icon, label }) => (
          <View
            key={label}
            style={[styles.chip, squircle(12), { backgroundColor: c.surface, borderColor: c.borderSubtle }]}
          >
            <Icon size={13} color={c.textMuted} />
            <Text style={[styles.chipText, { color: c.text }]} numberOfLines={1}>
              {label}
            </Text>
          </View>
        ))}
      </View>
    </View>
  );
}

const RunRow = memo(function RunRow({
  run,
  first,
  open,
  onToggle,
  onOpenLog,
}: {
  run: MobileScheduleRun;
  first: boolean;
  open: boolean;
  onToggle: () => void;
  onOpenLog: () => void;
}) {
  const { c } = useTheme();
  const status = RUN_STATUS[run.status] ?? { label: "Unknown", tone: "muted" as const };
  const duration = durationLabel(run.durationMs);
  const findings = run.findings ?? [];
  const empty = !run.summary && !run.preflightReason && findings.length === 0 && !run.diffRef;
  return (
    <View style={!first && { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: c.borderSubtle }}>
      <Pressable
        onPress={onToggle}
        style={({ pressed }) => [styles.runRow, { backgroundColor: pressed ? c.surfaceHover : "transparent" }]}
        accessibilityRole="button"
        accessibilityState={{ expanded: open }}
        accessibilityLabel={`${status.label}, ${RUN_TRIGGER[run.trigger]}, ${agoFromEpoch(run.startedAt)}`}
      >
        <View style={{ flex: 1, gap: 6 }}>
          <View style={styles.metaRow}>
            <TonePill label={status.label} tone={status.tone} />
            <Text style={[styles.runTrigger, { color: c.textSecondary }]}>{RUN_TRIGGER[run.trigger]}</Text>
          </View>
          {!open && !!(run.summary ?? run.preflightReason) && (
            <Text style={[styles.runPreview, { color: c.textSecondary }]} numberOfLines={1}>
              {run.summary ?? run.preflightReason}
            </Text>
          )}
        </View>
        <View style={{ alignItems: "flex-end", gap: 3 }}>
          <Text style={[styles.runTime, { color: c.textSecondary }]}>{agoFromEpoch(run.startedAt)}</Text>
          {!!duration && <Text style={[styles.runTime, { color: c.textMuted }]}>{duration}</Text>}
        </View>
        {open ? <ChevronDown size={15} color={c.textMuted} /> : <ChevronRight size={15} color={c.textMuted} />}
      </Pressable>

      {open && (
        <View style={styles.runBody}>
          <Text style={[styles.runTime, { color: c.textMuted }]}>
            {new Date(run.startedAt).toLocaleString([], {
              weekday: "short",
              month: "short",
              day: "numeric",
              hour: "numeric",
              minute: "2-digit",
            })}
            {run.ranLateFrom
              ? ` · was due ${new Date(run.ranLateFrom).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}`
              : ""}
          </Text>
          {!!run.preflightReason && (
            <Text style={[styles.note, { color: c.textSecondary }]}>{run.preflightReason}</Text>
          )}
          {!!run.summary && <Markdown text={run.summary} />}
          {findings.length > 0 && (
            <View style={{ gap: 6 }}>
              <Text style={[styles.section, { color: c.textSecondary }]}>Findings</Text>
              {findings.map((finding, idx) => (
                <View key={idx} style={styles.findingRow}>
                  <View style={[styles.findingDot, { backgroundColor: c.amber }]} />
                  <Text selectable style={[styles.findingText, { color: c.text }]}>
                    {finding}
                  </Text>
                </View>
              ))}
            </View>
          )}
          {!!run.diffRef && (
            <View style={{ gap: 5 }}>
              <Text style={[styles.section, { color: c.textSecondary }]}>Changes</Text>
              <View style={[styles.diffChip, squircle(11), { backgroundColor: c.codeBg }]}>
                <FolderGit2 size={13} color={c.textMuted} />
                <Text selectable style={[styles.diffText, { color: c.text }]}>
                  {run.diffRef}
                </Text>
              </View>
            </View>
          )}
          {empty && (
            <Text style={[styles.note, { color: c.textSecondary }]}>
              {run.status === "running" ? "Still working. The report lands here when it ends." : "This run left no report."}
            </Text>
          )}
          {run.hasLog && (
            <Pressable
              onPress={onOpenLog}
              hitSlop={6}
              style={({ pressed }) => [
                styles.smallBtn,
                squircle(13),
                { backgroundColor: c.accentSoft, opacity: pressed ? 0.75 : 1 },
              ]}
              accessibilityRole="button"
            >
              <FileText size={14} color={c.text} />
              <Text style={[styles.smallBtnText, { color: c.text }]}>View full log</Text>
            </Pressable>
          )}
        </View>
      )}
    </View>
  );
});

// Terminal colour and cursor codes, which a plain monospace view would print as junk.
// eslint-disable-next-line no-control-regex
const ANSI = /\u001b(?:\[[0-?]*[ -/]*[@-~]|\][^\u0007\u001b]*(?:\u0007|\u001b\\)|[@-Z\\-_])/g;
const LOG_CHUNK_LINES = 40;

/** One long Text goes blank on iOS past a certain height, so the log is a list of short blocks. */
function logChunks(log: string): string[] {
  const lines = log.replace(ANSI, "").replace(/\r\n?/g, "\n").split("\n");
  const out: string[] = [];
  for (let i = 0; i < lines.length; i += LOG_CHUNK_LINES) out.push(lines.slice(i, i + LOG_CHUNK_LINES).join("\n"));
  return out;
}

function RunLogViewer({
  workdeskId,
  scheduleId,
  macId,
  run,
  onClose,
}: {
  workdeskId: string;
  scheduleId: string;
  macId?: string;
  run: MobileScheduleRun;
  onClose: () => void;
}) {
  const { c } = useTheme();
  const insets = useSafeAreaInsets();
  const key = `${workdeskId}|${scheduleId}|${run.id}`;
  const bucket = useLink(
    (s) => (macId ? s.devices.find((d) => d.macId === macId)?.scheduleLogs[key] : undefined) ?? s.scheduleLogs[key],
  );
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    macLink().loadScheduleLog(workdeskId, scheduleId, run.id, macId);
  }, [workdeskId, scheduleId, run.id, macId, attempt]);

  const log = bucket?.log ?? null;
  const chunks = useMemo(() => (log ? logChunks(log) : []), [log]);
  const gaveUp = useGaveUp(log === null, 9000, attempt);
  const status = RUN_STATUS[run.status];

  return (
    <Modal visible transparent animationType="slide" onRequestClose={onClose}>
      <View style={[styles.logScreen, { backgroundColor: c.bg, paddingTop: insets.top + 6 }]}>
        <View style={styles.header}>
          <View style={styles.headerBtn} />
          <View style={styles.headerCenter}>
            <Text style={[styles.headerTitle, { color: c.text }]}>Run log</Text>
            <Text style={[styles.headerSub, { color: c.textSecondary }]} numberOfLines={1}>
              {status?.label ?? "Run"} · {agoFromEpoch(run.startedAt)}
            </Text>
          </View>
          <Pressable
            onPress={() => {
              void Haptics.selectionAsync();
              onClose();
            }}
            hitSlop={10}
            style={({ pressed }) => ({ opacity: pressed ? 0.72 : 1 })}
            accessibilityRole="button"
            accessibilityLabel="Close log"
          >
            <GlassSurface radius={20} interactive style={styles.headerBtn}>
              <X size={18} color={c.text} />
            </GlassSurface>
          </Pressable>
        </View>
        {log === null ? (
          <View style={styles.logCenter}>
            {gaveUp ? (
              <>
                <Text style={[styles.note, { color: c.textSecondary, textAlign: "center" }]}>
                  The log did not arrive. Check that the Mac is awake.
                </Text>
                <Pressable
                  onPress={() => {
                    void Haptics.selectionAsync();
                    setAttempt((n) => n + 1);
                  }}
                  hitSlop={8}
                  style={[styles.smallBtn, squircle(13), { backgroundColor: c.accentSoft, alignSelf: "center" }]}
                  accessibilityRole="button"
                >
                  <Text style={[styles.smallBtnText, { color: c.text }]}>Try again</Text>
                </Pressable>
              </>
            ) : (
              <ActivityIndicator color={c.textSecondary} />
            )}
          </View>
        ) : (
          <FlatList
            style={[styles.logCard, squircle(20), { backgroundColor: c.codeBg, borderColor: c.borderSubtle }]}
            contentContainerStyle={{ padding: 14, paddingBottom: Math.max(insets.bottom, 14) + 14 }}
            data={chunks}
            keyExtractor={(_, idx) => String(idx)}
            initialNumToRender={4}
            ListHeaderComponent={
              bucket?.truncated ? (
                <Text style={[styles.logNote, { color: c.textSecondary }]}>
                  This log is long, so only the end of it is shown. The full log is on the Mac.
                </Text>
              ) : undefined
            }
            ListEmptyComponent={<Text style={[styles.note, { color: c.textSecondary }]}>This log is empty.</Text>}
            renderItem={({ item }) => (
              <Text selectable style={[styles.logText, { color: c.text }]}>
                {item}
              </Text>
            )}
          />
        )}
      </View>
    </Modal>
  );
}

/** The verifier's mark: a check when it passed, a warning when it did not. */
export function ProofIcon({ passed, size = 15 }: { passed: boolean; size?: number }) {
  const { c } = useTheme();
  return passed ? <CheckCircle2 size={size} color={c.green} /> : <AlertTriangle size={size} color={c.amber} />;
}

const styles = StyleSheet.create({
  header: { flexDirection: "row", alignItems: "center", gap: 10, paddingHorizontal: 16, paddingBottom: 8 },
  headerBtn: { width: 42, height: 42, alignItems: "center", justifyContent: "center" },
  headerCenter: { flex: 1, alignItems: "center", gap: 1 },
  headerTitle: { fontSize: 16, fontWeight: "700", letterSpacing: -0.25 },
  headerSub: { fontSize: 12.5, fontWeight: "500" },
  cadence: { fontSize: 24, fontWeight: "700", lineHeight: 29, letterSpacing: -0.5 },
  metaRow: { flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: 8 },
  metaText: { fontSize: 13.5, fontWeight: "500" },
  pill: { flexDirection: "row", alignItems: "center", gap: 5, paddingHorizontal: 8, paddingVertical: 4 },
  pillDot: { width: 6, height: 6, borderRadius: 3 },
  pillText: { fontSize: 12, fontWeight: "600" },
  actionRow: { flexDirection: "row", alignItems: "center", gap: 10 },
  runBtn: { flex: 1, height: 46, flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 8 },
  runBtnText: { fontSize: 15.5, fontWeight: "700", letterSpacing: -0.2 },
  switchCard: {
    height: 46,
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    paddingLeft: 16,
    paddingRight: 10,
    borderWidth: StyleSheet.hairlineWidth,
  },
  switchLabel: { fontSize: 14.5, fontWeight: "600", minWidth: 50 },
  note: { fontSize: 13.5, lineHeight: 19 },
  banner: { flexDirection: "row", gap: 10, padding: 14 },
  bannerTitle: { fontSize: 14.5, fontWeight: "600" },
  bannerBody: { fontSize: 13, lineHeight: 18 },
  section: { fontSize: 13.5, fontWeight: "600", letterSpacing: -0.1 },
  card: { padding: 14, borderWidth: StyleSheet.hairlineWidth },
  chipWrap: { flexDirection: "row", flexWrap: "wrap", gap: 7 },
  chip: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    maxWidth: "100%",
    paddingHorizontal: 10,
    paddingVertical: 7,
    borderWidth: StyleSheet.hairlineWidth,
  },
  chipText: { fontSize: 13, fontWeight: "500", flexShrink: 1 },
  runList: { overflow: "hidden", borderWidth: StyleSheet.hairlineWidth },
  runRow: { flexDirection: "row", alignItems: "center", gap: 10, paddingHorizontal: 14, paddingVertical: 12 },
  runTrigger: { fontSize: 12.5, fontWeight: "500" },
  runPreview: { fontSize: 13, lineHeight: 18 },
  runTime: { fontSize: 12, fontWeight: "500" },
  runBody: { paddingHorizontal: 14, paddingBottom: 14, gap: 11 },
  findingRow: { flexDirection: "row", gap: 9 },
  findingDot: { width: 6, height: 6, borderRadius: 3, marginTop: 7 },
  findingText: { flex: 1, fontSize: 14, lineHeight: 20 },
  diffChip: { flexDirection: "row", alignItems: "flex-start", gap: 7, paddingHorizontal: 10, paddingVertical: 8 },
  diffText: { flex: 1, fontFamily: type.mono, fontSize: 12, lineHeight: 17 },
  smallBtn: {
    alignSelf: "flex-start",
    flexDirection: "row",
    alignItems: "center",
    gap: 7,
    paddingHorizontal: 13,
    paddingVertical: 9,
  },
  smallBtnText: { fontSize: 13.5, fontWeight: "600" },
  logScreen: { flex: 1 },
  logCenter: { flex: 1, alignItems: "center", justifyContent: "center", gap: 14, padding: 32 },
  logCard: { flex: 1, marginHorizontal: 14, marginBottom: 14, borderWidth: StyleSheet.hairlineWidth },
  logNote: { fontSize: 12.5, lineHeight: 17, paddingBottom: 12 },
  logText: { fontFamily: type.mono, fontSize: 11.5, lineHeight: 16.5 },
});
