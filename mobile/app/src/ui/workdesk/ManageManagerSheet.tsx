import * as Haptics from "expo-haptics";
import { Check, ChevronDown, ChevronRight, Crown, Folder, GitBranch, Link2, Play, Plus, Unlink, UserMinus, X } from "lucide-react-native";
import { useEffect, useMemo, useState } from "react";
import {
  ActivityIndicator,
  Alert,
  KeyboardAvoidingView,
  Modal,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  useWindowDimensions,
  View,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import type {
  MobileLinkPartnerStatus,
  MobileSpawnableAgent,
  MobileThread,
  MobileWorkdeskLink,
  MobileWorkdeskLinkMessage,
  MobileWorkdeskLinkTarget,
} from "../../../../../shared/mobile-protocol";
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
  linkTarget = null,
  onClose,
  onAssigned,
  onRemoved,
}: {
  visible: boolean;
  workdeskId: string | null;
  /** A workdesk to link, already picked elsewhere: opens on its consent step. */
  linkTarget?: LinkTargetRef | null;
  onClose: () => void;
  onAssigned: (thread: MobileThread) => void;
  onRemoved?: () => void;
}) {
  const { c, dark } = useTheme();
  const insets = useSafeAreaInsets();
  const { height: windowHeight } = useWindowDimensions();
  const workdesk = useLink((s) => s.workdesks.find((w) => w.workdeskId === workdeskId));
  const macOnline = useLink((s) => s.macOnline);
  const linkBucket = useLink((s) => (workdeskId ? s.linksByWorkdesk[workdeskId] : undefined));
  const linkedCount = linkBucket?.links.length ?? 0;
  const hasAsleepLinkMessage = (linkBucket?.messages ?? EMPTY_MESSAGES).some((m) => m.status === "asleep");

  const [tab, setTab] = useState<"manager" | "linked">(linkTarget ? "linked" : "manager");
  const [agent, setAgent] = useState<MobileSpawnableAgent>("claude");
  const [folderId, setFolderId] = useState<string>("");
  const [name, setName] = useState("");
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (visible && workdesk) {
      setError(null);
      setBusyKey(null);
      setTab(linkTarget ? "linked" : "manager");
      macLink().loadWorkdeskLinks(workdesk.workdeskId);
      if (workdesk.folders.length) {
        setFolderId((prev) =>
          workdesk.folders.some((f) => f.folderId === prev)
            ? prev
            : (workdesk.folders.find((f) => f.isPrimary)?.folderId ?? workdesk.folders[0].folderId),
        );
      }
    }
  }, [visible, workdesk, linkTarget]);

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

          {/* Clean two-tab segmented control: Manager first, Linked second */}
          <View style={[styles.tabBar, squircle(14), { backgroundColor: c.accentSoft }]}>
            <Pressable
              onPress={() => {
                void Haptics.selectionAsync();
                setTab("manager");
              }}
              style={[styles.tabItem, squircle(11), tab === "manager" && { backgroundColor: c.surface }]}
              accessibilityRole="tab"
              accessibilityState={{ selected: tab === "manager" }}
            >
              <Text style={[styles.tabText, { color: tab === "manager" ? c.text : c.textSecondary }]}>
                Manager
              </Text>
            </Pressable>
            <Pressable
              onPress={() => {
                void Haptics.selectionAsync();
                setTab("linked");
              }}
              style={[styles.tabItem, squircle(11), tab === "linked" && { backgroundColor: c.surface }]}
              accessibilityRole="tab"
              accessibilityState={{ selected: tab === "linked" }}
            >
              <Text style={[styles.tabText, { color: tab === "linked" ? c.text : c.textSecondary }]}>
                {linkedCount > 0 ? `Linked (${linkedCount})` : "Linked"}
              </Text>
              {hasAsleepLinkMessage && <View style={[styles.tabAlertDot, { backgroundColor: c.amber }]} />}
            </Pressable>
          </View>

          <ScrollView
            style={{ maxHeight: Math.min(540, windowHeight * 0.58) }}
            contentContainerStyle={{ gap: 16, paddingBottom: 10 }}
            keyboardShouldPersistTaps="handled"
            showsVerticalScrollIndicator={false}
          >
            {tab === "linked" ? (
              <LinkedWorkdesksSection
                key={workdesk.workdeskId}
                workdeskId={workdesk.workdeskId}
                workdeskName={workdesk.name}
                online={macOnline}
                initialTarget={linkTarget}
              />
            ) : (
              <>
                {/* Current Manager Hero Card */}
                {currentManager && (
                  <View style={[styles.currentCard, squircle(18), { backgroundColor: c.surface, borderColor: c.borderSubtle }]}>
                    <View style={styles.currentTop}>
                      <ManagerMark
                        agent={currentManager.agent}
                        size={32}
                        ringColor={dark ? "#18181b" : "#ffffff"}
                      />
                      <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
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
                      <Pressable
                        onPress={handleRemove}
                        disabled={!macOnline || busy}
                        style={({ pressed }) => [
                          styles.inlineRemoveBtn,
                          squircle(11),
                          {
                            backgroundColor: c.redSoft,
                            opacity: pressed ? 0.75 : !macOnline ? 0.45 : 1,
                          },
                        ]}
                        accessibilityRole="button"
                        accessibilityLabel="Remove manager role"
                      >
                        {busyKey === "remove" ? (
                          <ActivityIndicator size="small" color={c.red} />
                        ) : (
                          <>
                            <UserMinus size={13} color={c.red} />
                            <Text style={[styles.inlineRemoveText, { color: c.red }]}>Remove</Text>
                          </>
                        )}
                      </Pressable>
                    </View>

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
                  </View>
                )}

                {/* Reassign to an Existing Agent (single grouped inset card) */}
                {candidates.length > 0 && (
                  <View style={{ gap: 7 }}>
                    <Text style={[styles.label, { color: c.textMuted }]}>
                      {currentManager ? "REASSIGN TO AN AGENT HERE" : "CHOOSE AN AGENT HERE"}
                    </Text>
                    <View style={[styles.groupCard, squircle(16), { backgroundColor: c.surface, borderColor: c.borderSubtle }]}>
                      {candidates.map((cand, idx) => {
                        const isThisBusy = busyKey === `seat:${cand.terminalId}`;
                        return (
                          <View key={cand.terminalId}>
                            {idx > 0 && <View style={[styles.candDivider, { backgroundColor: c.borderSubtle }]} />}
                            <Pressable
                              onPress={() => handleSeatExisting(cand)}
                              disabled={!macOnline || busy}
                              style={({ pressed }) => [
                                styles.candRowGrouped,
                                { opacity: pressed ? 0.74 : !macOnline ? 0.5 : 1 },
                              ]}
                            >
                              <AgentLogo agent={cand.agent} size={20} />
                              <View style={{ flex: 1, minWidth: 0, gap: 1 }}>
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
                          </View>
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
                            squircle(16),
                            {
                              backgroundColor: selected ? c.accentSoft : c.surface,
                              borderColor: selected ? c.text : c.borderSubtle,
                              opacity: pressed ? 0.8 : 1,
                            },
                          ]}
                        >
                          <View style={styles.agentTileTop}>
                            <AgentLogo agent={a.id} size={20} />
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
                      <View style={styles.folderPills}>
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
                                styles.folderPill,
                                squircle(12),
                                {
                                  backgroundColor: selected ? c.accentSoft : c.surface,
                                  borderColor: selected ? c.text : c.borderSubtle,
                                },
                              ]}
                            >
                              {f.worktreeName ? (
                                <GitBranch size={13} color={selected ? c.text : c.textMuted} />
                              ) : (
                                <Folder size={13} color={selected ? c.text : c.textMuted} />
                              )}
                              <Text style={[styles.folderText, { color: c.text }]} numberOfLines={1}>
                                {f.projectName}
                                {f.worktreeName ? ` · ${f.worktreeName}` : ""}
                              </Text>
                            </Pressable>
                          );
                        })}
                      </View>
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
              </>
            )}
          </ScrollView>

          {tab === "manager" && (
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
              )}
            </Pressable>
          )}
        </View>
      </KeyboardAvoidingView>
    </Modal>
  );
}

