import * as Clipboard from "expo-clipboard";
import * as Haptics from "expo-haptics";
import {
  ArrowDownUp,
  Bot,
  Brain,
  Check,
  ChevronDown,
  ChevronRight,
  CircleAlert,
  Copy,
  CornerDownRight,
  FilePenLine,
  FileText,
  Globe,
  Image as ImageIcon,
  MessageSquareText,
  Search,
  TerminalSquare,
  X,
} from "lucide-react-native";
import { memo, useCallback, useMemo, useRef, useState } from "react";
import {
  FlatList,
  Modal,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
  type NativeScrollEvent,
  type NativeSyntheticEvent,
} from "react-native";
import Animated, { FadeIn } from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { elapsed, type Step, type WorkSummary } from "../../chat/phoneThread";
import { GlassSurface, squircle } from "../Glass";
import { Pulse, WorkingMark } from "../Pulse";
import { alpha, type, useTheme } from "../theme";
import { useElapsed } from "../useElapsed";
import { Picture } from "./Picture";
import { useTextBacking } from "../WallpaperLayers";

type StepFilter = "all" | "actions" | "thoughts" | "errors";
type StepOrder = "latest" | "timeline";
type ToolStep = Extract<Step, { kind: "tool" }>;
type Family = NonNullable<ToolStep["family"]>;

/** Past this many steps the sheet offers a search field. */
const SEARCH_AT = 20;

/** Shorten long absolute Mac paths into readable relative tail segments for mobile scanning. */
export function compactDetail(detail: string | null): string | null {
  if (!detail) return null;
  const trimmed = detail.trim();
  if (!trimmed) return null;
  // Looks like a file path (no spaces before first slash, starts with / or ~/)
  if (/^(\/|~\/)\S+$/.test(trimmed)) {
    const parts = trimmed.split("/").filter(Boolean);
    if (parts.length > 3) {
      return `…/${parts.slice(-3).join("/")}`;
    }
  }
  return trimmed;
}

/** One quiet line for what the agent is touching right now: the running step's file, command or query. */
export function liveDetail(work: WorkSummary | null): string | null {
  if (!work) return null;
  for (let i = work.steps.length - 1; i >= 0; i--) {
    const s = work.steps[i];
    if (s.kind === "tool") {
      if (s.status !== "running") return null;
      const d = compactDetail(s.detail);
      return d ? d.replace(/\s+/g, " ") : null;
    }
    if (s.kind === "thought" && s.live) return null;
  }
  return null;
}

/**
 * The calm line a settled turn keeps above its reply: `Worked for 1m 42s` when the Mac
 * (or this phone, having watched it) knows how long it took, else the model's own
 * `Ran 6 steps`. Never a step number.
 */
export function workSummaryLabel(work: WorkSummary, durationMs?: number | null): string {
  const ms = durationMs ?? work.durationMs ?? null;
  if (!work.running && ms && ms >= 1000) return `Worked for ${elapsed(ms)}`;
  return work.label;
}

const HELPER_FAMILIES: ReadonlySet<Family> = new Set(["agent_start", "agent_message", "agent_wait", "helper"]);

function isHelper(step: ToolStep): boolean {
  return (step.family != null && HELPER_FAMILIES.has(step.family)) || step.subagentSteps > 0 || (step.children?.length ?? 0) > 0;
}

function toolIconFor(step: ToolStep) {
  if (step.status === "error") return CircleAlert;
  if (isHelper(step)) return Bot;
  switch (step.family) {
    case "reading":
    case "canvas_read":
    case "memory":
      return FileText;
    case "editing":
    case "canvas_draw":
    case "remember":
    case "tasks":
    case "planning":
      return FilePenLine;
    case "searching":
      return Search;
    case "web_search":
    case "web_page":
    case "browsing":
      return Globe;
    case "command":
    case "tests":
    case "building":
    case "git":
    case "installing":
      return TerminalSquare;
  }
  // An older model without families: read it off the words.
  const t = step.title.toLowerCase();
  if (t.startsWith("read")) return FileText;
  if (t.startsWith("edit") || t.startsWith("drew")) return FilePenLine;
  if (t.startsWith("search")) return Search;
  if (t.startsWith("brows") || t.includes("web")) return Globe;
  if (t.includes("agent") || t.includes("helper")) return Bot;
  return TerminalSquare;
}

// ── Chapters ──────────────────────────────────────────────────────────────

type ChapterGroup = "explore" | "change" | "run";

function groupOf(step: ToolStep): ChapterGroup | null {
  if (isHelper(step) || !step.family) return null;
  switch (step.family) {
    case "reading":
    case "searching":
    case "web_search":
    case "web_page":
    case "canvas_read":
    case "memory":
      return "explore";
    case "editing":
    case "canvas_draw":
    case "remember":
    case "tasks":
    case "planning":
      return "change";
    default:
      return "run";
  }
}

function plural(n: number, one: string, many = `${one}s`): string {
  return `${n} ${n === 1 ? one : many}`;
}

