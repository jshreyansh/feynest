import * as Haptics from "expo-haptics";
import { Image } from "expo-image";
import * as Linking from "expo-linking";
import {
  AlertCircle,
  ArrowUp,
  Check,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Circle,
  ExternalLink,
  FileCode2,
  FileText,
  ImageOff,
  Layers,
  ListChecks,
  RefreshCw,
  ShieldAlert,
  X,
} from "lucide-react-native";
import { useEffect, useMemo, useState } from "react";
import { KeyboardAvoidingView, Modal, Platform, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import type {
  MobileArtifactSummary,
  MobileNoteSummary,
  MobileTaskDetail,
  MobileTaskSummary,
} from "../../../../../shared/mobile-protocol";
import { macLink, useLink } from "../../link/app";
import { squircle } from "../Glass";
import { Markdown } from "../Markdown";
import {
  ArtifactsSkeleton,
  NotesSkeleton,
  ShimmerBox,
  TaskDetailSkeleton,
  TasksSkeleton,
} from "../Skeleton";
import { type, useTheme } from "../theme";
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
  onClose,
}: {
  visible: boolean;
  workdeskId: string | null;
  initialTab: WorkdeskHubTab;
  initialTaskId?: string | null;
  onClose: () => void;
}) {
  const { c, dark } = useTheme();
  const insets = useSafeAreaInsets();
  const workdesk = useLink((s) => s.workdesks.find((w) => w.workdeskId === workdeskId));
  const macSupportsV2 = useLink((s) => s.macSupportsV2);
  const [tab, setTab] = useState<WorkdeskHubTab>(initialTab);
  const [selectedTaskId, setSelectedTaskId] = useState<string | null>(initialTaskId);
  const [selectedArtifact, setSelectedArtifact] = useState<MobileArtifactSummary | null>(null);
  const [selectedNote, setSelectedNote] = useState<MobileNoteSummary | null>(null);

  useEffect(() => {
    if (visible) {
      setTab(initialTab);
      setSelectedTaskId(initialTaskId);
      setSelectedArtifact(null);
      setSelectedNote(null);
    }
  }, [visible, initialTab, initialTaskId]);

  useEffect(() => {
    if (!visible || !workdeskId) return;
    if (tab === "tasks") macLink().loadTasks(workdeskId);
    else if (tab === "artifacts") macLink().loadArtifacts(workdeskId);
    else if (tab === "notes") macLink().loadNotes(workdeskId);
  }, [visible, workdeskId, tab]);

  if (!visible || !workdeskId) return null;

  const isDetail = !!selectedTaskId || !!selectedArtifact || !!selectedNote;

  const goBack = () => {
    void Haptics.selectionAsync();
    if (selectedTaskId) setSelectedTaskId(null);
    else if (selectedArtifact) setSelectedArtifact(null);
    else if (selectedNote) setSelectedNote(null);
    else onClose();
  };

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
                  : selectedTaskId
                    ? "Task Details"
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

          {selectedTaskId ? (
            <TaskDetailView workdeskId={workdeskId} taskId={selectedTaskId} />
          ) : selectedArtifact ? (
            <ArtifactDetailView workdeskId={workdeskId} artifact={selectedArtifact} />
          ) : selectedNote ? (
            <View style={[styles.card, squircle(22), { backgroundColor: c.surface, borderColor: c.borderSubtle }]}>
              <Markdown text={selectedNote.body || selectedNote.preview || "Empty note."} />
            </View>
          ) : tab === "tasks" ? (
            <TasksListView workdeskId={workdeskId} onSelect={(id) => setSelectedTaskId(id)} />
          ) : tab === "artifacts" ? (
            <ArtifactsGridView workdeskId={workdeskId} onSelect={(a) => setSelectedArtifact(a)} />
          ) : (
            <NotesListView workdeskId={workdeskId} onSelect={(n) => setSelectedNote(n)} />
          )}
        </ScrollView>
      </KeyboardAvoidingView>
    </Modal>
  );
}

