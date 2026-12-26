import * as Haptics from "expo-haptics";
import { router } from "expo-router";
import { Bell, Check, ChevronDown, Folder, Laptop, Link2, MoreHorizontal, Pencil, Plus, Trash2, Unlink2, X } from "lucide-react-native";
import { useState } from "react";
import {
  Alert,
  Pressable,
  ScrollView,
  StyleSheet,
  Switch,
  Text,
  TextInput,
  View,
} from "react-native";
import { PEER_LOOK_GRANTS, PEER_STEER_GRANTS, type HostGrant, type HostPeer } from "../../../../../shared/host-protocol";
import type { MobileWorkdesk } from "../../../../../shared/mobile-protocol";
import { isWorking } from "../../chat/threadInboxModel";
import { macLink, useLink } from "../../link/app";
import type { DeviceSummary } from "../../link/multiHostManager";
import { AgentLogo, ManagerMark } from "../AgentLogo";
import { squircle } from "../Glass";
import { LiquidBottomSheet } from "../LiquidBottomSheet";
import { alpha, useTheme } from "../theme";
import { formatWorkdeskFolders, pickWorkdeskEntryThread } from "./WorkdeskCard";

function formatAsOf(iso?: string): string {
  if (!iso) return "Away";
  const d = new Date(iso);
  if (!Number.isFinite(d.getTime())) return "Away";
  return `As of ${d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}`;
}

/**
 * Clean Apple-grouped Devices & Workdesks sheet:
 * - Single-layer grouped workdesk lists under each Mac (no nested boxes inside boxes)
 * - Compact "+ Pair" action right in the header
 * - Inline overflow actions (Rename, Push alerts, Disconnect) per Mac
 */
