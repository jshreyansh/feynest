import * as Haptics from "expo-haptics";
import {
  ArrowUp,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  CalendarClock,
  Circle,
  CornerDownRight,
  ExternalLink,
  FileCode2,
  MessageCircle,
  MessageSquare,
  MoreHorizontal,
  Play,
  RefreshCw,
  RotateCcw,
  ScanFace,
  Search,
  SquareTerminal,
  X,
} from "lucide-react-native";
import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ActivityIndicator,
  FlatList,
  KeyboardAvoidingView,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  useWindowDimensions,
  View,
  type NativeScrollEvent,
  type NativeSyntheticEvent,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { LOOKS_GOOD } from "../../../../../shared/mobile-protocol";
import type {
  MobileArtifactSummary,
  MobileAsk,
  MobileScheduleSummary,
  MobileTaskDetail,
  MobileTaskSummary,
  MobileTaskThenClause,
  MobileThread,
  MobileWorkdesk,
} from "../../../../../shared/mobile-protocol";
import { macLink, useLink } from "../../link/app";
import { RISK_LABEL } from "../../link/words";
import { ExpandableContent } from "../ChatMotion";
import { EdgeFade } from "../EdgeFade";
import { BAR_EDGE, BAR_HEIGHT, barBottom } from "../FloatingBottomNav";
import { GlassSurface, squircle } from "../Glass";
import { Markdown } from "../Markdown";
import { Notice } from "../Notice";
import { TaskDetailSkeleton, TasksSkeleton } from "../Skeleton";
import { alpha, type, useTheme } from "../theme";
import { useOnWallpaper } from "../wallpaper";
import { useKeyboardOpen } from "../useKeyboardOpen";
import { agoFromEpoch, nextRunLabel, ProofIcon, scheduleState, TonePill } from "./ScheduleDetailSheet";
import { resolveTaskRequest } from "./taskRequestModel";

export type TaskCategory = "all" | "needs" | "working" | "next" | "later" | "done" | "dropped";

/** A schedule on the board; the scoped ones also say which Mac and workdesk they live on. */
export type BoardSchedule = MobileScheduleSummary & { macId?: string; deviceName?: string; workdeskName?: string };

const EMPTY_ARTIFACTS: readonly MobileArtifactSummary[] = [];

const CATEGORY_LABELS: Record<TaskCategory, string> = {
  all: "All tasks",
  needs: "Needs you",
  working: "Working",
  next: "Next",
  later: "Later",
  done: "Done",
  dropped: "Dropped",
};

export function categoryOfTask(task: Pick<MobileTaskSummary, "column" | "openRequests">): Exclude<TaskCategory, "all"> {
  if (task.column === "needs" || task.openRequests > 0) return "needs";
  if (task.column === "working") return "working";
  if (task.column === "later") return "later";
  if (task.column === "done") return "done";
  if (task.column === "dropped") return "dropped";
  return "next";
}

function relativeTime(iso?: string): string {
  if (!iso) return "";
  const ms = Date.now() - Date.parse(iso);
  if (!Number.isFinite(ms) || ms < 0) return "now";
  const mins = Math.floor(ms / 60_000);
  if (mins < 1) return "now";
  if (mins < 60) return `${mins}m`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return `${hrs}h`;
  const days = Math.floor(hrs / 24);
  if (days < 14) return `${days}d`;
  return new Date(iso).toLocaleDateString([], { month: "short", day: "numeric" });
}

function updatedAgo(iso?: string): string {
  if (!iso) return "";
  const ms = Date.now() - Date.parse(iso);
  if (!Number.isFinite(ms) || ms < 0) return "Updated just now";
  const mins = Math.floor(ms / 60_000);
  if (mins < 1) return "Updated just now";
  if (mins < 60) return `Updated ${mins} min ago`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return `Updated ${hrs} hr ago`;
  const days = Math.floor(hrs / 24);
  return `Updated ${days} ${days === 1 ? "day" : "days"} ago`;
}

function statusMeta(task: Pick<MobileTaskSummary, "column" | "openRequests">): {
  label: string;
  tone: "amber" | "green" | "active" | "muted";
} {
  if (task.column === "needs" || task.openRequests > 0) return { label: "Needs you", tone: "amber" };
  if (task.column === "working") return { label: "Working", tone: "active" };
  if (task.column === "later") return { label: "Later", tone: "muted" };
  if (task.column === "done") return { label: "Done", tone: "green" };
  if (task.column === "dropped") return { label: "Dropped", tone: "muted" };
  return { label: "Next", tone: "muted" };
}

// ── Grouped Tasks Board (Claude Duet-style) ─────────────────────────────────