// ── Linked workdesks ─────────────────────────────────────────────────────────

/** Which workdesk, on which Mac. "self" is the Mac this phone is talking to. */
export interface LinkTargetRef {
  hostId: string;
  workdeskId: string;
}

export const LINK_STATUS_WORDS: Record<MobileLinkPartnerStatus, string> = {
  online: "Online",
  asleep: "Asleep",
  offline: "Offline",
};

type LinkRules = Pick<MobileWorkdeskLink, "whoCanStart" | "canSend" | "whenAsleep">;

const WHO_CAN_START: ReadonlyArray<{ value: LinkRules["whoCanStart"]; label: string }> = [
  { value: "both", label: "Both" },
  { value: "this_only", label: "This desk only" },
  { value: "partner_only", label: "Partner only" },
];
const CAN_SEND: ReadonlyArray<{ value: LinkRules["canSend"]; label: string }> = [
  { value: "messages_and_followups", label: "Messages & follow-ups" },
  { value: "messages_only", label: "Messages only" },
];
const WHEN_ASLEEP: ReadonlyArray<{ value: LinkRules["whenAsleep"]; label: string }> = [
  { value: "ask", label: "Ask first" },
  { value: "wake", label: "Wake" },
  { value: "hold", label: "Hold" },
];

const MESSAGE_STATUS: Record<MobileWorkdeskLinkMessage["status"], string> = {
  sent: "Sent",
  asleep: "Asleep",
  held: "Held until awake",
  waking: "Waking...",
  working: "Working...",
  replied: "Replied",
  failed: "Failed",
};

