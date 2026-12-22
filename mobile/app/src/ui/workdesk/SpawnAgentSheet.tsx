import * as Haptics from "expo-haptics";
import { Check, Folder, GitBranch, X } from "lucide-react-native";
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
import { macLink, useLink } from "../../link/app";
import { AgentLogo } from "../AgentLogo";
import { squircle } from "../Glass";
import { type, useTheme } from "../theme";

const AGENTS: Array<{ id: MobileSpawnableAgent; label: string; tagline: string }> = [
  { id: "claude", label: "Claude", tagline: "Deep planning & edits" },
  { id: "codex", label: "Codex", tagline: "Fast autonomous coding" },
  { id: "antigravity", label: "Antigravity", tagline: "Full-stack & QA" },
  { id: "opencode", label: "OpenCode", tagline: "Open model workflows" },
];

/**
 * Apple-native continuous-squircle sheet to spawn a new chat agent directly in
 * a registered folder of the active workdesk (zero raw paths, zero sign-in).
 */
export function SpawnAgentSheet({
  visible,
  workdeskId,
  onClose,
  onSpawned,
}: {
  visible: boolean;
  workdeskId: string | null;
  onClose: () => void;
  onSpawned: (thread: MobileThread) => void;
}) {
  const { c, dark } = useTheme();
  const insets = useSafeAreaInsets();
  const workdesk = useLink((s) => s.workdesks.find((w) => w.workdeskId === workdeskId));
  const macSupportsV2 = useLink((s) => s.macSupportsV2);
  const macOnline = useLink((s) => s.macOnline);

  const [agent, setAgent] = useState<MobileSpawnableAgent>("claude");
  const [folderId, setFolderId] = useState<string>("");
  const [name, setName] = useState("");
  const [prompt, setPrompt] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (visible && workdesk?.folders.length) {
      setFolderId((prev) =>
        workdesk.folders.some((f) => f.folderId === prev)
          ? prev
          : (workdesk.folders.find((f) => f.isPrimary)?.folderId ?? workdesk.folders[0].folderId),
      );
      setError(null);
    }
  }, [visible, workdesk]);

  if (!visible || !workdesk) return null;

  const canSpawn = macOnline && macSupportsV2 && !!folderId && !busy;

  const submit = async () => {
    if (!canSpawn) return;
    setBusy(true);
    setError(null);
    void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
    try {
      const thread = await macLink().spawnAgent({
        workdeskId: workdesk.workdeskId,
        folderId,
        agent,
        ...(name.trim() ? { name: name.trim() } : {}),
        ...(prompt.trim() ? { prompt: prompt.trim() } : {}),
      });
      setName("");
      setPrompt("");
      onSpawned(thread);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Couldn't start that thread.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal visible transparent animationType="slide" onRequestClose={onClose}>
      <KeyboardAvoidingView
        behavior={Platform.OS === "ios" ? "padding" : undefined}
        style={styles.backdrop}
      >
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
            <View>
              <Text style={[styles.title, { color: c.text }]}>New thread</Text>
              <Text style={[styles.sub, { color: c.textMuted }]}>in {workdesk.name}</Text>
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

          <ScrollView style={{ maxHeight: 460 }} contentContainerStyle={{ gap: 14, paddingBottom: 8 }} keyboardShouldPersistTaps="handled">
            {!macSupportsV2 && (
              <View style={[styles.banner, squircle(16), { backgroundColor: c.surface, borderColor: c.borderSubtle }]}>
                <Text style={[styles.bannerText, { color: c.textSecondary }]}>
                  Update Feynest on your Mac to start new threads directly from iPhone.
                </Text>
              </View>
            )}

            {/* Agent 2×2 squircle grid */}
            <View style={{ gap: 7 }}>
              <Text style={[styles.label, { color: c.textMuted }]}>AGENT</Text>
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
                        squircle(18),
                        {
                          backgroundColor: selected ? c.accentSoft : c.surface,
                          borderColor: selected ? c.text : c.borderSubtle,
                          opacity: pressed ? 0.8 : 1,
                        },
                      ]}
                    >
                      <View style={styles.agentTileTop}>
                        <AgentLogo agent={a.id} size={22} />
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
            </View>

            {/* Scoped Folder picker */}
            {workdesk.folders.length > 0 && (
              <View style={{ gap: 7 }}>
                <Text style={[styles.label, { color: c.textMuted }]}>FOLDER</Text>
                <View style={{ gap: 7 }}>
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
                          squircle(15),
                          {
                            backgroundColor: selected ? c.accentSoft : c.surface,
                            borderColor: selected ? c.text : c.borderSubtle,
                          },
                        ]}
                      >
                        {f.worktreeName ? (
                          <GitBranch size={15} color={selected ? c.text : c.textMuted} />
                        ) : (
                          <Folder size={15} color={selected ? c.text : c.textMuted} />
                        )}
                        <Text style={[styles.folderText, { color: c.text }]} numberOfLines={1}>
                          {f.projectName}
                          {f.worktreeName ? ` · ${f.worktreeName}` : ""}
                        </Text>
                        {selected && <Check size={15} color={c.text} strokeWidth={2.5} />}
                      </Pressable>
                    );
                  })}
                </View>
              </View>
            )}

            {/* Optional Role Name */}
            <View style={{ gap: 7 }}>
              <Text style={[styles.label, { color: c.textMuted }]}>NAME (OPTIONAL)</Text>
              <TextInput
                value={name}
                onChangeText={setName}
                placeholder="e.g. QA Reviewer, Relay Fixer"
                placeholderTextColor={c.textMuted}
                maxLength={60}
                style={[styles.input, squircle(15), { backgroundColor: c.surface, borderColor: c.borderSubtle, color: c.text }]}
              />
            </View>

            {/* First Message */}
            <View style={{ gap: 7 }}>
              <Text style={[styles.label, { color: c.textMuted }]}>FIRST TASK (OPTIONAL)</Text>
              <TextInput
                value={prompt}
                onChangeText={setPrompt}
                placeholder="Tell it what to start working on…"
                placeholderTextColor={c.textMuted}
                multiline
                numberOfLines={3}
                style={[styles.textarea, squircle(16), { backgroundColor: c.surface, borderColor: c.borderSubtle, color: c.text }]}
              />
            </View>

            {error && <Text style={[styles.error, { color: c.red }]}>{error}</Text>}
          </ScrollView>

          <Pressable
            onPress={submit}
            disabled={!canSpawn}
            style={({ pressed }) => [
              styles.submitBtn,
              squircle(18),
              {
                backgroundColor: canSpawn ? c.accent : c.surfaceHover,
                opacity: pressed ? 0.82 : 1,
              },
            ]}
          >
            {busy ? (
              <ActivityIndicator color={c.accentForeground} size="small" />
            ) : (
              <Text style={[styles.submitText, { color: canSpawn ? c.accentForeground : c.textMuted }]}>
                Start with {AGENTS.find((a) => a.id === agent)?.label}
              </Text>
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
  header: { flexDirection: "row", alignItems: "center", justifyContent: "space-between" },
  title: { fontSize: 20, fontWeight: "700", letterSpacing: -0.35 },
  sub: { fontSize: 12.5, fontWeight: "500" },
  closeBtn: { width: 34, height: 34, alignItems: "center", justifyContent: "center" },
  banner: { padding: 12, borderWidth: StyleSheet.hairlineWidth },
  bannerText: { fontSize: 12.5, lineHeight: 17, fontWeight: "600" },
  label: { fontSize: 11, fontWeight: "700", letterSpacing: 0.7, paddingHorizontal: 2 },
  agentGrid: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
  agentTile: { width: "48.5%", padding: 12, gap: 5, borderWidth: 1 },
  agentTileTop: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", marginBottom: 2 },
  agentName: { fontSize: 14.5, fontWeight: "700", letterSpacing: -0.2 },
  agentTag: { fontSize: 11.5 },
  folderRow: { flexDirection: "row", alignItems: "center", gap: 9, paddingHorizontal: 12, paddingVertical: 11, borderWidth: 1 },
  folderText: { flex: 1, fontSize: 13.5, fontWeight: "600" },
  input: { paddingHorizontal: 13, paddingVertical: 11, fontSize: type.small, borderWidth: StyleSheet.hairlineWidth },
  textarea: { paddingHorizontal: 13, paddingVertical: 11, fontSize: type.small, minHeight: 84, textAlignVertical: "top", borderWidth: StyleSheet.hairlineWidth },
  error: { fontSize: 12.5, fontWeight: "600", paddingHorizontal: 2 },
  submitBtn: { flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 8, paddingVertical: 14, marginTop: 4 },
  submitText: { fontSize: 15.5, fontWeight: "700", letterSpacing: -0.2 },
});