// ── Tasks Board + Detail ─────────────────────────────────────────────────────

const COLUMN_META: Record<string, { label: string; colorKey: "amber" | "warmAccent" | "textSecondary" | "green" | "textMuted" }> = {
  needs: { label: "Needs you", colorKey: "amber" },
  working: { label: "Working", colorKey: "warmAccent" },
  next: { label: "Next", colorKey: "textSecondary" },
  later: { label: "Later", colorKey: "textMuted" },
  done: { label: "Done", colorKey: "green" },
};

function TasksListView({ workdeskId, onSelect }: { workdeskId: string; onSelect: (taskId: string) => void }) {
  const { c } = useTheme();
  const bucket = useLink((s) => s.tasksByWorkdesk[workdeskId]);
  const macOnline = useLink((s) => s.macOnline);
  const [filter, setFilter] = useState<string>("all");

  const items = bucket?.items ?? [];
  const filtered = useMemo(() => {
    if (filter === "all") return items;
    if (filter === "open") return items.filter((t) => t.column !== "done" && t.column !== "dropped");
    return items.filter((t) => t.column === filter);
  }, [items, filter]);

  if (!bucket?.loaded) {
    return macOnline ? (
      <TasksSkeleton />
    ) : (
      <EmptyState title="Mac is away" body="Connect your Mac to load this workdesk's task board." />
    );
  }

  return (
    <View style={{ gap: 11 }}>
      {/* Filter pills */}
      <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 7, paddingBottom: 2 }}>
        {[
          { id: "all", label: `All (${items.length})` },
          { id: "needs", label: `Needs you (${items.filter((t) => t.column === "needs").length})` },
          { id: "working", label: `Working (${items.filter((t) => t.column === "working").length})` },
          { id: "next", label: `Next (${items.filter((t) => t.column === "next" || t.column === "later").length})` },
          { id: "done", label: `Done (${items.filter((t) => t.column === "done").length})` },
        ].map((pill) => {
          const active = filter === pill.id;
          return (
            <Pressable
              key={pill.id}
              onPress={() => {
                void Haptics.selectionAsync();
                setFilter(pill.id);
              }}
              style={[
                styles.filterPill,
                squircle(13),
                {
                  backgroundColor: active ? c.accent : c.surface,
                  borderColor: active ? c.accent : c.borderSubtle,
                },
              ]}
            >
              <Text style={[styles.filterText, { color: active ? c.accentForeground : c.textSecondary }]}>
                {pill.label}
              </Text>
            </Pressable>
          );
        })}
      </ScrollView>

      {filtered.length === 0 ? (
        <EmptyState title="No tasks here" body="Tasks created on this workdesk will appear here live." />
      ) : (
        filtered.map((task) => <TaskCard key={task.id} task={task} onPress={() => onSelect(task.id)} />)
      )}
    </View>
  );
}

