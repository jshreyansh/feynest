import * as Haptics from "expo-haptics";
import { Check, Crown, Folder, GitBranch, Play, UserMinus, X } from "lucide-react-native";
import { useEffect, useState } from "react";
import {
  ActivityIndicator,
  KeyboardAvoidingView,
  Modal,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import type { MobileSpawnableAgent, MobileThread } from "../../../../../shared/mobile-protocol";
import { isWorking } from "../../chat/threadInboxModel";
import { macLink, useLink } from "../../link/app";
import { AgentLogo, ManagerMark } from "../AgentLogo";
import { squircle } from "../Glass";
import { agentLabel, cleanManagerName, type, useTheme } from "../theme";

const AGENTS: Array<{ id: MobileSpawnableAgent; label: string; tagline: string }> = [
  { id: "claude", label: "Claude", tagline: "Deep planning & review" },
  { id: "codex", label: "Codex", tagline: "Autonomous coding" },
  { id: "antigravity", label: "Antigravity", tagline: "Full-stack & QA" },
  { id: "opencode", label: "OpenCode", tagline: "Open model workflows" },
];

/**
 * Monochrome Apple HIG sheet to Assign, Reassign, Wake, or Remove a workdesk's manager.
 * Mirrors desktop Feynest's managerSeat actions without leaving iPhone.
 */
export function ManageManagerSheet({
  visible,
  workdeskId,
  onClose,
  onAssigned,
  onRemoved,
}: {
  visible: boolean;
  workdeskId: string | null;
  onClose: () => void;
  onAssigned: (thread: MobileThread) => void;
  onRemoved?: () => void;
}) {
  const { c, dark } = useTheme();
  const insets = useSafeAreaInsets();
  const workdesk = useLink((s) => s.workdesks.find((w) => w.workdeskId === workdeskId));
  const macOnline = useLink((s) => s.macOnline);

  const [agent, setAgent] = useState<MobileSpawnableAgent>("claude");
  const [folderId, setFolderId] = useState<string>("");
  const [name, setName] = useState("");
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (visible && workdesk) {
      setError(null);
      setBusyKey(null);
      if (workdesk.folders.length) {
        setFolderId((prev) =>
          workdesk.folders.some((f) => f.folderId === prev)
            ? prev
            : (workdesk.folders.find((f) => f.isPrimary)?.folderId ?? workdesk.folders[0].folderId),
        );
      }
    }
  }, [visible, workdesk]);

  if (!visible || !workdesk) return null;

  const currentManager =
    workdesk.threads.find((t) => t.terminalId === workdesk.managerId) ??
    workdesk.threads.find((t) => t.isManager) ??
    null;

  const candidates = workdesk.threads.filter((t) => t.terminalId !== currentManager?.terminalId);
  const busy = busyKey !== null;

  const handleWake = async () => {
    if (!currentManager || !macOnline || busy) return;
    setBusyKey("wake");
    setError(null);
    void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
    try {
      await macLink().startChat(currentManager.terminalId);
      onAssigned({ ...currentManager, chat: true, running: true });
    } catch (e) {
      setError(e instanceof Error ? e.message : "Couldn't start the manager.");
    } finally {
      setBusyKey(null);
    }
  };

  const handleSeatExisting = async (candidate: MobileThread) => {
    if (!macOnline || busy) return;
    setBusyKey(`seat:${candidate.terminalId}`);
    setError(null);
    void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
    try {
      const assigned = await macLink().assignManager({
        workdeskId: workdesk.workdeskId,
        terminalId: candidate.terminalId,
      });
      onAssigned(assigned);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Couldn't assign that agent.");
    } finally {
      setBusyKey(null);
    }
  };

  const handleStartNew = async () => {
    if (!macOnline || busy || !workdesk.folders.length) return;
    setBusyKey("start-new");
    setError(null);
    void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
    try {
      const assigned = await macLink().assignManager({
        workdeskId: workdesk.workdeskId,
        agent,
        ...(folderId ? { folderId } : {}),
        ...(name.trim() ? { name: name.trim() } : {}),
      });
      setName("");
      onAssigned(assigned);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Couldn't start a new manager.");
    } finally {
      setBusyKey(null);
    }
  };

  const handleRemove = async () => {
    if (!currentManager || !macOnline || busy) return;
    setBusyKey("remove");
    setError(null);
    void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Warning);
    try {
      await macLink().removeManager(workdesk.workdeskId);
      onRemoved?.();
      onClose();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Couldn't remove the manager.");
    } finally {
      setBusyKey(null);
    }
  };

  return (
    <Modal visible transparent animationType="slide" onRequestClose={onClose}>
      <KeyboardAvoidingView behavior={Platform.OS === "ios" ? "padding" : undefined} style={styles.backdrop}>
        <Pressable style={StyleSheet.absoluteFill} onPress={onClose} />
        <View
          style={[
            styles.sheet,
            squircle(28),
            {
              backgroundColor: dark ? "#121214" : "#ffffff",
              borderColor: c.border,
              paddingBottom: Math.max(insets.bottom, 18),
            },
          ]}
        >
          <View style={[styles.grabber, { backgroundColor: c.textFaint }]} />
          <View style={styles.header}>
            <View style={{ flex: 1 }}>
              <Text style={[styles.title, { color: c.text }]}>
                {currentManager ? "Workdesk Manager" : "Assign Manager"}
              </Text>
              <Text style={[styles.sub, { color: c.textMuted }]} numberOfLines={1}>
                {workdesk.name}
              </Text>
            </View>
            <Pressable
              onPress={onClose}
              hitSlop={8}
              style={[styles.closeBtn, squircle(13), { backgroundColor: c.accentSoft }]}
              accessibilityRole="button"
              accessibilityLabel="Close"
            >
              <X size={16} color={c.textSecondary} />
            </Pressable>
          </View>

          <ScrollView
            style={{ maxHeight: 500 }}
            contentContainerStyle={{ gap: 15, paddingBottom: 10 }}
            keyboardShouldPersistTaps="handled"
            showsVerticalScrollIndicator={false}
          >
            {/* Current Manager Card */}
            {currentManager && (
              <View style={[styles.currentCard, squircle(18), { backgroundColor: c.surface, borderColor: c.borderSubtle }]}>
                <View style={styles.currentTop}>
                  <ManagerMark
                    agent={currentManager.agent}
                    size={30}
                    ringColor={dark ? "#18181b" : "#ffffff"}
                  />
                  <View style={{ flex: 1, gap: 2 }}>
                    <Text style={[styles.currentName, { color: c.text }]} numberOfLines={1}>
                      {cleanManagerName(currentManager.name)}
                    </Text>
                    <Text style={[styles.currentMeta, { color: c.textMuted }]} numberOfLines={1}>
                      {agentLabel(currentManager.agent)}
                      {currentManager.running
                        ? isWorking(currentManager)
                          ? " · Working"
                          : " · Running"
                        : " · Not started yet"}
                    </Text>
                  </View>
                </View>

                <View style={styles.currentActions}>
                  {(!currentManager.running || !currentManager.chat) && (
                    <Pressable
                      onPress={handleWake}
                      disabled={!macOnline || busy}
                      style={({ pressed }) => [
                        styles.smallBtn,
                        squircle(13),
                        {
                          backgroundColor: c.accent,
                          opacity: pressed ? 0.8 : !macOnline ? 0.5 : 1,
                        },
                      ]}
                    >
                      {busyKey === "wake" ? (
                        <ActivityIndicator size="small" color={c.accentForeground} />
                      ) : (
                        <>
                          <Play size={13} color={c.accentForeground} fill={c.accentForeground} />
                          <Text style={[styles.smallBtnText, { color: c.accentForeground }]}>
                            {currentManager.chat ? "Start manager" : "Open in Chat"}
                          </Text>
                        </>
                      )}
                    </Pressable>
                  )}

                  <Pressable
                    onPress={handleRemove}
                    disabled={!macOnline || busy}
                    style={({ pressed }) => [
                      styles.smallBtn,
                      squircle(13),
                      {
                        backgroundColor: c.surfaceHover,
                        borderColor: c.border,
                        borderWidth: StyleSheet.hairlineWidth,
                        opacity: pressed ? 0.8 : !macOnline ? 0.5 : 1,
                      },
                    ]}
                  >
                    {busyKey === "remove" ? (
                      <ActivityIndicator size="small" color={c.red} />
                    ) : (
                      <>
                        <UserMinus size={14} color={c.red} />
                        <Text style={[styles.smallBtnText, { color: c.text }]}>Remove role</Text>
                      </>
                    )}
                  </Pressable>
                </View>
              </View>
            )}

            {/* Seat an Existing Agent */}
            {candidates.length > 0 && (
              <View style={{ gap: 7 }}>
                <Text style={[styles.label, { color: c.textMuted }]}>
                  {currentManager ? "REASSIGN TO AN AGENT HERE" : "CHOOSE AN AGENT HERE"}
                </Text>
                <View style={{ gap: 7 }}>
                  {candidates.map((cand) => {
                    const isThisBusy = busyKey === `seat:${cand.terminalId}`;
                    return (
                      <Pressable
                        key={cand.terminalId}
                        onPress={() => handleSeatExisting(cand)}
                        disabled={!macOnline || busy}
                        style={({ pressed }) => [
                          styles.candRow,
                          squircle(15),
                          {
                            backgroundColor: c.surface,
                            borderColor: c.borderSubtle,
                            opacity: pressed ? 0.78 : !macOnline ? 0.5 : 1,
                          },
                        ]}
                      >
                        <AgentLogo agent={cand.agent} size={20} />
                        <View style={{ flex: 1, gap: 1 }}>
                          <Text style={[styles.candName, { color: c.text }]} numberOfLines={1}>
                            {cleanManagerName(cand.name)}
                          </Text>
                          <Text style={[styles.candSub, { color: c.textMuted }]} numberOfLines={1}>
                            {cand.folderName || agentLabel(cand.agent)}
                            {isWorking(cand) ? " · Working" : cand.running ? " · Running" : ""}
                          </Text>
                        </View>
                        {isThisBusy ? (
                          <ActivityIndicator size="small" color={c.text} />
                        ) : (
                          <View style={[styles.makePill, squircle(9), { backgroundColor: c.accentSoft }]}>
                            <Crown size={11} color={c.text} />
                            <Text style={[styles.makePillText, { color: c.text }]}>Assign</Text>
                          </View>
                        )}
                      </Pressable>
                    );
                  })}
                </View>
              </View>
            )}

            {/* Start a New Manager */}
            <View style={{ gap: 9 }}>
              <Text style={[styles.label, { color: c.textMuted }]}>
                {currentManager ? "OR START A NEW MANAGER" : "START A NEW MANAGER"}
              </Text>

              <View style={styles.agentGrid}>
                {AGENTS.map((a) => {
                  const selected = agent === a.id;
                  return (
                    <Pressable
                      key={a.id}
                      onPress={() => {
                        void Haptics.selectionAsync();
                        setAgent(a.id);
                      }}
                      style={({ pressed }) => [
                        styles.agentTile,
                        squircle(17),
                        {
                          backgroundColor: selected ? c.accentSoft : c.surface,
                          borderColor: selected ? c.text : c.borderSubtle,
                          opacity: pressed ? 0.8 : 1,
                        },
                      ]}
                    >
                      <View style={styles.agentTileTop}>
                        <AgentLogo agent={a.id} size={21} />
                        {selected && <Check size={14} color={c.text} strokeWidth={2.6} />}
                      </View>
                      <Text style={[styles.agentName, { color: c.text }]}>{a.label}</Text>
                      <Text style={[styles.agentTag, { color: c.textMuted }]} numberOfLines={1}>
                        {a.tagline}
                      </Text>
                    </Pressable>
                  );
                })}
              </View>

              {workdesk.folders.length > 1 && (
                <View style={{ gap: 6 }}>
                  <Text style={[styles.label, { color: c.textMuted }]}>FOLDER</Text>
                  {workdesk.folders.map((f) => {
                    const selected = f.folderId === folderId;
                    return (
                      <Pressable
                        key={f.folderId}
                        onPress={() => {
                          void Haptics.selectionAsync();
                          setFolderId(f.folderId);
                        }}
                        style={[
                          styles.folderRow,
                          squircle(14),
                          {
                            backgroundColor: selected ? c.accentSoft : c.surface,
                            borderColor: selected ? c.text : c.borderSubtle,
                          },
                        ]}
                      >
                        {f.worktreeName ? (
                          <GitBranch size={14} color={selected ? c.text : c.textMuted} />
                        ) : (
                          <Folder size={14} color={selected ? c.text : c.textMuted} />
                        )}
                        <Text style={[styles.folderText, { color: c.text }]} numberOfLines={1}>
                          {f.projectName}
                          {f.worktreeName ? ` · ${f.worktreeName}` : ""}
                        </Text>
                        {selected && <Check size={14} color={c.text} strokeWidth={2.5} />}
                      </Pressable>
                    );
                  })}
                </View>
              )}

              <TextInput
                value={name}
                onChangeText={setName}
                placeholder="Manager name (optional)"
                placeholderTextColor={c.textMuted}
                maxLength={60}
                style={[styles.input, squircle(14), { backgroundColor: c.surface, borderColor: c.borderSubtle, color: c.text }]}
              />

              {workdesk.folders.length === 0 && (
                <Text style={[styles.helper, { color: c.textMuted }]}>
                  Add a folder to this workdesk on your Mac first to start a new manager.
                </Text>
              )}
            </View>

            {error && <Text style={[styles.error, { color: c.red }]}>{error}</Text>}
          </ScrollView>

          <Pressable
            onPress={handleStartNew}
            disabled={!macOnline || busy || workdesk.folders.length === 0}
            style={({ pressed }) => [
              styles.submitBtn,
              squircle(18),
              {
                backgroundColor:
                  macOnline && workdesk.folders.length > 0 ? c.accent : c.surfaceHover,
                opacity: pressed ? 0.82 : 1,
              },
            ]}
          >
            {busyKey === "start-new" ? (
              <ActivityIndicator color={c.accentForeground} size="small" />
            ) : (
              <>
                <Text
                  style={[
                    styles.submitText,
                    {
                      color:
                        macOnline && workdesk.folders.length > 0 ? c.accentForeground : c.textMuted,
                    },
                  ]}
                >
                  {currentManager
                    ? `Start new ${AGENTS.find((a) => a.id === agent)?.label} manager`
                    : `Start ${AGENTS.find((a) => a.id === agent)?.label} as manager`}
                </Text>
              </>
            )}
          </Pressable>
        </View>
      </KeyboardAvoidingView>
    </Modal>
  );
}