export function DevicesSheet() {
  const { c, dark } = useTheme();
  const visible = useLink((s) => s.devicesSheetOpen);
  const devices = useLink((s) => s.devices);
  const activeDeviceId = useLink((s) => s.activeDeviceId);
  const activeWorkdeskId = useLink((s) => s.activeWorkdeskId);
  const lastChatId = useLink((s) => s.lastChatId);

  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [openWorkdesksByMac, setOpenWorkdesksByMac] = useState<Record<string, boolean>>({});
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [renameDraft, setRenameDraft] = useState("");
  /** Two Macs being connected or disconnected now, as `${macId}:${other}`. */
  const [linking, setLinking] = useState<string | null>(null);

  if (!visible) return null;

  const multiDevice = devices.length > 1;
  const ringBg = c.surfaceElevated;
  const glassCardBg = alpha(c.accent, dark ? 0.07 : 0.05);

  const close = () => {
    setExpandedId(null);
    setRenamingId(null);
    macLink().closeDevicesSheet();
  };

  const handleToggleMac = (dev: DeviceSummary) => {
    void Haptics.selectionAsync();
    const changed = dev.macId !== activeDeviceId;
    if (!changed) {
      close();
      return;
    }
    if (dev.workdesks.length > 0) {
      setOpenWorkdesksByMac((prev) => ({ ...prev, [dev.macId]: !prev[dev.macId] }));
      return;
    }
    macLink().switchDevice(dev.macId);
    close();
    router.replace("/");
  };

  const handleSelectWorkdesk = (dev: DeviceSummary, wd: MobileWorkdesk) => {
    void Haptics.selectionAsync();
    const switchingMac = dev.macId !== activeDeviceId;
    if (switchingMac) {
      macLink().switchDevice(dev.macId);
    }
    macLink().selectWorkdesk(wd.workdeskId);
    const target = pickWorkdeskEntryThread(wd);
    const alreadyThere = !switchingMac && !!target && target.terminalId === lastChatId;
    close();
    if (alreadyThere) return;
    if (target) {
      router.replace(`/chat/${target.terminalId}`);
    } else {
      router.replace("/");
    }
  };

  const handlePairAnother = () => {
    void Haptics.selectionAsync();
    close();
    router.push("/pair");
  };

  const startRename = (dev: DeviceSummary) => {
    void Haptics.selectionAsync();
    setRenamingId(dev.macId);
    setRenameDraft(dev.displayName);
  };

  const saveRename = (macId: string) => {
    macLink().renameDevice(macId, renameDraft);
    setRenamingId(null);
  };

  const runLink = (key: string, work: () => Promise<void>, failed: string) => {
    setLinking(key);
    void work()
      .then(() => Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success))
      .catch((e: unknown) => Alert.alert(failed, e instanceof Error ? e.message : "Try again."))
      .finally(() => setLinking(null));
  };

  const confirmConnect = (dev: DeviceSummary, other: DeviceSummary) => {
    void Haptics.selectionAsync();
    const connect = (grants: readonly HostGrant[]) => () =>
      runLink(`${dev.macId}:${other.macId}`, () => macLink().introducePeers(dev.macId, other.macId, grants), "Couldn't connect them");
    Alert.alert(
      `Connect ${dev.displayName} and ${other.displayName}?`,
      "Each Mac will show the other's workdesks. Face ID confirms it, and you can disconnect them here or on either Mac.",
      [
        { text: "See and send work", onPress: connect(PEER_STEER_GRANTS) },
        { text: "Look only", onPress: connect(PEER_LOOK_GRANTS) },
        { text: "Cancel", style: "cancel" },
      ],
    );
  };

  const confirmUnlink = (dev: DeviceSummary, peer: HostPeer, name: string) => {
    void Haptics.selectionAsync();
    Alert.alert(`Disconnect ${dev.displayName} and ${name}?`, "Neither will see the other's workdesks. Both stay paired with this iPhone.", [
      { text: "Cancel", style: "cancel" },
      {
        text: "Disconnect",
        style: "destructive",
        onPress: () => runLink(`${dev.macId}:${peer.hostId}`, () => macLink().revokePeers(dev.macId, peer.hostId), "Couldn't disconnect them"),
      },
    ]);
  };

  const confirmDisconnect = (dev: DeviceSummary) => {
    Alert.alert(
      `Disconnect ${dev.displayName}?`,
      "This iPhone stops reaching that Mac and clears its push alerts until you scan a new QR code.",
      [
        { text: "Cancel", style: "cancel" },
        {
          text: "Disconnect",
          style: "destructive",
          onPress: () => {
            void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Warning);
            const remainingCount = devices.length - 1;
            void macLink()
              .disconnectDevice(dev.macId)
              .then(() => {
                setExpandedId(null);
                if (remainingCount <= 0) {
                  close();
                  router.replace("/pair");
                }
              });
          },
        },
      ],
    );
  };

  return (
    <LiquidBottomSheet
      visible={visible}
      onClose={close}
      keyboardAvoiding
      maxHeightRatio={0.86}
      accessibilityLabel="Close devices"
      contentStyle={styles.sheetBody}
    >
      {/* Crisp header with compact + Pair pill beside Close */}
      <View style={styles.head}>
            <Text style={[styles.title, { color: c.text }]} numberOfLines={1}>
              {devices.length === 1 ? "Workdesks" : "Macs & Workdesks"}
            </Text>
            <View style={styles.headActions}>
              <Pressable
                onPress={handlePairAnother}
                hitSlop={6}
                accessibilityRole="button"
                accessibilityLabel="Pair another Mac"
                style={({ pressed }) => [
                  styles.pairPill,
                  squircle(13),
                  {
                    backgroundColor: c.accentSoft,
                    borderColor: c.borderSubtle,
                    opacity: pressed ? 0.72 : 1,
                  },
                ]}
              >
                <Plus size={14} color={c.text} strokeWidth={2.3} />
                <Text style={[styles.pairPillText, { color: c.text }]}>Pair</Text>
              </Pressable>
              <Pressable
                onPress={close}
                hitSlop={10}
                accessibilityLabel="Close devices"
                style={({ pressed }) => [
                  styles.closeBtn,
                  squircle(13),
                  { backgroundColor: c.accentSoft, opacity: pressed ? 0.72 : 1 },
                ]}
              >
                <X size={16} color={c.textSecondary} />
              </Pressable>
            </View>
          </View>

          <ScrollView
            style={styles.listScroll}
            contentContainerStyle={styles.listContent}
            showsVerticalScrollIndicator={false}
            keyboardShouldPersistTaps="handled"
          >
            {devices.length === 0 ? (
              <View style={[styles.emptyCard, squircle(18), { backgroundColor: c.surface, borderColor: c.borderSubtle }]}>
                <Laptop size={22} color={c.textMuted} />
                <Text style={[styles.emptyTitle, { color: c.text }]}>No Macs paired yet</Text>
                <Text style={[styles.emptySub, { color: c.textMuted }]}>
                  Tap Pair above and scan the QR code in Feynest Settings → Phone on your Mac.
                </Text>
              </View>
            ) : (
              devices.map((dev) => {
                const selected = dev.macId === activeDeviceId;
                const expanded = expandedId === dev.macId;
                const isRenaming = renamingId === dev.macId;
                const wdCount = dev.workdesks.length;
                const showWorkdesks = wdCount > 0 && (selected || !!openWorkdesksByMac[dev.macId]);
                const activeWdForDev = selected
                  ? dev.workdesks.find((w) => w.workdeskId === activeWorkdeskId) ??
                    dev.workdesks.find((w) => w.active) ??
                    dev.workdesks[0] ??
                    null
                  : null;
                const statusWord = dev.online
                  ? "Online"
                  : dev.connection.kind === "connecting"
                    ? "Connecting..."
                    : formatAsOf(dev.lastSeenAt);

                return (
                  <View key={dev.macId} style={styles.macSection}>
                    {/* Flat section header row for the Mac */}
                    <View style={styles.macHeaderRow}>
                      <Pressable
                        onPress={() => handleToggleMac(dev)}
                        style={({ pressed }) => [styles.macTap, { opacity: pressed ? 0.72 : 1 }]}
                        accessibilityRole="button"
                        accessibilityLabel={`Switch to ${dev.displayName}`}
                      >
                        <Laptop size={15} color={selected ? c.text : c.textMuted} strokeWidth={1.9} />
                        <Text
                          style={[
                            styles.macName,
                            { color: selected ? c.text : c.textSecondary },
                          ]}
                          numberOfLines={1}
                        >
                          {dev.displayName}
                        </Text>
                        {dev.channel === "dev" && (
                          <View style={[styles.devBadge, squircle(6), { backgroundColor: c.accentSoft }]}>
                            <Text style={[styles.devBadgeText, { color: c.textSecondary }]}>DEV</Text>
                          </View>
                        )}
                        <View
                          style={[
                            styles.dot,
                            {
                              backgroundColor: dev.online
                                ? c.green
                                : dev.connection.kind === "connecting"
                                  ? c.amber
                                  : c.textMuted,
                            },
                          ]}
                        />
                        <Text style={[styles.macStatus, { color: c.textMuted }]} numberOfLines={1}>
                          {statusWord}
                        </Text>
                        <View style={styles.macRight}>
                          {!selected && dev.waitingCount > 0 && (
                            <View style={[styles.waitBadge, { backgroundColor: c.accent }]}>
                              <Text style={[styles.waitBadgeText, { color: c.accentForeground }]}>{dev.waitingCount}</Text>
                            </View>
                          )}
                          {!selected && wdCount > 0 && (
                            <ChevronDown
                              size={15}
                              color={c.textMuted}
                              style={{ transform: [{ rotate: showWorkdesks ? "180deg" : "0deg" }] }}
                            />
                          )}
                        </View>
                      </Pressable>

                      <Pressable
                        onPress={() => {
                          void Haptics.selectionAsync();
                          setExpandedId(expanded ? null : dev.macId);
                          if (expanded && isRenaming) setRenamingId(null);
                        }}
                        hitSlop={8}
                        accessibilityLabel={`Manage ${dev.displayName}`}
                        style={({ pressed }) => [
                          styles.moreBtn,
                          squircle(9),
                          {
                            backgroundColor: expanded ? c.accentSoft : "transparent",
                            opacity: pressed ? 0.7 : 1,
                          },
                        ]}
                      >
                        <MoreHorizontal size={16} color={c.textSecondary} />
                      </Pressable>
                    </View>

                    {/* Per-Mac management options when ... is toggled */}
                    {expanded && (
                      <View
                        style={[
                          styles.groupCard,
                          squircle(16),
                          { backgroundColor: glassCardBg, borderColor: c.borderSubtle },
                        ]}
                      >
                        {isRenaming ? (
                          <View style={styles.renameRow}>
                            <TextInput
                              value={renameDraft}
                              onChangeText={setRenameDraft}
                              placeholder={dev.macName}
                              placeholderTextColor={c.textMuted}
                              maxLength={64}
                              autoFocus
                              returnKeyType="done"
                              onSubmitEditing={() => saveRename(dev.macId)}
                              style={[
                                styles.renameInput,
                                squircle(11),
                                {
                                  color: c.text,
                                  backgroundColor: dark ? "rgba(255,255,255,0.06)" : "rgba(0,0,0,0.04)",
                                  borderColor: c.border,
                                },
                              ]}
                            />
                            <Pressable
                              onPress={() => saveRename(dev.macId)}
                              style={[styles.renameSaveBtn, squircle(11), { backgroundColor: c.accent }]}
                            >
                              <Text style={[styles.renameSaveText, { color: c.accentForeground }]}>Save</Text>
                            </Pressable>
                          </View>
                        ) : (
                          <Pressable
                            onPress={() => startRename(dev)}
                            style={({ pressed }) => [styles.manageRow, { opacity: pressed ? 0.72 : 1 }]}
                          >
                            <Pencil size={14} color={c.textSecondary} />
                            <Text style={[styles.manageLabel, { color: c.text }]}>Rename label</Text>
                            <Text style={[styles.manageValue, { color: c.textMuted }]} numberOfLines={1}>
                              {dev.alias ? dev.alias : "Default"}
                            </Text>
                          </Pressable>
                        )}

                        <View style={[styles.divider, { backgroundColor: c.borderSubtle }]} />

                        <View style={styles.manageRow}>
                          <Bell size={14} color={c.textSecondary} />
                          <Text style={[styles.manageLabel, { color: c.text }]}>Push alerts</Text>
                          <Switch
                            value={dev.alertsEnabled}
                            onValueChange={(next) => {
                              void Haptics.selectionAsync();
                              macLink().setDeviceAlerts(dev.macId, next);
                            }}
                          />
                        </View>

                        {dev.peers.map((peer) => {
                          const name = devices.find((d) => d.macId === peer.hostId)?.displayName ?? peer.name;
                          const working = linking === `${dev.macId}:${peer.hostId}`;
                          return (
                            <View key={`peer:${peer.hostId}`}>
                              <View style={[styles.divider, { backgroundColor: c.borderSubtle }]} />
                              <Pressable
                                onPress={() => confirmUnlink(dev, peer, name)}
                                disabled={linking !== null}
                                accessibilityRole="button"
                                accessibilityLabel={`Connected to ${name}. Disconnect them`}
                                style={({ pressed }) => [styles.manageRow, { opacity: pressed ? 0.72 : 1 }]}
                              >
                                <Link2 size={14} color={c.textSecondary} />
                                <Text style={[styles.manageLabel, { color: c.text }]} numberOfLines={1}>
                                  Connected to {name}
                                </Text>
                                <Text style={[styles.manageValue, { color: c.textMuted }]} numberOfLines={1}>
                                  {working ? "Disconnecting..." : peer.grants.includes("drive") ? "Sends work" : "Looks only"}
                                </Text>
                                <Unlink2 size={14} color={c.textMuted} />
                              </Pressable>
                            </View>
                          );
                        })}

                        {multiDevice &&
                          devices
                            .filter((other) => other.macId !== dev.macId && !dev.peers.some((p) => p.hostId === other.macId))
                            .map((other) => {
                              const working = linking === `${dev.macId}:${other.macId}`;
                              const asleep = !dev.online ? dev : !other.online ? other : null;
                              const old = dev.canIntroduce === false ? dev : other.canIntroduce === false ? other : null;
                              const ready = !asleep && !old && linking === null;
                              return (
                                <View key={`connect:${other.macId}`}>
                                  <View style={[styles.divider, { backgroundColor: c.borderSubtle }]} />
                                  <Pressable
                                    onPress={() => confirmConnect(dev, other)}
                                    disabled={!ready}
                                    accessibilityRole="button"
                                    accessibilityState={{ disabled: !ready }}
                                    accessibilityLabel={`Connect ${dev.displayName} to ${other.displayName}`}
                                    style={({ pressed }) => [styles.manageRow, { opacity: pressed ? 0.72 : 1 }]}
                                  >
                                    <Link2 size={14} color={ready ? c.textSecondary : c.textMuted} />
                                    <Text style={[styles.manageLabel, { color: ready || working ? c.text : c.textMuted }]} numberOfLines={1}>
                                      Connect to {other.displayName}
                                    </Text>
                                    <Text style={[styles.manageValue, { color: c.textMuted }]} numberOfLines={1}>
                                      {working ? "Connecting..." : asleep ? "Needs both awake" : old ? "Update Feynest" : "Face ID"}
                                    </Text>
                                  </Pressable>
                                </View>
                              );
                            })}

                        <View style={[styles.divider, { backgroundColor: c.borderSubtle }]} />

                        <Pressable
                          onPress={() => confirmDisconnect(dev)}
                          style={({ pressed }) => [styles.manageRow, { opacity: pressed ? 0.72 : 1 }]}
                        >
                          <Trash2 size={14} color={c.red} />
                          <Text style={[styles.manageLabel, { color: c.red }]}>Disconnect this Mac</Text>
                        </Pressable>
                      </View>
                    )}

                    {/* Single unified grouped card for this Mac's workdesks */}
                    {showWorkdesks && (
                      <View
                        style={[
                          styles.groupCard,
                          squircle(18),
                          {
                            backgroundColor: glassCardBg,
                            borderColor: selected ? c.border : c.borderSubtle,
                          },
                        ]}
                      >
                        {dev.workdesks.map((wd, idx) => {
                          const isCurrent = selected && wd.workdeskId === activeWdForDev?.workdeskId;
                          const mgr =
                            wd.threads.find((t) => t.terminalId === wd.managerId) ??
                            wd.threads.find((t) => t.isManager) ??
                            null;
                          const folderLabel = formatWorkdeskFolders(wd.folders);
                          const waiting = wd.openAsks + wd.taskCounts.needs;
                          const busy = wd.threads.some((t) => isWorking(t));
                          const distinctAgents = [...new Set(wd.threads.map((t) => t.agent))].slice(0, 3);

                          return (
                            <View key={`${dev.macId}:${wd.workdeskId}`}>
                              {idx > 0 && <View style={[styles.wdDivider, { backgroundColor: c.borderSubtle }]} />}
                              <Pressable
                                onPress={() => handleSelectWorkdesk(dev, wd)}
                                style={({ pressed }) => [
                                  styles.wdRow,
                                  {
                                    backgroundColor: isCurrent
                                      ? dark
                                        ? "rgba(255,255,255,0.05)"
                                        : "rgba(0,0,0,0.035)"
                                      : "transparent",
                                    opacity: pressed ? 0.72 : 1,
                                  },
                                ]}
                                accessibilityRole="button"
                                accessibilityLabel={`${wd.name}, ${folderLabel}`}
                              >
                                {mgr ? (
                                  <ManagerMark agent={mgr.agent} size={28} ringColor={ringBg} />
                                ) : (
                                  <View style={[styles.wdIconFallback, squircle(10), { backgroundColor: c.accentSoft }]}>
                                    <Folder size={15} color={c.textSecondary} />
                                  </View>
                                )}

                                <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
                                  <View style={styles.wdTopLine}>
                                    <Text style={[styles.wdName, { color: c.text }]} numberOfLines={1}>
                                      {wd.name}
                                    </Text>
                                    {busy && <View style={[styles.busyDot, { backgroundColor: c.green }]} />}
                                  </View>
                                  <Text style={[styles.wdMeta, { color: c.textMuted }]} numberOfLines={1}>
                                    {folderLabel} · {wd.threads.length} {wd.threads.length === 1 ? "chat" : "chats"}
                                  </Text>
                                </View>

                                <View style={styles.wdRight}>
                                  {waiting > 0 ? (
                                    <View style={[styles.waitBadge, { backgroundColor: c.amber }]}>
                                      <Text style={[styles.waitBadgeText, { color: c.bg }]}>{waiting}</Text>
                                    </View>
                                  ) : !isCurrent && distinctAgents.length > 0 ? (
                                    <View style={styles.agentDots}>
                                      {distinctAgents.map((a) => (
                                        <AgentLogo key={a} agent={a} size={14} />
                                      ))}
                                    </View>
                                  ) : null}

                                  {isCurrent && (
                                    <View style={[styles.checkCircle, { backgroundColor: c.accent }]}>
                                      <Check size={12} color={c.accentForeground} strokeWidth={2.8} />
                                    </View>
                                  )}
                                </View>
                              </Pressable>
                            </View>
                          );
                        })}
                      </View>
                    )}

                    {/* Collapsed non-active Mac summary row */}
                    {!showWorkdesks && wdCount > 0 && multiDevice && (
                      <Pressable
                        onPress={() => handleToggleMac(dev)}
                        style={({ pressed }) => [
                          styles.collapsedBar,
                          squircle(14),
                          {
                            backgroundColor: dark ? "rgba(255,255,255,0.035)" : "rgba(0,0,0,0.03)",
                            borderColor: c.borderSubtle,
                            opacity: pressed ? 0.72 : 1,
                          },
                        ]}
                      >
                        <Text style={[styles.collapsedText, { color: c.textSecondary }]} numberOfLines={1}>
                          {wdCount} {wdCount === 1 ? "workdesk" : "workdesks"}: {dev.workdesks.map((w) => w.name).join(", ")}
                        </Text>
                      </Pressable>
                    )}
                  </View>
                );
              })
            )}
          </ScrollView>
    </LiquidBottomSheet>
  );
}