export function TasksBoardView({
  workdeskId,
  scope: controlledScope,
  onScopeChange,
  hideScopeToolbar = false,
  bottomNavReserve = 0,
  onSelectTask,
  onSelectArtifact,
  onSelectSchedule,
}: {
  workdeskId: string;
  scope?: string;
  onScopeChange?: (next: string) => void;
  hideScopeToolbar?: boolean;
  bottomNavReserve?: number;
  onSelectTask: (task: MobileTaskSummary, category: TaskCategory) => void;
  onSelectArtifact?: (artifact: MobileArtifactSummary) => void;
  onSelectSchedule?: (schedule: BoardSchedule) => void;
}) {
  const { c } = useTheme();
  const onWallpaper = useOnWallpaper();
  const insets = useSafeAreaInsets();
  const keyboardOpen = useKeyboardOpen();
  // The add bar sits above the floating nav, or right on the keyboard while typing.
  const addBarBottom = keyboardOpen ? 8 : barBottom(insets.bottom) + bottomNavReserve;
  const workdesks = useLink((s) => s.workdesks);
  const devices = useLink((s) => s.devices);
  const hubScope = useLink((s) => s.hubScope);
  const tasksByWorkdesk = useLink((s) => s.tasksByWorkdesk);
  const artifactsByWorkdesk = useLink((s) => s.artifactsByWorkdesk);
  const schedulesByWorkdesk = useLink((s) => s.schedulesByWorkdesk);
  const macOnline = useLink((s) => s.macOnline);

  const [localScope, setLocalScope] = useState<string>(workdeskId);
  const scope = controlledScope ?? localScope;
  const setScope = useCallback(
    (next: string) => {
      if (onScopeChange) onScopeChange(next);
      else setLocalScope(next);
    },
    [onScopeChange],
  );
  const [scopeMenuOpen, setScopeMenuOpen] = useState(false);
  const [searchOpen, setSearchOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [needsOpen, setNeedsOpen] = useState(true);
  const [workingOpen, setWorkingOpen] = useState(true);
  const [nextOpen, setNextOpen] = useState(true);
  const [laterOpen, setLaterOpen] = useState(true);
  const [scheduledOpen, setScheduledOpen] = useState(true);
  const [doneOpen, setDoneOpen] = useState(false);
  const [droppedOpen, setDroppedOpen] = useState(false);
  const [newTaskTitle, setNewTaskTitle] = useState("");

  useEffect(() => {
    if (!onScopeChange) setLocalScope(workdeskId);
  }, [workdeskId, onScopeChange]);

  const loadBoard = useCallback(() => {
    if (hideScopeToolbar) {
      macLink().loadScopeTasks();
      macLink().loadScopeSchedules();
    } else if (scope === "all") {
      macLink().loadAllTasks();
      macLink().loadAllSchedules();
    } else {
      macLink().loadTasks(scope);
      macLink().loadSchedules(scope);
    }
  }, [hideScopeToolbar, scope]);

  useEffect(() => {
    loadBoard();
    if (!hideScopeToolbar && scope !== "all") macLink().loadArtifacts(scope);
  }, [loadBoard, hideScopeToolbar, scope, hubScope]);

  const activeWorkdesk = useMemo(
    () => workdesks.find((w) => w.workdeskId === (scope === "all" ? workdeskId : scope)) ?? workdesks[0] ?? null,
    [workdesks, scope, workdeskId],
  );

  const { items, loaded } = useMemo(() => {
    if (hideScopeToolbar) {
      return macLink().scopedTasks();
    }
    if (scope === "all") {
      const all: MobileTaskSummary[] = [];
      let anyLoaded = false;
      for (const wd of workdesks) {
        const b = tasksByWorkdesk[wd.workdeskId];
        if (b?.loaded) anyLoaded = true;
        if (b?.items) all.push(...b.items);
      }
      return { items: all, loaded: anyLoaded };
    }
    const bucket = tasksByWorkdesk[scope];
    return { items: bucket?.items ?? [], loaded: !!bucket?.loaded };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [hideScopeToolbar, scope, workdesks, tasksByWorkdesk, devices, hubScope]);

  const schedules = useMemo<{ items: BoardSchedule[]; loaded: boolean }>(() => {
    if (hideScopeToolbar) return macLink().scopedSchedules();
    if (scope !== "all") {
      const bucket = schedulesByWorkdesk[scope];
      return { items: bucket ? [...bucket.items] : [], loaded: !!bucket?.loaded };
    }
    const all: BoardSchedule[] = [];
    let anyLoaded = false;
    for (const wd of workdesks) {
      const bucket = schedulesByWorkdesk[wd.workdeskId];
      if (bucket?.loaded) anyLoaded = true;
      for (const it of bucket?.items ?? []) all.push({ ...it, workdeskName: wd.name });
    }
    return { items: all, loaded: anyLoaded };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [hideScopeToolbar, scope, workdesks, schedulesByWorkdesk, devices, hubScope]);

  // What needs a look first, then whatever runs soonest; paused ones last.
  const shownSchedules = useMemo(() => {
    const q = query.trim().toLowerCase();
    const rank = (s: BoardSchedule) =>
      s.lastRunStatus === "needs_review" ? 0 : s.lastRunStatus === "running" ? 1 : s.enabled ? 2 : 3;
    return schedules.items
      .filter(
        (s) =>
          !q ||
          s.title.toLowerCase().includes(q) ||
          s.cadenceLabel.toLowerCase().includes(q) ||
          (s.folderName?.toLowerCase().includes(q) ?? false),
      )
      .sort((a, b) => rank(a) - rank(b) || (a.nextRunAt ?? Infinity) - (b.nextRunAt ?? Infinity) || a.title.localeCompare(b.title));
  }, [schedules, query]);

  // Say where a schedule lives only when the board shows more than one place.
  const { manyMacs, manyWorkdesks } = useMemo(() => {
    if (!hideScopeToolbar) return { manyMacs: false, manyWorkdesks: scope === "all" && workdesks.length > 1 };
    const pairs = Object.keys(hubScope).filter((k) => hubScope[k]);
    return {
      manyMacs: new Set(schedules.items.map((s) => s.macId)).size > 1,
      manyWorkdesks: pairs.length > 1,
    };
  }, [hideScopeToolbar, scope, workdesks, hubScope, schedules]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return items;
    return items.filter(
      (t) =>
        t.title.toLowerCase().includes(q) ||
        (t.bodyPreview?.toLowerCase().includes(q) ?? false) ||
        `t-${t.n}`.includes(q),
    );
  }, [items, query]);

  const groups = useMemo(() => {
    const needs: MobileTaskSummary[] = [];
    const working: MobileTaskSummary[] = [];
    const next: MobileTaskSummary[] = [];
    const later: MobileTaskSummary[] = [];
    const done: MobileTaskSummary[] = [];
    const dropped: MobileTaskSummary[] = [];
    for (const t of filtered) {
      const cat = categoryOfTask(t);
      if (cat === "needs") needs.push(t);
      else if (cat === "working") working.push(t);
      else if (cat === "next") next.push(t);
      else if (cat === "later") later.push(t);
      else if (cat === "done") done.push(t);
      else dropped.push(t);
    }
    return { needs, working, next, later, done, dropped };
  }, [filtered]);

  const handleCreate = () => {
    const title = newTaskTitle.trim();
    if (!title) return;
    const targetWd = scope === "all" ? workdeskId : scope;
    void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
    if (macLink().createTask(targetWd, title)) {
      setNewTaskTitle("");
    }
  };

  const handleQuickStart = (task: MobileTaskSummary & { macId?: string }) => {
    void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
    macLink().startTask(task.workdeskId, task.id, undefined, task.macId);
  };

  const scopeLabel =
    scope === "all"
      ? "All workdesks"
      : workdesks.find((w) => w.workdeskId === scope)?.name ?? "This workdesk";

  const scheduledSection =
    shownSchedules.length > 0 ? (
      <TaskSection
        title="Scheduled"
        count={shownSchedules.length}
        open={scheduledOpen}
        onToggle={() => setScheduledOpen((v) => !v)}
      >
        {shownSchedules.map((s) => (
          <ScheduleBoardRow
            key={`${s.macId ?? ""}|${s.workdeskId}|${s.id}`}
            schedule={s}
            place={[manyMacs ? s.deviceName : undefined, manyWorkdesks ? s.workdeskName : undefined]
              .filter(Boolean)
              .join(" · ")}
            onPress={() => onSelectSchedule?.(s)}
          />
        ))}
      </TaskSection>
    ) : null;

  return (
    <View style={{ flex: 1 }}>
      {/* Filter & Search sub-header (when unified bottom-tray Scope is in the header, keep only compact Search + Refresh) */}
      <View style={styles.boardToolbar}>
        {hideScopeToolbar ? (
          <View
            style={[
              styles.inlineSearchBox,
              squircle(12),
              { backgroundColor: onWallpaper ? alpha(c.bg, 0.72) : c.surface, borderColor: c.borderSubtle },
            ]}
          >
            <Search size={14} color={c.textMuted} />
            <TextInput
              value={query}
              onChangeText={setQuery}
              placeholder="Search tasks..."
              placeholderTextColor={c.textMuted}
              style={[styles.searchInput, { color: c.text }]}
              returnKeyType="search"
            />
            {query.length > 0 && (
              <Pressable onPress={() => setQuery("")} hitSlop={8}>
                <X size={14} color={c.textMuted} />
              </Pressable>
            )}
          </View>
        ) : (
          <Pressable
            onPress={() => {
              void Haptics.selectionAsync();
              setScopeMenuOpen((v) => !v);
            }}
            style={({ pressed }) => [styles.scopeBtn, { opacity: pressed ? 0.72 : 1 }]}
          >
            <Text style={[styles.scopeBtnText, { color: c.text }]} numberOfLines={1}>
              {scopeLabel}
            </Text>
            <ChevronDown size={15} color={c.textSecondary} />
          </Pressable>
        )}

        <View style={styles.rowGap}>
          {!hideScopeToolbar && (
            <Pressable
              onPress={() => {
                void Haptics.selectionAsync();
                setSearchOpen((v) => !v);
                if (searchOpen) setQuery("");
              }}
              hitSlop={8}
              style={[styles.toolIconBtn, squircle(12), { backgroundColor: searchOpen ? c.accentSoft : "transparent" }]}
            >
              <Search size={17} color={searchOpen ? c.text : c.textSecondary} />
            </Pressable>
          )}
          <Pressable
            onPress={() => {
              void Haptics.selectionAsync();
              loadBoard();
            }}
            hitSlop={8}
            style={[
              styles.toolIconBtn,
              squircle(12),
              onWallpaper && {
                backgroundColor: alpha(c.bg, 0.72),
                borderWidth: StyleSheet.hairlineWidth,
                borderColor: c.borderSubtle,
              },
            ]}
          >
            <RefreshCw size={16} color={c.textSecondary} />
          </Pressable>
        </View>
      </View>

      {/* Legacy workdesk scope dropdown (only when used standalone outside WorkdeskHubSheet) */}
      {!hideScopeToolbar && scopeMenuOpen && (
        <View style={styles.scopeMenuAnchor}>
          <GlassSurface radius={18} effect="regular" style={[styles.popoverMenu, { borderColor: c.border }]}>
            <Pressable
              onPress={() => {
                void Haptics.selectionAsync();
                setScope("all");
                setScopeMenuOpen(false);
              }}
              style={({ pressed }) => [styles.popoverRow, { opacity: pressed ? 0.7 : 1 }]}
            >
              <Text style={[styles.popoverLabel, { color: c.text }]}>All workdesks</Text>
              {scope === "all" && <Check size={15} color={c.text} />}
            </Pressable>
            {workdesks.map((wd) => (
              <Pressable
                key={wd.workdeskId}
                onPress={() => {
                  void Haptics.selectionAsync();
                  setScope(wd.workdeskId);
                  setScopeMenuOpen(false);
                }}
                style={({ pressed }) => [
                  styles.popoverRow,
                  { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: c.borderSubtle, opacity: pressed ? 0.7 : 1 },
                ]}
              >
                <Text style={[styles.popoverLabel, { color: c.text }]} numberOfLines={1}>
                  {wd.name}
                </Text>
                {scope === wd.workdeskId && <Check size={15} color={c.text} />}
              </Pressable>
            ))}
          </GlassSurface>
        </View>
      )}

      {/* Search bar */}
      {searchOpen && (
        <View style={[styles.searchBox, squircle(14), { backgroundColor: c.surface, borderColor: c.borderSubtle }]}>
          <Search size={15} color={c.textMuted} />
          <TextInput
            value={query}
            onChangeText={setQuery}
            placeholder="Filter tasks..."
            placeholderTextColor={c.textMuted}
            style={[styles.searchInput, { color: c.text }]}
            autoFocus
            returnKeyType="search"
          />
          {query.length > 0 && (
            <Pressable onPress={() => setQuery("")} hitSlop={8}>
              <X size={15} color={c.textMuted} />
            </Pressable>
          )}
        </View>
      )}

      <ScrollView
        style={{ flex: 1 }}
        contentContainerStyle={{ paddingHorizontal: 16, paddingTop: 6, paddingBottom: addBarBottom + BAR_HEIGHT + 24, gap: 18 }}
        showsVerticalScrollIndicator={false}
        keyboardShouldPersistTaps="handled"
      >
        {!loaded ? (
          macOnline ? (
            <TasksSkeleton />
          ) : (
            <BoardEmpty title="Mac is away" body="Connect your Mac to load this workdesk's task board." />
          )
        ) : filtered.length === 0 && shownSchedules.length > 0 ? null : filtered.length === 0 ? (
          <BoardEmpty
            title={query ? "No matching tasks" : "No tasks yet"}
            body={query ? "Try a different search term." : "Add a task below to start directing your agents."}
          />
        ) : (
          <>
            {/* Needs you */}
            {groups.needs.length > 0 && (
              <TaskSection
                title="Needs you"
                count={groups.needs.length}
                open={needsOpen}
                onToggle={() => setNeedsOpen((v) => !v)}
              >
                {groups.needs.map((task, idx) => (
                  <TaskBoardRow
                    key={task.id}
                    task={task}
                    artifacts={idx === 0 ? (artifactsByWorkdesk[task.workdeskId]?.items ?? []).slice(0, 3) : undefined}
                    onPress={() => onSelectTask(task, "needs")}
                    onSelectArtifact={onSelectArtifact}
                  />
                ))}
              </TaskSection>
            )}

            {/* Working */}
            {groups.working.length > 0 && (
              <TaskSection
                title="Working"
                count={groups.working.length}
                open={workingOpen}
                onToggle={() => setWorkingOpen((v) => !v)}
              >
                {groups.working.map((task, idx) => (
                  <TaskBoardRow
                    key={task.id}
                    task={task}
                    artifacts={
                      groups.needs.length === 0 && idx === 0
                        ? (artifactsByWorkdesk[task.workdeskId]?.items ?? []).slice(0, 3)
                        : undefined
                    }
                    onPress={() => onSelectTask(task, "working")}
                    onSelectArtifact={onSelectArtifact}
                  />
                ))}
              </TaskSection>
            )}

            {/* Next */}
            {groups.next.length > 0 && (
              <TaskSection
                title="Next"
                count={groups.next.length}
                open={nextOpen}
                onToggle={() => setNextOpen((v) => !v)}
              >
                {groups.next.map((task) => (
                  <TaskBoardRow
                    key={task.id}
                    task={task}
                    showStart
                    onStart={() => handleQuickStart(task)}
                    onPress={() => onSelectTask(task, "next")}
                  />
                ))}
              </TaskSection>
            )}

            {/* Later */}
            {groups.later.length > 0 && (
              <TaskSection
                title="Later"
                count={groups.later.length}
                open={laterOpen}
                onToggle={() => setLaterOpen((v) => !v)}
              >
                {groups.later.map((task) => (
                  <TaskBoardRow
                    key={task.id}
                    task={task}
                    showStart
                    onStart={() => handleQuickStart(task)}
                    onPress={() => onSelectTask(task, "later")}
                  />
                ))}
              </TaskSection>
            )}

            {scheduledSection}

            {/* Done (collapsed by default) */}
            {groups.done.length > 0 && (
              <TaskSection
                title="Done"
                count={groups.done.length}
                open={doneOpen}
                onToggle={() => setDoneOpen((v) => !v)}
              >
                {groups.done.map((task) => (
                  <TaskBoardRow
                    key={task.id}
                    task={task}
                    onPress={() => onSelectTask(task, "done")}
                  />
                ))}
              </TaskSection>
            )}

            {/* Dropped (collapsed by default) */}
            {groups.dropped.length > 0 && (
              <TaskSection
                title="Dropped"
                count={groups.dropped.length}
                open={droppedOpen}
                onToggle={() => setDroppedOpen((v) => !v)}
              >
                {groups.dropped.map((task) => (
                  <TaskBoardRow
                    key={task.id}
                    task={task}
                    onPress={() => onSelectTask(task, "dropped")}
                  />
                ))}
              </TaskSection>
            )}
          </>
        )}

        {/* A board with no tasks to show still shows what is scheduled. */}
        {(!loaded || filtered.length === 0) && scheduledSection}
      </ScrollView>

      {/* Sticky bottom "Add a task..." Liquid Glass bar */}
      <View
        style={[styles.boardComposerWrap, { paddingBottom: addBarBottom }]}
        pointerEvents="box-none"
      >
        <View style={styles.boardFade} pointerEvents="none">
          <EdgeFade color={c.bg} direction="bottom" strength={onWallpaper ? 0.6 : 1} />
        </View>
        <GlassSurface radius={BAR_HEIGHT / 2} effect="regular" style={[styles.addTaskPill, { borderColor: c.border }]}>
          <TextInput
            value={newTaskTitle}
            onChangeText={setNewTaskTitle}
            placeholder={`Add a task to ${activeWorkdesk?.name ?? "workdesk"}`}
            placeholderTextColor={c.textMuted}
            style={[styles.addTaskInput, { color: c.text }]}
            returnKeyType="send"
            onSubmitEditing={handleCreate}
          />
          <Pressable
            onPress={handleCreate}
            disabled={!newTaskTitle.trim()}
            style={({ pressed }) => [
              styles.addTaskSend,
              {
                backgroundColor: newTaskTitle.trim() ? c.accent : c.accentSoft,
                opacity: pressed ? 0.78 : 1,
              },
            ]}
            accessibilityLabel="Add task"
          >
            <ArrowUp size={16} color={newTaskTitle.trim() ? c.accentForeground : c.textMuted} strokeWidth={2.4} />
          </Pressable>
        </GlassSurface>
      </View>
    </View>
  );
}

function TaskSection({
  title,
  count,
  open,
  onToggle,
  children,
}: {
  title: string;
  count: number;
  open: boolean;
  onToggle: () => void;
  children: React.ReactNode;
}) {
  const { c } = useTheme();
  // Over the chat wallpaper each section sits on a translucent panel so its rows stay readable.
  const onWallpaper = useOnWallpaper();
  return (
    <View
      style={[
        { gap: 2 },
        onWallpaper && [
          styles.sectionPanel,
          squircle(20),
          { backgroundColor: alpha(c.bg, 0.74), borderColor: c.borderSubtle },
        ],
      ]}
    >
      <Pressable
        onPress={() => {
          void Haptics.selectionAsync();
          onToggle();
        }}
        hitSlop={6}
        style={styles.sectionToggle}
      >
        <Text style={[styles.sectionTitle, { color: c.textSecondary }]}>
          {title} · {count}
        </Text>
        {open ? <ChevronDown size={14} color={c.textMuted} /> : <ChevronRight size={14} color={c.textMuted} />}
      </Pressable>
      {open && <View style={{ gap: 2 }}>{children}</View>}
    </View>
  );
}

function ScheduleBoardRow({
  schedule,
  place,
  onPress,
}: {
  schedule: BoardSchedule;
  /** "Mac mini · Website", or empty when everything shown lives in one place. */
  place: string;
  onPress: () => void;
}) {
  const { c } = useTheme();
  const state = scheduleState(schedule);
  const when =
    schedule.lastRunStatus === "running"
      ? "Running now"
      : schedule.enabled && schedule.nextRunAt
        ? `Next: ${nextRunLabel(schedule.nextRunAt)}`
        : schedule.lastRunAt
          ? `Last run ${agoFromEpoch(schedule.lastRunAt)}`
          : "Has not run yet";
  return (
    <Pressable
      onPress={() => {
        void Haptics.selectionAsync();
        onPress();
      }}
      style={({ pressed }) => [
        styles.boardRow,
        squircle(18),
        { backgroundColor: pressed ? c.surfaceHover : "transparent" },
      ]}
      accessibilityRole="button"
      accessibilityLabel={`${schedule.title}, ${schedule.cadenceLabel}, ${state.label}, ${when}`}
    >
      <View style={styles.boardRowIcon}>
        <CalendarClock size={17} color={c.textSecondary} />
      </View>
      <View style={{ flex: 1, gap: 4 }}>
        <View style={styles.scheduleTitleRow}>
          <Text style={[styles.boardRowTitle, { color: c.text, flex: 1 }]} numberOfLines={2}>
            {schedule.title}
          </Text>
          <TonePill label={state.label} tone={state.tone} />
        </View>
        <Text style={[styles.boardRowSub, { color: c.textSecondary }]} numberOfLines={1}>
          {schedule.cadenceLabel}
        </Text>
        <View style={styles.schedulePlaceRow}>
          <Text style={[styles.boardRowTime, { color: c.textMuted }]}>{when}</Text>
          {!!place && (
            <View style={[styles.placeBadge, squircle(7), { backgroundColor: c.accentSoft }]}>
              <Text style={[styles.placeBadgeText, { color: c.textSecondary }]} numberOfLines={1}>
                {place}
              </Text>
            </View>
          )}
        </View>
      </View>
    </Pressable>
  );
}

const TaskBoardRow = memo(function TaskBoardRow({
  task,
  artifacts,
  showStart = false,
  onStart,
  onPress,
  onSelectArtifact,
}: {
  task: MobileTaskSummary;
  artifacts?: MobileArtifactSummary[];
  showStart?: boolean;
  onStart?: () => void;
  onPress: () => void;
  onSelectArtifact?: (a: MobileArtifactSummary) => void;
}) {
  const { c } = useTheme();
  const meta = statusMeta(task);
  const ringColor =
    meta.tone === "amber" ? c.amber : meta.tone === "green" ? c.green : meta.tone === "active" ? c.text : c.textMuted;

  const subtitle =
    meta.tone === "amber"
      ? `Needs you${task.statusSummary ? ` · ${task.statusSummary}` : ""}`
      : meta.tone === "active"
        ? `${task.activeAgents.length > 0 ? task.activeAgents.join(", ") : "Working"}${task.statusSummary ? ` · ${task.statusSummary}` : ""}`
        : task.statusSummary ?? task.bodyPreview ?? `T-${task.n}`;

  return (
    <Pressable
      onPress={() => {
        void Haptics.selectionAsync();
        onPress();
      }}
      style={({ pressed }) => [
        styles.boardRow,
        squircle(18),
        {
          backgroundColor: pressed ? c.surfaceHover : "transparent",
        },
      ]}
    >
      <View style={styles.boardRowIcon}>
        {meta.tone === "green" ? (
          <CheckCircle2 size={17} color={c.green} />
        ) : (
          <View
            style={[
              styles.statusRing,
              {
                borderColor: ringColor,
                borderWidth: meta.tone === "amber" || meta.tone === "active" ? 2 : 1.5,
              },
            ]}
          />
        )}
      </View>

      <View style={{ flex: 1, gap: 4 }}>
        <View style={styles.rowBetween}>
          <Text style={[styles.boardRowTitle, { color: c.text, flex: 1 }]} numberOfLines={2}>
            {task.title}
          </Text>
          {showStart && onStart ? (
            <Pressable
              onPress={(e) => {
                e.stopPropagation();
                onStart();
              }}
              hitSlop={6}
              style={({ pressed }) => [
                styles.inlineStartPill,
                squircle(12),
                { backgroundColor: c.surfaceElevated, borderColor: c.border, opacity: pressed ? 0.72 : 1 },
              ]}
            >
              <Text style={[styles.inlineStartText, { color: c.text }]}>Start</Text>
            </Pressable>
          ) : (
            <Text style={[styles.boardRowTime, { color: c.textMuted }]}>{relativeTime(task.updatedAt)}</Text>
          )}
        </View>

        <Text
          style={[
            styles.boardRowSub,
            { color: meta.tone === "amber" ? c.textSecondary : c.textMuted },
          ]}
          numberOfLines={1}
        >
          {subtitle}
        </Text>

        {/* Mini artifact/preview strip under active task (Claude Duet style) */}
        {artifacts && artifacts.length > 0 && (
          <ScrollView
            horizontal
            showsHorizontalScrollIndicator={false}
            contentContainerStyle={{ gap: 8, paddingTop: 6 }}
          >
            {artifacts.map((art) => (
              <Pressable
                key={art.key}
                onPress={(e) => {
                  e.stopPropagation();
                  if (onSelectArtifact) {
                    void Haptics.selectionAsync();
                    onSelectArtifact(art);
                  } else {
                    onPress();
                  }
                }}
                style={[
                  styles.miniArtifactChip,
                  squircle(12),
                  { backgroundColor: c.surface, borderColor: c.borderSubtle },
                ]}
              >
                <FileCode2 size={13} color={c.textSecondary} />
                <Text style={[styles.miniArtifactText, { color: c.text }]} numberOfLines={1}>
                  {art.title}
                </Text>
              </Pressable>
            ))}
          </ScrollView>
        )}
      </View>
    </Pressable>
  );
});

// ── Swipeable Full-Screen Task Deck (Claude Duet-style) ──────────────────────

export function TaskDeckView({
  workdeskId,
  macId,
  initialTaskId,
  initialCategory = "needs",
  onBack,
  onSelectThread,
  onSelectArtifact,
}: {
  workdeskId: string;
  /** The Mac the task lives on; left out, the one this phone is talking to. */
  macId?: string;
  initialTaskId: string;
  initialCategory?: TaskCategory;
  onBack: () => void;
  onSelectThread?: (terminalId: string) => void;
  onSelectArtifact?: (artifact: MobileArtifactSummary) => void;
}) {
  const { c } = useTheme();
  const insets = useSafeAreaInsets();
  const keyboardOpen = useKeyboardOpen();
  const { width: windowWidth } = useWindowDimensions();
  const workdesks = useLink((s) => (macId ? s.devices.find((d) => d.macId === macId)?.workdesks : undefined) ?? s.workdesks);
  const tasksByWorkdesk = useLink(
    (s) => (macId ? s.devices.find((d) => d.macId === macId)?.tasksByWorkdesk : undefined) ?? s.tasksByWorkdesk,
  );

  const allTasks = useMemo(() => {
    const wdBucket = tasksByWorkdesk[workdeskId]?.items ?? [];
    if (wdBucket.length > 0) return wdBucket;
    const flat: MobileTaskSummary[] = [];
    for (const wd of workdesks) {
      const b = tasksByWorkdesk[wd.workdeskId];
      if (b?.items) flat.push(...b.items);
    }
    return flat;
  }, [tasksByWorkdesk, workdeskId, workdesks]);

  const counts = useMemo(() => {
    const map: Record<TaskCategory, number> = {
      all: allTasks.length,
      needs: 0,
      working: 0,
      next: 0,
      later: 0,
      done: 0,
      dropped: 0,
    };
    for (const t of allTasks) {
      map[categoryOfTask(t)] += 1;
    }
    return map;
  }, [allTasks]);

  const [category, setCategory] = useState<TaskCategory>(() => {
    const target = allTasks.find((t) => t.id === initialTaskId);
    if (target) return categoryOfTask(target);
    return initialCategory;
  });

  const deckTasks = useMemo(() => {
    if (category === "all") return allTasks;
    return allTasks.filter((t) => categoryOfTask(t) === category);
  }, [allTasks, category]);

  const initialIndex = useMemo(() => {
    const idx = deckTasks.findIndex((t) => t.id === initialTaskId);
    return idx >= 0 ? idx : 0;
  }, [deckTasks, initialTaskId]);

  const [activeIndex, setActiveIndex] = useState(initialIndex);
  const [catMenuOpen, setCatMenuOpen] = useState(false);
  const [moreMenuOpen, setMoreMenuOpen] = useState(false);
  const [replyText, setReplyText] = useState("");
  const flatRef = useRef<FlatList<MobileTaskSummary> | null>(null);
  // The task to bring into view once it is in the deck: the one tapped, or one just marked done or reopened.
  const followRef = useRef<{ id: string; done?: boolean } | null>(
    allTasks.some((t) => t.id === initialTaskId) ? null : { id: initialTaskId },
  );
  const workdeskLoaded = !!tasksByWorkdesk[workdeskId]?.loaded;

  // Cold-open from the chat composer tray before the Tasks tab has loaded: hydrate tasks,
  // artifacts, and this task's detail right away so the deck never flashes an empty state.
  useEffect(() => {
    if (!workdeskLoaded) {
      macLink().loadTasks(workdeskId, macId);
      macLink().loadArtifacts(workdeskId, macId);
    }
    macLink().loadTaskDetail(workdeskId, initialTaskId, macId);
  }, [workdeskId, macId, initialTaskId, workdeskLoaded]);

  // If the tapped task arrived after mount (cold-open), or moved column because it was marked
  // done or reopened here, jump straight to its real category and card.
  useEffect(() => {
    const follow = followRef.current;
    if (!follow) return;
    const target = allTasks.find((t) => t.id === follow.id);
    if (!target) return;
    if (follow.done !== undefined && (target.column === "done") !== follow.done) return;
    followRef.current = null;
    if (follow.done !== undefined && category === "all") return;
    const targetCat = categoryOfTask(target);
    const siblings = allTasks.filter((t) => categoryOfTask(t) === targetCat);
    const idx = Math.max(0, siblings.findIndex((t) => t.id === follow.id));
    setCategory(targetCat);
    setActiveIndex(idx);
    requestAnimationFrame(() => {
      flatRef.current?.scrollToOffset({ offset: idx * windowWidth, animated: false });
    });
  }, [allTasks, category, windowWidth]);

  // Clamp index if tasks list changes
  useEffect(() => {
    if (activeIndex >= deckTasks.length && deckTasks.length > 0) {
      setActiveIndex(deckTasks.length - 1);
    }
  }, [deckTasks.length, activeIndex]);

  const activeTask = deckTasks[activeIndex] ?? deckTasks[0] ?? null;

  // Prefetch active task + immediate neighbors for silky horizontal swiping
  useEffect(() => {
    if (!activeTask) return;
    macLink().loadTaskDetail(activeTask.workdeskId, activeTask.id, macId);
    const prev = deckTasks[activeIndex - 1];
    const next = deckTasks[activeIndex + 1];
    if (prev) macLink().loadTaskDetail(prev.workdeskId, prev.id, macId);
    if (next) macLink().loadTaskDetail(next.workdeskId, next.id, macId);
  }, [activeTask, activeIndex, deckTasks, macId]);

  const handleSwitchCategory = (nextCat: TaskCategory) => {
    void Haptics.selectionAsync();
    followRef.current = null;
    setCategory(nextCat);
    setCatMenuOpen(false);
    setActiveIndex(0);
    requestAnimationFrame(() => {
      flatRef.current?.scrollToOffset({ offset: 0, animated: false });
    });
  };

  const onMomentumEnd = useCallback(
    (e: NativeSyntheticEvent<NativeScrollEvent>) => {
      const nextIdx = Math.round(e.nativeEvent.contentOffset.x / Math.max(1, windowWidth));
      if (nextIdx !== activeIndex && nextIdx >= 0 && nextIdx < deckTasks.length) {
        void Haptics.selectionAsync();
        setActiveIndex(nextIdx);
      }
    },
    [activeIndex, deckTasks.length, windowWidth],
  );

  const activeWorkdesk = useMemo<MobileWorkdesk | null>(
    () => (activeTask ? workdesks.find((w) => w.workdeskId === activeTask.workdeskId) ?? null : null),
    [activeTask, workdesks],
  );

  const jumpTerminalId =
    activeTask?.ownerTerminalId ?? activeWorkdesk?.managerId ?? activeWorkdesk?.threads.find((t) => t.chat)?.terminalId ?? null;

  const isQueuedTask = !!activeTask && (activeTask.column === "next" || activeTask.column === "later") && activeTask.activeAgents.length === 0;

  const handleSendReply = () => {
    if (!activeTask || !replyText.trim()) return;
    void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
    if (macLink().replyTask(activeTask.workdeskId, activeTask.id, replyText, "typed", macId)) {
      setReplyText("");
    }
  };

  const handleComplete = useCallback(
    (taskId: string, taskWorkdeskId: string, done: boolean) => {
      void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
      const sent = macLink().completeTask(taskWorkdeskId, taskId, done, macId);
      if (sent) followRef.current = { id: taskId, done };
      return sent;
    },
    [macId],
  );

  const handleStartActive = () => {
    if (!activeTask) return;
    void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
    macLink().startTask(activeTask.workdeskId, activeTask.id, undefined, macId);
  };

  return (
    <KeyboardAvoidingView
      behavior={Platform.OS === "ios" ? "padding" : undefined}
      style={[styles.deckScreen, { backgroundColor: c.bg, paddingTop: insets.top + 6 }]}
    >
      {/* Top Deck Bar: < Back · Category Switcher + Dot Pager · ... Menu */}
      <View style={styles.deckHeader}>
        <Pressable
          onPress={() => {
            void Haptics.selectionAsync();
            onBack();
          }}
          hitSlop={10}
          style={({ pressed }) => ({ opacity: pressed ? 0.72 : 1 })}
          accessibilityLabel="Back to tasks board"
        >
          <GlassSurface radius={20} interactive style={styles.deckIconBtn}>
            <ChevronLeft size={20} color={c.text} />
          </GlassSurface>
        </Pressable>

        {/* Center Category Switcher + Animated Dash/Dot Pager */}
        <Pressable
          onPress={() => {
            void Haptics.selectionAsync();
            setMoreMenuOpen(false);
            setCatMenuOpen((v) => !v);
          }}
          hitSlop={8}
          style={styles.deckCenter}
          accessibilityRole="button"
          accessibilityLabel={`Task category ${CATEGORY_LABELS[category]}. Tap to switch.`}
        >
          <View style={styles.deckCatRow}>
            <Text style={[styles.deckCatLabel, { color: c.text }]}>{CATEGORY_LABELS[category]}</Text>
            <ChevronDown size={14} color={c.textSecondary} />
          </View>
          <DeckDotPager count={deckTasks.length} activeIndex={activeIndex} />
        </Pressable>

        <Pressable
          onPress={() => {
            void Haptics.selectionAsync();
            setCatMenuOpen(false);
            setMoreMenuOpen((v) => !v);
          }}
          hitSlop={10}
          style={({ pressed }) => ({ opacity: pressed ? 0.72 : 1 })}
          accessibilityLabel="Task actions"
        >
          <GlassSurface radius={20} interactive style={styles.deckIconBtn}>
            <MoreHorizontal size={19} color={c.text} />
          </GlassSurface>
        </Pressable>
      </View>

      {/* Category Switcher Popover (Feynest real statuses) */}
      {catMenuOpen && (
        <View style={styles.catPopoverAnchor}>
          <GlassSurface radius={20} effect="regular" style={[styles.popoverMenu, { borderColor: c.border, minWidth: 205 }]}>
            {(
              [
                "all",
                "needs",
                "working",
                "next",
                "later",
                "done",
                ...(counts.dropped > 0 ? (["dropped"] as const) : []),
              ] as const
            ).map((cat, idx) => {
              const selected = category === cat;
              return (
                <Pressable
                  key={cat}
                  onPress={() => handleSwitchCategory(cat)}
                  style={({ pressed }) => [
                    styles.popoverRow,
                    idx > 0 && { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: c.borderSubtle },
                    { opacity: pressed ? 0.7 : 1 },
                  ]}
                >
                  <Text style={[styles.popoverLabel, { color: c.text }]}>
                    {CATEGORY_LABELS[cat]} · {counts[cat]}
                  </Text>
                  {selected && <Check size={15} color={c.text} />}
                </Pressable>
              );
            })}
          </GlassSurface>
        </View>
      )}

      {/* More Actions Popover */}
      {moreMenuOpen && activeTask && (
        <View style={styles.morePopoverAnchor}>
          <GlassSurface radius={18} effect="regular" style={[styles.popoverMenu, { borderColor: c.border, minWidth: 190 }]}>
            <Pressable
              onPress={() => {
                void Haptics.selectionAsync();
                setMoreMenuOpen(false);
                macLink().loadTaskDetail(activeTask.workdeskId, activeTask.id, macId);
              }}
              style={({ pressed }) => [styles.popoverRow, { opacity: pressed ? 0.7 : 1 }]}
            >
              <Text style={[styles.popoverLabel, { color: c.text }]}>Refresh task</Text>
              <RefreshCw size={14} color={c.textSecondary} />
            </Pressable>
            {jumpTerminalId && onSelectThread && (
              <Pressable
                onPress={() => {
                  void Haptics.selectionAsync();
                  setMoreMenuOpen(false);
                  onSelectThread(jumpTerminalId);
                }}
                style={({ pressed }) => [
                  styles.popoverRow,
                  { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: c.borderSubtle, opacity: pressed ? 0.7 : 1 },
                ]}
              >
                <Text style={[styles.popoverLabel, { color: c.text }]}>Open agent chat</Text>
                <MessageCircle size={14} color={c.textSecondary} />
              </Pressable>
            )}
          </GlassSurface>
        </View>
      )}

      {/* Horizontal Swipeable Deck */}
      {deckTasks.length === 0 ? (
        !workdeskLoaded ? (
          <View style={{ flex: 1, paddingHorizontal: 18, paddingTop: 14 }}>
            <TaskDetailSkeleton />
          </View>
        ) : (
          <View style={{ flex: 1, justifyContent: "center", paddingHorizontal: 24 }}>
            <BoardEmpty title={`No ${CATEGORY_LABELS[category].toLowerCase()}`} body="Switch categories above or go back to the tasks board." />
          </View>
        )
      ) : (
        <FlatList
          ref={flatRef}
          data={deckTasks}
          keyExtractor={(item) => `${item.workdeskId}|${item.id}`}
          horizontal
          pagingEnabled
          showsHorizontalScrollIndicator={false}
          initialScrollIndex={initialIndex < deckTasks.length ? initialIndex : 0}
          getItemLayout={(_, index) => ({ length: windowWidth, offset: windowWidth * index, index })}
          onMomentumScrollEnd={onMomentumEnd}
          windowSize={3}
          renderItem={({ item }) => (
            <View style={{ width: windowWidth, flex: 1 }}>
              <TaskDeckPage
                summary={item}
                macId={macId}
                onComplete={handleComplete}
                onSelectArtifact={onSelectArtifact}
                onSelectThread={onSelectThread}
              />
            </View>
          )}
        />
      )}

      <Notice />

      {/* Bottom Sticky Action Bar */}
      {activeTask && (
        <View
          style={[
            styles.deckBottomBar,
            {
              paddingBottom: keyboardOpen ? 8 : barBottom(insets.bottom),
            },
          ]}
        >
          <View style={styles.deckFade} pointerEvents="none">
            <EdgeFade color={c.bg} direction="bottom" />
          </View>
          {isQueuedTask ? (
            <Pressable
              onPress={handleStartActive}
              style={({ pressed }) => [
                styles.startTaskCta,
                squircle(BAR_HEIGHT / 2),
                { backgroundColor: c.accent, opacity: pressed ? 0.85 : 1 },
              ]}
              accessibilityRole="button"
              accessibilityLabel="Start task"
            >
              <Play size={15} color={c.accentForeground} fill={c.accentForeground} />
              <Text style={[styles.startTaskCtaText, { color: c.accentForeground }]}>Start task</Text>
            </Pressable>
          ) : (
            <View style={styles.deckReplyRow}>
              {jumpTerminalId && onSelectThread && (
                <Pressable
                  onPress={() => {
                    void Haptics.selectionAsync();
                    onSelectThread(jumpTerminalId);
                  }}
                  hitSlop={8}
                  style={({ pressed }) => ({ opacity: pressed ? 0.72 : 1 })}
                  accessibilityLabel="Jump to agent chat"
                >
                  <GlassSurface radius={BAR_HEIGHT / 2} interactive style={styles.deckChatBtn}>
                    <MessageCircle size={19} color={c.text} />
                  </GlassSurface>
                </Pressable>
              )}

              <GlassSurface radius={BAR_HEIGHT / 2} effect="regular" style={[styles.deckReplyPill, { borderColor: c.border }]}>
                <TextInput
                  value={replyText}
                  onChangeText={setReplyText}
                  placeholder="Reply to task"
                  placeholderTextColor={c.textMuted}
                  style={[styles.deckReplyInput, { color: c.text }]}
                  returnKeyType="send"
                  onSubmitEditing={handleSendReply}
                />
                {replyText.trim().length > 0 && (
                  <Pressable
                    onPress={handleSendReply}
                    style={({ pressed }) => [
                      styles.addTaskSend,
                      { backgroundColor: c.accent, opacity: pressed ? 0.78 : 1 },
                    ]}
                    accessibilityLabel="Send reply to task"
                  >
                    <ArrowUp size={15} color={c.accentForeground} strokeWidth={2.5} />
                  </Pressable>
                )}
              </GlassSurface>
            </View>
          )}
        </View>
      )}
    </KeyboardAvoidingView>
  );
}

/** Claude Duet-style sliding horizontal dash & dot indicator under the category switcher. */
function DeckDotPager({ count, activeIndex }: { count: number; activeIndex: number }) {
  const { c } = useTheme();
  if (count <= 1) return null;

  const MAX_VISIBLE = 9;
  let start = 0;
  let end = count;
  if (count > MAX_VISIBLE) {
    start = Math.max(0, Math.min(activeIndex - 4, count - MAX_VISIBLE));
    end = start + MAX_VISIBLE;
  }

  const indices: number[] = [];
  for (let i = start; i < end; i++) indices.push(i);

  return (
    <View style={styles.dotRow}>
      {indices.map((i) => {
        const dist = Math.abs(i - activeIndex);
        const active = dist === 0;
        const width = active ? 22 : dist <= 2 ? 12 : 4;
        return (
          <View
            key={i}
            style={[
              styles.dotPill,
              {
                width,
                backgroundColor: active ? c.text : dist <= 2 ? c.textMuted : c.textFaint,
                opacity: active ? 1 : dist <= 2 ? 0.55 : 0.45,
              },
            ]}
          />
        );
      })}
    </View>
  );
}

// ── Single Page Inside Swipeable Deck ────────────────────────────────────────

const TaskDeckPage = memo(function TaskDeckPage({
  summary,
  macId,
  onComplete,
  onSelectArtifact,
  onSelectThread,
}: {
  summary: MobileTaskSummary;
  macId?: string;
  /** Marks the task done or open again; false when it could not be sent. */
  onComplete: (taskId: string, workdeskId: string, done: boolean) => boolean;
  onSelectArtifact?: (artifact: MobileArtifactSummary) => void;
  onSelectThread?: (terminalId: string) => void;
}) {
  const { c } = useTheme();
  const detailKey = `${summary.workdeskId}|${summary.id}`;
  const detailBucket = useLink(
    (s) => (macId ? s.devices.find((d) => d.macId === macId)?.taskDetails[detailKey] : undefined) ?? s.taskDetails[detailKey],
  );
  const artifacts =
    useLink(
      (s) =>
        ((macId ? s.devices.find((d) => d.macId === macId)?.artifactsByWorkdesk[summary.workdeskId] : undefined) ??
          s.artifactsByWorkdesk[summary.workdeskId])?.items,
    ) ?? EMPTY_ARTIFACTS;
  const asks = useLink((s) => (macId ? s.devices.find((d) => d.macId === macId)?.asks : undefined) ?? s.asks);
  const workdesks = useLink((s) => (macId ? s.devices.find((d) => d.macId === macId)?.workdesks : undefined) ?? s.workdesks);
  const macOnline = useLink((s) => (macId ? (s.devices.find((d) => d.macId === macId)?.online ?? false) : s.macOnline));
  const threads = useMemo<readonly MobileThread[]>(() => {
    const wd = workdesks.find((w) => w.workdeskId === summary.workdeskId);
    return wd ? wd.threads : workdesks.flatMap((w) => w.threads);
  }, [workdesks, summary.workdeskId]);
  const [earlierOpen, setEarlierOpen] = useState(false);

  const task: MobileTaskDetail | null = detailBucket?.task ?? null;
  const meta = statusMeta(task ?? summary);
  const isDone = (task ?? summary).column === "done";
  const [completing, setCompleting] = useState(false);
  useEffect(() => {
    setCompleting(false);
  }, [isDone]);
  useEffect(() => {
    if (!completing) return;
    const timer = setTimeout(() => setCompleting(false), 6000);
    return () => clearTimeout(timer);
  }, [completing]);
  const statusDot =
    meta.tone === "amber" ? c.amber : meta.tone === "green" ? c.green : meta.tone === "active" ? c.text : c.textMuted;

  // Build unified timeline steps (completed earlier steps vs active step)
  const { earlierSteps, activeStep } = useMemo(() => {
    const done: Array<{ id: string; title: string; detail?: string; kind: "done" | "decision" }> = [];
    let current: { title: string; detail?: string; tone: "amber" | "active" | "green" | "muted" } | null = null;

    if (task) {
      for (const p of task.parts) {
        if (p.state === "done") done.push({ id: `p-${p.id}`, title: p.text, kind: "done" });
        else if (p.state === "doing" && !current) {
          current = { title: p.text, detail: task.activeAgents.length > 0 ? `In progress · ${task.activeAgents.join(", ")}` : "In progress", tone: "active" };
        }
      }
      for (const d of task.doneWhen) {
        if (d.checked) done.push({ id: `c-${d.id}`, title: d.text, detail: d.proofText, kind: "done" });
      }
      for (const dec of task.decisions) {
        done.push({ id: `dec-${dec.id}`, title: dec.text, detail: `Decided: ${dec.answer}`, kind: "decision" });
      }
      if (!current && task.requests.length > 0) {
        const first = task.requests[0];
        current = {
          title: first.text,
          detail:
            first.kind === "allow"
              ? `${first.byName} needs permission`
              : first.kind === "stuck"
                ? `${first.byName} is stuck`
                : first.kind === "check"
                  ? `${first.byName} finished, waiting for your look`
                  : `${first.byName} needs your input`,
          tone: "amber",
        };
      }
      if (!current && task.report) {
        current = {
          title: `Report from ${task.report.byName}`,
          detail: updatedAgo(task.report.at),
          tone: task.column === "done" ? "green" : "active",
        };
      }
      if (!current) {
        const todoPart = task.parts.find((p) => p.state === "todo");
        if (todoPart) {
          current = { title: todoPart.text, detail: "Up next", tone: "muted" };
        }
      }
    }
    return { earlierSteps: done, activeStep: current };
  }, [task]);

  return (
    <ScrollView
      style={{ flex: 1 }}
      contentContainerStyle={{ paddingHorizontal: 18, paddingTop: 10, paddingBottom: 44, gap: 16 }}
      showsVerticalScrollIndicator={false}
      keyboardShouldPersistTaps="handled"
    >
      {/* Display Title + Brief */}
      <View style={{ gap: 8 }}>
        <Text style={[styles.deckTitle, { color: c.text }]}>{task?.title ?? summary.title}</Text>

        {!!(task?.body || summary.bodyPreview) && (
          <ExpandableContent fadeColor={c.bg} collapsedHeight={116}>
            <Markdown text={(task?.body || summary.bodyPreview)!} />
          </ExpandableContent>
        )}

        <View style={styles.deckMetaRow}>
          <View style={[styles.deckStatusDot, { backgroundColor: statusDot }]} />
          <Text style={[styles.deckStatusText, { color: c.textSecondary }]}>{meta.label}</Text>
          <Text style={[styles.deckStatusSep, { color: c.textMuted }]}>·</Text>
          <Text style={[styles.deckStatusTime, { color: c.textMuted }]}>{updatedAgo((task ?? summary).updatedAt)}</Text>
          <Text style={[styles.deckStatusSep, { color: c.textMuted }]}>·</Text>
          <Text style={[styles.deckStatusTime, { color: c.textMuted }]}>T-{summary.n}</Text>
          <Pressable
            onPress={() => {
              if (onComplete(summary.id, summary.workdeskId, !isDone)) setCompleting(true);
            }}
            disabled={completing}
            hitSlop={8}
            style={({ pressed }) => [
              styles.completeBtn,
              squircle(12),
              { backgroundColor: c.surface, borderColor: c.border, opacity: completing ? 0.5 : pressed ? 0.75 : 1 },
            ]}
            accessibilityRole="button"
            accessibilityState={{ busy: completing }}
          >
            {isDone ? <RotateCcw size={13} color={c.text} /> : <Check size={14} color={c.text} strokeWidth={2.4} />}
            <Text style={[styles.completeBtnText, { color: c.text }]}>{isDone ? "Reopen" : "Mark done"}</Text>
          </Pressable>
        </View>

        {task?.madeFrom && (
          <View style={[styles.madeFrom, squircle(11), { backgroundColor: c.accentSoft }]}>
            <CornerDownRight size={13} color={c.textMuted} />
            <Text style={[styles.madeFromText, { color: c.textSecondary }]} numberOfLines={1}>
              Made from {task.madeFrom.workdeskName} · {task.madeFrom.label}
            </Text>
          </View>
        )}
      </View>

      {/* Horizontal Artifact Preview Strip (like Claude Duet's document cards) */}
      {artifacts.length > 0 && (
        <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 10 }}>
          {artifacts.slice(0, 6).map((art) => (
            <Pressable
              key={art.key}
              onPress={() => {
                void Haptics.selectionAsync();
                onSelectArtifact?.(art);
              }}
              style={({ pressed }) => [
                styles.deckArtifactCard,
                squircle(16),
                { backgroundColor: c.surface, borderColor: c.borderSubtle, opacity: pressed ? 0.78 : 1 },
              ]}
            >
              <View style={styles.rowBetween}>
                <Text style={[styles.deckArtKind, { color: c.textMuted }]}>{art.kind.toUpperCase()}</Text>
                <ExternalLink size={12} color={c.textMuted} />
              </View>
              <Text style={[styles.deckArtTitle, { color: c.text }]} numberOfLines={2}>
                {art.title}
              </Text>
              <Text style={[styles.deckArtMeta, { color: c.textMuted }]} numberOfLines={1}>
                v{art.version} · {art.placeLabel}
              </Text>
            </Pressable>
          ))}
        </ScrollView>
      )}

      {/* Detail body or loading skeleton */}
      {!task && detailBucket?.loading ? (
        <TaskDetailSkeleton />
      ) : task ? (
        <>
          {/* Timeline / Steps Container (Claude Duet style) */}
          {(earlierSteps.length > 0 || activeStep || task.requests.length > 0 || task.report || task.messages.length > 0) && (
            <View style={[styles.timelineCard, squircle(22), { backgroundColor: c.surface, borderColor: c.borderSubtle }]}>
              {/* Collapsible "> N earlier steps" */}
              {earlierSteps.length > 0 && (
                <View style={{ gap: 10 }}>
                  <Pressable
                    onPress={() => {
                      void Haptics.selectionAsync();
                      setEarlierOpen((v) => !v);
                    }}
                    hitSlop={8}
                    style={styles.earlierToggle}
                  >
                    {earlierOpen ? (
                      <ChevronDown size={15} color={c.textMuted} />
                    ) : (
                      <ChevronRight size={15} color={c.textMuted} />
                    )}
                    <Text style={[styles.earlierText, { color: c.textSecondary }]}>
                      {earlierOpen
                        ? "Hide steps"
                        : `${earlierSteps.length} earlier ${earlierSteps.length === 1 ? "step" : "steps"}`}
                    </Text>
                  </Pressable>

                  {earlierOpen && (
                    <View style={styles.timelineList}>
                      {earlierSteps.map((st, idx) => (
                        <View key={st.id} style={styles.timelineItem}>
                          <View style={styles.railCol}>
                            <View style={[styles.railDotDone, { backgroundColor: c.textMuted }]} />
                            {idx < earlierSteps.length - 1 && (
                              <View style={[styles.railLine, { backgroundColor: c.borderSubtle }]} />
                            )}
                          </View>
                          <View style={{ flex: 1, paddingBottom: 10, gap: 2 }}>
                            <Text style={[styles.timelineStepTitle, { color: c.textSecondary }]}>{st.title}</Text>
                            {!!st.detail && (
                              <Text style={[styles.timelineStepSub, { color: c.textMuted }]}>{st.detail}</Text>
                            )}
                          </View>
                        </View>
                      ))}
                    </View>
                  )}
                </View>
              )}

              {/* Active Step Header */}
              {activeStep && (
                <View style={styles.activeStepRow}>
                  <View
                    style={[
                      styles.activeRing,
                      {
                        borderColor:
                          activeStep.tone === "amber"
                            ? c.amber
                            : activeStep.tone === "green"
                              ? c.green
                              : activeStep.tone === "active"
                                ? c.text
                                : c.textMuted,
                      },
                    ]}
                  />
                  <View style={{ flex: 1, gap: 3 }}>
                    <Text style={[styles.activeStepTitle, { color: c.text }]}>{activeStep.title}</Text>
                    {!!activeStep.detail && (
                      <Text style={[styles.activeStepSub, { color: c.textSecondary }]}>{activeStep.detail}</Text>
                    )}
                  </View>
                </View>
              )}

              {/* Open Interactive Needs-You Requests */}
              {task.requests.map((req) => (
                <DeckRequestCard
                  key={req.id}
                  workdeskId={summary.workdeskId}
                  macId={macId}
                  task={task}
                  req={req}
                  asks={asks}
                  threads={threads}
                  macOnline={macOnline}
                  onSelectThread={onSelectThread}
                />
              ))}

              {/* Latest Report Card (truncated with Show more fade!) */}
              {task.report && (
                <View style={[styles.replyCard, squircle(18), { backgroundColor: c.surfaceElevated, borderColor: c.borderSubtle }]}>
                  <ExpandableContent fadeColor={c.surfaceElevated} collapsedHeight={185}>
                    <View style={{ gap: 8 }}>
                      <Markdown text={task.report.summary} />
                      {!!task.report.left && (
                        <Text style={[styles.timelineStepSub, { color: c.textMuted }]}>Left: {task.report.left}</Text>
                      )}
                    </View>
                  </ExpandableContent>

                  {task.report.files.length > 0 && (
                    <View style={styles.fileChipWrap}>
                      {task.report.files.slice(0, 6).map((f) => (
                        <View
                          key={f.path}
                          style={[styles.fileChip, squircle(10), { backgroundColor: c.surface, borderColor: c.borderSubtle }]}
                        >
                          <FileCode2 size={12} color={c.textMuted} />
                          <Text style={[styles.fileChipText, { color: c.textSecondary }]} numberOfLines={1}>
                            {f.path.split("/").pop() ?? f.path}
                          </Text>
                        </View>
                      ))}
                    </View>
                  )}

                  {task.report.verifier && <VerifierLine verifier={task.report.verifier} />}
                </View>
              )}

              {/* Recent Task Messages (truncated with Show more fade!) */}
              {task.messages.map((m) => (
                <View
                  key={m.id}
                  style={[styles.replyCard, squircle(18), { backgroundColor: c.surfaceElevated, borderColor: c.borderSubtle }]}
                >
                  <View style={styles.rowBetween}>
                    <Text style={[styles.msgAuthor, { color: c.textSecondary }]}>{m.byName}</Text>
                    <Text style={[styles.msgTime, { color: c.textMuted }]}>{relativeTime(m.at)}</Text>
                  </View>
                  <ExpandableContent fadeColor={c.surfaceElevated} collapsedHeight={175}>
                    <Markdown text={m.text} />
                  </ExpandableContent>
                </View>
              ))}
            </View>
          )}

          {/* Unchecked Done-When Checklist */}
          {task.doneWhen.some((d) => !d.checked) && (
            <View style={[styles.timelineCard, squircle(20), { backgroundColor: c.surface, borderColor: c.borderSubtle, gap: 10 }]}>
              <Text style={[styles.deckSectionKicker, { color: c.textMuted }]}>DONE WHEN</Text>
              {task.doneWhen.map((d) => (
                <View key={d.id} style={styles.checkRow}>
                  {d.checked ? <CheckCircle2 size={15} color={c.green} /> : <Circle size={15} color={c.textMuted} />}
                  <Text style={[styles.timelineStepTitle, { color: d.checked ? c.textMuted : c.text, flex: 1 }]}>
                    {d.text}
                  </Text>
                </View>
              ))}
            </View>
          )}

          {!!task.then?.length && (
            <View style={[styles.timelineCard, squircle(20), { backgroundColor: c.surface, borderColor: c.borderSubtle, gap: 12 }]}>
              <Text style={[styles.deckSectionKicker, { color: c.textMuted }]}>THEN</Text>
              {task.then.map((clause) => (
                <ThenClauseRow
                  key={clause.id}
                  workdeskId={summary.workdeskId}
                  macId={macId}
                  taskId={task.id}
                  clause={clause}
                />
              ))}
            </View>
          )}
        </>
      ) : null}
    </ScrollView>
  );
});

