import * as Haptics from "expo-haptics";
import { Image } from "expo-image";
import * as Linking from "expo-linking";
import {
  Check,
  ChevronDown,
  ChevronLeft,
  ExternalLink,
  FileCode2,
  ImageOff,
  Layers,
  ListChecks,
  RefreshCw,
  X,
} from "lucide-react-native";
import { useEffect, useMemo, useState } from "react";
import { KeyboardAvoidingView, Modal, Platform, Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import type { MobileArtifactSummary } from "../../../../../shared/mobile-protocol";
import { macLink, useLink } from "../../link/app";
import { GlassSurface, squircle } from "../Glass";
import { Markdown } from "../Markdown";
import { ArtifactsSkeleton, ShimmerBox } from "../Skeleton";
import { type, useTheme } from "../theme";
import { TaskDeckView, TasksBoardView, type TaskCategory } from "./TasksExperience";
import type { WorkdeskHubTab } from "./WorkdeskDrawer";

/**
 * Full-height Apple continuous-squircle modal hub for a Workdesk's
 * Tasks (board + swipeable full task deck) and Artifacts (gallery + E2EE Mac-rendered preview),
 * with a shared Workdesk switcher across both tabs.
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
  const macSupportsV2 = useLink((s) => s.macSupportsV2);
  const [tab, setTab] = useState<WorkdeskHubTab>(initialTab);
  const [scope, setScope] = useState<string>(workdeskId ?? "all");
  const [selectedTask, setSelectedTask] = useState<{ id: string; workdeskId: string; category: TaskCategory } | null>(
    initialTaskId && workdeskId ? { id: initialTaskId, workdeskId, category: "needs" } : null,
  );
  const [selectedArtifact, setSelectedArtifact] = useState<MobileArtifactSummary | null>(null);

  useEffect(() => {
    if (visible) {
      setTab(initialTab);
      setScope(workdeskId ?? "all");
      setSelectedTask(initialTaskId && workdeskId ? { id: initialTaskId, workdeskId, category: "needs" } : null);
      setSelectedArtifact(null);
    }
  }, [visible, initialTab, initialTaskId, workdeskId]);

  useEffect(() => {
    if (!visible || !workdeskId) return;
    if (tab === "tasks") {
      if (scope === "all") macLink().loadAllTasks();
      else macLink().loadTasks(scope);
      if (scope === "all") macLink().loadAllArtifacts();
      else macLink().loadArtifacts(scope);
    } else if (tab === "artifacts") {
      if (scope === "all") macLink().loadAllArtifacts();
      else macLink().loadArtifacts(scope);
    }
  }, [visible, workdeskId, tab, scope]);

  if (!visible || !workdeskId) return null;

  const isDetail = !!selectedTask || !!selectedArtifact;

  const goBack = () => {
    void Haptics.selectionAsync();
    if (selectedArtifact) setSelectedArtifact(null);
    else if (selectedTask) setSelectedTask(null);
    else onClose();
  };

  // Full-screen Swipeable Task Deck takes over cleanly when a task is open (unless viewing an artifact from it).
  if (selectedTask && !selectedArtifact) {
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
              {selectedArtifact ? selectedArtifact.title : tab === "tasks" ? "Tasks" : "Artifacts"}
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
        {!selectedArtifact && tab === "tasks" ? (
          <View style={{ flex: 1, paddingTop: 6 }}>
            {!macSupportsV2 && (
              <View style={[styles.noticeCard, squircle(18), { backgroundColor: c.amberSoft, borderColor: c.amber, marginHorizontal: 16, marginBottom: 8 }]}>
                <Text style={[styles.noticeText, { color: c.amber }]}>
                  Update Feynest on your Mac to stream live Tasks and Artifacts over your encrypted relay.
                </Text>
              </View>
            )}
            <TasksBoardView
              workdeskId={workdeskId}
              scope={scope}
              onScopeChange={setScope}
              onSelectTask={(task, category) => setSelectedTask({ id: task.id, workdeskId: task.workdeskId, category })}
              onSelectArtifact={(art) => setSelectedArtifact(art)}
            />
          </View>
        ) : !selectedArtifact ? (
          <View style={{ flex: 1, paddingTop: 6 }}>
            {!macSupportsV2 && (
              <View style={[styles.noticeCard, squircle(18), { backgroundColor: c.amberSoft, borderColor: c.amber, marginHorizontal: 16, marginBottom: 8 }]}>
                <Text style={[styles.noticeText, { color: c.amber }]}>
                  Update Feynest on your Mac to stream live Tasks and Artifacts over your encrypted relay.
                </Text>
              </View>
            )}
            <ArtifactsGalleryView
              scope={scope}
              onScopeChange={setScope}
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
            <ArtifactDetailView workdeskId={selectedArtifact.workdeskId || workdeskId} artifact={selectedArtifact} />
          </ScrollView>
        )}
      </KeyboardAvoidingView>
    </Modal>
  );
}

// ── Artifacts Gallery + Shared Workdesk Switcher + Preview ───────────────────

function ArtifactsGalleryView({
  scope,
  onScopeChange,
  onSelect,
}: {
  scope: string;
  onScopeChange: (next: string) => void;
  onSelect: (a: MobileArtifactSummary) => void;
}) {
  const { c } = useTheme();
  const insets = useSafeAreaInsets();
  const workdesks = useLink((s) => s.workdesks);
  const artifactsByWorkdesk = useLink((s) => s.artifactsByWorkdesk);
  const macOnline = useLink((s) => s.macOnline);
  const [scopeMenuOpen, setScopeMenuOpen] = useState(false);

  const workdeskNameById = useMemo(() => {
    const map: Record<string, string> = {};
    for (const wd of workdesks) map[wd.workdeskId] = wd.name;
    return map;
  }, [workdesks]);

  const { items, loaded } = useMemo(() => {
    if (scope === "all") {
      const all: MobileArtifactSummary[] = [];
      let anyLoaded = false;
      for (const wd of workdesks) {
        const b = artifactsByWorkdesk[wd.workdeskId];
        if (b?.loaded) anyLoaded = true;
        if (b?.items) all.push(...b.items);
      }
      return { items: all, loaded: anyLoaded };
    }
    const bucket = artifactsByWorkdesk[scope];
    return { items: bucket?.items ?? [], loaded: !!bucket?.loaded };
  }, [scope, workdesks, artifactsByWorkdesk]);

  const scopeLabel =
    scope === "all"
      ? "All workdesks"
      : workdesks.find((w) => w.workdeskId === scope)?.name ?? "This workdesk";

  return (
    <View style={{ flex: 1 }}>
      {/* Workdesk Scope Switcher Toolbar (matches Tasks tab) */}
      <View style={styles.artToolbar}>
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

        <Pressable
          onPress={() => {
            void Haptics.selectionAsync();
            if (scope === "all") macLink().loadAllArtifacts();
            else macLink().loadArtifacts(scope);
          }}
          hitSlop={8}
          style={[styles.toolIconBtn, squircle(12)]}
          accessibilityLabel="Refresh artifacts"
        >
          <RefreshCw size={16} color={c.textSecondary} />
        </Pressable>
      </View>

      {scopeMenuOpen && (
        <View style={styles.scopeMenuAnchor}>
          <GlassSurface radius={18} effect="regular" style={[styles.popoverMenu, { borderColor: c.border }]}>
            <Pressable
              onPress={() => {
                void Haptics.selectionAsync();
                onScopeChange("all");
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
                  onScopeChange(wd.workdeskId);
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

      <ScrollView
        style={{ flex: 1 }}
        contentContainerStyle={{ paddingHorizontal: 16, paddingTop: 6, paddingBottom: Math.max(insets.bottom, 24) + 16 }}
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
            title="No artifacts yet"
            body="HTML mockups, decks, reports, and prototypes created in this workdesk appear here."
          />
        ) : (
          <View style={styles.artGrid}>
            {items.map((art) => (
              <Pressable
                key={`${art.workdeskId}|${art.key}`}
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
                  {art.kind} · {scope === "all" ? workdeskNameById[art.workdeskId] ?? art.placeLabel : art.placeLabel}
                </Text>
              </Pressable>
            ))}
          </View>
        )}
      </ScrollView>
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
  artToolbar: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingHorizontal: 18,
    paddingTop: 4,
    paddingBottom: 8,
  },
  scopeBtn: { flexDirection: "row", alignItems: "center", gap: 5, maxWidth: "75%" },
  scopeBtnText: { fontSize: 15, fontWeight: "600", letterSpacing: -0.2 },
  toolIconBtn: { width: 34, height: 34, alignItems: "center", justifyContent: "center" },
  scopeMenuAnchor: { position: "absolute", top: 44, left: 16, zIndex: 30 },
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
  monoLine: { fontFamily: type.mono, fontSize: 11.5 },
});
