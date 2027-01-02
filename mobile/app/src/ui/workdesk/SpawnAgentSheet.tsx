import * as Haptics from "expo-haptics";
import { Check, Cloud, Folder, GitBranch, Laptop, X } from "lucide-react-native";
import { useEffect, useMemo, useState } from "react";
import {
  ActivityIndicator,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from "react-native";
import {
  getVendorCloudProfile,
  isCloudCreateProven,
  provenCloudCreateProviders,
  type CloudVendor,
} from "../../../../../shared/execution-target";
import type { MobileSpawnableAgent, MobileThread } from "../../../../../shared/mobile-protocol";
import { macLink, useLink } from "../../link/app";
import { AgentLogo } from "../AgentLogo";
import { squircle } from "../Glass";
import { LiquidBottomSheet } from "../LiquidBottomSheet";
import { alpha, type, useTheme } from "../theme";
import { dedupeFolders, folderDisplayName } from "./sidebarModel";

const AGENTS: Array<{ id: MobileSpawnableAgent; label: string; tagline: string }> = [
  { id: "claude", label: "Claude", tagline: "Deep planning & edits" },
  { id: "codex", label: "Codex", tagline: "Fast autonomous coding" },
  { id: "antigravity", label: "Antigravity", tagline: "Full-stack & QA" },
  { id: "opencode", label: "OpenCode", tagline: "Open model workflows" },
];

const PROVEN_CLOUD_PROVIDERS = new Set<string>(provenCloudCreateProviders());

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
  const workdesk = useLink((s) => s.workdesks.find((w) => w.workdeskId === workdeskId));
  const macSupportsV2 = useLink((s) => s.macSupportsV2);
  const macCanCloud = useLink((s) => s.macFeatures?.includes("cloud_sessions") ?? false);
  const macOnline = useLink((s) => s.macOnline);
  const macName = useLink((s) => s.paired?.macName ?? "Mac");
  const glassTile = alpha(c.accent, dark ? 0.07 : 0.05);

  const [target, setTarget] = useState<"local" | "cloud">("local");
  const [agent, setAgent] = useState<MobileSpawnableAgent>("claude");
  const [folderId, setFolderId] = useState<string>("");
  const [name, setName] = useState("");
  const [prompt, setPrompt] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const availableAgents = useMemo(
    () => (target === "cloud" ? AGENTS.filter((a) => PROVEN_CLOUD_PROVIDERS.has(a.id)) : AGENTS),
    [target],
  );
  const cloudProfile = target === "cloud" && isCloudCreateProven(agent) ? getVendorCloudProfile(agent) : null;

  useEffect(() => {
    if (target === "cloud" && !PROVEN_CLOUD_PROVIDERS.has(agent)) {
      const fallback = provenCloudCreateProviders()[0] ?? "codex";
      setAgent(fallback);
    }
  }, [target, agent]);

  useEffect(() => {
    if (visible && !macCanCloud && target === "cloud") {
      setTarget("local");
    }
  }, [visible, macCanCloud, target]);

  const folders = useMemo(() => (workdesk ? dedupeFolders(workdesk.folders) : []), [workdesk]);

  useEffect(() => {
    if (visible && folders.length) {
      setFolderId((prev) =>
        folders.some((f) => f.folderId === prev)
          ? prev
          : (folders.find((f) => f.isPrimary)?.folderId ?? folders[0].folderId),
      );
      setError(null);
    }
  }, [visible, folders]);

  if (!visible || !workdesk) return null;

  const canSpawn =
    macOnline &&
    macSupportsV2 &&
    !!folderId &&
    !busy &&
    (target === "local" || (macCanCloud && isCloudCreateProven(agent)));

  const submit = async () => {
    if (!canSpawn) return;
    setBusy(true);
    setError(null);
    void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
    try {
      const thread =
        target === "cloud"
          ? await macLink().spawnCloudAgent({
              workdeskId: workdesk.workdeskId,
              folderId,
              provider: agent as CloudVendor,
              ...(name.trim() ? { name: name.trim() } : {}),
              ...(prompt.trim() ? { prompt: prompt.trim() } : {}),
            })
          : await macLink().spawnAgent({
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
    <LiquidBottomSheet
      visible={visible}
      onClose={onClose}
      keyboardAvoiding
      maxHeightRatio={0.86}
      accessibilityLabel="Close new thread"
      contentStyle={styles.sheetBody}
    >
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
              <View style={[styles.banner, squircle(16), { backgroundColor: glassTile, borderColor: c.borderSubtle }]}>
                <Text style={[styles.bannerText, { color: c.textSecondary }]}>
                  Update Feynest on your Mac to start new threads directly from iPhone.
                </Text>
              </View>
            )}

            {/* Where to run: only shown when the connected Mac supports Cloud sessions */}
            {macCanCloud && PROVEN_CLOUD_PROVIDERS.size > 0 && (
              <View style={{ gap: 7 }}>
                <Text style={[styles.label, { color: c.textMuted }]}>Where</Text>
                <View style={styles.targetRow}>
                  <Pressable
                    onPress={() => {
                      void Haptics.selectionAsync();
                      setTarget("local");
                      setError(null);
                    }}
                    style={[
                      styles.targetPill,
                      squircle(14),
                      {
                        backgroundColor: target === "local" ? c.accentSoft : glassTile,
                        borderColor: target === "local" ? c.text : c.borderSubtle,
                      },
                    ]}
                    accessibilityRole="button"
                    accessibilityState={{ selected: target === "local" }}
                  >
                    <Laptop size={14} color={target === "local" ? c.text : c.textMuted} />
                    <Text style={[styles.targetText, { color: target === "local" ? c.text : c.textSecondary }]}>
                      Local · {macName}
                    </Text>
                  </Pressable>
                  <Pressable
                    onPress={() => {
                      void Haptics.selectionAsync();
                      setTarget("cloud");
                      setError(null);
                    }}
                    style={[
                      styles.targetPill,
                      squircle(14),
                      {
                        backgroundColor: target === "cloud" ? c.accentSoft : glassTile,
                        borderColor: target === "cloud" ? c.text : c.borderSubtle,
                      },
                    ]}
                    accessibilityRole="button"
                    accessibilityState={{ selected: target === "cloud" }}
                  >
                    <Cloud size={14} color={target === "cloud" ? c.text : c.textMuted} />
                    <Text style={[styles.targetText, { color: target === "cloud" ? c.text : c.textSecondary }]}>
                      Cloud
                    </Text>
                  </Pressable>
                </View>
                {target === "cloud" && !macOnline && (
                  <Text style={[styles.cloudHint, { color: c.textMuted }]}>
                    Your Mac must be awake to start a Cloud session.
                  </Text>
                )}
              </View>
            )}

            {/* Agent 2×2 squircle grid */}
            <View style={{ gap: 7 }}>
              <Text style={[styles.label, { color: c.textMuted }]}>Agent</Text>
              <View style={styles.agentGrid}>
                {availableAgents.map((a) => {
                  const selected = agent === a.id;
                  return (
                    <Pressable
                      key={a.id}
                      accessibilityRole="button"
                      accessibilityLabel={a.label}
                      accessibilityState={{ selected }}
                      onPress={() => {
                        void Haptics.selectionAsync();
                        setAgent(a.id);
                      }}
                      style={({ pressed }) => [
                        styles.agentTile,
                        squircle(18),
                        {
                          backgroundColor: selected ? c.accentSoft : glassTile,
                          borderColor: selected ? c.text : c.borderSubtle,
                          opacity: pressed ? 0.8 : 1,
                        },
                      ]}
                    >
                      <AgentLogo agent={a.id} size={24} />
                      <View style={{ flex: 1, gap: 3 }}><Text style={[styles.agentName, { color: c.text }]}>{a.label}</Text><Text style={[styles.agentTag, { color: c.textSecondary }]} numberOfLines={1}>{a.tagline}</Text></View>
                      {selected && <Check size={13} color={c.text} />}

                    </Pressable>
                  );
                })}
              </View>
              {cloudProfile && (
                <View style={[styles.banner, squircle(14), { backgroundColor: glassTile, borderColor: c.borderSubtle }]}>
                  <Text style={[styles.cloudHint, { color: c.textSecondary }]}>
                    {cloudProfile.startupHint}
                  </Text>
                  {cloudProfile.disclosesHostname && (
                    <Text style={[styles.cloudHint, { color: c.textMuted, marginTop: 4 }]}>
                      Your Mac hostname is used as the default remote project name.
                    </Text>
                  )}
                </View>
              )}
            </View>

            {/* Scoped Folder picker */}
            {folders.length > 0 && (
              <View style={{ gap: 7 }}>
                <Text style={[styles.label, { color: c.textMuted }]}>Folder</Text>
                <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 7 }}>
                  {folders.map((f) => {
                    const selected = f.folderId === folderId;
                    return (
                      <Pressable
                        key={f.folderId}
                        accessibilityRole="button"
                        accessibilityState={{ selected }}
                        onPress={() => {
                          void Haptics.selectionAsync();
                          setFolderId(f.folderId);
                        }}
                        style={[
                          styles.folderRow,
                          squircle(15),
                          {
                            backgroundColor: selected ? c.accentSoft : glassTile,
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
                          {folderDisplayName(f)}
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
              <Text style={[styles.label, { color: c.textMuted }]}>Name (optional)</Text>
              <TextInput
                value={name}
                onChangeText={setName}
                placeholder="e.g. QA Reviewer, Relay Fixer"
                placeholderTextColor={c.textMuted}
                maxLength={60}
                style={[styles.input, squircle(15), { backgroundColor: glassTile, borderColor: c.borderSubtle, color: c.text }]}
              />
            </View>

            {/* First Message */}
            <View style={{ gap: 7 }}>
              <Text style={[styles.label, { color: c.textMuted }]}>First message (optional)</Text>
              <TextInput
                value={prompt}
                onChangeText={setPrompt}
                placeholder="Tell it what to start working on…"
                placeholderTextColor={c.textMuted}
                multiline
                numberOfLines={3}
                style={[styles.textarea, squircle(16), { backgroundColor: glassTile, borderColor: c.borderSubtle, color: c.text }]}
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
                {target === "cloud"
                  ? `Start ${AGENTS.find((a) => a.id === agent)?.label} in Cloud`
                  : `Start with ${AGENTS.find((a) => a.id === agent)?.label}`}
              </Text>
            )}
          </Pressable>
    </LiquidBottomSheet>
  );
}

const styles = StyleSheet.create({
  sheetBody: { gap: 12 },
  header: { flexDirection: "row", alignItems: "center", justifyContent: "space-between" },
  title: { fontSize: 20, fontWeight: "700", letterSpacing: -0.35 },
  sub: { fontSize: 12.5, fontWeight: "500" },
  closeBtn: { width: 34, height: 34, alignItems: "center", justifyContent: "center" },
  banner: { padding: 12, borderWidth: StyleSheet.hairlineWidth },
  bannerText: { fontSize: 12.5, lineHeight: 17, fontWeight: "600" },
  label: { fontSize: 13, fontWeight: "500", paddingHorizontal: 2 },
  targetRow: { flexDirection: "row", gap: 8 },
  targetPill: {
    flex: 1,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 7,
    paddingVertical: 10,
    paddingHorizontal: 12,
    borderWidth: 1,
  },
  targetText: { fontSize: 13.5, fontWeight: "600" },
  cloudHint: { fontSize: 12, lineHeight: 17 },
  agentGrid: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
  agentTile: { width: "48%", minHeight: 66, flexDirection: "row", alignItems: "center", padding: 12, gap: 9, borderWidth: StyleSheet.hairlineWidth },
  agentTileTop: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", marginBottom: 2 },
  agentName: { fontSize: 14.5, fontWeight: "700", letterSpacing: -0.2 },
  agentTag: { fontSize: 11.5 },
  folderRow: { flexDirection: "row", alignItems: "center", gap: 9, paddingHorizontal: 12, paddingVertical: 11, borderWidth: 1 },
  folderText: { flexShrink: 1, fontSize: 13.5, fontWeight: "600" },
  input: { paddingHorizontal: 13, paddingVertical: 11, fontSize: type.small, borderWidth: StyleSheet.hairlineWidth },
  textarea: { paddingHorizontal: 13, paddingVertical: 11, fontSize: type.small, minHeight: 84, textAlignVertical: "top", borderWidth: StyleSheet.hairlineWidth },
  error: { fontSize: 12.5, fontWeight: "600", paddingHorizontal: 2 },
  submitBtn: { flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 8, paddingVertical: 14, marginTop: 4 },
  submitText: { fontSize: 15.5, fontWeight: "700", letterSpacing: -0.2 },
});
