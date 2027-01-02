import * as Haptics from "expo-haptics";
import { Redirect, router, type Href } from "expo-router";
import { Download, Laptop, PanelLeft, RefreshCw } from "lucide-react-native";
import { useMemo, useState } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { macLink, useLink } from "../link/app";
import { isHydrating, MAC_AWAY_GUIDANCE } from "../link/hydration";
import { barBottom, FloatingBottomNav } from "../ui/FloatingBottomNav";
import { GlassSurface, squircle } from "../ui/Glass";
import { Notice } from "../ui/Notice";
import { SettingsButton } from "../ui/SettingsButton";
import { ChatSkeleton, ShimmerBox } from "../ui/Skeleton";
import { type, useTheme } from "../ui/theme";
import { ManageManagerSheet } from "../ui/workdesk/ManageManagerSheet";
import { SpawnAgentSheet } from "../ui/workdesk/SpawnAgentSheet";
import { WorkdeskPushDrawer, type WorkdeskHubTab } from "../ui/workdesk/WorkdeskDrawer";
import { WorkdeskHubSheet } from "../ui/workdesk/WorkdeskHubSheets";
import { useUpdates } from "../updates";

/**
 * Direct-to-chat entry screen (T3 Code / Claude Code style):
 * - If not paired → Pair flow
 * - If any manager/thread exists → redirects straight into the last active chat (or active Workdesk Manager)
 * - While connecting / hydrating → shows a crisp ChatSkeleton (never blank or raw "Loading...")
 * - If zero workdesks/agents exist → clean squircle empty state with Drawer & Settings access
 */