const styles = StyleSheet.create({
  backdrop: { flex: 1, justifyContent: "flex-end", backgroundColor: "rgba(0,0,0,0.5)" },
  sheet: { paddingHorizontal: 18, paddingTop: 10, gap: 12, borderTopWidth: StyleSheet.hairlineWidth },
  grabber: { width: 38, height: 4.5, borderRadius: 2.5, alignSelf: "center", opacity: 0.45 },
  header: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 10 },
  title: { fontSize: 20, fontWeight: "700", letterSpacing: -0.35 },
  sub: { fontSize: 12.5, fontWeight: "500" },
  closeBtn: { width: 34, height: 34, alignItems: "center", justifyContent: "center" },
  currentCard: { padding: 14, gap: 12, borderWidth: StyleSheet.hairlineWidth },
  currentTop: { flexDirection: "row", alignItems: "center", gap: 11 },
  currentName: { fontSize: 15.5, fontWeight: "700", letterSpacing: -0.25 },
  currentMeta: { fontSize: 12.5 },
  currentActions: { flexDirection: "row", gap: 8 },
  smallBtn: {
    flex: 1,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 6,
    paddingVertical: 10,
  },
  smallBtnText: { fontSize: 13, fontWeight: "600" },
  label: { fontSize: 11, fontWeight: "700", letterSpacing: 0.7, paddingHorizontal: 2 },
  candRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    paddingHorizontal: 12,
    paddingVertical: 10,
    borderWidth: StyleSheet.hairlineWidth,
  },
  candName: { fontSize: 14, fontWeight: "600" },
  candSub: { fontSize: 11.5 },
  makePill: { flexDirection: "row", alignItems: "center", gap: 4, paddingHorizontal: 9, paddingVertical: 5 },
  makePillText: { fontSize: 12, fontWeight: "600" },
  agentGrid: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
  agentTile: { width: "48.5%", padding: 11, gap: 4, borderWidth: 1 },
  agentTileTop: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", marginBottom: 2 },
  agentName: { fontSize: 14, fontWeight: "700", letterSpacing: -0.2 },
  agentTag: { fontSize: 11.5 },
  folderRow: { flexDirection: "row", alignItems: "center", gap: 9, paddingHorizontal: 12, paddingVertical: 10, borderWidth: 1 },
  folderText: { flex: 1, fontSize: 13, fontWeight: "600" },
  input: { paddingHorizontal: 13, paddingVertical: 10, fontSize: type.small, borderWidth: StyleSheet.hairlineWidth },
  helper: { fontSize: 12.5, lineHeight: 17, paddingHorizontal: 2 },
  error: { fontSize: 12.5, fontWeight: "600", paddingHorizontal: 2 },
  submitBtn: { flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 8, paddingVertical: 14, marginTop: 4 },
  submitText: { fontSize: 15, fontWeight: "700", letterSpacing: -0.2 },
});