function familyPhrase(family: Family, n: number): string {
  switch (family) {
    case "reading": return `read ${plural(n, "file")}`;
    case "searching": return plural(n, "search", "searches");
    case "web_search": return plural(n, "web search", "web searches");
    case "web_page": return `read ${plural(n, "page")}`;
    case "canvas_read": return "looked at the canvas";
    case "memory": return "checked memory";
    case "editing": return `edited ${plural(n, "file")}`;
    case "canvas_draw": return "drew on the canvas";
    case "remember": return "saved to memory";
    case "tasks": return "updated tasks";
    case "planning": return "made a plan";
    case "command": return `ran ${plural(n, "command")}`;
    case "tests": return n > 1 ? `ran tests ${n}×` : "ran tests";
    case "building": return n > 1 ? `built ${n}×` : "built";
    case "git": return "used git";
    case "installing": return "installed packages";
    case "browsing": return "used the browser";
    default: return `used ${plural(n, "tool")}`;
  }
}

/** "Read 6 files, 2 searches", in the order they first happened. */
function chapterTitle(tools: ToolStep[]): string {
  const counts = new Map<Family, number>();
  for (const t of tools) if (t.family) counts.set(t.family, (counts.get(t.family) ?? 0) + 1);
  const phrases = [...counts.entries()].map(([f, n]) => familyPhrase(f, n));
  const head = phrases.slice(0, 2).join(", ") + (phrases.length > 2 ? " and more" : "");
  return head.charAt(0).toUpperCase() + head.slice(1);
}

type Block =
  | { type: "step"; key: string; step: Step }
  | {
      type: "chapter";
      key: string;
      title: string;
      items: Step[];
      tools: number;
      errors: number;
      running: boolean;
      /** The newest action inside, for the folded preview line. */
      last: ToolStep;
      /** Changes whenever anything inside does: what the memoized card compares. */
      sig: string;
    };

function stepSig(s: Step): string {
  switch (s.kind) {
    case "tool": return `${s.key}:${s.status}:${s.title}:${s.detail?.length ?? 0}:${s.output?.length ?? 0}:${s.subagentSteps}:${s.children?.length ?? 0}`;
    case "thought": return `${s.key}:${s.live ? 1 : 0}:${s.text.length}`;
    case "said": return `${s.key}:${s.text.length}`;
    case "picture": return `${s.key}:${s.ref}`;
  }
}

/**
 * Consecutive actions of one sort (exploring, changing things, running things) fold into
 * one chapter. Thoughts in between ride along; something the agent *said* ends a chapter
 * (it's a milestone), and helpers always stand on their own so they're easy to find.
 * A run of one stays a plain step.
 */
function chapters(steps: Step[]): Block[] {
  const out: Block[] = [];
  let open: { group: ChapterGroup; items: Step[]; tools: ToolStep[] } | null = null;
  let carry: Step[] = [];

  const flushCarry = () => {
    for (const s of carry) out.push({ type: "step", key: s.key, step: s });
    carry = [];
  };
  const close = () => {
    if (!open) return;
    if (open.tools.length < 2) {
      for (const s of open.items) out.push({ type: "step", key: s.key, step: s });
    } else {
      const tools = open.tools;
      out.push({
        type: "chapter",
        key: `ch-${open.items[0].key}`,
        title: chapterTitle(tools),
        items: open.items,
        tools: tools.length,
        errors: tools.filter((t) => t.status === "error").length,
        running: tools.some((t) => t.status === "running"),
        last: tools[tools.length - 1],
        sig: open.items.map(stepSig).join("|"),
      });
    }
    open = null;
  };

  for (const s of steps) {
    if (s.kind === "tool") {
      const g = groupOf(s);
      if (open && g === open.group) {
        open.items.push(...carry, s);
        open.tools.push(s);
        carry = [];
        continue;
      }
      close();
      flushCarry();
      if (g) open = { group: g, items: [s], tools: [s] };
      else out.push({ type: "step", key: s.key, step: s });
      continue;
    }
    if (s.kind === "said") {
      close();
      flushCarry();
      out.push({ type: "step", key: s.key, step: s });
      continue;
    }
    // Thoughts and pictures: held until we know whether the chapter goes on.
    if (open) carry.push(s);
    else out.push({ type: "step", key: s.key, step: s });
  }
  close();
  flushCarry();
  return out;
}

// ── The summary line under a settled turn ────────────────────────────────

/**
 * Threaded work-summary line tucked neatly above an assistant card (Claude Duet style:
 * `↳ Worked for 1m 42s ›`). Tap to inspect thinking, commands, files, and tool outputs.
 */
export const WorkRow = memo(function WorkRow({
  work,
  terminalId,
  durationMs,
  animate = false,
}: {
  work: WorkSummary;
  terminalId: string;
  /** How long the turn took, when this phone watched it happen. */
  durationMs?: number | null;
  /** Only fade in when appearing live during an active turn; historical rows render instantly with zero scroll pop. */
  animate?: boolean;
}) {
  const { c } = useTheme();
  const backing = useTextBacking();
  const tone = backing ? c.textSecondary : c.textMuted;
  const [open, setOpen] = useState(false);
  const label = workSummaryLabel(work, durationMs);
  return (
    <>
      <Animated.View entering={animate ? FadeIn.duration(180) : undefined}>
        <Pressable
          onPress={() => {
            void Haptics.selectionAsync();
            setOpen(true);
          }}
          hitSlop={8}
          style={({ pressed }) => [styles.row, backing, { opacity: pressed ? 0.65 : 1 }]}
          accessibilityRole="button"
          accessibilityLabel={`${label}. Show the steps.`}
        >
          <Pulse on={work.running} style={styles.rowInner}>
            {work.running ? (
              <WorkingMark color={c.warmAccent} size={4} />
            ) : (
              <CornerDownRight size={13} color={tone} />
            )}
            <Text style={[styles.rowText, { color: tone }]} numberOfLines={1}>
              {label}
            </Text>
            <ChevronRight size={13} color={tone} />
          </Pulse>
        </Pressable>
      </Animated.View>
      {open && (
        <StepsSheet
          steps={work.steps}
          title={label}
          running={work.running}
          open
          onClose={() => setOpen(false)}
          terminalId={terminalId}
        />
      )}
    </>
  );
});

