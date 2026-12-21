import * as Haptics from "expo-haptics";
import { Image } from "expo-image";
import * as Linking from "expo-linking";
import {
  ChevronLeft,
  ChevronRight,
  ExternalLink,
  FileCode2,
  FileText,
  ImageOff,
  Layers,
  ListChecks,
  RefreshCw,
  X,
} from "lucide-react-native";
import { useEffect, useState } from "react";
import { KeyboardAvoidingView, Modal, Platform, Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import type {
  MobileArtifactSummary,
  MobileNoteSummary,
} from "../../../../../shared/mobile-protocol";
import { macLink, useLink } from "../../link/app";
import { squircle } from "../Glass";
import { Markdown } from "../Markdown";
import {
  ArtifactsSkeleton,
  NotesSkeleton,
  ShimmerBox,
} from "../Skeleton";
import { type, useTheme } from "../theme";
import { TaskDeckView, TasksBoardView, type TaskCategory } from "./TasksExperience";
import type { WorkdeskHubTab } from "./WorkdeskDrawer";

/**
 * Full-height Apple continuous-squircle modal hub for a Workdesk's
 * Tasks (board + full task details), Artifacts (list + E2EE Mac-rendered preview / Markdown),
 * and Notes — with shimmer skeletons everywhere while syncing over the E2EE relay.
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
  const { c, dark } = useTheme();
  const insets = useSafeAreaInsets();
  const workdesk = useLink((s) => s.workdesks.find((w) => w.workdeskId === workdeskId));
  const macSupportsV2 = useLink((s) => s.macSupportsV2);
  const [tab, setTab] = useState<WorkdeskHubTab>(initialTab);
  const [selectedTask, setSelectedTask] = useState<{ id: string; workdeskId: string; category: TaskCategory } | null>(
    initialTaskId && workdeskId ? { id: initialTaskId, workdeskId, category: "important" } : null,
  );
  const [selectedArtifact, setSelectedArtifact] = useState<MobileArtifactSummary | null>(null);
  const [selectedNote, setSelectedNote] = useState<MobileNoteSummary | null>(null);

  useEffect(() => {
    if (visible) {
      setTab(initialTab);
      setSelectedTask(initialTaskId && workdeskId ? { id: initialTaskId, workdeskId, category: "important" } : null);
      setSelectedArtifact(null);
      setSelectedNote(null);
    }
  }, [visible, initialTab, initialTaskId, workdeskId]);

  useEffect(() => {
    if (!visible || !workdeskId) return;
    if (tab === "tasks") {
      macLink().loadTasks(workdeskId);
      macLink().loadArtifacts(workdeskId);
    } else if (tab === "artifacts") macLink().loadArtifacts(workdeskId);
    else if (tab === "notes") macLink().loadNotes(workdeskId);
  }, [visible, workdeskId, tab]);

  if (!visible || !workdeskId) return null;

  const isDetail = !!selectedTask || !!selectedArtifact || !!selectedNote;

  const goBack = () => {
    void Haptics.selectionAsync();
    if (selectedArtifact) setSelectedArtifact(null);
    else if (selectedNote) setSelectedNote(null);
    else if (selectedTask) setSelectedTask(null);
    else onClose();
  };

  // Full-screen Swipeable Task Deck takes over cleanly when a task is open (unless viewing an artifact from it).
  if (selectedTask && !selectedArtifact && !selectedNote) {
    return (
      <Modal visible transparent animationType="slide" onRequestClose={() => setSelectedTask(null)}>
        <TaskDeckView
          workdeskId={selectedTask.workdeskId}
          initialTaskId={selectedTask.id}
          initialCategory={selectedTask.category}
          onBack={() => setSelectedTask(null)}
          onSelectThread={onSelectThread}
          onSelectArtifact={(art) => setSelectedArtifact(art)}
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
        {/* Top Navigation Bar */}
        <View style={styles.navBar}>
          {isDetail ? (
            <Pressable onPress={goBack} style={[styles.navBtn, squircle(14), { backgroundColor: c.accentSoft }]}>
              <ChevronLeft size={19} color={c.text} />
            </Pressable>
          ) : (
            <View style={{ width: 38 }} />
          )}

          <View style={styles.navCenter}>
            <Text style={[styles.navTitle, { color: c.text }]} numberOfLines={1}>
              {selectedArtifact
                ? selectedArtifact.title
                : selectedNote
                  ? selectedNote.title
                  : tab === "tasks"
                    ? "Tasks"
                    : workdesk?.name ?? "Workdesk"}
            </Text>
          </View>

          <Pressable onPress={onClose} style={[styles.navBtn, squircle(14), { backgroundColor: c.accentSoft }]}>
            <X size={17} color={c.textSecondary} />
          </Pressable>
        </View>

        {/* Segmented Control (when at top-level list) */}
        {!isDetail && (
          <View style={[styles.segmentWrap, squircle(16), { backgroundColor: dark ? "rgba(255,255,255,0.06)" : "rgba(0,0,0,0.055)" }]}>
            {(
              [
                { id: "tasks" as const, label: "Tasks", icon: ListChecks },
                { id: "artifacts" as const, label: "Artifacts", icon: Layers },
                { id: "notes" as const, label: "Notes", icon: FileText },
              ] as const
            ).map((item) => {
              const active = tab === item.id;
              const Icon = item.icon;
              return (
                <Pressable
                  key={item.id}
                  onPress={() => {
                    void Haptics.selectionAsync();
                    setTab(item.id);
                  }}
                  style={[
                    styles.segmentBtn,
                    squircle(13),
                    active && {
                      backgroundColor: dark ? "#242428" : "#ffffff",
                      shadowColor: "#000",
                      shadowOpacity: dark ? 0.25 : 0.08,
                      shadowRadius: 6,
                      shadowOffset: { width: 0, height: 2 },
                    },
                  ]}
                >
                  <Icon size={14} color={active ? c.text : c.textMuted} />
                  <Text style={[styles.segmentLabel, { color: active ? c.text : c.textMuted }]}>{item.label}</Text>
                </Pressable>
              );
            })}
          </View>
        )}

        {/* Body */}
        {!selectedArtifact && !selectedNote && tab === "tasks" ? (
          <View style={{ flex: 1, paddingTop: 6 }}>
            {!macSupportsV2 && (
              <View style={[styles.noticeCard, squircle(18), { backgroundColor: c.amberSoft, borderColor: c.amber, marginHorizontal: 16, marginBottom: 8 }]}>
                <Text style={[styles.noticeText, { color: c.amber }]}>
                  Update Feynest on your Mac to stream live Tasks, Artifacts, and Notes over your encrypted relay.
                </Text>
              </View>
            )}
            <TasksBoardView
              workdeskId={workdeskId}
              onSelectTask={(task, category) => setSelectedTask({ id: task.id, workdeskId: task.workdeskId, category })}
              onSelectArtifact={(art) => setSelectedArtifact(art)}
            />
          </View>
        ) : (
          <ScrollView
            style={{ flex: 1 }}
            contentContainerStyle={{ paddingHorizontal: 16, paddingTop: 12, paddingBottom: Math.max(insets.bottom, 24) + 16 }}
            showsVerticalScrollIndicator={false}
            keyboardShouldPersistTaps="handled"
          >
            {!macSupportsV2 && (
              <View style={[styles.noticeCard, squircle(18), { backgroundColor: c.amberSoft, borderColor: c.amber, marginBottom: 12 }]}>
                <Text style={[styles.noticeText, { color: c.amber }]}>
                  Update Feynest on your Mac to stream live Tasks, Artifacts, and Notes over your encrypted relay.
                </Text>
              </View>
            )}

            {selectedArtifact ? (
              <ArtifactDetailView workdeskId={workdeskId} artifact={selectedArtifact} />
            ) : selectedNote ? (
              <View style={[styles.card, squircle(22), { backgroundColor: c.surface, borderColor: c.borderSubtle }]}>
                <Markdown text={selectedNote.body || selectedNote.preview || "Empty note."} />
              </View>
            ) : tab === "artifacts" ? (
              <ArtifactsGridView workdeskId={workdeskId} onSelect={(a) => setSelectedArtifact(a)} />
            ) : (
              <NotesListView workdeskId={workdeskId} onSelect={(n) => setSelectedNote(n)} />
            )}
          </ScrollView>
        )}
      </KeyboardAvoidingView>
    </Modal>
  );
}