const EMPTY_LINKS: readonly MobileWorkdeskLink[] = [];
const EMPTY_TARGETS: readonly MobileWorkdeskLinkTarget[] = [];
const EMPTY_MESSAGES: readonly MobileWorkdeskLinkMessage[] = [];
const SHOWN_MESSAGES = 3;

function ruleSummary(link: MobileWorkdeskLink): string {
  const who =
    link.whoCanStart === "both" ? "Both can start" : link.whoCanStart === "this_only" ? "Only this desk starts" : "Only they start";
  const what = link.canSend === "messages_only" ? "Messages only" : "Messages & follow-ups";
  const asleep = link.whenAsleep === "ask" ? "Asks before waking" : link.whenAsleep === "wake" ? "Wakes if asleep" : "Holds if asleep";
  return `${who} · ${what} · ${asleep}`;
}

function LinkStatus({ status }: { status: MobileLinkPartnerStatus }) {
  const { c } = useTheme();
  const dot = status === "online" ? c.green : status === "asleep" ? c.amber : c.textMuted;
  return (
    <View style={styles.linkStatus}>
      <View style={[styles.linkDot, { backgroundColor: dot }]} />
      <Text style={[styles.linkStatusText, { color: c.textSecondary }]}>{LINK_STATUS_WORDS[status]}</Text>
    </View>
  );
}