// ── The steps sheet ──────────────────────────────────────────────────────

export function StepsSheet({
  steps,
  title,
  running = false,
  open,
  onClose,
  terminalId,
  startedAt,
}: {
  steps: Step[];
  title: string;
  running?: boolean;
  open: boolean;
  onClose: () => void;
  terminalId: string;
  /** When the live turn began, for the timer on the live card. */
  startedAt?: number | null;
}) {
  const { c, dark } = useTheme();
  const insets = useSafeAreaInsets();
  // Oldest first is the stable order: new steps land at the end instead of shoving every row down.
  const [order, setOrder] = useState<StepOrder>("timeline");
  const [filter, setFilter] = useState<StepFilter>("all");
  const [query, setQuery] = useState("");
  /** Chapters the person opened or closed, against each chapter's default. */
  const [toggled, setToggled] = useState<ReadonlySet<string>>(() => new Set());
  const listRef = useRef<FlatList<Block> | null>(null);
  const atEnd = useRef(true);
  const placed = useRef(false);

  const counts = useMemo(() => {
    let actions = 0;
    let thoughts = 0;
    let errors = 0;
    for (const s of steps) {
      if (s.kind === "tool") {
        actions += 1;
        if (s.status === "error") errors += 1;
      } else if (s.kind === "thought" || s.kind === "said") {
        thoughts += 1;
      }
    }
    return { total: steps.length, actions, thoughts, errors };
  }, [steps]);

  // The live step, pinned in the card at the top while it runs.
  const active = useMemo<Step | null>(() => {
    if (!running) return null;
    for (let i = steps.length - 1; i >= 0; i--) {
      const s = steps[i];
      if ((s.kind === "tool" && s.status === "running") || (s.kind === "thought" && s.live)) return s;
    }
    return steps[steps.length - 1] ?? null;
  }, [steps, running]);

  const q = query.trim().toLowerCase();
  const flat = filter !== "all" || q.length > 0;

  const blocks = useMemo<Block[]>(() => {
    let out: Block[];
    if (!flat) {
      out = chapters(steps);
    } else {
      out = steps
        .filter((s) => {
          if (filter === "actions" && s.kind !== "tool") return false;
          if (filter === "thoughts" && s.kind !== "thought" && s.kind !== "said") return false;
          if (filter === "errors" && !(s.kind === "tool" && s.status === "error")) return false;
          if (!q) return true;
          const hay =
            s.kind === "tool"
              ? `${s.title}\n${s.detail ?? ""}\n${s.output ?? ""}`
              : s.kind === "picture"
                ? ""
                : s.text;
          return hay.toLowerCase().includes(q);
        })
        .map((s) => ({ type: "step" as const, key: s.key, step: s }));
    }
    return order === "latest" ? [...out].reverse() : out;
  }, [steps, filter, q, flat, order]);

  const isExpanded = useCallback(
    (b: Extract<Block, { type: "chapter" }>) => (b.errors > 0) !== toggled.has(b.key),
    [toggled],
  );
  const toggleChapter = useCallback((key: string) => {
    void Haptics.selectionAsync();
    setToggled((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  }, []);

  const onScroll = useCallback((e: NativeSyntheticEvent<NativeScrollEvent>) => {
    const { contentOffset, contentSize, layoutMeasurement } = e.nativeEvent;
    atEnd.current = contentSize.height - (contentOffset.y + layoutMeasurement.height) < 96;
  }, []);

  // Follow a live run only while the person is already at its end; never yank them back from reading.
  const onContentSizeChange = useCallback(() => {
    if (order !== "timeline" || flat) return;
    if (!placed.current) {
      placed.current = true;
      if (running) listRef.current?.scrollToEnd({ animated: false });
      return;
    }
    if (running && atEnd.current) listRef.current?.scrollToEnd({ animated: true });
  }, [order, flat, running]);

  const renderItem = useCallback(
    ({ item }: { item: Block }) =>
      item.type === "chapter" ? (
        <ChapterCard block={item} expanded={isExpanded(item)} onToggle={toggleChapter} terminalId={terminalId} />
      ) : (
        <StepLine step={item.step} terminalId={terminalId} />
      ),
    [isExpanded, toggleChapter, terminalId],
  );

  if (!open) return null;

  const showFilterRow = counts.total > 3 && (counts.thoughts > 0 || counts.errors > 0);
  const showSearch = counts.total > SEARCH_AT;
  const subtitleBits = [
    `${counts.actions} ${counts.actions === 1 ? "action" : "actions"}`,
    counts.thoughts > 0 ? `${counts.thoughts} ${counts.thoughts === 1 ? "thought" : "thoughts"}` : null,
    counts.errors > 0 ? `${counts.errors} ${counts.errors === 1 ? "error" : "errors"}` : null,
  ].filter(Boolean);
  const chipFill = dark ? "rgba(255,255,255,0.08)" : "rgba(0,0,0,0.06)";

  return (
    <Modal visible animationType="slide" presentationStyle="pageSheet" onRequestClose={onClose}>
      <View style={[styles.sheet, { backgroundColor: c.bg }]}>
        <View style={styles.grabberWrap}>
          <View style={[styles.grabber, { backgroundColor: c.textFaint }]} />
        </View>

        <View style={[styles.sheetHead, { borderBottomColor: c.borderSubtle }]}>
          <View style={{ flex: 1, gap: 2 }}>
            <View style={styles.titleRow}>
              {running && (
                <Pulse on>
                  <View style={[styles.liveDot, { backgroundColor: c.green }]} />
                </Pulse>
              )}
              <Text style={[styles.sheetTitle, { color: c.text }]} numberOfLines={1}>
                {running ? "Live steps" : title}
              </Text>
            </View>
            <Text style={[styles.sheetSub, { color: c.textMuted }]} numberOfLines={1}>
              {subtitleBits.join(" · ") || `${counts.total} items`}
            </Text>
          </View>

          <Pressable
            onPress={() => {
              void Haptics.selectionAsync();
              setOrder((o) => (o === "latest" ? "timeline" : "latest"));
            }}
            hitSlop={6}
            style={({ pressed }) => [styles.orderBtn, squircle(12), { backgroundColor: chipFill, opacity: pressed ? 0.7 : 1 }]}
            accessibilityRole="button"
            accessibilityLabel={order === "latest" ? "Sorted newest first. Switch to timeline." : "Sorted oldest first. Switch to latest."}
          >
            <ArrowDownUp size={13} color={c.textSecondary} />
            <Text style={[styles.orderText, { color: c.text }]}>{order === "latest" ? "Latest" : "Timeline"}</Text>
          </Pressable>

          <Pressable
            onPress={() => {
              void Haptics.selectionAsync();
              onClose();
            }}
            hitSlop={10}
            accessibilityLabel="Close"
            style={({ pressed }) => ({ opacity: pressed ? 0.78 : 1 })}
          >
            <GlassSurface radius={18} interactive style={styles.closeBtn}>
              <X size={17} color={c.text} />
            </GlassSurface>
          </Pressable>
        </View>

        {/* The live step, pinned, so a 100-step run is readable at a glance */}
        {active && (
          <View style={[styles.nowWrap, { borderBottomColor: c.borderSubtle }]}>
            <LiveNowCard step={active} startedAt={startedAt ?? null} />
          </View>
        )}

        {(showSearch || showFilterRow) && (
          <View style={[styles.filterRowWrap, { borderBottomColor: c.borderSubtle }]}>
            {showSearch && (
              <View style={[styles.search, squircle(12), { backgroundColor: chipFill }]}>
                <Search size={14} color={c.textMuted} />
                <TextInput
                  value={query}
                  onChangeText={setQuery}
                  placeholder="Search steps, files, commands"
                  placeholderTextColor={c.textMuted}
                  style={[styles.searchInput, { color: c.text }]}
                  autoCorrect={false}
                  autoCapitalize="none"
                  returnKeyType="search"
                  clearButtonMode="never"
                  accessibilityLabel="Search steps"
                />
                {query.length > 0 && (
                  <Pressable onPress={() => setQuery("")} hitSlop={10} accessibilityRole="button" accessibilityLabel="Clear search">
                    <X size={14} color={c.textMuted} />
                  </Pressable>
                )}
              </View>
            )}
            {showFilterRow && (
              <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.filterRow} keyboardShouldPersistTaps="handled">
                <FilterChip label={`All · ${counts.total}`} active={filter === "all"} onPress={() => setFilter("all")} />
                {counts.actions > 0 && (
                  <FilterChip label={`Actions · ${counts.actions}`} active={filter === "actions"} onPress={() => setFilter("actions")} />
                )}
                {counts.thoughts > 0 && (
                  <FilterChip label={`Thoughts · ${counts.thoughts}`} active={filter === "thoughts"} onPress={() => setFilter("thoughts")} />
                )}
                {counts.errors > 0 && (
                  <FilterChip
                    label={`Errors · ${counts.errors}`}
                    active={filter === "errors"}
                    dotColor={c.red}
                    onPress={() => setFilter("errors")}
                  />
                )}
              </ScrollView>
            )}
          </View>
        )}

        <FlatList
          ref={listRef}
          data={blocks}
          keyExtractor={(b) => b.key}
          renderItem={renderItem}
          contentContainerStyle={{ padding: 14, paddingBottom: insets.bottom + 28, gap: 8 }}
          initialNumToRender={18}
          maxToRenderPerBatch={14}
          windowSize={9}
          keyboardDismissMode="on-drag"
          keyboardShouldPersistTaps="handled"
          onScroll={onScroll}
          scrollEventThrottle={64}
          onContentSizeChange={onContentSizeChange}
          // Newest first: new steps arrive above without moving what's being read.
          maintainVisibleContentPosition={order === "latest" ? { minIndexForVisible: 0, autoscrollToTopThreshold: 32 } : undefined}
          ListEmptyComponent={
            <View style={styles.emptyWrap}>
              <Text style={[styles.emptyText, { color: c.textMuted }]}>
                {q ? `Nothing matches “${query.trim()}”.` : "No items match this filter."}
              </Text>
            </View>
          }
        />
      </View>
    </Modal>
  );
}

function FilterChip({
  label,
  active,
  dotColor,
  onPress,
}: {
  label: string;
  active: boolean;
  dotColor?: string;
  onPress: () => void;
}) {
  const { c, dark } = useTheme();
  return (
    <Pressable
      onPress={() => {
        void Haptics.selectionAsync();
        onPress();
      }}
      style={({ pressed }) => [
        styles.filterChip,
        squircle(11),
        {
          backgroundColor: active ? c.accent : dark ? "rgba(255,255,255,0.06)" : "rgba(0,0,0,0.05)",
          opacity: pressed ? 0.72 : 1,
        },
      ]}
      accessibilityRole="button"
      accessibilityState={{ selected: active }}
    >
      {dotColor && <View style={[styles.filterDot, { backgroundColor: dotColor }]} />}
      <Text style={[styles.filterChipText, { color: active ? c.accentForeground : c.textSecondary }]}>{label}</Text>
    </Pressable>
  );
}

function LiveNowCard({ step, startedAt }: { step: Step; startedAt: number | null }) {
  const { c, dark } = useTheme();
  const time = useElapsed(startedAt, true);
  const label =
    step.kind === "tool" ? step.title : step.kind === "thought" ? "Thinking" : step.kind === "said" ? "Updating" : "Working";
  const sub =
    step.kind === "tool"
      ? compactDetail(step.detail)
      : step.kind === "thought" || step.kind === "said"
        ? step.text.replace(/\s+/g, " ").trim()
        : null;

  return (
    <View
      style={[
        styles.nowCard,
        squircle(14),
        { backgroundColor: dark ? "rgba(255,255,255,0.06)" : "rgba(0,0,0,0.045)", borderColor: c.border },
      ]}
    >
      <Pulse on style={styles.nowBadge}>
        <View style={[styles.liveDot, { backgroundColor: c.green }]} />
        <Text style={[styles.nowKicker, { color: c.textSecondary }]}>{time ? `LIVE · ${time}` : "LIVE"}</Text>
      </Pulse>
      <Text style={[styles.nowTitle, { color: c.text }]} numberOfLines={1}>
        {label}
      </Text>
      {!!sub && (
        <Text style={[step.kind === "tool" ? styles.detail : styles.nowSub, { color: c.textMuted }]} numberOfLines={2}>
          {sub}
        </Text>
      )}
    </View>
  );
}

const ChapterCard = memo(
  function ChapterCard({
    block,
    expanded,
    onToggle,
    terminalId,
  }: {
    block: Extract<Block, { type: "chapter" }>;
    expanded: boolean;
    onToggle: (key: string) => void;
    terminalId: string;
  }) {
    const { c } = useTheme();
    const Icon = block.errors > 0 ? CircleAlert : toolIconFor(block.last);
    const preview = block.running ? `${block.last.title}${block.last.detail ? ` · ${compactDetail(block.last.detail)}` : ""}` : null;
    return (
      <View style={[styles.chapter, squircle(15), { backgroundColor: c.surface, borderColor: block.running ? c.border : c.borderSubtle }]}>
        <Pressable
          onPress={() => onToggle(block.key)}
          style={({ pressed }) => [styles.chapterHead, { opacity: pressed ? 0.7 : 1 }]}
          accessibilityRole="button"
          accessibilityState={{ expanded }}
          accessibilityLabel={`${block.title}. ${block.tools} steps. ${expanded ? "Hide" : "Show"} them.`}
        >
          <View style={[styles.chapterIcon, squircle(9), { backgroundColor: alpha(c.text, 0.06) }]}>
            <Icon size={14} color={block.errors > 0 ? c.red : block.running ? c.green : c.textSecondary} />
          </View>
          <View style={{ flex: 1, gap: 2 }}>
            <Pulse on={block.running} style={styles.toolHead}>
              <Text style={[styles.chapterTitle, { color: c.text }]} numberOfLines={1}>
                {block.title}
              </Text>
            </Pulse>
            <Text style={[styles.chapterMeta, { color: c.textMuted }]} numberOfLines={1}>
              {preview ?? `${block.tools} steps${block.errors > 0 ? ` · ${plural(block.errors, "error")}` : ""}`}
            </Text>
          </View>
          {block.errors > 0 && <View style={[styles.filterDot, { backgroundColor: c.red }]} />}
          {expanded ? <ChevronDown size={15} color={c.textMuted} /> : <ChevronRight size={15} color={c.textMuted} />}
        </Pressable>
        {expanded && (
          <Animated.View entering={FadeIn.duration(180)} style={[styles.chapterBody, { borderTopColor: c.borderSubtle }]}>
            {block.items.map((s) => (
              <StepLine key={s.key} step={s} terminalId={terminalId} nested />
            ))}
          </Animated.View>
        )}
      </View>
    );
  },
  (a, b) => a.block.sig === b.block.sig && a.block.title === b.block.title && a.expanded === b.expanded && a.terminalId === b.terminalId && a.onToggle === b.onToggle,
);

/** Rows re-render only when what they show changes, not on every streamed delta. */
function sameStep(a: Step, b: Step): boolean {
  return a === b || stepSig(a) === stepSig(b);
}

const StepLine = memo(
  function StepLine({ step, terminalId, nested = false }: { step: Step; terminalId: string; nested?: boolean }) {
    const { c } = useTheme();
    const [open, setOpen] = useState(false);
    const [copied, setCopied] = useState(false);
    const surface = nested ? "transparent" : c.surfaceElevated;
    const edge = nested ? "transparent" : c.borderSubtle;

    if (step.kind === "picture") {
      return (
        <View style={[styles.stepCard, { backgroundColor: surface, borderColor: edge }]}>
          <ImageIcon size={15} color={c.textMuted} style={styles.icon} />
          <View style={{ flex: 1 }}>
            <Picture terminalId={terminalId} refName={step.ref} small />
          </View>
        </View>
      );
    }

    if (step.kind === "said") {
      const long = step.text.length > 180;
      return (
        <Pressable
          onPress={() => {
            if (!long) return;
            void Haptics.selectionAsync();
            setOpen((v) => !v);
          }}
          style={[styles.stepCard, { backgroundColor: surface, borderColor: edge }]}
        >
          <MessageSquareText size={14} color={c.textSecondary} style={styles.icon} />
          <Text style={[styles.said, { color: c.text }]} numberOfLines={open || !long ? undefined : 3}>
            {step.text}
          </Text>
        </Pressable>
      );
    }

    if (step.kind === "thought") {
      const clean = (step.text || "Thinking").replace(/\s+/g, " ").trim();
      const long = clean.length > 110;
      return (
        <Pressable
          style={[
            styles.thoughtCard,
            {
              backgroundColor: nested ? "transparent" : c.surface,
              borderColor: edge,
              borderLeftColor: step.live ? c.textSecondary : c.border,
            },
          ]}
          onPress={() => {
            if (!long) return;
            void Haptics.selectionAsync();
            setOpen((v) => !v);
          }}
        >
          <Brain size={14} color={c.textMuted} style={styles.icon} />
          <Pulse on={step.live} style={{ flex: 1, gap: 2 }}>
            <Text style={[styles.thought, { color: c.textSecondary }]} numberOfLines={open || !long ? undefined : 2}>
              {open ? step.text || "Thinking" : clean}
            </Text>
          </Pulse>
          {long && (open ? <ChevronDown size={14} color={c.textMuted} style={styles.icon} /> : <ChevronRight size={14} color={c.textMuted} style={styles.icon} />)}
        </Pressable>
      );
    }

    if (isHelper(step) && !nested) return <HelperStep step={step} terminalId={terminalId} />;

    const Icon = toolIconFor(step);
    const tint = step.status === "error" ? c.red : step.status === "running" ? c.green : c.textMuted;
    const shortDetail = compactDetail(step.detail);
    const hasMore = !!step.output || (step.detail?.length ?? 0) > 48 || shortDetail !== step.detail;

    const copyOutput = () => {
      const payload = [step.detail, step.output].filter(Boolean).join("\n\n");
      if (!payload) return;
      void Clipboard.setStringAsync(payload);
      void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
      setCopied(true);
      setTimeout(() => setCopied(false), 1400);
    };

    return (
      <View
        style={[
          styles.toolWrap,
          nested && styles.toolNested,
          {
            backgroundColor: surface,
            borderColor: nested ? "transparent" : step.status === "error" ? c.redSoft : step.status === "running" ? c.border : c.borderSubtle,
          },
        ]}
      >
        <Pressable
          style={styles.step}
          onPress={() => {
            if (!hasMore) return;
            void Haptics.selectionAsync();
            setOpen((v) => !v);
          }}
          accessibilityRole="button"
        >
          <Icon size={15} color={tint} style={styles.icon} />
          <View style={{ flex: 1, gap: 3 }}>
            <Pulse on={step.status === "running"} style={styles.toolHead}>
              <Text style={[styles.toolTitle, { color: step.status === "error" ? c.red : c.text }]} numberOfLines={1}>
                {step.title}
              </Text>
              {step.subagentSteps > 0 && <Text style={[styles.meta, { color: c.textMuted }]}>{step.subagentSteps} inside</Text>}
              <View style={{ flex: 1 }} />
              {hasMore && (open ? <ChevronDown size={14} color={c.textMuted} /> : <ChevronRight size={14} color={c.textMuted} />)}
            </Pulse>
            {!!step.detail && (
              <Text style={[styles.detail, { color: c.textMuted }]} numberOfLines={open ? undefined : 1}>
                {open ? step.detail : shortDetail}
              </Text>
            )}
          </View>
        </Pressable>

        {open && !!step.output && (
          <View style={{ gap: 6 }}>
            <ScrollView
              horizontal
              style={[styles.output, { backgroundColor: c.codeBg, borderColor: c.borderSubtle }]}
              contentContainerStyle={{ padding: 10 }}
            >
              <Text style={[styles.outputText, { color: c.textSecondary }]} selectable>
                {step.output}
              </Text>
            </ScrollView>
            <Pressable
              onPress={copyOutput}
              hitSlop={8}
              style={({ pressed }) => [styles.copyBtn, { opacity: pressed ? 0.6 : 1 }]}
              accessibilityRole="button"
              accessibilityLabel="Copy step output"
            >
              {copied ? <Check size={12} color={c.green} /> : <Copy size={12} color={c.textMuted} />}
              <Text style={[styles.copyText, { color: copied ? c.green : c.textMuted }]}>{copied ? "Copied" : "Copy output"}</Text>
            </Pressable>
          </View>
        )}
      </View>
    );
  },
  (a, b) => a.terminalId === b.terminalId && a.nested === b.nested && sameStep(a.step, b.step),
);

/**
 * A helper agent's work gets its own card: who it is and what it was asked, how much it
 * did inside, and (when a newer Mac sends them) its own steps as a small tree.
 */
function HelperStep({ step, terminalId }: { step: ToolStep; terminalId: string }) {
  const { c } = useTheme();
  const [open, setOpen] = useState(step.status === "running");
  const kids = step.children ?? [];
  const canOpen = kids.length > 0 || !!step.output;
  const tint = step.status === "error" ? c.red : step.status === "running" ? c.green : c.textSecondary;
  return (
    <View
      style={[
        styles.helper,
        squircle(16),
        {
          backgroundColor: c.surfaceElevated,
          borderColor: step.status === "error" ? c.redSoft : c.border,
          borderLeftColor: step.status === "error" ? c.red : step.status === "running" ? c.green : c.textSecondary,
        },
      ]}
    >
      <Pressable
        onPress={() => {
          if (!canOpen) return;
          void Haptics.selectionAsync();
          setOpen((v) => !v);
        }}
        style={styles.helperHead}
        accessibilityRole="button"
        accessibilityState={canOpen ? { expanded: open } : undefined}
      >
        <View style={[styles.helperIcon, squircle(10), { backgroundColor: c.accentSoft }]}>
          <Bot size={16} color={tint} />
        </View>
        <View style={{ flex: 1, gap: 3 }}>
          <Pulse on={step.status === "running"} style={styles.toolHead}>
            <Text style={[styles.helperTitle, { color: step.status === "error" ? c.red : c.text }]} numberOfLines={1}>
              {step.title}
            </Text>
          </Pulse>
          {!!step.detail && (
            <Text style={[styles.helperDetail, { color: c.textSecondary }]} numberOfLines={open ? 6 : 2}>
              {step.detail}
            </Text>
          )}
          {step.subagentSteps > 0 && (
            <View style={[styles.helperChip, squircle(8), { backgroundColor: alpha(c.text, 0.06) }]}>
              <Text style={[styles.helperChipText, { color: c.textSecondary }]}>{plural(step.subagentSteps, "step")} inside</Text>
            </View>
          )}
        </View>
        {canOpen && (open ? <ChevronDown size={15} color={c.textMuted} /> : <ChevronRight size={15} color={c.textMuted} />)}
      </Pressable>
      {open && kids.length > 0 && (
        <View style={styles.tree}>
          {kids.map((k, i) => (
            <View key={k.key} style={styles.treeRow}>
              <Text style={[styles.treeJoint, { color: c.textFaint }]}>{i === kids.length - 1 ? "└" : "├"}</Text>
              <View style={{ flex: 1 }}>
                <StepLine step={k} terminalId={terminalId} nested />
              </View>
            </View>
          ))}
        </View>
      )}
      {open && kids.length === 0 && !!step.output && (
        <Text style={[styles.outputText, styles.helperOutput, { color: c.textSecondary, backgroundColor: c.codeBg }]} numberOfLines={12} selectable>
          {step.output}
        </Text>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  row: {
    alignSelf: "flex-start",
    paddingHorizontal: 4,
    paddingVertical: 2,
    marginBottom: 2,
  },
  rowInner: { flexDirection: "row", alignItems: "center", gap: 6 },
  rowText: { fontSize: type.caption, fontWeight: "500", fontVariant: ["tabular-nums"] },
  sheet: { flex: 1 },
  grabberWrap: { alignItems: "center", paddingTop: 8, paddingBottom: 2 },
  grabber: { width: 36, height: 4, borderRadius: 2 },
  sheetHead: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    paddingHorizontal: 16,
    paddingVertical: 12,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  titleRow: { flexDirection: "row", alignItems: "center", gap: 7 },
  liveDot: { width: 7, height: 7, borderRadius: 3.5 },
  sheetTitle: { fontSize: type.title, fontWeight: "600", flexShrink: 1, letterSpacing: -0.2 },
  sheetSub: { fontSize: type.caption },
  orderBtn: {
    flexDirection: "row",
    alignItems: "center",
    gap: 5,
    paddingHorizontal: 10,
    paddingVertical: 7,
  },
  orderText: { fontSize: 12.5, fontWeight: "600" },
  closeBtn: { width: 36, height: 36, alignItems: "center", justifyContent: "center" },
  nowWrap: {
    paddingHorizontal: 14,
    paddingVertical: 10,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  nowCard: {
    paddingHorizontal: 12,
    paddingVertical: 10,
    borderWidth: StyleSheet.hairlineWidth,
    gap: 4,
  },
  nowBadge: { flexDirection: "row", alignItems: "center", gap: 6 },
  nowKicker: { fontSize: 10.5, fontWeight: "700", letterSpacing: 0.6, fontVariant: ["tabular-nums"] },
  nowTitle: { fontSize: 14.5, fontWeight: "600", letterSpacing: -0.1 },
  nowSub: { fontSize: 12.5, lineHeight: 17 },
  filterRowWrap: {
    borderBottomWidth: StyleSheet.hairlineWidth,
    paddingTop: 2,
  },
  search: {
    flexDirection: "row",
    alignItems: "center",
    gap: 7,
    marginHorizontal: 14,
    marginTop: 8,
    paddingHorizontal: 10,
    height: 36,
  },
  searchInput: { flex: 1, fontSize: 14, paddingVertical: 0 },
  filterRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    paddingHorizontal: 14,
    paddingVertical: 9,
  },
  filterChip: {
    flexDirection: "row",
    alignItems: "center",
    gap: 5,
    paddingHorizontal: 10,
    paddingVertical: 6,
  },
  filterDot: { width: 6, height: 6, borderRadius: 3 },
  filterChipText: { fontSize: 12, fontWeight: "600" },
  emptyWrap: { alignItems: "center", paddingVertical: 32 },
  emptyText: { fontSize: type.small },
  chapter: { borderWidth: StyleSheet.hairlineWidth, overflow: "hidden" },
  chapterHead: { flexDirection: "row", alignItems: "center", gap: 10, paddingHorizontal: 12, paddingVertical: 11 },
  chapterIcon: { width: 28, height: 28, alignItems: "center", justifyContent: "center" },
  chapterTitle: { fontSize: type.small, fontWeight: "600", letterSpacing: -0.1, flexShrink: 1 },
  chapterMeta: { fontSize: 12, fontFamily: type.mono },
  chapterBody: { borderTopWidth: StyleSheet.hairlineWidth, paddingVertical: 4, paddingHorizontal: 4 },
  stepCard: {
    flexDirection: "row",
    gap: 10,
    paddingHorizontal: 12,
    paddingVertical: 10,
    borderRadius: 14,
    borderCurve: "continuous",
    borderWidth: StyleSheet.hairlineWidth,
    alignItems: "flex-start",
  },
  thoughtCard: {
    flexDirection: "row",
    gap: 10,
    paddingHorizontal: 12,
    paddingVertical: 9,
    borderRadius: 13,
    borderCurve: "continuous",
    borderWidth: StyleSheet.hairlineWidth,
    borderLeftWidth: 2.5,
    alignItems: "flex-start",
  },
  toolWrap: {
    borderRadius: 14,
    borderCurve: "continuous",
    borderWidth: StyleSheet.hairlineWidth,
    paddingHorizontal: 12,
    paddingVertical: 10,
    gap: 8,
  },
  toolNested: { paddingVertical: 8 },
  step: { flexDirection: "row", gap: 10, alignItems: "flex-start" },
  icon: { marginTop: 2 },
  said: { flex: 1, fontSize: type.small, lineHeight: 20 },
  thought: { fontSize: 13, lineHeight: 18.5, fontStyle: "italic" },
  toolHead: { flexDirection: "row", alignItems: "center", gap: 6 },
  toolTitle: { fontSize: type.small, fontWeight: "600", flexShrink: 1 },
  meta: { fontSize: type.caption },
  detail: { fontFamily: type.mono, fontSize: 12 },
  output: { borderRadius: 11, borderCurve: "continuous", borderWidth: StyleSheet.hairlineWidth, maxHeight: 260 },
  outputText: { fontFamily: type.mono, fontSize: 12, lineHeight: 17 },
  copyBtn: {
    flexDirection: "row",
    alignItems: "center",
    gap: 5,
    alignSelf: "flex-end",
    paddingHorizontal: 4,
    paddingVertical: 2,
  },
  copyText: { fontSize: 11.5, fontWeight: "600" },
  helper: {
    borderWidth: StyleSheet.hairlineWidth,
    borderLeftWidth: 3,
    paddingHorizontal: 12,
    paddingVertical: 11,
    gap: 8,
  },
  helperHead: { flexDirection: "row", alignItems: "flex-start", gap: 10 },
  helperIcon: { width: 32, height: 32, alignItems: "center", justifyContent: "center" },
  helperTitle: { fontSize: 14.5, fontWeight: "600", letterSpacing: -0.15, flexShrink: 1 },
  helperDetail: { fontSize: 13, lineHeight: 18 },
  helperChip: { alignSelf: "flex-start", paddingHorizontal: 7, paddingVertical: 2.5, marginTop: 2 },
  helperChipText: { fontSize: 11, fontWeight: "600" },
  helperOutput: { borderRadius: 10, padding: 10, overflow: "hidden" },
  tree: { paddingLeft: 14, gap: 2 },
  treeRow: { flexDirection: "row", alignItems: "flex-start", gap: 4 },
  treeJoint: { fontFamily: type.mono, fontSize: 13, lineHeight: 34, width: 12 },
});
