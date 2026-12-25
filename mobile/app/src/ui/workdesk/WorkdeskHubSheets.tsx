import * as Haptics from "expo-haptics";
import { Image } from "expo-image";
import * as Linking from "expo-linking";
import {
  ChevronDown,
  ChevronLeft,
  ExternalLink,
  FileCode2,
  ImageOff,
  RefreshCw,
  X,
} from "lucide-react-native";
import { useEffect, useMemo, useState } from "react";
import { KeyboardAvoidingView, Modal, Platform, Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import type { MobileArtifactSummary } from "../../../../../shared/mobile-protocol";
import { macLink, useLink } from "../../link/app";
import { EdgeFade } from "../EdgeFade";
import { BAR_GAP, BAR_HEIGHT, barBottom, FloatingBottomNav } from "../FloatingBottomNav";
import { GlassSurface, squircle } from "../Glass";
import { Markdown } from "../Markdown";
import { ArtifactsSkeleton, ShimmerBox } from "../Skeleton";
import { type, useTheme } from "../theme";
import { useKeyboardOpen } from "../useKeyboardOpen";
import { type HubSelectedSchedule, ScheduleDetailSheet } from "./ScheduleDetailSheet";
import { formatScopeSummary, ScopeBottomSheet } from "./ScopeBottomSheet";
import { TaskDeckView, TasksBoardView, type TaskCategory } from "./TasksExperience";
import type { WorkdeskHubTab } from "./WorkdeskDrawer";

export type ScopedArtifact = MobileArtifactSummary & { macId: string; deviceName: string; workdeskName: string };

/** A task opened from the board, with where it lives. */
export interface HubSelectedTask {
  id: string;
  workdeskId: string;
  macId?: string;
  category: TaskCategory;
}

/** An artifact a task or the board pointed at, placed on the Mac this phone is talking to. */
export function scopedArtifactOf(art: MobileArtifactSummary, macId?: string): ScopedArtifact {
  const state = macLink().getState();
  return {
    ...art,
    macId: macId ?? state.activeDeviceId ?? "",
    deviceName: state.activeDevice?.displayName ?? "Mac",
    workdeskName: art.placeLabel,
  };
}

/** Loads what the Tasks or Artifacts page shows, again whenever the scope changes. */
export function useHubLoader(active: boolean, tab: WorkdeskHubTab) {
  const hubScope = useLink((s) => s.hubScope);
  useEffect(() => {
    if (!active) return;
    if (tab === "tasks") {
      macLink().loadScopeTasks();
      macLink().loadScopeSchedules();
      macLink().loadScopeArtifacts();
    } else {
      macLink().loadScopeArtifacts();
    }
  }, [active, tab, hubScope]);
}

/** "All · Mac · Workdesk ▾": the scope filter, opening the Device → Workdesk tray. */
export function HubScopePill({ onPress }: { onPress: () => void }) {
  const { c } = useTheme();
  const devices = useLink((s) => s.devices);
  const hubScope = useLink((s) => s.hubScope);
  const summary = useMemo(() => formatScopeSummary(devices, hubScope), [devices, hubScope]);
  return (
    <Pressable
      onPress={() => {
        void Haptics.selectionAsync();
        onPress();
      }}
      hitSlop={8}
      accessibilityRole="button"
      accessibilityLabel={`Scope: ${summary.label}. Filter by device and workdesk`}
      style={({ pressed }) => ({ opacity: pressed ? 0.74 : 1, transform: [{ scale: pressed ? 0.97 : 1 }] })}
    >
      <GlassSurface radius={15} shape="circle" effect="clear" interactive style={styles.scopePill}>
        <Text style={[styles.scopeTriggerText, { color: c.text }]} numberOfLines={1}>
          {summary.label}
        </Text>
        <ChevronDown size={13} color={c.textSecondary} />
      </GlassSurface>
    </Pressable>
  );
}

/**
 * Task, schedule and artifact drill-downs over the Tasks and Artifacts pages: one sheet, so
 * opening an artifact from a task and going back keeps the task deck where it was.
 */
export function HubDetailLayer({
  task,
  artifact,
  schedule = null,
  fallbackWorkdeskId,
  onCloseTask,
  onCloseArtifact,
  onCloseSchedule,
  onSelectArtifact,
  onSelectThread,
}: {
  task: HubSelectedTask | null;
  artifact: ScopedArtifact | null;
  schedule?: HubSelectedSchedule | null;
  fallbackWorkdeskId: string;
  onCloseTask: () => void;
  onCloseArtifact: () => void;
  onCloseSchedule?: () => void;
  onSelectArtifact: (artifact: ScopedArtifact) => void;
  onSelectThread?: (terminalId: string) => void;
}) {
  const { c } = useTheme();
  const insets = useSafeAreaInsets();
  if (!task && !artifact && !schedule) return null;
  const back = () => {
    void Haptics.selectionAsync();
    if (artifact) onCloseArtifact();
    else if (task) onCloseTask();
    else onCloseSchedule?.();
  };
  return (
    <Modal visible transparent animationType="slide" onRequestClose={back}>
      {schedule && (
        <ScheduleDetailSheet
          workdeskId={schedule.workdeskId}
          scheduleId={schedule.id}
          macId={schedule.macId}
          onClose={() => onCloseSchedule?.()}
        />
      )}
      {task && (
        <TaskDeckView
          workdeskId={task.workdeskId}
          macId={task.macId}
          initialTaskId={task.id}
          initialCategory={task.category}
          onBack={onCloseTask}
          onSelectThread={onSelectThread}
          onSelectArtifact={(art) => onSelectArtifact(scopedArtifactOf(art, task.macId))}
        />
      )}
      {artifact && (
        <View style={[StyleSheet.absoluteFill, { backgroundColor: c.bg, paddingTop: insets.top + 8 }]}>
          <View style={styles.navBar}>
            <Pressable
              onPress={back}
              hitSlop={8}
              style={[styles.navBtn, squircle(14), { backgroundColor: c.accentSoft }]}
              accessibilityRole="button"
              accessibilityLabel={task ? "Back to the task" : "Back to Artifacts"}
            >
              <ChevronLeft size={19} color={c.text} />
            </Pressable>
            <View style={styles.navCenter}>
              <Text style={[styles.navTitle, { color: c.text }]} numberOfLines={1}>
                {artifact.title}
              </Text>
            </View>
            <View style={{ width: 38 }} />
          </View>
          <ScrollView
            style={{ flex: 1 }}
            contentContainerStyle={{ paddingHorizontal: 16, paddingTop: 12, paddingBottom: Math.max(insets.bottom, 24) + 16 }}
            showsVerticalScrollIndicator={false}
            keyboardShouldPersistTaps="handled"
          >
            <ArtifactDetailView
              macId={artifact.macId}
              workdeskId={artifact.workdeskId || fallbackWorkdeskId}
              artifact={artifact}
            />
          </ScrollView>
        </View>
      )}
    </Modal>
  );
}

/**
 * Full-height Tasks & Artifacts workspace:
 * - Zero redundant heading (single clean top bar with title + Scope trigger pill)
 * - Tapping the Scope pill opens the native iOS bottom tray (`ScopeBottomSheet`) with
 *   hierarchical Device -> Workdesk multi-select checkboxes shared across Tasks & Artifacts
 * - Floating Liquid Glass bottom nav `[Chat | Tasks]` + companion + `[Devices]` stays unified;
 *   Artifacts opens from the sidebar, so on that page neither tab is marked
 */
export function WorkdeskHubSheet({
  visible,
  workdeskId,
  initialTab,
  initialTaskId = null,
  onSelectThread,
  onClose,
}: {
  visible: boolean;
  workdeskId: string | null;
  initialTab: WorkdeskHubTab;
  initialTaskId?: string | null;
  onSelectThread?: (terminalId: string) => void;
  onClose: () => void;
}) {
  const { c } = useTheme();
  const insets = useSafeAreaInsets();
  const keyboardOpen = useKeyboardOpen();
  const macSupportsV2 = useLink((s) => s.macSupportsV2);
  const devices = useLink((s) => s.devices);
  const hubScope = useLink((s) => s.hubScope);
  const [tab, setTab] = useState<WorkdeskHubTab>(initialTab);
  const [scopeSheetOpen, setScopeSheetOpen] = useState(false);
  const [selectedTask, setSelectedTask] = useState<{
    id: string;
    workdeskId: string;
    macId?: string;
    category: TaskCategory;
  } | null>(initialTaskId && workdeskId ? { id: initialTaskId, workdeskId, category: "needs" } : null);
  const [selectedArtifact, setSelectedArtifact] = useState<ScopedArtifact | null>(null);
  const [selectedSchedule, setSelectedSchedule] = useState<HubSelectedSchedule | null>(null);

  useEffect(() => {
    if (visible) {
      setTab(initialTab);
      setScopeSheetOpen(false);
      setSelectedTask(initialTaskId && workdeskId ? { id: initialTaskId, workdeskId, category: "needs" } : null);
      setSelectedArtifact(null);
      setSelectedSchedule(null);
    }
  }, [visible, initialTab, initialTaskId, workdeskId]);

  useEffect(() => {
    if (!visible) return;
    if (tab === "tasks") {
      macLink().loadScopeTasks();
      macLink().loadScopeSchedules();
      macLink().loadScopeArtifacts();
    } else {
      macLink().loadScopeArtifacts();
    }
  }, [visible, tab, hubScope]);

  const scopeSummary = useMemo(() => formatScopeSummary(devices, hubScope), [devices, hubScope]);

  if (!visible || !workdeskId) return null;

  const isDetail = !!selectedTask || !!selectedArtifact;

  const goBack = () => {
    void Haptics.selectionAsync();
    if (selectedArtifact) setSelectedArtifact(null);
    else if (selectedTask) setSelectedTask(null);
    else onClose();
  };

  if (selectedSchedule) {
    return (
      <Modal visible transparent animationType="slide" onRequestClose={() => setSelectedSchedule(null)}>
        <ScheduleDetailSheet
          workdeskId={selectedSchedule.workdeskId}
          scheduleId={selectedSchedule.id}
          macId={selectedSchedule.macId}
          onClose={() => setSelectedSchedule(null)}
        />
      </Modal>
    );
  }

  if (selectedTask && !selectedArtifact) {
    return (
      <Modal visible transparent animationType="slide" onRequestClose={() => setSelectedTask(null)}>
        <TaskDeckView
          workdeskId={selectedTask.workdeskId}
          macId={selectedTask.macId}
          initialTaskId={selectedTask.id}
          initialCategory={selectedTask.category}
          onBack={() => setSelectedTask(null)}
          onSelectThread={onSelectThread}
          onSelectArtifact={(art) =>
            setSelectedArtifact({
              ...art,
              macId: selectedTask.macId ?? macLink().getState().activeDeviceId ?? "",
              deviceName: macLink().getState().activeDevice?.displayName ?? "Mac",
              workdeskName: art.placeLabel,
            })
          }
        />
      </Modal>
    );
  }

  return (
    <Modal visible transparent animationType="slide" onRequestClose={goBack}>
      <KeyboardAvoidingView
        behavior={Platform.OS === "ios" ? "padding" : undefined}
        style={[styles.screen, { backgroundColor: c.bg, paddingTop: insets.top + 8 }]}
      >
        {/* Clean Single-Row Top Bar: zero redundant heading! */}
        <View style={styles.navBar}>
          <Pressable
            onPress={goBack}
            hitSlop={8}
            style={[styles.navBtn, squircle(14), { backgroundColor: c.accentSoft }]}
            accessibilityLabel={isDetail ? "Back" : "Close"}
          >
            {isDetail ? <ChevronLeft size={19} color={c.text} /> : <X size={17} color={c.textSecondary} />}
          </Pressable>

          <View style={styles.navCenter}>
            <Text style={[styles.navTitle, { color: c.text }]} numberOfLines={1}>
              {selectedArtifact ? selectedArtifact.title : tab === "tasks" ? "Tasks" : "Artifacts"}
            </Text>
          </View>

          {!isDetail ? (
            <Pressable
              onPress={() => {
                void Haptics.selectionAsync();
                setScopeSheetOpen(true);
              }}
              hitSlop={6}
              accessibilityRole="button"
              accessibilityLabel="Filter scope by device and workdesk"
              style={({ pressed }) => [
                styles.scopeTrigger,
                squircle(14),
                {
                  backgroundColor: c.surface,
                  borderColor: c.border,
                  opacity: pressed ? 0.74 : 1,
                },
              ]}
            >
              <Text style={[styles.scopeTriggerText, { color: c.text }]} numberOfLines={1}>
                {scopeSummary.label}
              </Text>
              <ChevronDown size={13} color={c.textSecondary} />
            </Pressable>
          ) : (
            <View style={{ width: 38 }} />
          )}
        </View>

        {/* Body */}
        {!selectedArtifact && tab === "tasks" ? (
          <View style={{ flex: 1, paddingTop: 2 }}>
            {!macSupportsV2 && <UpdateMacCard />}
            <TasksBoardView
              workdeskId={workdeskId}
              hideScopeToolbar
              bottomNavReserve={BAR_HEIGHT + BAR_GAP}
              onSelectTask={(task, category) =>
                setSelectedTask({
                  id: task.id,
                  workdeskId: task.workdeskId,
                  macId: (task as { macId?: string }).macId,
                  category,
                })
              }
              onSelectSchedule={(s) => setSelectedSchedule({ id: s.id, workdeskId: s.workdeskId, macId: s.macId })}
              onSelectArtifact={(art) =>
                setSelectedArtifact({
                  ...art,
                  macId: macLink().getState().activeDeviceId ?? "",
                  deviceName: macLink().getState().activeDevice?.displayName ?? "Mac",
                  workdeskName: art.placeLabel,
                })
              }
            />
          </View>
        ) : !selectedArtifact ? (
          <View style={{ flex: 1, paddingTop: 2 }}>
            {!macSupportsV2 && <UpdateMacCard />}
            <ArtifactsGalleryView
              multiDevice={scopeSummary.selectedDeviceCount > 1}
              onSelect={(a) => setSelectedArtifact(a)}
            />
          </View>
        ) : (
          <ScrollView
            style={{ flex: 1 }}
            contentContainerStyle={{ paddingHorizontal: 16, paddingTop: 12, paddingBottom: Math.max(insets.bottom, 24) + 16 }}
            showsVerticalScrollIndicator={false}
            keyboardShouldPersistTaps="handled"
          >
            <ArtifactDetailView
              macId={selectedArtifact.macId}
              workdeskId={selectedArtifact.workdeskId || workdeskId}
              artifact={selectedArtifact}
            />
          </ScrollView>
        )}

        {/* Unified Floating Liquid Glass Bottom Nav (switches cleanly between Chat, Tasks & Devices) */}
        {!isDetail && !keyboardOpen && (
          <View style={[styles.bottomNavOverlay, { paddingBottom: barBottom(insets.bottom) }]} pointerEvents="box-none">
            {tab === "artifacts" && (
              <View style={styles.bottomFade} pointerEvents="none">
                <EdgeFade color={c.bg} direction="bottom" />
              </View>
            )}
            <FloatingBottomNav
              activeTab={tab === "tasks" ? "tasks" : null}
              covered={scopeSheetOpen}
              onSelectTab={(next) => {
                if (next === "chat") onClose();
                else setTab(next);
              }}
              onOpenDevices={() => {
                onClose();
                setTimeout(() => macLink().openDevicesSheet(), 180);
              }}
            />
          </View>
        )}

        {/* Native iOS Bottom Sheet Filter Tray (Device -> Workdesk checkboxes) */}
        <ScopeBottomSheet
          visible={scopeSheetOpen}
          mode={tab}
          onClose={() => setScopeSheetOpen(false)}
        />
      </KeyboardAvoidingView>
    </Modal>
  );
}

// ── Multi-Device Scoped Artifacts Gallery + Preview ──────────────────────────

export function ArtifactsGalleryView({
  multiDevice,
  onSelect,
  topInset = 0,
}: {
  multiDevice: boolean;
  onSelect: (a: ScopedArtifact) => void;
  /** Room for a floating header the grid scrolls under. */
  topInset?: number;
}) {
  const { c } = useTheme();
  const insets = useSafeAreaInsets();
  const devices = useLink((s) => s.devices);
  const hubScope = useLink((s) => s.hubScope);
  const macOnline = useLink((s) => s.macOnline);

  const { items, loaded } = useMemo(
    () => macLink().scopedArtifacts(),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [devices, hubScope],
  );

  return (
    <View style={{ flex: 1 }}>
      <ScrollView
        style={{ flex: 1 }}
        contentContainerStyle={{
          paddingHorizontal: 16,
          paddingTop: 6 + topInset,
          paddingBottom: barBottom(insets.bottom) + BAR_HEIGHT + 28,
        }}
        showsVerticalScrollIndicator={false}
        keyboardShouldPersistTaps="handled"
      >
        {!loaded ? (
          macOnline ? (
            <ArtifactsSkeleton />
          ) : (
            <EmptyState title="Mac is away" body="Connect your Mac to view this workdesk's artifacts." />
          )
        ) : items.length === 0 ? (
          <EmptyState
            title="No artifacts in scope"
            body="HTML mockups, decks, reports, and prototypes created in your selected workdesks appear here."
          />
        ) : (
          <View style={styles.artGrid}>
            {items.map((art) => (
              <Pressable
                key={`${art.macId}|${art.workdeskId}|${art.key}`}
                onPress={() => {
                  void Haptics.selectionAsync();
                  onSelect(art);
                }}
                style={({ pressed }) => [
                  styles.artCard,
                  squircle(20),
                  {
                    backgroundColor: c.surface,
                    borderColor: c.borderSubtle,
                    opacity: pressed ? 0.8 : 1,
                  },
                ]}
              >
                <View style={[styles.artThumbPlaceholder, squircle(14), { backgroundColor: c.accentSoft }]}>
                  <FileCode2 size={24} color={c.text} />
                  <View style={[styles.artVerPill, squircle(7), { backgroundColor: c.surfaceElevated }]}>
                    <Text style={[styles.artVerText, { color: c.textSecondary }]}>v{art.version}</Text>
                  </View>
                </View>
                <Text style={[styles.artTitle, { color: c.text }]} numberOfLines={2}>
                  {art.title}
                </Text>
                <Text style={[styles.artMeta, { color: c.textMuted }]} numberOfLines={1}>
                  {multiDevice ? `${art.deviceName} · ${art.workdeskName}` : `${art.kind} · ${art.workdeskName}`}
                </Text>
              </Pressable>
            ))}
          </View>
        )}
      </ScrollView>
    </View>
  );
}

export function ArtifactDetailView({
  macId,
  workdeskId,
  artifact,
}: {
  macId?: string;
  workdeskId: string;
  artifact: MobileArtifactSummary;
}) {
  const { c, dark } = useTheme();
  const preview = useLink((s) => {
    const dev = macId ? s.devices.find((d) => d.macId === macId) : s.activeDevice;
    return dev?.artifactPreviews[`${workdeskId}|${artifact.key}`] ?? s.artifactPreviews[`${workdeskId}|${artifact.key}`];
  });

  useEffect(() => {
    macLink().loadArtifactPreview(workdeskId, artifact.key, dark ? "dark" : "light", macId);
  }, [macId, workdeskId, artifact.key, dark]);

  const ratio =
    preview?.state === "ready" && preview.width && preview.height
      ? Math.max(0.45, Math.min(1.8, preview.width / preview.height))
      : 460 / 760;

  return (
    <View style={{ gap: 12 }}>
      <View style={styles.rowBetween}>
        <Text style={[styles.cardMeta, { color: c.textMuted }]}>
          {artifact.kind.toUpperCase()} · v{artifact.version} · {artifact.placeLabel}
        </Text>
        <Pressable
          onPress={() => {
            void Haptics.selectionAsync();
            macLink().loadArtifactPreview(workdeskId, artifact.key, dark ? "dark" : "light", macId);
          }}
          style={[styles.refreshBtn, squircle(11), { backgroundColor: c.accentSoft }]}
        >
          <RefreshCw size={13} color={c.textSecondary} />
          <Text style={[styles.refreshText, { color: c.textSecondary }]}>Refresh</Text>
        </Pressable>
      </View>

      {artifact.publishedUrl && (
        <Pressable
          onPress={() => void Linking.openURL(artifact.publishedUrl!)}
          style={[styles.publishBtn, squircle(16), { backgroundColor: c.accent, borderColor: c.accent }]}
        >
          <ExternalLink size={15} color={c.accentForeground} />
          <Text style={[styles.publishText, { color: c.accentForeground }]}>Open published artifact</Text>
        </Pressable>
      )}

      {!preview || preview.state === "loading" ? (
        <View style={[styles.card, squircle(22), { backgroundColor: c.surface, borderColor: c.borderSubtle, padding: 10 }]}>
          <ShimmerBox width="100%" height={420} radius={16} />
        </View>
      ) : preview.state === "missing" ? (
        <View style={[styles.card, squircle(22), { backgroundColor: c.surface, borderColor: c.borderSubtle, alignItems: "center", paddingVertical: 38 }]}>
          <ImageOff size={24} color={c.textMuted} />
          <Text style={[styles.cardMeta, { color: c.textMuted, textAlign: "center" }]}>
            Preview unavailable on Mac right now.
          </Text>
        </View>
      ) : (
        <>
          {preview.uri && (
            <View style={[styles.previewFrame, squircle(22), { backgroundColor: c.surface, borderColor: c.border }]}>
              <Image
                source={{ uri: preview.uri }}
                style={{ width: "100%", aspectRatio: ratio }}
                contentFit="contain"
                transition={180}
              />
            </View>
          )}
          {preview.markdown && (
            <View style={[styles.card, squircle(22), { backgroundColor: c.surface, borderColor: c.borderSubtle }]}>
              <Markdown text={preview.markdown} />
            </View>
          )}
        </>
      )}
    </View>
  );
}

export function UpdateMacCard() {
  const { c } = useTheme();
  return (
    <View style={[styles.noticeCard, squircle(18), { backgroundColor: c.surface, borderColor: c.borderSubtle }]}>
      <View style={[styles.noticeDot, { backgroundColor: c.amber }]} />
      <Text style={[styles.noticeText, { color: c.textSecondary }]}>
        Update Feynest on your Mac to see its live Tasks and Artifacts here.
      </Text>
    </View>
  );
}

function EmptyState({ title, body }: { title: string; body: string }) {
  const { c } = useTheme();
  return (
    <View style={[styles.card, squircle(22), { backgroundColor: c.surface, borderColor: c.borderSubtle, alignItems: "center", paddingVertical: 32 }]}>
      <Text style={[styles.cardTitle, { color: c.text }]}>{title}</Text>
      <Text style={[styles.cardMeta, { color: c.textMuted, textAlign: "center", maxWidth: 260 }]}>{body}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1 },
  navBar: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingHorizontal: 16,
    paddingBottom: 10,
    gap: 10,
  },
  navBtn: { width: 38, height: 38, alignItems: "center", justifyContent: "center" },
  navCenter: { flex: 1, paddingHorizontal: 2 },
  navTitle: { fontSize: 20, fontWeight: "700", letterSpacing: -0.35 },
  scopeTrigger: {
    flexDirection: "row",
    alignItems: "center",
    gap: 5,
    paddingHorizontal: 11,
    paddingVertical: 7,
    borderWidth: StyleSheet.hairlineWidth,
    maxWidth: 180,
  },
  scopeTriggerText: { fontSize: 12.5, fontWeight: "600", flexShrink: 1 },
  scopePill: {
    flexDirection: "row",
    alignItems: "center",
    gap: 5,
    height: 30,
    paddingHorizontal: 13,
    maxWidth: 260,
  },
  noticeCard: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    padding: 13,
    marginHorizontal: 16,
    marginBottom: 8,
    borderWidth: StyleSheet.hairlineWidth,
  },
  noticeDot: { width: 7, height: 7, borderRadius: 3.5 },
  noticeText: { flex: 1, fontSize: 12.5, lineHeight: 17, fontWeight: "600" },
  card: { padding: 15, gap: 8, borderWidth: StyleSheet.hairlineWidth },
  rowBetween: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 8 },
  cardTitle: { fontSize: 15.5, fontWeight: "700", letterSpacing: -0.2 },
  cardMeta: { fontSize: 12.5, lineHeight: 18 },
  artGrid: { flexDirection: "row", flexWrap: "wrap", gap: 10 },
  artCard: { width: "48.3%", padding: 10, gap: 7, borderWidth: StyleSheet.hairlineWidth },
  artThumbPlaceholder: { width: "100%", height: 108, alignItems: "center", justifyContent: "center", position: "relative" },
  artVerPill: { position: "absolute", top: 8, right: 8, paddingHorizontal: 7, paddingVertical: 2 },
  artVerText: { fontSize: 10.5, fontWeight: "700" },
  artTitle: { fontSize: 14, fontWeight: "700", letterSpacing: -0.2 },
  artMeta: { fontSize: 11.5 },
  refreshBtn: { flexDirection: "row", alignItems: "center", gap: 5, paddingHorizontal: 10, paddingVertical: 6 },
  refreshText: { fontSize: 12, fontWeight: "600" },
  publishBtn: { flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 7, paddingVertical: 11, borderWidth: 1 },
  publishText: { fontSize: 13.5, fontWeight: "700" },
  previewFrame: { overflow: "hidden", borderWidth: StyleSheet.hairlineWidth },
  bottomFade: { position: "absolute", left: 0, right: 0, bottom: 0, top: -36 },
  bottomNavOverlay: {
    position: "absolute",
    left: 0,
    right: 0,
    bottom: 0,
    zIndex: 20,
  },
});