/** The workdesks this one can message and hand follow-ups to, their rules, and what is in flight. */
function LinkedWorkdesksSection({
  workdeskId,
  workdeskName,
  online,
  initialTarget,
}: {
  workdeskId: string;
  workdeskName: string;
  online: boolean;
  initialTarget: LinkTargetRef | null;
}) {
  const { c } = useTheme();
  const bucket = useLink((s) => s.linksByWorkdesk[workdeskId]);
  const links = bucket?.links ?? EMPTY_LINKS;
  const targets = bucket?.targets ?? EMPTY_TARGETS;
  const messages = bucket?.messages ?? EMPTY_MESSAGES;

  const [openLinkId, setOpenLinkId] = useState<string | null>(null);
  const [picking, setPicking] = useState(!!initialTarget);
  const [chosen, setChosen] = useState<LinkTargetRef | null>(initialTarget);
  const [linking, setLinking] = useState(false);
  const hasAsleep = messages.some((m) => m.status === "asleep");
  const [activityOpen, setActivityOpen] = useState(hasAsleep);

  useEffect(() => {
    if (hasAsleep) setActivityOpen(true);
  }, [hasAsleep]);

  useEffect(() => {
    macLink().loadWorkdeskLinks(workdeskId);
  }, [workdeskId, online]);

  const groups = useMemo(() => {
    const byHost = new Map<string, { hostId: string; name: string; items: MobileWorkdeskLinkTarget[] }>();
    for (const t of targets) {
      if (t.linked) continue;
      const group = byHost.get(t.hostId) ?? { hostId: t.hostId, name: t.hostId === "self" ? "This Mac" : t.hostName, items: [] };
      group.items.push(t);
      byHost.set(t.hostId, group);
    }
    return [...byHost.values()].sort((a, b) => Number(b.hostId === "self") - Number(a.hostId === "self") || a.name.localeCompare(b.name));
  }, [targets]);

  const chosenTarget = chosen
    ? targets.find((t) => t.hostId === chosen.hostId && t.workdeskId === chosen.workdeskId) ?? null
    : null;
  const chosenLinked = !!chosenTarget?.linked;

  // The new link arrived: close the picker. Or it was refused: give the button back.
  useEffect(() => {
    if (!chosenLinked) return;
    setLinking(false);
    setPicking(false);
    setChosen(null);
  }, [chosenLinked]);
  useEffect(() => {
    if (!linking) return;
    const timer = setTimeout(() => setLinking(false), 6000);
    return () => clearTimeout(timer);
  }, [linking]);

  // Newest first; anything asleep stays in view because it waits on an answer.
  const shownMessages = useMemo(() => {
    const sorted = [...messages].sort((a, b) => b.updatedAt - a.updatedAt);
    const asleep = sorted.filter((m) => m.status === "asleep");
    return [...asleep, ...sorted.filter((m) => m.status !== "asleep")].slice(0, Math.max(SHOWN_MESSAGES, asleep.length));
  }, [messages]);

  const confirmLink = () => {
    if (!chosenTarget || linking) return;
    void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
    const sent = macLink().createWorkdeskLink({
      workdeskId,
      partnerHostId: chosenTarget.hostId,
      partnerWorkdeskId: chosenTarget.workdeskId,
    });
    if (sent) setLinking(true);
  };

  return (
    <View style={{ gap: 7 }}>
      <Text style={[styles.label, { color: c.textMuted }]}>LINKED WORKDESKS</Text>

      {links.length === 0 && !picking && (
        <Text style={[styles.helper, { color: c.textSecondary }]}>
          {!online
            ? "Links load when your Mac is back online."
            : "Link a workdesk so the two managers can message each other and hand over follow-ups."}
        </Text>
      )}

      {links.map((link) => (
        <LinkedRow
          key={link.id}
          workdeskId={workdeskId}
          link={link}
          online={online}
          open={openLinkId === link.id}
          onToggle={() => {
            void Haptics.selectionAsync();
            setOpenLinkId((cur) => (cur === link.id ? null : link.id));
          }}
        />
      ))}

      {shownMessages.length > 0 && (
        <View style={[styles.linkCard, squircle(16), { backgroundColor: c.surface, borderColor: c.borderSubtle }]}>
          <Pressable
            onPress={() => {
              void Haptics.selectionAsync();
              setActivityOpen((open) => !open);
            }}
            style={({ pressed }) => [styles.activityToggle, { opacity: pressed ? 0.75 : 1 }]}
            accessibilityRole="button"
            accessibilityState={{ expanded: activityOpen }}
          >
            <Text style={[styles.activityTitle, { color: c.textSecondary }]}>
              Recent activity ({messages.length})
            </Text>
            {activityOpen ? (
              <ChevronDown size={15} color={c.textMuted} />
            ) : (
              <ChevronRight size={15} color={c.textMuted} />
            )}
          </Pressable>
          {activityOpen &&
            shownMessages.map((m) => (
              <LinkMessageRow key={m.id} workdeskId={workdeskId} message={m} first={false} online={online} />
            ))}
        </View>
      )}

      {!picking ? (
        <Pressable
          onPress={() => {
            void Haptics.selectionAsync();
            macLink().loadWorkdeskLinks(workdeskId);
            setPicking(true);
          }}
          disabled={!online}
          style={({ pressed }) => [
            styles.linkAdd,
            squircle(15),
            { backgroundColor: c.accentSoft, opacity: pressed ? 0.78 : !online ? 0.5 : 1 },
          ]}
          accessibilityRole="button"
        >
          <Plus size={15} color={c.text} strokeWidth={2.3} />
          <Text style={[styles.smallBtnText, { color: c.text }]}>Link a workdesk</Text>
        </Pressable>
      ) : (
        <View style={[styles.linkCard, squircle(16), { backgroundColor: c.surface, borderColor: c.borderSubtle }]}>
          {chosenTarget ? (
            <View style={styles.linkPad}>
              <View style={styles.linkTitleRow}>
                <Link2 size={16} color={c.text} />
                <Text style={[styles.candName, { color: c.text, flex: 1 }]} numberOfLines={2}>
                  Link {workdeskName} and {chosenTarget.name}?
                </Text>
              </View>
              {[
                "Their managers can message each other and hand over follow-up tasks.",
                "The link shows on both workdesks.",
                "You can change the rules or unlink at any time.",
              ].map((line) => (
                <View key={line} style={styles.consentRow}>
                  <Check size={13} color={c.textSecondary} strokeWidth={2.4} style={{ marginTop: 2.5 }} />
                  <Text style={[styles.consentText, { color: c.textSecondary }]}>{line}</Text>
                </View>
              ))}
              <View style={[styles.currentActions, { marginTop: 2 }]}>
                <Pressable
                  onPress={() => {
                    void Haptics.selectionAsync();
                    setChosen(null);
                  }}
                  disabled={linking}
                  style={({ pressed }) => [
                    styles.smallBtn,
                    squircle(13),
                    { backgroundColor: c.surfaceHover, opacity: pressed ? 0.8 : 1 },
                  ]}
                  accessibilityRole="button"
                >
                  <Text style={[styles.smallBtnText, { color: c.text }]}>Back</Text>
                </Pressable>
                <Pressable
                  onPress={confirmLink}
                  disabled={linking || !online}
                  style={({ pressed }) => [
                    styles.smallBtn,
                    squircle(13),
                    { backgroundColor: c.accent, opacity: pressed ? 0.8 : !online ? 0.5 : 1 },
                  ]}
                  accessibilityRole="button"
                >
                  {linking ? (
                    <ActivityIndicator size="small" color={c.accentForeground} />
                  ) : (
                    <Text style={[styles.smallBtnText, { color: c.accentForeground }]}>Link workdesks</Text>
                  )}
                </Pressable>
              </View>
            </View>
          ) : (
            <View style={styles.linkPad}>
              <View style={styles.linkTitleRow}>
                <Text style={[styles.candName, { color: c.text, flex: 1 }]}>Choose a workdesk</Text>
                <Pressable
                  onPress={() => {
                    void Haptics.selectionAsync();
                    setPicking(false);
                    setChosen(null);
                  }}
                  hitSlop={10}
                  accessibilityRole="button"
                  accessibilityLabel="Cancel linking"
                >
                  <Text style={[styles.smallBtnText, { color: c.textSecondary }]}>Cancel</Text>
                </Pressable>
              </View>
              {!bucket?.loaded ? (
                online ? (
                  <ActivityIndicator size="small" color={c.textSecondary} style={{ paddingVertical: 10 }} />
                ) : (
                  <Text style={[styles.consentText, { color: c.textSecondary }]}>Your Mac is offline.</Text>
                )
              ) : groups.length === 0 ? (
                <Text style={[styles.consentText, { color: c.textSecondary }]}>
                  There is no other workdesk to link right now.
                </Text>
              ) : (
                groups.map((group) => (
                  <View key={group.hostId} style={{ gap: 2 }}>
                    <Text style={[styles.linkHost, { color: c.textMuted }]}>{group.name}</Text>
                    {group.items.map((t) => (
                      <Pressable
                        key={`${t.hostId}|${t.workdeskId}`}
                        onPress={() => {
                          void Haptics.selectionAsync();
                          setChosen({ hostId: t.hostId, workdeskId: t.workdeskId });
                        }}
                        style={({ pressed }) => [
                          styles.targetRow,
                          squircle(12),
                          { backgroundColor: pressed ? c.surfaceHover : "transparent" },
                        ]}
                        accessibilityRole="button"
                      >
                        <Text style={[styles.targetName, { color: c.text }]} numberOfLines={1}>
                          {t.name}
                        </Text>
                        <LinkStatus status={t.status} />
                        <ChevronRight size={14} color={c.textMuted} />
                      </Pressable>
                    ))}
                  </View>
                ))
              )}
            </View>
          )}
        </View>
      )}
    </View>
  );
}

