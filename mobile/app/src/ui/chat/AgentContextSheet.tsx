import * as Haptics from "expo-haptics";
import { Activity, Check, ChevronRight, Circle, Cloud, Crown, Download, ExternalLink, Layers, ListChecks, Square, Terminal, X } from "lucide-react-native";
import { useState } from "react";
import { ActivityIndicator, Linking, Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import { isAllowedVendorCloudUrl, vendorCloudPageInfo } from "../../../../../shared/execution-target";
import type { MobileActivity, MobileAgent, MobileThreadExecution } from "../../../../../shared/mobile-protocol";
import { describeMobileCloudExecution } from "../../chat/cloudExecutionModel";
import type { WorkSummary } from "../../chat/phoneThread";
import { macLink, useLink } from "../../link/app";
import { AgentLogo, AgentOrbit, ManagerMark } from "../AgentLogo";
import { squircle } from "../Glass";
import { LiquidBottomSheet } from "../LiquidBottomSheet";
import { agentLabel, alpha, type, useTheme } from "../theme";
import { AgentSettingsCard } from "./AgentSettingsCard";

/**
 * Rich Apple-native squircle context sheet opened when tapping the floating top AgentOrb.
 * Always responsive (idle or working) so the top orb feels genuinely alive and useful.
 */
export function AgentContextSheet({
  visible,
  onClose,
  terminalId,
  chat,
  agent,
  name,
  deviceName,
  workdeskName,
  folderName,
  isManager,
  running,
  waiting,
  macOnline,
  activity,
  execution,
  work,
  onStop,
  onOpenDrawer,
  onOpenTasks,
  onManageManager,
  onOpenSteps,
}: {
  visible: boolean;
  onClose: () => void;
  terminalId: string;
  /** Runs in chat, so its model and permissions can be changed from here. */
  chat: boolean;
  agent: MobileAgent | string;
  name: string;
  deviceName?: string;
  workdeskName?: string;
  folderName?: string;
  isManager: boolean;
  running: boolean;
  waiting: boolean;
  macOnline: boolean;
  activity: MobileActivity | null;
  execution?: MobileThreadExecution | null;
  work: WorkSummary | null;
  onStop: () => void;
  onOpenDrawer: () => void;
  onOpenTasks?: () => void;
  onManageManager?: () => void;
  /** Opens the steps sheet; while it runs, straight into the live steps. */
  onOpenSteps?: () => void;
}) {
  const { c, dark } = useTheme();
  const canPullOnWake = useLink((s) => s.macFeatures?.includes("pull_on_wake") ?? false);
  const pullIntents = useLink((s) => s.pullIntents);
  const [pullBusy, setPullBusy] = useState(false);
  const [pullError, setPullError] = useState<string | null>(null);
  if (!visible) return null;

  const glassTile = alpha(c.accent, dark ? 0.07 : 0.05);
  const resolvedExecution = execution ?? activity?.execution;
  const cloud = describeMobileCloudExecution(resolvedExecution, { macOnline });
  const cloudPage = cloud?.provider ? vendorCloudPageInfo(cloud.provider, resolvedExecution?.cloudUrl) : null;
  const onOpenCloudPage = () => {
    if (!cloudPage || !isAllowedVendorCloudUrl(cloudPage.url)) return;
    void Haptics.selectionAsync();
    void Linking.openURL(cloudPage.url).catch(() => {
      macLink().showNotice("Couldn't open that page in the browser.");
    });
  };
  const latestPull = [...pullIntents].reverse().find((i) => i.terminalId === terminalId && i.status !== "cancelled") ?? null;
  const pullActive =
    latestPull && ["pending", "waiting_host", "accepted", "running"].includes(latestPull.status);
  const pullNeedsConfirm = latestPull?.status === "needs_review" && latestPull.needsConfirmation === "already_resumed";

  const onRequestPull = async () => {
    if (pullBusy) return;
    setPullBusy(true);
    setPullError(null);
    void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
    try {
      await macLink().requestPullOnWake({ terminalId });
    } catch (e) {
      setPullError(e instanceof Error ? e.message : "Couldn't schedule pull on wake.");
    } finally {
      setPullBusy(false);
    }
  };

  const onCancelPull = async (intentId: string) => {
    if (pullBusy) return;
    setPullBusy(true);
    setPullError(null);
    try {
      await macLink().cancelPullOnWake(intentId);
    } catch (e) {
      setPullError(e instanceof Error ? e.message : "Couldn't cancel that pull request.");
    } finally {
      setPullBusy(false);
    }
  };

  const onConfirmPull = async () => {
    if (!latestPull || pullBusy) return;
    setPullBusy(true);
    setPullError(null);
    try {
      await macLink().confirmPullOnWake(latestPull);
    } catch (e) {
      setPullError(e instanceof Error ? e.message : "Couldn't confirm that pull.");
    } finally {
      setPullBusy(false);
    }
  };
  const liveStatus = cloud
    ? cloud.detailLine
    : !macOnline
      ? "Mac is away"
      : waiting
        ? "Waiting for your reply"
        : running
          ? "Working on your request"
          : "Idle · Ready for instructions";
  const statusColor = cloud
    ? cloud.stateTone === "ok"
      ? c.green
      : cloud.stateTone === "warn"
        ? c.amber
        : cloud.stateTone === "err"
          ? c.red
          : c.textMuted
    : !macOnline
      ? c.textMuted
      : waiting
        ? c.amber
        : c.green;

  return (
    <LiquidBottomSheet visible={visible} onClose={onClose} maxHeightRatio={0.82} accessibilityLabel="Close agent details">
      {/* Hero Identity */}
      <View style={styles.heroRow}>
        <View style={[styles.iconWell, squircle(16), { backgroundColor: glassTile, borderColor: c.borderSubtle }]}>
          {running || waiting ? (
            <AgentOrbit agent={agent} size={38} still={waiting} tileColor={c.text} />
          ) : isManager ? (
            <ManagerMark agent={agent} size={30} ringColor={c.surfaceElevated} />
          ) : (
            <AgentLogo agent={agent} size={28} />
          )}
        </View>
            <View style={{ flex: 1, gap: 3 }}>
              <View style={styles.badgeRow}>
                {isManager && (
                  <View style={[styles.tag, squircle(7), { backgroundColor: c.accentSoft }]}>
                    <Text style={[styles.tagText, { color: c.text }]}>MANAGER</Text>
                  </View>
                )}
                <View style={[styles.tag, squircle(7), { backgroundColor: c.accentSoft }]}>
                  <Text style={[styles.tagText, { color: c.textSecondary }]}>
                    {cloud ? cloud.providerLabel : agentLabel(agent as MobileAgent)}
                  </Text>
                </View>
              </View>
              <Text style={[styles.name, { color: c.text }]} numberOfLines={1}>
                {name}
              </Text>
              <View style={styles.statusLine}>
                <View style={[styles.dot, { backgroundColor: statusColor }]} />
                <Text style={[styles.statusText, { color: c.textSecondary }]} numberOfLines={1}>
                  {liveStatus}
                  {deviceName ? ` · ${deviceName}` : ""}
                  {workdeskName ? ` · ${workdeskName}` : ""}
                </Text>
              </View>
              {!!folderName && (
                <Text style={[styles.folderLine, { color: c.textMuted }]} numberOfLines={1}>
                  {folderName}
                </Text>
              )}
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

          {/* Quick Actions */}
          <View style={styles.actionsRow}>
            <Pressable
              onPress={() => {
                void Haptics.selectionAsync();
                onOpenDrawer();
              }}
              style={[styles.actionBtn, squircle(15), { backgroundColor: glassTile, borderColor: c.borderSubtle }]}
            >
              <Layers size={15} color={c.text} />
              <Text style={[styles.actionLabel, { color: c.text }]} numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.85}>Workdesk</Text>
            </Pressable>
            {onOpenTasks && (
              <Pressable
                onPress={() => {
                  void Haptics.selectionAsync();
                  onOpenTasks();
                }}
                style={[styles.actionBtn, squircle(15), { backgroundColor: glassTile, borderColor: c.borderSubtle }]}
              >
                <ListChecks size={15} color={c.text} />
                <Text style={[styles.actionLabel, { color: c.text }]} numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.85}>Tasks</Text>
              </Pressable>
            )}
            {onManageManager && (
              <Pressable
                onPress={() => {
                  void Haptics.selectionAsync();
                  onManageManager();
                }}
                style={[styles.actionBtn, squircle(15), { backgroundColor: glassTile, borderColor: c.borderSubtle }]}
              >
                <Crown size={15} color={c.text} />
                <Text style={[styles.actionLabel, { color: c.text }]} numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.85}>{isManager ? "Manager" : "Seat"}</Text>
              </Pressable>
            )}
            {running && (
              <Pressable
                onPress={() => {
                  void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Warning);
                  onStop();
                  onClose();
                }}
                style={[styles.actionBtn, squircle(15), { backgroundColor: c.surfaceHover, borderColor: c.border }]}
              >
                <Square size={12} color={c.red} fill={c.red} />
                <Text style={[styles.actionLabel, { color: c.text }]} numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.85}>Stop</Text>
              </Pressable>
            )}
          </View>

          {/* While it runs, the one thing most people want from here: the live steps, one tap away. */}
          {running && onOpenSteps && work && work.steps.length > 0 && (
            <Pressable
              onPress={() => {
                void Haptics.selectionAsync();
                onOpenSteps();
              }}
              style={({ pressed }) => [
                styles.liveJump,
                squircle(15),
                { backgroundColor: glassTile, borderColor: c.border, opacity: pressed ? 0.75 : 1 },
              ]}
              accessibilityRole="button"
              accessibilityLabel="Watch the live steps"
            >
              <View style={[styles.dot, { backgroundColor: waiting ? c.amber : c.green }]} />
              <Text style={[styles.liveJumpText, { color: c.text }]} numberOfLines={1}>
                Watch live steps
              </Text>
              <ChevronRight size={15} color={c.textMuted} />
            </Pressable>
          )}

          <ScrollView style={{ maxHeight: 380 }} contentContainerStyle={{ gap: 12, paddingTop: 4 }} showsVerticalScrollIndicator={false}>
            {cloud && (
              <View style={[styles.sectionCard, squircle(18), { backgroundColor: glassTile, borderColor: c.borderSubtle }]}>
                <View style={styles.sectionHead}>
                  <View style={styles.cloudHead}>
                    <Cloud size={13} color={c.textSecondary} strokeWidth={2} />
                    <Text style={[styles.sectionTitle, { color: c.textMuted }]}>CLOUD SESSION</Text>
                  </View>
                  <Text style={[styles.meta, { color: c.textSecondary }]}>{cloud.providerLabel}</Text>
                </View>
                <View style={styles.cloudRow}>
                  <Text style={[styles.meta, { color: c.textMuted }]}>Last known state</Text>
                  <Text style={[styles.stepText, { color: c.text, flex: 0, fontWeight: "600" }]}>{cloud.stateLabel}</Text>
                </View>
                <View style={styles.cloudRow}>
                  <Text style={[styles.meta, { color: c.textMuted }]}>Confirmed</Text>
                  <Text style={[styles.meta, { color: c.textSecondary }]}>{cloud.confirmedLabel}</Text>
                </View>
                {!!resolvedExecution?.reason && (
                  <Text style={[styles.meta, { color: c.textSecondary }]}>
                    {resolvedExecution.reason}
                  </Text>
                )}
                {cloudPage && isAllowedVendorCloudUrl(cloudPage.url) && (
                  <Pressable
                    onPress={onOpenCloudPage}
                    style={({ pressed }) => [
                      styles.pullBtn,
                      squircle(12),
                      { backgroundColor: c.accentSoft, borderColor: c.borderSubtle, opacity: pressed ? 0.78 : 1 },
                    ]}
                    accessibilityRole="link"
                    accessibilityLabel={cloudPage.label}
                  >
                    <ExternalLink size={13} color={c.text} />
                    <Text style={[styles.pullBtnText, { color: c.text }]}>{cloudPage.label}</Text>
                  </Pressable>
                )}
                {canPullOnWake && (
                  <View style={styles.pullBlock}>
                    {pullNeedsConfirm && latestPull ? (
                      <View style={styles.pullBlock}>
                        <Text style={[styles.meta, { color: c.amberInk }]}>
                          {latestPull.reason ?? "This chat was already resumed on your Mac. Confirm whether to still pull into a separate worktree or cancel."}
                        </Text>
                        <View style={styles.pullActions}>
                          <Pressable
                            onPress={() => void onCancelPull(latestPull.intentId)}
                            disabled={pullBusy}
                            style={[styles.pullBtn, squircle(12), { backgroundColor: c.accentSoft, borderColor: c.borderSubtle }]}
                          >
                            <Text style={[styles.pullBtnText, { color: c.text }]}>Cancel</Text>
                          </Pressable>
                          <Pressable
                            onPress={() => void onConfirmPull()}
                            disabled={pullBusy || !macOnline}
                            style={[styles.pullBtn, squircle(12), { backgroundColor: c.accent, borderColor: c.accent }]}
                          >
                            {pullBusy ? (
                              <ActivityIndicator size="small" color={c.accentForeground} />
                            ) : (
                              <Text style={[styles.pullBtnText, { color: c.accentForeground }]}>Pull to worktree</Text>
                            )}
                          </Pressable>
                        </View>
                      </View>
                    ) : pullActive && latestPull ? (
                      <View style={styles.pullActions}>
                        <Text style={[styles.meta, { color: c.textSecondary, flex: 1 }]}>
                          {latestPull.status === "waiting_host"
                            ? "Pull scheduled · Waiting for Mac to wake"
                            : latestPull.status === "running"
                              ? "Pulling into a separate worktree…"
                              : "Pull queued into a separate worktree"}
                        </Text>
                        <Pressable
                          onPress={() => void onCancelPull(latestPull.intentId)}
                          disabled={pullBusy}
                          style={[styles.pullBtn, squircle(12), { backgroundColor: c.accentSoft, borderColor: c.borderSubtle, flex: 0, paddingHorizontal: 12 }]}
                        >
                          <Text style={[styles.pullBtnText, { color: c.text }]}>Cancel</Text>
                        </Pressable>
                      </View>
                    ) : (
                      <>
                        {latestPull && (
                          <Text
                            style={[
                              styles.meta,
                              {
                                color:
                                  latestPull.status === "completed"
                                    ? c.greenInk
                                    : latestPull.status === "failed" || latestPull.status === "expired"
                                      ? c.red
                                      : c.textSecondary,
                              },
                            ]}
                          >
                            {latestPull.status === "completed"
                              ? `Pulled into ${latestPull.resultBranch ?? latestPull.worktreeLabel ?? "a separate worktree"} (not merged)`
                              : latestPull.reason ?? `Last pull: ${latestPull.status}`}
                          </Text>
                        )}
                        <Pressable
                          onPress={() => void onRequestPull()}
                          disabled={pullBusy}
                          style={({ pressed }) => [
                            styles.pullBtn,
                            squircle(12),
                            { backgroundColor: c.accentSoft, borderColor: c.borderSubtle, opacity: pressed ? 0.78 : 1 },
                          ]}
                          accessibilityRole="button"
                          accessibilityLabel="Pull on wake into a separate worktree"
                        >
                          {pullBusy ? (
                            <ActivityIndicator size="small" color={c.text} />
                          ) : (
                            <>
                              <Download size={13} color={c.text} />
                              <Text style={[styles.pullBtnText, { color: c.text }]}>
                                {macOnline ? "Pull to separate worktree" : "Pull on Mac wake"}
                              </Text>
                            </>
                          )}
                        </Pressable>
                      </>
                    )}
                    {!!pullError && <Text style={[styles.meta, { color: c.red }]}>{pullError}</Text>}
                  </View>
                )}
              </View>
            )}
            {chat && <AgentSettingsCard terminalId={terminalId} settings={activity?.settings} macOnline={macOnline} />}

            {/* Plan steps */}
            {activity?.plan && activity.plan.length > 0 && (
              <View style={[styles.sectionCard, squircle(18), { backgroundColor: glassTile, borderColor: c.borderSubtle }]}>
                <Text style={[styles.sectionTitle, { color: c.textMuted }]}>PLAN</Text>
                {activity.plan.map((step, idx) => (
                  <View key={idx} style={styles.stepRow}>
                    {step.status === "done" ? (
                      <Check size={14} color={c.green} strokeWidth={2.5} style={{ marginTop: 2 }} />
                    ) : (
                      <Circle size={14} color={step.status === "active" ? c.warmAccent : c.textMuted} style={{ marginTop: 2 }} />
                    )}
                    <Text style={[styles.stepText, { color: step.status === "done" ? c.textMuted : c.text }]}>
                      {step.text}
                    </Text>
                  </View>
                ))}
              </View>
            )}

            {/* Background Jobs */}
            {activity?.jobs && activity.jobs.length > 0 && (
              <View style={[styles.sectionCard, squircle(18), { backgroundColor: glassTile, borderColor: c.borderSubtle }]}>
                <Text style={[styles.sectionTitle, { color: c.textMuted }]}>BACKGROUND JOBS</Text>
                {activity.jobs.map((job) => (
                  <View key={job.id} style={styles.stepRow}>
                    <Terminal size={14} color={job.state === "running" ? c.warmAccent : c.textMuted} style={{ marginTop: 2 }} />
                    <View style={{ flex: 1 }}>
                      <Text style={[styles.stepText, { color: c.text }]} numberOfLines={1}>
                        {job.name}
                      </Text>
                      <Text style={[styles.meta, { color: c.textMuted }]} numberOfLines={1}>
                        {job.state}
                        {job.detail ? ` · ${job.detail}` : ""}
                      </Text>
                    </View>
                  </View>
                ))}
              </View>
            )}

            {/* Recent Tool Steps */}
            {work && work.steps.length > 0 && (
              <View style={[styles.sectionCard, squircle(18), { backgroundColor: glassTile, borderColor: c.borderSubtle }]}>
                <View style={styles.sectionHead}>
                  <Text style={[styles.sectionTitle, { color: c.textMuted }]}>LATEST STEPS ({work.steps.length})</Text>
                  {onOpenSteps && (
                    <Pressable
                      onPress={() => {
                        void Haptics.selectionAsync();
                        onOpenSteps();
                      }}
                      hitSlop={10}
                      style={({ pressed }) => [styles.sectionLink, { opacity: pressed ? 0.6 : 1 }]}
                      accessibilityRole="button"
                      accessibilityLabel={work.running ? "Open the live steps" : "Open all steps"}
                    >
                      {work.running && <Activity size={12} color={c.textSecondary} />}
                      <Text style={[styles.sectionLinkText, { color: c.textSecondary }]}>{work.running ? "Live steps" : "All steps"}</Text>
                      <ChevronRight size={12} color={c.textSecondary} />
                    </Pressable>
                  )}
                </View>
                {work.steps.slice(-8).map((s) => {
                  const title =
                    s.kind === "tool"
                      ? s.title
                      : s.kind === "thought"
                        ? "Thinking"
                        : s.kind === "said"
                          ? "Note"
                          : "Screenshot";
                  const detail = s.kind === "tool" ? s.detail : s.kind === "thought" || s.kind === "said" ? s.text : null;
                  const done = s.kind === "tool" ? s.status !== "running" : s.kind === "thought" ? !s.live : true;
                  const isError = s.kind === "tool" && s.status === "error";
                  return (
                    <View key={s.key} style={styles.stepRow}>
                      {done ? (
                        <Check size={13} color={isError ? c.red : c.green} strokeWidth={2.4} style={{ marginTop: 3 }} />
                      ) : (
                        <Circle size={12} color={c.warmAccent} style={{ marginTop: 3 }} />
                      )}
                      <View style={{ flex: 1 }}>
                        <Text style={[styles.stepText, { color: c.text }]} numberOfLines={1}>
                          {title}
                        </Text>
                        {!!detail && (
                          <Text style={[styles.meta, { color: c.textMuted }]} numberOfLines={2}>
                            {detail}
                          </Text>
                        )}
                      </View>
                    </View>
                  );
                })}
              </View>
            )}
          </ScrollView>
    </LiquidBottomSheet>
  );
}