const styles = StyleSheet.create({
  sheetBody: {
    gap: 14,
  },
  head: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 10,
  },
  title: { fontSize: 19, fontWeight: "700", letterSpacing: -0.35, flex: 1 },
  headActions: { flexDirection: "row", alignItems: "center", gap: 8 },
  pairPill: {
    height: 32,
    paddingHorizontal: 11,
    flexDirection: "row",
    alignItems: "center",
    gap: 5,
    borderWidth: StyleSheet.hairlineWidth,
  },
  pairPillText: { fontSize: 13, fontWeight: "600", letterSpacing: -0.1 },
  closeBtn: { width: 32, height: 32, alignItems: "center", justifyContent: "center" },
  listScroll: { maxHeight: 520 },
  listContent: { gap: 16, paddingBottom: 6 },
  emptyCard: {
    padding: 22,
    alignItems: "center",
    gap: 6,
    borderWidth: StyleSheet.hairlineWidth,
  },
  emptyTitle: { fontSize: 15, fontWeight: "700" },
  emptySub: { fontSize: 12.5, textAlign: "center", lineHeight: 18 },
  macSection: { gap: 7 },
  macHeaderRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    paddingHorizontal: 4,
  },
  macTap: {
    flex: 1,
    flexDirection: "row",
    alignItems: "center",
    gap: 7,
    minWidth: 0,
    paddingVertical: 2,
  },
  macName: { fontSize: 13.5, fontWeight: "600", letterSpacing: -0.15, flexShrink: 1 },
  devBadge: { paddingHorizontal: 5.5, paddingVertical: 1.5 },
  devBadgeText: { fontSize: 9.5, fontWeight: "800", letterSpacing: 0.5 },
  dot: { width: 6.5, height: 6.5, borderRadius: 3.5 },
  macStatus: { fontSize: 12, flexShrink: 0 },
  macRight: { flexDirection: "row", alignItems: "center", gap: 6, marginLeft: "auto" },
  moreBtn: { width: 30, height: 28, alignItems: "center", justifyContent: "center" },
  groupCard: {
    borderWidth: StyleSheet.hairlineWidth,
    overflow: "hidden",
  },
  divider: { height: StyleSheet.hairlineWidth, marginHorizontal: 14 },
  wdDivider: { height: StyleSheet.hairlineWidth, marginLeft: 54, marginRight: 14 },
  wdRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    paddingHorizontal: 14,
    paddingVertical: 12,
  },
  wdIconFallback: {
    width: 28,
    height: 28,
    alignItems: "center",
    justifyContent: "center",
  },
  wdTopLine: { flexDirection: "row", alignItems: "center", gap: 6 },
  wdName: { fontSize: 15, fontWeight: "600", letterSpacing: -0.2, flexShrink: 1 },
  busyDot: { width: 6.5, height: 6.5, borderRadius: 3.5 },
  wdMeta: { fontSize: 12.5 },
  wdRight: { flexDirection: "row", alignItems: "center", gap: 8 },
  agentDots: { flexDirection: "row", alignItems: "center", gap: 4, opacity: 0.85 },
  checkCircle: {
    width: 22,
    height: 22,
    borderRadius: 11,
    alignItems: "center",
    justifyContent: "center",
  },
  collapsedBar: {
    paddingHorizontal: 13,
    paddingVertical: 10,
    borderWidth: StyleSheet.hairlineWidth,
  },
  collapsedText: { fontSize: 12.5, fontWeight: "500" },
  waitBadge: {
    minWidth: 20,
    height: 20,
    borderRadius: 10,
    paddingHorizontal: 6,
    alignItems: "center",
    justifyContent: "center",
  },
  waitBadgeText: { fontSize: 11, fontWeight: "800" },
  manageRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    paddingHorizontal: 14,
    paddingVertical: 11,
    minHeight: 44,
  },
  manageLabel: { flex: 1, fontSize: 13.5, fontWeight: "500" },
  manageValue: { fontSize: 12.5, maxWidth: 120 },
  renameRow: { flexDirection: "row", alignItems: "center", gap: 8, padding: 10 },
  renameInput: {
    flex: 1,
    height: 38,
    paddingHorizontal: 11,
    fontSize: 14,
    borderWidth: StyleSheet.hairlineWidth,
  },
  renameSaveBtn: {
    height: 38,
    paddingHorizontal: 14,
    alignItems: "center",
    justifyContent: "center",
  },
  renameSaveText: { fontSize: 13, fontWeight: "700" },
});