function LinkedRow({
  workdeskId,
  link,
  online,
  open,
  onToggle,
}: {
  workdeskId: string;
  link: MobileWorkdeskLink;
  online: boolean;
  open: boolean;
  onToggle: () => void;
}) {
  const { c } = useTheme();

  const change = (rules: Partial<LinkRules>) => {
    void Haptics.selectionAsync();
    macLink().updateWorkdeskLink({ workdeskId, linkId: link.id, ...rules });
  };

  const confirmUnlink = () => {
    void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Warning);
    Alert.alert(`Unlink ${link.partnerName}?`, "Unlinking removes the link from both workdesks.", [
      { text: "Cancel", style: "cancel" },
      { text: "Unlink", style: "destructive", onPress: () => macLink().removeWorkdeskLink(workdeskId, link.id) },
    ]);
  };

  return (
    <View style={[styles.linkCard, squircle(16), { backgroundColor: c.surface, borderColor: c.borderSubtle }]}>
      <Pressable
        onPress={onToggle}
        style={({ pressed }) => [styles.linkRow, { backgroundColor: pressed ? c.surfaceHover : "transparent" }]}
        accessibilityRole="button"
        accessibilityState={{ expanded: open }}
        accessibilityLabel={`${link.partnerName}, ${LINK_STATUS_WORDS[link.partnerStatus]}. ${ruleSummary(link)}`}
      >
        <View style={{ flex: 1, gap: 3 }}>
          <View style={styles.linkTitleRow}>
            <Text style={[styles.candName, { color: c.text, flexShrink: 1 }]} numberOfLines={1}>
              {link.partnerName}
            </Text>
            {link.partnerHostId !== "self" && (
              <View style={[styles.hostBadge, squircle(7), { backgroundColor: c.accentSoft }]}>
                <Text style={[styles.hostBadgeText, { color: c.textSecondary }]} numberOfLines={1}>
                  {link.partnerHostName}
                </Text>
              </View>
            )}
          </View>
          <Text style={[styles.linkRules, { color: c.textSecondary }]} numberOfLines={2}>
            {ruleSummary(link)}
          </Text>
        </View>
        <LinkStatus status={link.partnerStatus} />
        {open ? <ChevronDown size={15} color={c.textMuted} /> : <ChevronRight size={15} color={c.textMuted} />}
      </Pressable>

      {open && (
        <View style={[styles.linkPad, { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: c.borderSubtle, gap: 13 }]}>
          <RulePicker
            title="Who can start"
            options={WHO_CAN_START}
            value={link.whoCanStart}
            disabled={!online}
            onChange={(whoCanStart) => change({ whoCanStart })}
          />
          <RulePicker
            title="Can send"
            options={CAN_SEND}
            value={link.canSend}
            disabled={!online}
            onChange={(canSend) => change({ canSend })}
          />
          <RulePicker
            title="When asleep"
            options={WHEN_ASLEEP}
            value={link.whenAsleep}
            disabled={!online}
            onChange={(whenAsleep) => change({ whenAsleep })}
          />
          <Pressable
            onPress={confirmUnlink}
            disabled={!online}
            style={({ pressed }) => [
              styles.unlinkBtn,
              squircle(13),
              { backgroundColor: c.redSoft, opacity: pressed ? 0.78 : !online ? 0.5 : 1 },
            ]}
            accessibilityRole="button"
          >
            <Unlink size={14} color={c.red} />
            <Text style={[styles.smallBtnText, { color: c.red }]}>Unlink</Text>
          </Pressable>
        </View>
      )}
    </View>
  );
}