function TaskCard({ task, onPress }: { task: MobileTaskSummary; onPress: () => void }) {
  const { c } = useTheme();
  const col = COLUMN_META[task.column] ?? { label: task.column, colorKey: "textMuted" as const };
  const colColor = c[col.colorKey];
  const progress = task.partsTotal > 0 ? task.partsDone / task.partsTotal : task.doneWhenTotal > 0 ? task.doneWhenChecked / task.doneWhenTotal : null;

  return (
    <Pressable
      onPress={() => {
        void Haptics.selectionAsync();
        onPress();
      }}
      style={({ pressed }) => [
        styles.card,
        squircle(20),
        {
          backgroundColor: c.surface,
          borderColor: task.column === "needs" ? c.amber : c.borderSubtle,
          opacity: pressed ? 0.82 : 1,
        },
      ]}
    >
      <View style={styles.rowBetween}>
        <View style={styles.rowGap}>
          <View style={[styles.taskNumPill, squircle(8), { backgroundColor: c.accentSoft }]}>
            <Text style={[styles.taskNum, { color: c.textSecondary }]}>T-{task.n}</Text>
          </View>
          <View style={[styles.colPill, squircle(8), { backgroundColor: task.column === "needs" ? c.amberSoft : c.accentSoft }]}>
            <View style={[styles.tinyDot, { backgroundColor: colColor }]} />
            <Text style={[styles.colText, { color: colColor }]}>{col.label}</Text>
          </View>
        </View>
        <ChevronRight size={16} color={c.textMuted} />
      </View>

      <Text style={[styles.cardTitle, { color: c.text }]} numberOfLines={2}>
        {task.title}
      </Text>

      {progress !== null && (
        <View style={{ gap: 5 }}>
          <View style={[styles.progressTrack, squircle(4), { backgroundColor: c.accentSoft }]}>
            <View style={[styles.progressFill, squircle(4), { width: `${Math.round(progress * 100)}%`, backgroundColor: colColor }]} />
          </View>
          <Text style={[styles.cardMeta, { color: c.textMuted }]}>
            {task.partsTotal > 0
              ? `${task.partsDone}/${task.partsTotal} parts done`
              : `${task.doneWhenChecked}/${task.doneWhenTotal} checks verified`}
            {task.activeAgents.length > 0 ? ` · ${task.activeAgents.join(", ")}` : ""}
          </Text>
        </View>
      )}
    </Pressable>
  );
}