/** What the second look said, set apart from the report by its own rule and mark. */
function VerifierLine({ verifier }: { verifier: NonNullable<NonNullable<MobileTaskDetail["report"]>["verifier"]> }) {
  const { c } = useTheme();
  return (
    <View style={[styles.verifierRow, { borderTopColor: c.border }]}>
      <View style={{ paddingTop: 2 }}>
        <ProofIcon passed={verifier.passed} />
      </View>
      <View style={{ flex: 1, gap: 2 }}>
        <Text style={[styles.verifierText, { color: verifier.passed ? c.text : c.amberInk }]}>
          <Text style={{ fontWeight: "700" }}>{verifier.label} checked: </Text>
          {verifier.summary}
        </Text>
        {!verifier.crossVendor && (
          <Text style={[styles.verifierNote, { color: c.textMuted }]}>Same agent, clean session</Text>
        )}
      </View>
    </View>
  );
}

const TASK_COLUMN_WORDS: Record<string, string> = {
  needs: "Needs you",
  working: "Working",
  next: "Next",
  later: "Later",
  done: "Done",
  dropped: "Dropped",
};

/** Why a follow-up was not made, when the Mac did not say so in its own words. */
const THEN_SKIPPED: Record<string, string> = {
  skipped_unproved: "Not every check was proved.",
  skipped_unlinked: "The workdesks are not linked any more.",
  skipped_disallowed: "The link does not allow follow-ups.",
  skipped_off: "This follow-up is off.",
  skipped_remote_unsupported: "That Mac cannot take follow-ups yet.",
};