/** A segmented choice that shows the tap at once and settles on what the Mac says. */
function RulePicker<T extends string>({
  title,
  options,
  value,
  disabled,
  onChange,
}: {
  title: string;
  options: ReadonlyArray<{ value: T; label: string }>;
  value: T;
  disabled: boolean;
  onChange: (next: T) => void;
}) {
  const { c } = useTheme();
  const [want, setWant] = useState<T | null>(null);
  useEffect(() => {
    if (want === null) return;
    if (want === value) {
      setWant(null);
      return;
    }
    const timer = setTimeout(() => setWant(null), 5000);
    return () => clearTimeout(timer);
  }, [want, value]);
  const shown = want ?? value;
  return (
    <View style={{ gap: 6 }}>
      <Text style={[styles.ruleTitle, { color: c.textSecondary }]}>{title}</Text>
      <View style={[styles.segments, squircle(12), { backgroundColor: c.accentSoft, opacity: disabled ? 0.5 : 1 }]}>
        {options.map((o) => {
          const selected = shown === o.value;
          return (
            <Pressable
              key={o.value}
              onPress={() => {
                if (selected) return;
                setWant(o.value);
                onChange(o.value);
              }}
              disabled={disabled}
              style={[styles.segment, squircle(10), selected && { backgroundColor: c.accent }]}
              accessibilityRole="button"
              accessibilityLabel={`${title}: ${o.label}`}
              accessibilityState={{ selected }}
            >
              <Text
                style={[styles.segmentText, { color: selected ? c.accentForeground : c.textSecondary }]}
                numberOfLines={1}
                adjustsFontSizeToFit
                minimumFontScale={0.85}
              >
                {o.label}
              </Text>
            </Pressable>
          );
        })}
      </View>
    </View>
  );
}