function TaskDetailView({ workdeskId, taskId }: { workdeskId: string; taskId: string }) {
  const { c } = useTheme();
  const detail = useLink((s) => s.taskDetails[`${workdeskId}|${taskId}`]);

  useEffect(() => {
    macLink().loadTaskDetail(workdeskId, taskId);
  }, [workdeskId, taskId]);

  if (!detail || (detail.loading && !detail.task)) {
    return <TaskDetailSkeleton />;
  }
  const t = detail.task;
  if (!t) return <EmptyState title="Task unavailable" body="This task couldn't be loaded from your Mac." />;

  const col = COLUMN_META[t.column] ?? { label: t.column, colorKey: "textMuted" as const };
  const colColor = c[col.colorKey];

  return (
    <View style={{ gap: 13 }}>
      <View style={styles.rowGap}>
        <View style={[styles.taskNumPill, squircle(9), { backgroundColor: c.accentSoft }]}>
          <Text style={[styles.taskNum, { color: c.text }]}>T-{t.n}</Text>
        </View>
        <View style={[styles.colPill, squircle(9), { backgroundColor: t.column === "needs" ? c.amberSoft : c.accentSoft }]}>
          <View style={[styles.tinyDot, { backgroundColor: colColor }]} />
          <Text style={[styles.colText, { color: colColor }]}>{col.label}</Text>
        </View>
      </View>

      <Text style={[styles.detailTitle, { color: c.text }]}>{t.title}</Text>

      {/* Open Needs You requests — interactive options + custom answer */}
      {t.requests.length > 0 && (
        <View style={{ gap: 10 }}>
          <View style={styles.rowGap}>
            <AlertCircle size={14} color={c.amber} />
            <Text style={[styles.sectionHead, { color: c.amber }]}>
              WAITING ON YOU ({t.requests.length})
            </Text>
          </View>
          {t.requests.map((r) => (
            <TaskRequestCard
              key={r.id}
              workdeskId={workdeskId}
              taskId={taskId}
              request={r}
            />
          ))}
        </View>
      )}

      {/* Brief body */}
      {!!t.body && (
        <View style={[styles.card, squircle(20), { backgroundColor: c.surface, borderColor: c.borderSubtle }]}>
          <Markdown text={t.body} />
        </View>
      )}

      {/* Leave alone */}
      {!!t.leaveAlone && (
        <View style={[styles.card, squircle(18), { backgroundColor: c.surface, borderColor: c.borderSubtle }]}>
          <View style={styles.rowGap}>
            <ShieldAlert size={14} color={c.textMuted} />
            <Text style={[styles.sectionHead, { color: c.textMuted }]}>LEAVE ALONE</Text>
          </View>
          <Text style={[styles.bodyText, { color: c.textSecondary }]}>{t.leaveAlone}</Text>
        </View>
      )}

      {/* Done when */}
      {t.doneWhen.length > 0 && (
        <View style={[styles.card, squircle(20), { backgroundColor: c.surface, borderColor: c.borderSubtle }]}>
          <Text style={[styles.sectionHead, { color: c.textMuted }]}>DONE WHEN</Text>
          {t.doneWhen.map((d) => (
            <View key={d.id} style={styles.checkRow}>
              {d.checked ? (
                <CheckCircle2 size={16} color={c.green} style={{ marginTop: 2 }} />
              ) : (
                <Circle size={16} color={c.textMuted} style={{ marginTop: 2 }} />
              )}
              <View style={{ flex: 1, gap: 2 }}>
                <Text style={[styles.bodyText, { color: c.text }]}>{d.text}</Text>
                {!!d.proofText && (
                  <Text style={[styles.cardMeta, { color: c.textMuted }]}>{d.proofText}</Text>
                )}
              </View>
            </View>
          ))}
        </View>
      )}

      {/* Parts */}
      {t.parts.length > 0 && (
        <View style={[styles.card, squircle(20), { backgroundColor: c.surface, borderColor: c.borderSubtle }]}>
          <Text style={[styles.sectionHead, { color: c.textMuted }]}>PARTS</Text>
          {t.parts.map((p) => (
            <View key={p.id} style={styles.checkRow}>
              {p.state === "done" ? (
                <CheckCircle2 size={16} color={c.green} style={{ marginTop: 2 }} />
              ) : (
                <Circle size={16} color={p.state === "doing" ? c.warmAccent : c.textMuted} style={{ marginTop: 2 }} />
              )}
              <Text style={[styles.bodyText, { color: c.text, flex: 1 }]}>{p.text}</Text>
            </View>
          ))}
        </View>
      )}

      {/* Report */}
      {t.report && (
        <View style={[styles.card, squircle(20), { backgroundColor: c.surface, borderColor: c.borderSubtle }]}>
          <Text style={[styles.sectionHead, { color: c.textMuted }]}>REPORT · {t.report.byName.toUpperCase()}</Text>
          <Markdown text={t.report.summary} />
          {!!t.report.left && (
            <Text style={[styles.cardMeta, { color: c.amber }]}>Left: {t.report.left}</Text>
          )}
          {t.report.files.length > 0 && (
            <View style={{ gap: 4, marginTop: 4 }}>
              {t.report.files.slice(0, 12).map((f, i) => (
                <Text key={i} style={[styles.monoLine, { color: c.textMuted }]} numberOfLines={1}>
                  {f.kind === "new" ? "+" : f.kind === "deleted" ? "−" : "~"} {f.path}
                </Text>
              ))}
            </View>
          )}
        </View>
      )}
    </View>
  );
}