function thenStatus(clause: MobileTaskThenClause): {
  label: string;
  tone: "green" | "amber" | "muted";
  reason?: string;
} {
  if (clause.createdTaskId) {
    const n = clause.createdTaskN !== undefined ? ` T-${clause.createdTaskN}` : "";
    const status = clause.createdTaskStatus;
    return {
      label: `Created${n}${status ? ` · ${TASK_COLUMN_WORDS[status] ?? status}` : ""}`,
      tone: "green",
    };
  }
  const outcome = clause.outcome;
  if (outcome === "pending_approval") {
    return { label: "Waiting for approval", tone: "amber", reason: clause.outcomeReason };
  }
  if (outcome === "dismissed") return { label: "Dismissed", tone: "muted" };
  if (outcome) return { label: "Skipped", tone: "muted", reason: clause.outcomeReason ?? THEN_SKIPPED[outcome] };
  return {
    label: clause.policy === "auto" ? "Auto" : clause.policy === "ask" ? "Asks you first" : "Off",
    tone: "muted",
  };
}

function ThenClauseRow({
  workdeskId,
  macId,
  taskId,
  clause,
}: {
  workdeskId: string;
  macId?: string;
  taskId: string;
  clause: MobileTaskThenClause;
}) {
  const { c } = useTheme();
  const status = thenStatus(clause);
  const pending = clause.outcome === "pending_approval" && !clause.createdTaskId;
  const [sent, setSent] = useState(false);
  // Never leave the buttons dead if the Mac does not answer.
  useEffect(() => {
    if (!sent) return;
    const timer = setTimeout(() => setSent(false), 6000);
    return () => clearTimeout(timer);
  }, [sent]);

  const resolve = (decision: "approve" | "dismiss") => {
    void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
    if (macLink().resolveThenClause(workdeskId, taskId, clause.id, decision, macId)) setSent(true);
  };

  return (
    <View style={{ gap: 9 }}>
      <View style={styles.checkRow}>
        <View style={{ paddingTop: 2 }}>
          <CornerDownRight size={15} color={c.textMuted} />
        </View>
        <View style={{ flex: 1, gap: 3 }}>
          <Text style={[styles.timelineStepTitle, { color: c.text }]}>{clause.title}</Text>
          <Text style={[styles.timelineStepSub, { color: c.textSecondary }]}>In {clause.targetWorkdeskName}</Text>
          <View style={styles.thenStatusRow}>
            {status.tone !== "muted" && (
              <View style={[styles.deckStatusDot, { backgroundColor: status.tone === "green" ? c.green : c.amber, marginTop: 5.5 }]} />
            )}
            <Text
              style={[
                styles.thenStatusText,
                { color: status.tone === "green" ? c.greenInk : status.tone === "amber" ? c.amberInk : c.textSecondary },
              ]}
            >
              {status.label}
            </Text>
          </View>
          {!!status.reason && (
            <Text style={[styles.timelineStepSub, { color: c.textSecondary }]}>{status.reason}</Text>
          )}
        </View>
      </View>
      {pending && (
        <View style={[styles.approvalRow, { opacity: sent ? 0.5 : 1 }]}>
          <Pressable
            onPress={() => resolve("dismiss")}
            disabled={sent}
            style={({ pressed }) => [
              styles.approvalBtn,
              squircle(14),
              { backgroundColor: c.surfaceElevated, borderColor: c.border, borderWidth: StyleSheet.hairlineWidth, opacity: pressed ? 0.75 : 1 },
            ]}
            accessibilityRole="button"
          >
            <Text style={[styles.approvalBtnText, { color: c.textSecondary }]}>Dismiss</Text>
          </Pressable>
          <Pressable
            onPress={() => resolve("approve")}
            disabled={sent}
            style={({ pressed }) => [
              styles.approvalBtn,
              squircle(14),
              { backgroundColor: c.accent, opacity: pressed ? 0.85 : 1 },
            ]}
            accessibilityRole="button"
          >
            <Text style={[styles.approvalBtnText, { color: c.accentForeground }]}>Create follow-up</Text>
          </Pressable>
        </View>
      )}
    </View>
  );
}