function LinkMessageRow({
  workdeskId,
  message,
  first,
  online,
}: {
  workdeskId: string;
  message: MobileWorkdeskLinkMessage;
  first: boolean;
  online: boolean;
}) {
  const { c } = useTheme();
  const outgoing = message.fromWorkdeskId === workdeskId;
  const [sent, setSent] = useState(false);
  useEffect(() => {
    if (!sent) return;
    const timer = setTimeout(() => setSent(false), 6000);
    return () => clearTimeout(timer);
  }, [sent]);
  const resolve = (action: "wake" | "hold") => {
    void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
    if (macLink().resolveAsleepLinkMessage(workdeskId, message.id, action)) setSent(true);
  };
  const ink =
    message.status === "failed"
      ? c.red
      : message.status === "asleep"
        ? c.amberInk
        : message.status === "replied"
          ? c.greenInk
          : c.textSecondary;
  const answer = message.status === "failed" ? message.error : message.reply;
  return (
    <View style={[styles.linkPad, { gap: 5 }, !first && { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: c.borderSubtle }]}>
      <View style={styles.linkTitleRow}>
        <Text style={[styles.messageWho, { color: c.text, flex: 1 }]} numberOfLines={1}>
          {outgoing ? `To ${message.toLabel}` : `From ${message.fromLabel}`}
        </Text>
        <Text style={[styles.linkStatusText, { color: ink }]}>{MESSAGE_STATUS[message.status]}</Text>
      </View>
      <Text style={[styles.consentText, { color: c.textSecondary }]} numberOfLines={2}>
        {message.body}
      </Text>
      {!!answer && (
        <Text style={[styles.consentText, { color: message.status === "failed" ? c.red : c.text }]} numberOfLines={4}>
          {answer}
        </Text>
      )}
      {message.status === "asleep" && outgoing && (
        <View style={[styles.currentActions, { marginTop: 4 }]}>
          <Pressable
            onPress={() => resolve("hold")}
            disabled={sent || !online}
            style={({ pressed }) => [
              styles.smallBtn,
              squircle(13),
              { backgroundColor: c.surfaceHover, opacity: pressed ? 0.8 : sent || !online ? 0.5 : 1 },
            ]}
            accessibilityRole="button"
            accessibilityLabel={`Hold until ${message.toLabel} is awake`}
          >
            <Text style={[styles.smallBtnText, { color: c.text }]}>Hold</Text>
          </Pressable>
          <Pressable
            onPress={() => resolve("wake")}
            disabled={sent || !online}
            style={({ pressed }) => [
              styles.smallBtn,
              squircle(13),
              { backgroundColor: c.accent, opacity: pressed ? 0.8 : sent || !online ? 0.5 : 1 },
            ]}
            accessibilityRole="button"
            accessibilityLabel={`Wake ${message.toLabel} and deliver this now`}
          >
            <Text style={[styles.smallBtnText, { color: c.accentForeground }]}>Wake</Text>
          </Pressable>
        </View>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  linkCard: { overflow: "hidden", borderWidth: StyleSheet.hairlineWidth },
  linkPad: { paddingHorizontal: 13, paddingVertical: 12, gap: 9 },
  linkRow: { flexDirection: "row", alignItems: "center", gap: 9, paddingHorizontal: 13, paddingVertical: 11 },
  linkTitleRow: { flexDirection: "row", alignItems: "center", gap: 7 },
  linkRules: { fontSize: 12, lineHeight: 16 },
  linkStatus: { flexDirection: "row", alignItems: "center", gap: 5 },
  linkDot: { width: 7, height: 7, borderRadius: 3.5 },
  linkStatusText: { fontSize: 12, fontWeight: "600" },
  linkHost: { fontSize: 12, fontWeight: "600", paddingTop: 2 },
  linkAdd: { flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 6, paddingVertical: 11 },
  hostBadge: { paddingHorizontal: 6, paddingVertical: 2, flexShrink: 1 },
  hostBadgeText: { fontSize: 11, fontWeight: "600" },
  targetRow: { flexDirection: "row", alignItems: "center", gap: 9, paddingHorizontal: 8, marginHorizontal: -8, paddingVertical: 10 },
  targetName: { flex: 1, fontSize: 14, fontWeight: "600" },
  consentRow: { flexDirection: "row", gap: 8 },
  consentText: { flexShrink: 1, fontSize: 13, lineHeight: 18 },
  ruleTitle: { fontSize: 12.5, fontWeight: "600" },
  segments: { flexDirection: "row", padding: 3, gap: 2 },
  segment: { flex: 1, alignItems: "center", justifyContent: "center", minHeight: 34, paddingHorizontal: 5 },
  segmentText: { fontSize: 12.5, fontWeight: "600", letterSpacing: -0.1 },
  unlinkBtn: { flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 6, paddingVertical: 11 },
  messageWho: { fontSize: 13, fontWeight: "600" },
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
  tabBar: { flexDirection: "row", padding: 3, gap: 3 },
  tabItem: { flex: 1, height: 34, flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 6 },
  tabText: { fontSize: 13.5, fontWeight: "600", letterSpacing: -0.1 },
  tabAlertDot: { width: 6.5, height: 6.5, borderRadius: 3.5 },
  inlineRemoveBtn: { flexDirection: "row", alignItems: "center", gap: 5, paddingHorizontal: 10, paddingVertical: 7 },
  inlineRemoveText: { fontSize: 12.5, fontWeight: "600" },
  groupCard: { borderWidth: StyleSheet.hairlineWidth, overflow: "hidden" },
  candDivider: { height: StyleSheet.hairlineWidth, marginLeft: 44, marginRight: 12 },
  candRowGrouped: { flexDirection: "row", alignItems: "center", gap: 10, paddingHorizontal: 13, paddingVertical: 11 },
  folderPills: { flexDirection: "row", flexWrap: "wrap", gap: 7 },
  folderPill: { flexDirection: "row", alignItems: "center", gap: 6, paddingHorizontal: 11, paddingVertical: 8, borderWidth: 1, maxWidth: "100%" },
  activityToggle: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", paddingHorizontal: 13, paddingVertical: 11 },
  activityTitle: { fontSize: 13, fontWeight: "600" },
});