function TaskRequestCard({
  workdeskId,
  taskId,
  request,
}: {
  workdeskId: string;
  taskId: string;
  request: MobileTaskDetail["requests"][number];
}) {
  const { c, dark } = useTheme();
  const [selected, setSelected] = useState<string[]>([]);
  const [custom, setCustom] = useState("");
  const isApproval = (request.kind === "approve" || request.kind === "allow") && !request.options?.length;

  const toggleOption = (label: string) => {
    void Haptics.selectionAsync();
    if (request.multi) {
      setSelected((prev) => (prev.includes(label) ? prev.filter((x) => x !== label) : [...prev, label]));
    } else {
      setSelected([label]);
      setCustom("");
    }
  };

  const finalAnswer = [
    ...selected,
    ...(custom.trim() ? [custom.trim()] : []),
  ].join(", ");

  const submit = (text: string) => {
    if (!text.trim()) return;
    void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
    macLink().answerTaskRequest(workdeskId, taskId, request.id, text.trim(), "tap");
  };

  return (
    <View style={[styles.card, squircle(20), { backgroundColor: c.surface, borderColor: c.border }]}>
      <Text style={[styles.reqBy, { color: c.textMuted }]}>
        {request.byName} · {request.kind}
      </Text>
      <Text style={[styles.reqQuestion, { color: c.text }]}>{request.text}</Text>
      {!!request.why && <Text style={[styles.cardMeta, { color: c.textSecondary }]}>{request.why}</Text>}

      {request.options && request.options.length > 0 && (
        <View style={{ gap: 7, marginTop: 2 }}>
          {request.options.map((opt) => {
            const on = selected.includes(opt.label);
            return (
              <Pressable
                key={opt.label}
                onPress={() => toggleOption(opt.label)}
                style={({ pressed }) => [
                  styles.reqOption,
                  squircle(14),
                  {
                    backgroundColor: on
                      ? c.accent
                      : dark
                        ? "rgba(255,255,255,0.05)"
                        : "rgba(0,0,0,0.04)",
                    borderColor: on ? c.accent : c.borderSubtle,
                    opacity: pressed ? 0.78 : 1,
                  },
                ]}
              >
                <View style={{ flex: 1, gap: 2 }}>
                  <View style={styles.rowGap}>
                    <Text
                      style={[
                        styles.reqOptLabel,
                        { color: on ? c.accentForeground : c.text },
                      ]}
                    >
                      {opt.label}
                    </Text>
                    {opt.recommended && !on && (
                      <Text style={[styles.recTag, { color: c.textMuted }]}>Recommended</Text>
                    )}
                  </View>
                  {!!opt.detail && (
                    <Text
                      style={[
                        styles.reqOptDetail,
                        { color: on ? c.accentForeground : c.textMuted, opacity: on ? 0.8 : 1 },
                      ]}
                    >
                      {opt.detail}
                    </Text>
                  )}
                </View>
                {on && <Check size={15} color={c.accentForeground} strokeWidth={2.5} />}
              </Pressable>
            );
          })}
        </View>
      )}

      {isApproval ? (
        <View style={styles.approvalRow}>
          <Pressable
            onPress={() => submit("Don't")}
            style={({ pressed }) => [
              styles.approvalBtn,
              squircle(14),
              { backgroundColor: c.accentSoft, opacity: pressed ? 0.75 : 1 },
            ]}
          >
            <Text style={[styles.approvalBtnText, { color: c.text }]}>Don't</Text>
          </Pressable>
          <Pressable
            onPress={() => submit("Go ahead")}
            style={({ pressed }) => [
              styles.approvalBtn,
              squircle(14),
              { backgroundColor: c.accent, opacity: pressed ? 0.82 : 1 },
            ]}
          >
            <Text style={[styles.approvalBtnText, { color: c.accentForeground }]}>Go ahead</Text>
          </Pressable>
        </View>
      ) : (
        <View
          style={[
            styles.reqInputRow,
            squircle(14),
            {
              backgroundColor: dark ? "rgba(255,255,255,0.05)" : "rgba(0,0,0,0.04)",
              borderColor: c.borderSubtle,
            },
          ]}
        >
          <TextInput
            value={custom}
            onChangeText={(v) => {
              setCustom(v);
              if (!request.multi && v.trim()) setSelected([]);
            }}
            placeholder={request.options?.length ? "Or type your own answer…" : "Type your answer…"}
            placeholderTextColor={c.textMuted}
            style={[styles.reqInput, { color: c.text }]}
            returnKeyType="send"
            onSubmitEditing={() => submit(finalAnswer)}
          />
          <Pressable
            onPress={() => submit(finalAnswer)}
            disabled={!finalAnswer}
            style={[
              styles.reqSendBtn,
              {
                backgroundColor: finalAnswer ? c.accent : c.accentSoft,
                opacity: finalAnswer ? 1 : 0.45,
              },
            ]}
          >
            <ArrowUp size={15} color={finalAnswer ? c.accentForeground : c.textMuted} strokeWidth={2.5} />
          </Pressable>
        </View>
      )}
    </View>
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