function DeckRequestCard({
  workdeskId,
  macId,
  task,
  req,
  asks,
  threads,
  macOnline,
  onSelectThread,
}: {
  workdeskId: string;
  macId?: string;
  task: MobileTaskDetail;
  req: MobileTaskDetail["requests"][number];
  asks: readonly MobileAsk[];
  threads: readonly MobileThread[];
  macOnline: boolean;
  onSelectThread?: (terminalId: string) => void;
}) {
  const { c } = useTheme();
  const [custom, setCustom] = useState("");
  const [selected, setSelected] = useState<string[]>([]);
  const [showDetail, setShowDetail] = useState(false);
  const [busy, setBusy] = useState(false);

  const resolved = useMemo(
    () => resolveTaskRequest(req, { task, asks, threads }),
    [req, task, asks, threads],
  );

  // Live chat-mode permission: route directly to the real MobileApprovalAsk (with Face ID when risky).
  if (resolved.mode === "live_approval") {
    const { approval, needsFaceId, terminalId } = resolved;
    const allow = async () => {
      if (busy) return;
      setBusy(true);
      void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
      try {
        await macLink().allowByTap(approval, macId);
      } finally {
        setBusy(false);
      }
    };
    return (
      <View style={[styles.requestCard, squircle(18), { backgroundColor: c.surfaceElevated, borderColor: c.border }]}>
        <View style={styles.rowGap}>
          <View style={[styles.deckStatusDot, { backgroundColor: c.amber }]} />
          <Text style={[styles.reqBy, { color: c.textSecondary, flex: 1 }]} numberOfLines={1}>
            {req.byName} · {approval.risk ? RISK_LABEL[approval.risk] : `Wants to use ${approval.toolName}`}
          </Text>
        </View>

        <Text style={[styles.reqQuestion, { color: c.text }]}>{approval.readBack}</Text>

        {!!approval.detail && (
          <Pressable onPress={() => setShowDetail((v) => !v)} hitSlop={4}>
            <Text
              style={[
                styles.reqMonoDetail,
                squircle(11),
                { backgroundColor: c.surface, color: c.textSecondary, borderColor: c.borderSubtle },
              ]}
              numberOfLines={showDetail ? 12 : 3}
            >
              {approval.detail}
            </Text>
          </Pressable>
        )}

        <View style={styles.approvalRow}>
          <Pressable
            onPress={() => {
              void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
              macLink().deny(approval, "tap", macId);
            }}
            disabled={busy}
            style={({ pressed }) => [
              styles.approvalBtn,
              squircle(14),
              {
                backgroundColor: c.surface,
                borderColor: c.border,
                borderWidth: StyleSheet.hairlineWidth,
                opacity: busy ? 0.45 : pressed ? 0.78 : 1,
              },
            ]}
            accessibilityRole="button"
          >
            <Text style={[styles.approvalBtnText, { color: c.textSecondary }]}>Deny</Text>
          </Pressable>
          <Pressable
            onPress={() => void allow()}
            disabled={busy}
            style={({ pressed }) => [
              styles.approvalBtn,
              styles.approvalBtnRow,
              squircle(14),
              { backgroundColor: c.accent, opacity: busy ? 0.45 : pressed ? 0.85 : 1 },
            ]}
            accessibilityRole="button"
          >
            {needsFaceId && <ScanFace size={15} color={c.accentForeground} />}
            <Text style={[styles.approvalBtnText, { color: c.accentForeground }]}>Allow once</Text>
          </Pressable>
        </View>

        <View style={styles.rowBetween}>
          <Text style={[styles.reqFootNote, { color: c.textMuted }]}>Always-allow is set on your Mac only.</Text>
          {onSelectThread && (
            <Pressable
              onPress={() => {
                void Haptics.selectionAsync();
                onSelectThread(terminalId);
              }}
              hitSlop={8}
              accessibilityRole="button"
            >
              <Text style={[styles.reqLinkText, { color: c.textSecondary }]}>Open chat</Text>
            </Pressable>
          )}
        </View>
      </View>
    );
  }

  // Live chat-mode question behind an `allow` task request: open the worker's chat to answer.
  if (resolved.mode === "live_question") {
    const { question, terminalId } = resolved;
    return (
      <View style={[styles.requestCard, squircle(18), { backgroundColor: c.surfaceElevated, borderColor: c.border }]}>
        <View style={styles.rowGap}>
          <View style={[styles.deckStatusDot, { backgroundColor: c.amber }]} />
          <Text style={[styles.reqBy, { color: c.textSecondary }]}>
            {req.byName} · Question in chat
          </Text>
        </View>
        <Text style={[styles.reqQuestion, { color: c.text }]}>{question.questions[0]?.question ?? req.text}</Text>
        {question.secret ? (
          <Text style={[styles.timelineStepSub, { color: c.textSecondary }]}>
            This one asks for a secret, so answer it on your Mac.
          </Text>
        ) : (
          onSelectThread && (
            <View style={styles.approvalRow}>
              <Pressable
                onPress={() => {
                  void Haptics.selectionAsync();
                  onSelectThread(terminalId);
                }}
                style={({ pressed }) => [
                  styles.approvalBtn,
                  styles.approvalBtnRow,
                  squircle(14),
                  { backgroundColor: c.accent, opacity: pressed ? 0.85 : 1 },
                ]}
                accessibilityRole="button"
              >
                <MessageSquare size={14} color={c.accentForeground} />
                <Text style={[styles.approvalBtnText, { color: c.accentForeground }]}>Open chat to answer</Text>
              </Pressable>
            </View>
          )
        )}
      </View>
    );
  }

  // PTY / terminal permission (or chat worker without an open chat-engine approval): honest guidance & actions.
  if (resolved.mode === "terminal_permission") {
    const { terminalId, isChatThread, canOpenThread, canSwitchToChat } = resolved;
    const switchToChat = async () => {
      if (!terminalId || busy) return;
      setBusy(true);
      void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
      try {
        await macLink().startChat(terminalId, macId);
        onSelectThread?.(terminalId);
      } catch (err) {
        macLink().showNotice(err instanceof Error ? err.message : "Couldn't open this agent in Chat mode.");
      } finally {
        setBusy(false);
      }
    };
    return (
      <View style={[styles.requestCard, squircle(18), { backgroundColor: c.surfaceElevated, borderColor: c.border }]}>
        <View style={styles.rowGap}>
          <View style={[styles.deckStatusDot, { backgroundColor: c.amber }]} />
          <Text style={[styles.reqBy, { color: c.textSecondary }]}>
            {req.byName} · {isChatThread ? "Permission needed" : "Waiting on permission in terminal"}
          </Text>
        </View>

        <Text style={[styles.reqQuestion, { color: c.text }]}>{req.text}</Text>
        <Text style={[styles.timelineStepSub, { color: c.textSecondary }]}>
          {isChatThread
            ? "Open this agent's chat to review and approve the permission."
            : "This agent is paused at a permission prompt in its terminal. Approve it on your Mac."}
        </Text>

        {(canOpenThread && onSelectThread && terminalId) || (canSwitchToChat && terminalId) ? (
          <View style={styles.approvalRow}>
            {canOpenThread && onSelectThread && terminalId && (
              <Pressable
                onPress={() => {
                  void Haptics.selectionAsync();
                  onSelectThread(terminalId);
                }}
                style={({ pressed }) => [
                  styles.approvalBtn,
                  styles.approvalBtnRow,
                  squircle(14),
                  { backgroundColor: c.accent, opacity: pressed ? 0.85 : 1 },
                ]}
                accessibilityRole="button"
              >
                {isChatThread ? (
                  <MessageSquare size={14} color={c.accentForeground} />
                ) : (
                  <SquareTerminal size={14} color={c.accentForeground} />
                )}
                <Text style={[styles.approvalBtnText, { color: c.accentForeground }]}>
                  {isChatThread ? "Open chat" : "Open terminal"}
                </Text>
              </Pressable>
            )}
            {canSwitchToChat && terminalId && (
              <Pressable
                onPress={() => void switchToChat()}
                disabled={!macOnline || busy}
                style={({ pressed }) => [
                  styles.approvalBtn,
                  styles.approvalBtnRow,
                  squircle(14),
                  {
                    backgroundColor: c.surface,
                    borderColor: c.border,
                    borderWidth: StyleSheet.hairlineWidth,
                    opacity: !macOnline || busy ? 0.45 : pressed ? 0.78 : 1,
                  },
                ]}
                accessibilityRole="button"
              >
                {busy ? (
                  <ActivityIndicator size="small" color={c.textSecondary} />
                ) : (
                  <Text style={[styles.approvalBtnText, { color: c.text }]}>Switch to Chat</Text>
                )}
              </Pressable>
            )}
          </View>
        ) : null}
      </View>
    );
  }

  // Stuck worker: honest status, last words, and recovery actions (never a broken question form).
  if (resolved.mode === "stuck") {
    const { terminalId, isChatThread, canOpenThread } = resolved;
    const carryOn = () => {
      if (busy) return;
      setBusy(true);
      void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
      macLink().replyTask(workdeskId, task.id, "Please carry on.", "tap", macId);
      setTimeout(() => setBusy(false), 1200);
    };
    const startOver = () => {
      if (busy) return;
      setBusy(true);
      void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
      macLink().startTask(workdeskId, task.id, undefined, macId);
      setTimeout(() => setBusy(false), 1200);
    };
    return (
      <View style={[styles.requestCard, squircle(18), { backgroundColor: c.surfaceElevated, borderColor: c.border }]}>
        <View style={styles.rowGap}>
          <View style={[styles.deckStatusDot, { backgroundColor: c.amber }]} />
          <Text style={[styles.reqBy, { color: c.textSecondary }]}>
            {req.byName} · Stuck
          </Text>
        </View>

        <Text style={[styles.reqQuestion, { color: c.text }]}>{req.text}</Text>
        {!!req.why && <Text style={[styles.timelineStepSub, { color: c.textSecondary }]}>{req.why}</Text>}
        {!!req.said && (
          <Text
            style={[
              styles.reqMonoDetail,
              squircle(11),
              { backgroundColor: c.surface, color: c.textSecondary, borderColor: c.borderSubtle },
            ]}
            numberOfLines={6}
          >
            It said: {req.said}
          </Text>
        )}

        <View style={styles.approvalRow}>
          <Pressable
            onPress={carryOn}
            disabled={!macOnline || busy}
            style={({ pressed }) => [
              styles.approvalBtn,
              squircle(14),
              { backgroundColor: c.accent, opacity: !macOnline || busy ? 0.45 : pressed ? 0.85 : 1 },
            ]}
            accessibilityRole="button"
          >
            <Text style={[styles.approvalBtnText, { color: c.accentForeground }]}>Carry on</Text>
          </Pressable>
          <Pressable
            onPress={startOver}
            disabled={!macOnline || busy}
            style={({ pressed }) => [
              styles.approvalBtn,
              squircle(14),
              {
                backgroundColor: c.surface,
                borderColor: c.border,
                borderWidth: StyleSheet.hairlineWidth,
                opacity: !macOnline || busy ? 0.45 : pressed ? 0.78 : 1,
              },
            ]}
            accessibilityRole="button"
          >
            <Text style={[styles.approvalBtnText, { color: c.text }]}>Start over</Text>
          </Pressable>
        </View>

        {canOpenThread && onSelectThread && terminalId && (
          <Pressable
            onPress={() => {
              void Haptics.selectionAsync();
              onSelectThread(terminalId);
            }}
            style={({ pressed }) => [
              styles.approvalBtn,
              styles.approvalBtnRow,
              squircle(14),
              {
                backgroundColor: c.surface,
                borderColor: c.borderSubtle,
                borderWidth: StyleSheet.hairlineWidth,
                opacity: pressed ? 0.78 : 1,
              },
            ]}
            accessibilityRole="button"
          >
            {isChatThread ? (
              <MessageSquare size={14} color={c.textSecondary} />
            ) : (
              <SquareTerminal size={14} color={c.textSecondary} />
            )}
            <Text style={[styles.approvalBtnText, { color: c.textSecondary }]}>
              {isChatThread ? "Open chat" : "Open terminal"}
            </Text>
          </Pressable>
        )}
      </View>
    );
  }

  // Fallback for any unknown future non-question request kind.
  if (resolved.mode === "info") {
    return (
      <View style={[styles.requestCard, squircle(18), { backgroundColor: c.surfaceElevated, borderColor: c.border }]}>
        <View style={styles.rowGap}>
          <View style={[styles.deckStatusDot, { backgroundColor: c.amber }]} />
          <Text style={[styles.reqBy, { color: c.textSecondary }]}>{req.byName} · Needs attention</Text>
        </View>
        <Text style={[styles.reqQuestion, { color: c.text }]}>{req.text}</Text>
        {!!req.why && <Text style={[styles.timelineStepSub, { color: c.textSecondary }]}>{req.why}</Text>}
      </View>
    );
  }

  const isApproval = resolved.mode === "approve";
  const isCheck = resolved.mode === "check";
  const hasOptions = !!req.options && req.options.length > 0;

  const submit = (text: string) => {
    const clean = text.trim();
    if (!clean) return;
    void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
    macLink().answerTaskRequest(workdeskId, task.id, req.id, clean, "tap", macId);
    setCustom("");
  };

  return (
    <View style={[styles.requestCard, squircle(18), { backgroundColor: c.surfaceElevated, borderColor: c.border }]}>
      <View style={styles.rowGap}>
        <View style={[styles.deckStatusDot, { backgroundColor: c.amber }]} />
        <Text style={[styles.reqBy, { color: c.textSecondary }]}>
          {req.byName} · {isCheck ? "Finished, waiting for your look" : isApproval ? "Approval needed" : "Question"}
        </Text>
      </View>

      <Text style={[styles.reqQuestion, { color: c.text }]}>{req.text}</Text>
      {!!req.why && <Text style={[styles.timelineStepSub, { color: c.textSecondary }]}>{req.why}</Text>}

      {hasOptions && (
        <View style={{ gap: 7, marginTop: 2 }}>
          {req.options!.map((opt) => {
            const picked = selected.includes(opt.label);
            return (
              <Pressable
                key={opt.label}
                onPress={() => {
                  if (req.multi) {
                    void Haptics.selectionAsync();
                    setSelected((prev) =>
                      prev.includes(opt.label) ? prev.filter((x) => x !== opt.label) : [...prev, opt.label],
                    );
                  } else {
                    submit(opt.label);
                  }
                }}
                style={({ pressed }) => [
                  styles.reqOption,
                  squircle(14),
                  {
                    backgroundColor: picked ? c.accentSoft : c.surface,
                    borderColor: picked ? c.accent : c.borderSubtle,
                    opacity: pressed ? 0.78 : 1,
                  },
                ]}
              >
                <View style={{ flex: 1, gap: 2 }}>
                  <View style={styles.rowGap}>
                    <Text style={[styles.reqOptLabel, { color: c.text }]}>{opt.label}</Text>
                    {opt.recommended && <Text style={[styles.recTag, { color: c.textMuted }]}>Recommended</Text>}
                  </View>
                  {!!opt.detail && <Text style={[styles.reqOptDetail, { color: c.textMuted }]}>{opt.detail}</Text>}
                </View>
                {picked && <Check size={15} color={c.text} />}
              </Pressable>
            );
          })}
          {req.multi && selected.length > 0 && (
            <Pressable
              onPress={() => submit(selected.join(", "))}
              style={[styles.multiSubmitBtn, squircle(14), { backgroundColor: c.accent }]}
            >
              <Text style={[styles.multiSubmitText, { color: c.accentForeground }]}>Send ({selected.length})</Text>
            </Pressable>
          )}
        </View>
      )}

      {isCheck && (
        <View style={styles.approvalRow}>
          <Pressable
            onPress={() => submit(LOOKS_GOOD)}
            style={({ pressed }) => [styles.approvalBtn, squircle(14), { backgroundColor: c.accent, opacity: pressed ? 0.85 : 1 }]}
            accessibilityRole="button"
          >
            <Text style={[styles.approvalBtnText, { color: c.accentForeground }]}>{LOOKS_GOOD}</Text>
          </Pressable>
        </View>
      )}

      {!hasOptions && isApproval && (
        <View style={styles.approvalRow}>
          <Pressable
            onPress={() => submit("Don't")}
            style={[styles.approvalBtn, squircle(14), { backgroundColor: c.surface, borderColor: c.border, borderWidth: StyleSheet.hairlineWidth }]}
          >
            <Text style={[styles.approvalBtnText, { color: c.textSecondary }]}>Don't</Text>
          </Pressable>
          <Pressable
            onPress={() => submit("Go ahead")}
            style={[styles.approvalBtn, squircle(14), { backgroundColor: c.accent }]}
          >
            <Text style={[styles.approvalBtnText, { color: c.accentForeground }]}>Go ahead</Text>
          </Pressable>
        </View>
      )}

      <View style={[styles.reqInputRow, squircle(14), { backgroundColor: c.surface, borderColor: c.borderSubtle }]}>
        <TextInput
          value={custom}
          onChangeText={setCustom}
          placeholder={isCheck ? "Or say what still needs doing" : "Or write your answer..."}
          placeholderTextColor={c.textMuted}
          style={[styles.reqInput, { color: c.text }]}
          returnKeyType="send"
          onSubmitEditing={() => submit(custom)}
        />
        <Pressable
          onPress={() => submit(custom)}
          disabled={!custom.trim()}
          style={[styles.reqSendBtn, { backgroundColor: custom.trim() ? c.accent : c.accentSoft }]}
        >
          <ArrowUp size={15} color={custom.trim() ? c.accentForeground : c.textMuted} />
        </Pressable>
      </View>
    </View>
  );
}