export default function EntryScreen() {
  const { c } = useTheme();
  const insets = useSafeAreaInsets();
  const paired = useLink((s) => s.paired);
  const workdesks = useLink((s) => s.workdesks);
  const workdesksLoaded = useLink((s) => s.workdesksLoaded);
  const activeWorkdeskId = useLink((s) => s.activeWorkdeskId);
  const lastChatId = useLink((s) => s.lastChatId);
  const connection = useLink((s) => s.connection);
  const macOnline = useLink((s) => s.macOnline);
  const update = useUpdates();

  const [drawerOpen, setDrawerOpen] = useState(false);
  const [spawnWorkdeskId, setSpawnWorkdeskId] = useState<string | null>(null);
  const [manageManagerWorkdeskId, setManageManagerWorkdeskId] = useState<string | null>(null);
  const [hubState, setHubState] = useState<{ workdeskId: string; tab: WorkdeskHubTab } | null>(null);

  const defaultChatId = useMemo(() => {
    const allThreads = workdesks.flatMap((w) => w.threads);
    if (!allThreads.length) return null;
    if (lastChatId && allThreads.some((t) => t.terminalId === lastChatId)) return lastChatId;
    const activeWd =
      workdesks.find((w) => w.workdeskId === activeWorkdeskId) ??
      workdesks.find((w) => w.active) ??
      workdesks[0];
    if (activeWd?.managerId && activeWd.threads.some((t) => t.terminalId === activeWd.managerId)) {
      return activeWd.managerId;
    }
    const waiting = allThreads.find((t) => t.openAsks > 0);
    if (waiting) return waiting.terminalId;
    const manager = allThreads.find((t) => t.isManager);
    return manager?.terminalId ?? allThreads[0].terminalId;
  }, [workdesks, activeWorkdeskId, lastChatId]);

  if (!paired) return <Redirect href="/pair" />;
  if (defaultChatId) return <Redirect href={{ pathname: "/chat/[id]", params: { id: defaultChatId } }} />;

  const headerTop = insets.top + 8;
  const isConnecting = isHydrating(workdesksLoaded, connection.kind, macOnline, true);

  return (
    <WorkdeskPushDrawer
      open={drawerOpen}
      currentTerminalId={null}
      onOpenChange={setDrawerOpen}
      onSelectThread={(nextId) => router.replace({ pathname: "/chat/[id]", params: { id: nextId } })}
      onSelectPastSession={(session, wdId) => {
        router.push({
          pathname: "/past",
          params: {
            workdeskId: wdId,
            sessionKey: session.sessionKey,
            title: session.title,
            agent: session.agent,
            folderName: session.folderName,
            canContinue: session.canContinue ? "1" : "0",
          },
        } as unknown as Href);
      }}
      onOpenSpawn={(wdId) => setSpawnWorkdeskId(wdId)}
      onManageManager={(wdId) => setManageManagerWorkdeskId(wdId)}
      onOpenArtifacts={(wdId) => setHubState({ workdeskId: wdId, tab: "artifacts" })}
    >
      <View style={[styles.screen, { backgroundColor: c.bg }]}>
        {/* Floating top chrome */}
        <View style={[styles.topBar, { paddingTop: headerTop }]}>
          <Pressable
            onPress={() => {
              void Haptics.selectionAsync();
              setDrawerOpen(true);
            }}
            hitSlop={10}
            accessibilityLabel="Open workdesk sidebar"
          >
            <GlassSurface radius={22} shape="circle" effect="clear" interactive style={styles.iconBtn}>
              <PanelLeft size={19} color={c.text} />
            </GlassSurface>
          </Pressable>

          {isConnecting ? (
            <ShimmerBox width={52} height={52} radius={19} />
          ) : (
            <GlassSurface radius={14} style={styles.statusPill}>
              <View style={[styles.dot, { backgroundColor: macOnline ? c.text : c.textMuted }]} />
              <Text style={[styles.statusText, { color: c.textSecondary }]} numberOfLines={1}>
                {macOnline ? paired.macName : `${paired.macName} away`}
              </Text>
            </GlassSurface>
          )}

          <SettingsButton />
        </View>

      {isConnecting ? (
        <ChatSkeleton topPadding={headerTop + 74} />
      ) : (
        <View style={styles.center}>
          {update.ready && (
            <Pressable onPress={update.restart} style={styles.updateWrap}>
              <GlassSurface radius={20} interactive style={styles.updateCard}>
                <View style={[styles.updateIcon, squircle(11), { backgroundColor: c.accentSoft }]}>
                  <Download size={16} color={c.text} />
                </View>
                <View style={{ flex: 1 }}>
                  <Text style={[styles.updateTitle, { color: c.text }]}>Update ready</Text>
                  <Text style={[styles.updateSub, { color: c.textMuted }]}>Tap to restart with the latest version</Text>
                </View>
              </GlassSurface>
            </Pressable>
          )}

          <GlassSurface radius={26} style={styles.emptyCard}>
            <View style={[styles.emptyIcon, squircle(16), { backgroundColor: c.accentSoft }]}>
              <Laptop size={24} color={c.textSecondary} />
            </View>
            <Text style={[styles.emptyTitle, { color: c.text }]}>
              {macOnline ? "No chats open on your Mac" : `${paired.macName} is away`}
            </Text>
            <Text style={[styles.emptyBody, { color: c.textMuted }]}>
              {macOnline
                ? "Open a workdesk manager in Feynest on your Mac and you'll land right inside its chat here."
                : MAC_AWAY_GUIDANCE}
            </Text>
            <Pressable
              onPress={() => {
                void Haptics.selectionAsync();
                macLink().refresh();
              }}
              style={({ pressed }) => [
                styles.refreshBtn,
                squircle(15),
                { backgroundColor: c.accentSoft, opacity: pressed ? 0.76 : 1 },
              ]}
            >
              <RefreshCw size={14} color={c.text} />
              <Text style={[styles.refreshText, { color: c.text }]}>Refresh</Text>
            </Pressable>
          </GlassSurface>
        </View>
      )}

      <Notice />

      <View style={[styles.bottomNavWrap, { paddingBottom: barBottom(insets.bottom) }]} pointerEvents="box-none">
        <FloatingBottomNav
          activeTab="chat"
          covered={drawerOpen || !!hubState || !!spawnWorkdeskId || !!manageManagerWorkdeskId}
          onSelectTab={(next) => {
            const wdId = activeWorkdeskId ?? workdesks[0]?.workdeskId;
            if (next === "tasks" && wdId) setHubState({ workdeskId: wdId, tab: "tasks" });
          }}
          onOpenDevices={() => macLink().openDevicesSheet()}
        />
      </View>

      <SpawnAgentSheet
        visible={!!spawnWorkdeskId}
        workdeskId={spawnWorkdeskId}
        onClose={() => setSpawnWorkdeskId(null)}
        onSpawned={(spawned) => {
          setSpawnWorkdeskId(null);
          router.replace({ pathname: "/chat/[id]", params: { id: spawned.terminalId } });
        }}
      />

      <ManageManagerSheet
        visible={!!manageManagerWorkdeskId}
        workdeskId={manageManagerWorkdeskId}
        onClose={() => setManageManagerWorkdeskId(null)}
        onAssigned={(assigned) => {
          setManageManagerWorkdeskId(null);
          router.replace({ pathname: "/chat/[id]", params: { id: assigned.terminalId } });
        }}
      />

      <WorkdeskHubSheet
        visible={!!hubState}
        workdeskId={hubState?.workdeskId ?? null}
        initialTab={hubState?.tab ?? "tasks"}
        onSelectThread={(terminalId) => {
          setHubState(null);
          router.replace({ pathname: "/chat/[id]", params: { id: terminalId } });
        }}
        onClose={() => setHubState(null)}
      />
      </View>
    </WorkdeskPushDrawer>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1 },
  topBar: {
    position: "absolute",
    top: 0,
    left: 0,
    right: 0,
    zIndex: 10,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingHorizontal: 16,
  },
  iconBtn: { width: 44, height: 44, alignItems: "center", justifyContent: "center" },
  statusPill: { flexDirection: "row", alignItems: "center", gap: 7, paddingHorizontal: 13, paddingVertical: 8, maxWidth: 210 },
  dot: { width: 7.5, height: 7.5, borderRadius: 4 },
  statusText: { fontSize: type.caption, fontWeight: "600" },
  center: { flex: 1, justifyContent: "center", paddingHorizontal: 20, gap: 14 },
  updateWrap: { width: "100%" },
  updateCard: { flexDirection: "row", alignItems: "center", gap: 12, padding: 14 },
  updateIcon: { width: 34, height: 34, alignItems: "center", justifyContent: "center" },
  updateTitle: { fontSize: type.small, fontWeight: "700" },
  updateSub: { fontSize: type.caption },
  emptyCard: { alignItems: "center", paddingHorizontal: 24, paddingVertical: 30, gap: 10 },
  emptyIcon: { width: 52, height: 52, alignItems: "center", justifyContent: "center", marginBottom: 4 },
  emptyTitle: { fontSize: 18, fontWeight: "700", letterSpacing: -0.3, textAlign: "center" },
  emptyBody: { fontSize: type.small, lineHeight: 20, textAlign: "center" },
  refreshBtn: { flexDirection: "row", alignItems: "center", gap: 7, paddingHorizontal: 16, paddingVertical: 10, marginTop: 6 },
  refreshText: { fontSize: 13.5, fontWeight: "600" },
  bottomNavWrap: { position: "absolute", left: 0, right: 0, bottom: 0, zIndex: 15 },
});