const styles = StyleSheet.create({
  heroRow: { flexDirection: "row", alignItems: "flex-start", gap: 12 },
  iconWell: { width: 52, height: 52, alignItems: "center", justifyContent: "center", borderWidth: StyleSheet.hairlineWidth },
  badgeRow: { flexDirection: "row", alignItems: "center", gap: 5 },
  tag: { paddingHorizontal: 6, paddingVertical: 2 },
  tagText: { fontSize: 10, fontWeight: "700", letterSpacing: 0.5 },
  name: { fontSize: 18, fontWeight: "700", letterSpacing: -0.3 },
  statusLine: { flexDirection: "row", alignItems: "center", gap: 6 },
  dot: { width: 7, height: 7, borderRadius: 3.5 },
  statusText: { fontSize: 12.5, fontWeight: "500", flex: 1 },
  folderLine: { fontSize: 11.5 },
  closeBtn: { width: 34, height: 34, alignItems: "center", justifyContent: "center" },
  actionsRow: { flexDirection: "row", gap: 8 },
  // Sized by its label first, so "Workdesk" keeps its breathing room beside three others.
  actionBtn: {
    flexGrow: 1,
    flexShrink: 1,
    paddingHorizontal: 6,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 5,
    paddingVertical: 11,
    borderWidth: StyleSheet.hairlineWidth,
  },
  actionLabel: { flexShrink: 1, fontSize: 13.5, fontWeight: "600" },
  sectionCard: { padding: 14, gap: 9, borderWidth: StyleSheet.hairlineWidth },
  sectionTitle: { fontSize: 11, fontWeight: "700", letterSpacing: 0.7 },
  sectionHead: { flexDirection: "row", alignItems: "center", justifyContent: "space-between" },
  sectionLink: { flexDirection: "row", alignItems: "center", gap: 4 },
  sectionLinkText: { fontSize: 12, fontWeight: "600" },
  liveJump: {
    flexDirection: "row",
    alignItems: "center",
    gap: 9,
    paddingHorizontal: 14,
    paddingVertical: 12,
    borderWidth: StyleSheet.hairlineWidth,
    marginBottom: 12,
  },
  liveJumpText: { flex: 1, fontSize: 14, fontWeight: "600", letterSpacing: -0.15 },
  stepRow: { flexDirection: "row", alignItems: "flex-start", gap: 8 },
  stepText: { flex: 1, fontSize: type.small, lineHeight: 19 },
  meta: { fontSize: 11.5, lineHeight: 16 },
  cloudHead: { flexDirection: "row", alignItems: "center", gap: 6 },
  cloudRow: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 12 },
  pullBlock: { gap: 8, marginTop: 4 },
  pullActions: { flexDirection: "row", alignItems: "center", gap: 8 },
  pullBtn: {
    flex: 1,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 6,
    paddingVertical: 9,
    paddingHorizontal: 10,
    borderWidth: StyleSheet.hairlineWidth,
  },
  pullBtnText: { fontSize: 12.5, fontWeight: "600" },
});