function BoardEmpty({ title, body }: { title: string; body: string }) {
  const { c } = useTheme();
  const onWallpaper = useOnWallpaper();
  return (
    <View
      style={[
        styles.emptyCard,
        squircle(22),
        { backgroundColor: onWallpaper ? alpha(c.bg, 0.74) : c.surface, borderColor: c.borderSubtle },
      ]}
    >
      <Text style={[styles.emptyTitle, { color: c.text }]}>{title}</Text>
      <Text style={[styles.emptyBody, { color: c.textMuted }]}>{body}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  rowBetween: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 8 },
  rowGap: { flexDirection: "row", alignItems: "center", gap: 6 },
  boardToolbar: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingHorizontal: 18,
    paddingTop: 4,
    paddingBottom: 8,
  },
  scopeBtn: { flexDirection: "row", alignItems: "center", gap: 5, maxWidth: "70%" },
  scopeBtnText: { fontSize: 15, fontWeight: "600", letterSpacing: -0.2 },
  toolIconBtn: { width: 34, height: 34, alignItems: "center", justifyContent: "center" },
  scopeMenuAnchor: { position: "absolute", top: 44, left: 16, zIndex: 30 },
  catPopoverAnchor: { position: "absolute", top: 58, alignSelf: "center", zIndex: 30 },
  morePopoverAnchor: { position: "absolute", top: 58, right: 16, zIndex: 30 },
  popoverMenu: {
    paddingVertical: 4,
    borderWidth: StyleSheet.hairlineWidth,
    minWidth: 185,
    shadowColor: "#000",
    shadowOpacity: 0.3,
    shadowRadius: 18,
    shadowOffset: { width: 0, height: 8 },
  },
  popoverRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 12,
    paddingHorizontal: 14,
    paddingVertical: 11,
  },
  popoverLabel: { fontSize: 14.5, fontWeight: "600", letterSpacing: -0.15 },
  inlineSearchBox: {
    flex: 1,
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    marginRight: 8,
    paddingHorizontal: 11,
    height: 36,
    borderWidth: StyleSheet.hairlineWidth,
  },
  searchBox: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    marginHorizontal: 16,
    marginBottom: 8,
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderWidth: StyleSheet.hairlineWidth,
  },
  searchInput: { flex: 1, fontSize: 14.5, paddingVertical: 0 },
  sectionToggle: {
    flexDirection: "row",
    alignItems: "center",
    gap: 5,
    paddingHorizontal: 4,
    paddingVertical: 6,
  },
  sectionTitle: { fontSize: 13.5, fontWeight: "600", letterSpacing: -0.1 },
  sectionPanel: { paddingHorizontal: 4, paddingVertical: 6, borderWidth: StyleSheet.hairlineWidth },
  boardRow: {
    flexDirection: "row",
    alignItems: "flex-start",
    gap: 12,
    paddingHorizontal: 8,
    paddingVertical: 11,
  },
  boardRowIcon: { paddingTop: 2 },
  statusRing: { width: 17, height: 17, borderRadius: 8.5 },
  boardRowTitle: { fontSize: 15.5, fontWeight: "600", lineHeight: 20, letterSpacing: -0.2 },
  boardRowTime: { fontSize: 12, fontWeight: "500" },
  boardRowSub: { fontSize: 13.5, lineHeight: 18 },
  scheduleTitleRow: { flexDirection: "row", alignItems: "flex-start", gap: 8 },
  schedulePlaceRow: { flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: 7 },
  placeBadge: { paddingHorizontal: 7, paddingVertical: 2.5, maxWidth: "100%" },
  placeBadgeText: { fontSize: 11.5, fontWeight: "600" },
  inlineStartPill: {
    paddingHorizontal: 12,
    paddingVertical: 5,
    borderWidth: StyleSheet.hairlineWidth,
  },
  inlineStartText: { fontSize: 13, fontWeight: "600" },
  miniArtifactChip: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    paddingHorizontal: 10,
    paddingVertical: 7,
    borderWidth: StyleSheet.hairlineWidth,
    maxWidth: 180,
  },
  miniArtifactText: { fontSize: 12, fontWeight: "600", flexShrink: 1 },
  boardComposerWrap: {
    position: "absolute",
    left: 0,
    right: 0,
    bottom: 0,
    paddingHorizontal: BAR_EDGE,
  },
  boardFade: { position: "absolute", left: 0, right: 0, bottom: 0, top: -36 },
  addTaskPill: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    height: BAR_HEIGHT,
    paddingLeft: 18,
    paddingRight: 7,
    borderWidth: StyleSheet.hairlineWidth,
  },
  addTaskInput: { flex: 1, fontSize: 16, paddingVertical: 8 },
  addTaskSend: { width: 40, height: 40, borderRadius: 20, alignItems: "center", justifyContent: "center" },

  // Swipeable Deck
  deckScreen: { flex: 1 },
  deckHeader: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingHorizontal: 14,
    paddingBottom: 10,
  },
  deckIconBtn: { width: 42, height: 42, alignItems: "center", justifyContent: "center" },
  deckCenter: { flex: 1, alignItems: "center", gap: 6, paddingHorizontal: 10 },
  deckCatRow: { flexDirection: "row", alignItems: "center", gap: 4 },
  deckCatLabel: { fontSize: 16, fontWeight: "700", letterSpacing: -0.25 },
  dotRow: { flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 5, height: 6 },
  dotPill: { height: 4, borderRadius: 2 },
  deckTitle: { fontSize: 26, fontWeight: "700", lineHeight: 31, letterSpacing: -0.55 },
  deckSummary: { fontSize: 15.5, lineHeight: 22 },
  deckMetaRow: { flexDirection: "row", alignItems: "center", gap: 6, flexWrap: "wrap", paddingTop: 2 },
  deckStatusDot: { width: 7, height: 7, borderRadius: 3.5 },
  deckStatusText: { fontSize: 13.5, fontWeight: "600" },
  deckStatusSep: { fontSize: 13 },
  deckStatusTime: { fontSize: 13.5, fontWeight: "500" },
  completeBtn: {
    flexDirection: "row",
    alignItems: "center",
    gap: 5,
    marginLeft: "auto",
    paddingHorizontal: 11,
    paddingVertical: 7,
    borderWidth: StyleSheet.hairlineWidth,
  },
  completeBtnText: { fontSize: 13, fontWeight: "600" },
  madeFrom: {
    alignSelf: "flex-start",
    maxWidth: "100%",
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    paddingHorizontal: 10,
    paddingVertical: 6,
  },
  madeFromText: { fontSize: 12.5, fontWeight: "500", flexShrink: 1 },
  verifierRow: {
    flexDirection: "row",
    alignItems: "flex-start",
    gap: 8,
    paddingTop: 10,
    marginTop: 2,
    borderTopWidth: StyleSheet.hairlineWidth,
  },
  verifierText: { fontSize: 13.5, lineHeight: 19 },
  verifierNote: { fontSize: 12, lineHeight: 16 },
  thenStatusRow: { flexDirection: "row", alignItems: "flex-start", gap: 6 },
  thenStatusText: { fontSize: 13, lineHeight: 18, fontWeight: "600", flexShrink: 1 },
  deckArtifactCard: {
    width: 176,
    padding: 12,
    gap: 5,
    borderWidth: StyleSheet.hairlineWidth,
  },
  deckArtKind: { fontSize: 10, fontWeight: "700", letterSpacing: 0.6 },
  deckArtTitle: { fontSize: 13.5, fontWeight: "700", lineHeight: 18, letterSpacing: -0.15 },
  deckArtMeta: { fontSize: 11.5 },
  timelineCard: {
    padding: 15,
    gap: 14,
    borderWidth: StyleSheet.hairlineWidth,
  },
  earlierToggle: { flexDirection: "row", alignItems: "center", gap: 6, paddingVertical: 2 },
  earlierText: { fontSize: 14, fontWeight: "600" },
  timelineList: { paddingLeft: 4 },
  timelineItem: { flexDirection: "row", gap: 11 },
  railCol: { width: 12, alignItems: "center", paddingTop: 6 },
  railDotDone: { width: 7, height: 7, borderRadius: 3.5 },
  railLine: { width: 1.5, flex: 1, marginTop: 4 },
  timelineStepTitle: { fontSize: 14.5, fontWeight: "600", lineHeight: 19, letterSpacing: -0.1 },
  timelineStepSub: { fontSize: 13, lineHeight: 18 },
  activeStepRow: { flexDirection: "row", alignItems: "flex-start", gap: 11 },
  activeRing: { width: 17, height: 17, borderRadius: 8.5, borderWidth: 2, marginTop: 2 },
  activeStepTitle: { fontSize: 16, fontWeight: "700", lineHeight: 21, letterSpacing: -0.25 },
  activeStepSub: { fontSize: 14, lineHeight: 19 },
  replyCard: {
    padding: 14,
    gap: 8,
    borderWidth: StyleSheet.hairlineWidth,
  },
  msgAuthor: { fontSize: 12.5, fontWeight: "700" },
  msgTime: { fontSize: 11.5 },
  fileChipWrap: { flexDirection: "row", flexWrap: "wrap", gap: 6, paddingTop: 4 },
  fileChip: {
    flexDirection: "row",
    alignItems: "center",
    gap: 5,
    paddingHorizontal: 9,
    paddingVertical: 5,
    borderWidth: StyleSheet.hairlineWidth,
    maxWidth: "100%",
  },
  fileChipText: { fontFamily: type.mono, fontSize: 11.5 },
  deckSectionKicker: { fontSize: 11, fontWeight: "700", letterSpacing: 0.7 },
  checkRow: { flexDirection: "row", alignItems: "flex-start", gap: 9 },
  requestCard: { padding: 14, gap: 9, borderWidth: StyleSheet.hairlineWidth },
  reqBy: { fontSize: 12.5, fontWeight: "700" },
  reqQuestion: { fontSize: 15, fontWeight: "600", lineHeight: 21, letterSpacing: -0.15 },
  reqOption: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    paddingHorizontal: 12,
    paddingVertical: 10,
    borderWidth: StyleSheet.hairlineWidth,
  },
  reqOptLabel: { fontSize: 14, fontWeight: "600" },
  reqOptDetail: { fontSize: 12, lineHeight: 16 },
  recTag: { fontSize: 11, fontWeight: "600" },
  multiSubmitBtn: { alignItems: "center", paddingVertical: 10 },
  multiSubmitText: { fontSize: 14, fontWeight: "700" },
  approvalRow: { flexDirection: "row", gap: 8, marginTop: 2 },
  approvalBtn: { flex: 1, alignItems: "center", justifyContent: "center", paddingVertical: 10 },
  approvalBtnRow: { flexDirection: "row", gap: 6 },
  approvalBtnText: { fontSize: 14, fontWeight: "600" },
  reqMonoDetail: {
    fontFamily: type.mono,
    fontSize: 12,
    lineHeight: 17,
    paddingHorizontal: 10,
    paddingVertical: 8,
    borderWidth: StyleSheet.hairlineWidth,
  },
  reqFootNote: { fontSize: 11.5, lineHeight: 16 },
  reqLinkText: { fontSize: 12.5, fontWeight: "600" },
  reqInputRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    paddingLeft: 12,
    paddingRight: 5,
    paddingVertical: 5,
    borderWidth: StyleSheet.hairlineWidth,
  },
  reqInput: { flex: 1, fontSize: 14, paddingVertical: 6 },
  reqSendBtn: { width: 30, height: 30, borderRadius: 15, alignItems: "center", justifyContent: "center" },
  /** Ends the page softly above the bar. */
  deckFade: { position: "absolute", left: 0, right: 0, top: -36, height: 36 },
  deckBottomBar: {
    paddingHorizontal: BAR_EDGE,
    paddingTop: 10,
  },
  startTaskCta: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 8,
    height: BAR_HEIGHT,
  },
  startTaskCtaText: { fontSize: 16, fontWeight: "700", letterSpacing: -0.2 },
  deckReplyRow: { flexDirection: "row", alignItems: "center", gap: 10 },
  deckChatBtn: { width: BAR_HEIGHT, height: BAR_HEIGHT, alignItems: "center", justifyContent: "center" },
  deckReplyPill: {
    flex: 1,
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    height: BAR_HEIGHT,
    paddingLeft: 18,
    paddingRight: 7,
    borderWidth: StyleSheet.hairlineWidth,
  },
  deckReplyInput: { flex: 1, fontSize: 16, paddingVertical: 8 },
  emptyCard: {
    padding: 28,
    alignItems: "center",
    gap: 6,
    borderWidth: StyleSheet.hairlineWidth,
  },
  emptyTitle: { fontSize: 16, fontWeight: "700" },
  emptyBody: { fontSize: 13.5, textAlign: "center", lineHeight: 19, maxWidth: 260 },
});
