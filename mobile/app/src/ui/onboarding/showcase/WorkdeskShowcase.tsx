import * as Haptics from "expo-haptics";
import { useState } from "react";
import { StyleSheet, View } from "react-native";
import type { MobileThread, MobileWorkdesk } from "../../../../../../shared/mobile-protocol";
import type { ThreadStatus } from "../../../chat/threadInboxModel";
import { GlassSurface } from "../../Glass";
import { ThreadRow } from "../../workdesk/ThreadRow";
import { WorkdeskCard } from "../../workdesk/WorkdeskCard";
import { Drift, type ShowcaseProps } from "./Fit";

const WORKDESK_ID = "onboarding-release";

function sampleThread(now: number, minutesAgo: number, own: Pick<MobileThread, "terminalId" | "name" | "agent" | "lastReply"> & Partial<MobileThread>): MobileThread {
  return {
    workdeskId: WORKDESK_ID,
    workdeskName: "Tacit · Release",
    isManager: false,
    chat: true,
    running: true,
    busy: false,
    openAsks: 0,
    lastAt: new Date(now - minutesAgo * 60_000).toISOString(),
    ...own,
  };
}

/** The same shapes the Mac sends, so the app's own card and rows draw them. */
function sampleWorkdesk(now: number): { workdesk: MobileWorkdesk; rows: { thread: MobileThread; status: ThreadStatus }[] } {
  const manager = sampleThread(now, 0, { terminalId: "manager", name: "Manager", agent: "claude", isManager: true, busy: true, lastReply: "Lining up the release" });
  const codex = sampleThread(now, 2, { terminalId: "codex", name: "Pricing page", agent: "codex", openAsks: 1, lastReply: "Which plan leads?" });
  const watch = sampleThread(now, 6, { terminalId: "watch", name: "Watch app", agent: "antigravity", lastReply: "Watch build verified" });
  const docs = sampleThread(now, 24, { terminalId: "docs", name: "Release notes", agent: "opencode", lastReply: "Draft ready" });
  return {
    workdesk: {
      workdeskId: WORKDESK_ID,
      name: "Tacit · Release",
      active: true,
      managerId: manager.terminalId,
      folders: [
        { folderId: "main", projectName: "tacit", isPrimary: true },
        { folderId: "pricing", projectName: "tacit", worktreeName: "pricing", isPrimary: false },
      ],
      threads: [manager, codex, watch, docs],
      taskCounts: { needs: 0, working: 2, next: 1, done: 5, total: 8 },
      artifactCount: 3,
      noteCount: 2,
      openAsks: 1,
    },
    rows: [
      { thread: manager, status: "run" },
      { thread: codex, status: "need" },
      { thread: watch, status: "done" },
    ],
  };
}

/** The app's own workdesk card and thread rows, with a sample release in them. */
export function WorkdeskShowcase({ active, index, position }: ShowcaseProps) {
  const [now] = useState(() => Date.now());
  const [{ workdesk, rows }] = useState(() => sampleWorkdesk(now));
  const [picked, setPicked] = useState("codex");
  const pick = (id: string) => {
    void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
    setPicked(id);
  };
  return (
    <View style={styles.stack}>
      <WorkdeskCard workdesk={workdesk} selected={false} now={now} onPress={() => setPicked("manager")} />
      <Drift index={index} position={position} by={36}>
        <GlassSurface radius={22} effect="regular" style={styles.rows}>
          {rows.map(({ thread, status }) => (
            <ThreadRow
              key={thread.terminalId}
              thread={thread}
              status={status}
              selected={picked === thread.terminalId}
              now={now}
              animate={active}
              onPress={() => pick(thread.terminalId)}
              onLongPress={() => pick(thread.terminalId)}
            />
          ))}
        </GlassSurface>
      </Drift>
    </View>
  );
}

const styles = StyleSheet.create({
  stack: { gap: 12 },
  rows: { padding: 6, gap: 2 },
});