// ── Artifacts Gallery + Preview ──────────────────────────────────────────────

function ArtifactsGridView({
  workdeskId,
  onSelect,
}: {
  workdeskId: string;
  onSelect: (a: MobileArtifactSummary) => void;
}) {
  const { c } = useTheme();
  const bucket = useLink((s) => s.artifactsByWorkdesk[workdeskId]);
  const macOnline = useLink((s) => s.macOnline);

  if (!bucket?.loaded) {
    return macOnline ? (
      <ArtifactsSkeleton />
    ) : (
      <EmptyState title="Mac is away" body="Connect your Mac to view this workdesk's artifacts." />
    );
  }
  if (bucket.items.length === 0) {
    return (
      <EmptyState
        title="No artifacts yet"
        body="HTML mockups, decks, reports, and prototypes created in this workdesk appear here."
      />
    );
  }

  return (
    <View style={styles.artGrid}>
      {bucket.items.map((art) => (
        <Pressable
          key={art.key}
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
            {art.kind} · {art.placeLabel}
          </Text>
        </Pressable>
      ))}
    </View>
  );
}

function ArtifactDetailView({
  workdeskId,
  artifact,
}: {
  workdeskId: string;
  artifact: MobileArtifactSummary;
}) {
  const { c, dark } = useTheme();
  const preview = useLink((s) => s.artifactPreviews[`${workdeskId}|${artifact.key}`]);

  useEffect(() => {
    macLink().loadArtifactPreview(workdeskId, artifact.key, dark ? "dark" : "light");
  }, [workdeskId, artifact.key, dark]);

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
            macLink().loadArtifactPreview(workdeskId, artifact.key, dark ? "dark" : "light");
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

// ── Notes List ───────────────────────────────────────────────────────────────

function NotesListView({
  workdeskId,
  onSelect,
}: {
  workdeskId: string;
  onSelect: (n: MobileNoteSummary) => void;
}) {
  const { c } = useTheme();
  const bucket = useLink((s) => s.notesByWorkdesk[workdeskId]);
  const macOnline = useLink((s) => s.macOnline);

  if (!bucket?.loaded) {
    return macOnline ? (
      <NotesSkeleton />
    ) : (
      <EmptyState title="Mac is away" body="Connect your Mac to read this workdesk's notes." />
    );
  }
  if (bucket.items.length === 0) {
    return <EmptyState title="No notes yet" body="Canvas notes on this workdesk will appear here." />;
  }

  return (
    <View style={{ gap: 10 }}>
      {bucket.items.map((note) => (
        <Pressable
          key={note.id}
          onPress={() => {
            void Haptics.selectionAsync();
            onSelect(note);
          }}
          style={({ pressed }) => [
            styles.card,
            squircle(20),
            { backgroundColor: c.surface, borderColor: c.borderSubtle, opacity: pressed ? 0.82 : 1 },
          ]}
        >
          <View style={styles.rowBetween}>
            <Text style={[styles.cardTitle, { color: c.text, flex: 1 }]} numberOfLines={1}>
              {note.title}
            </Text>
            <ChevronRight size={15} color={c.textMuted} />
          </View>
          {!!note.preview && (
            <Text style={[styles.cardMeta, { color: c.textMuted }]} numberOfLines={3}>
              {note.preview}
            </Text>
          )}
        </Pressable>
      ))}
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
  navBar: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", paddingHorizontal: 16, paddingBottom: 10 },
  navBtn: { width: 38, height: 38, alignItems: "center", justifyContent: "center" },
  navCenter: { flex: 1, alignItems: "center", paddingHorizontal: 10 },
  navTitle: { fontSize: 17, fontWeight: "700", letterSpacing: -0.25 },
  segmentWrap: { flexDirection: "row", marginHorizontal: 16, padding: 4, gap: 4 },
  segmentBtn: { flex: 1, flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 6, paddingVertical: 8 },
  segmentLabel: { fontSize: 13, fontWeight: "600" },
  noticeCard: { padding: 12, borderWidth: StyleSheet.hairlineWidth },
  noticeText: { fontSize: 12.5, lineHeight: 17, fontWeight: "600" },
  filterPill: { paddingHorizontal: 12, paddingVertical: 7, borderWidth: StyleSheet.hairlineWidth },
  filterText: { fontSize: 12.5, fontWeight: "600" },
  card: { padding: 15, gap: 8, borderWidth: StyleSheet.hairlineWidth },
  rowBetween: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 8 },
  rowGap: { flexDirection: "row", alignItems: "center", gap: 6 },
  taskNumPill: { paddingHorizontal: 8, paddingVertical: 3 },
  taskNum: { fontSize: 11.5, fontWeight: "700", fontVariant: ["tabular-nums"] },
  colPill: { flexDirection: "row", alignItems: "center", gap: 5, paddingHorizontal: 8, paddingVertical: 3 },
  tinyDot: { width: 6, height: 6, borderRadius: 3 },
  colText: { fontSize: 11.5, fontWeight: "600" },
  cardTitle: { fontSize: 15.5, fontWeight: "700", letterSpacing: -0.2 },
  cardMeta: { fontSize: 12.5, lineHeight: 18 },
  progressTrack: { height: 5, overflow: "hidden" },
  progressFill: { height: "100%" },
  detailTitle: { fontSize: 21, fontWeight: "700", letterSpacing: -0.4, lineHeight: 27 },
  sectionHead: { fontSize: 11, fontWeight: "700", letterSpacing: 0.7 },
  reqBy: { fontSize: 12, fontWeight: "600" },
  reqQuestion: { fontSize: 15, fontWeight: "600", lineHeight: 21, letterSpacing: -0.15 },
  reqOption: { flexDirection: "row", alignItems: "center", gap: 10, paddingHorizontal: 12, paddingVertical: 10, borderWidth: StyleSheet.hairlineWidth },
  reqOptLabel: { fontSize: 14, fontWeight: "600" },
  reqOptDetail: { fontSize: 12, lineHeight: 16 },
  recTag: { fontSize: 11, fontWeight: "600" },
  reqInputRow: { flexDirection: "row", alignItems: "center", gap: 8, paddingLeft: 12, paddingRight: 5, paddingVertical: 5, borderWidth: StyleSheet.hairlineWidth, marginTop: 2 },
  reqInput: { flex: 1, fontSize: 14, paddingVertical: 6 },
  reqSendBtn: { width: 30, height: 30, borderRadius: 15, alignItems: "center", justifyContent: "center" },
  approvalRow: { flexDirection: "row", gap: 8, marginTop: 4 },
  approvalBtn: { flex: 1, alignItems: "center", justifyContent: "center", paddingVertical: 10 },
  approvalBtnText: { fontSize: 14, fontWeight: "600" },
  bodyText: { fontSize: type.small, lineHeight: 20 },
  checkRow: { flexDirection: "row", alignItems: "flex-start", gap: 9 },
  monoLine: { fontFamily: type.mono, fontSize: 11.5 },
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
});
