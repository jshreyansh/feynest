import { Check, Cloud, SquareTerminal } from "lucide-react-native";
import { useEffect, type ReactNode } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import Animated, {
  cancelAnimation,
  Easing,
  useAnimatedStyle,
  useSharedValue,
  withRepeat,
  withTiming,
} from "react-native-reanimated";
import Svg, { Circle } from "react-native-svg";
import type { MobilePastSession, MobileThread } from "../../../../../shared/mobile-protocol";
import { describeMobileCloudExecution } from "../../chat/cloudExecutionModel";
import { isFinished, isTerminalThread, isWaiting, isWorking, threadAge, type ThreadStatus } from "../../chat/threadInboxModel";
import { AgentLogo } from "../AgentLogo";
import { squircle } from "../Glass";
import { agentLabel, cleanManagerName, stripMarkdown, useTheme } from "../theme";

/** The words for each status, for VoiceOver: on screen the glyph says it. */
const STATUS_WORDS: Record<ThreadStatus, string> = {
  need: "needs you",
  run: "working",
  unread: "new reply",
  terminal: "terminal on your Mac",
  done: "done",
  idle: "idle",
};

/** The last thing said, or the plainest true thing about a thread that hasn't spoken. */
export function threadPreview(thread: MobileThread, opts?: { macOnline?: boolean; now?: number }): string {
  const cloud = describeMobileCloudExecution(thread.execution, {
    macOnline: opts?.macOnline ?? true,
    now: opts?.now,
  });
  const reply = thread.lastReply ? stripMarkdown(thread.lastReply) : "";
  if (cloud) {
    if (cloud.stale || !cloud.isConfirmedLiveWorking) {
      return reply ? `${cloud.confirmedLabel} · ${reply}` : cloud.confirmedLabel;
    }
    return reply || cloud.confirmedLabel;
  }
  if (isTerminalThread(thread)) {
    if (!thread.running) return "Terminal closed";
    if (isWaiting(thread)) return "Waiting for input in terminal on your Mac";
    if (isWorking(thread)) {
      return thread.terminalTool
        ? `${thread.terminalTool} · Terminal on your Mac`
        : reply || "Working in the terminal on your Mac";
    }
    if (isFinished(thread)) return "Finished in terminal on your Mac";
    return reply || "Terminal on your Mac";
  }
  if (reply) return reply;
  return thread.folderName ?? "";
}

/**
 * One thread, in two lines like the desktop's folder pane:
 * status · name · age, then agent · state · the last thing it said.
 */
export function ThreadRow({
  thread,
  status,
  selected,
  now,
  animate,
  macOnline = true,
  dim = false,
  compact = false,
  folderLabel,
  onPress,
  onLongPress,
}: {
  thread: MobileThread;
  status: ThreadStatus;
  selected: boolean;
  now: number;
  /** False while the sidebar is closed: nothing should spin where nobody can see it. */
  animate: boolean;
  macOnline?: boolean;
  dim?: boolean;
  /** Native sidebar density; other lists keep the full metadata row. */
  compact?: boolean;
  /** Resolved folder label (never raw path) shown on line 2 for quiet/settled threads. */
  folderLabel?: string;
  onPress: () => void;
  onLongPress: () => void;
}) {
  const { c } = useTheme();
  const name = cleanManagerName(thread.name);
  const cloud = describeMobileCloudExecution(thread.execution, { macOnline, now });
  const effectiveStatus: ThreadStatus = cloud
    ? cloud.stateLabel === "Needs you"
      ? "need"
      : cloud.isConfirmedLiveWorking
        ? "run"
        : cloud.stateLabel === "Finished"
          ? "done"
          : "idle"
    : status;
  const preview = threadPreview(thread, { macOnline, now });
  const age = threadAge(thread.lastAt, now);
  const agentText = cloud ? cloud.providerLabel : agentLabel(thread.agent);
  const resolvedFolder = folderLabel?.trim() || thread.folderName?.trim() || "";
  if (compact) {
    const showLivePreview = effectiveStatus === "need" || effectiveStatus === "run" || effectiveStatus === "unread";
    const secondaryLine = showLivePreview
      ? preview || resolvedFolder || STATUS_WORDS[effectiveStatus]
      : resolvedFolder || agentText;
    return <Pressable
      onPress={onPress}
      onLongPress={onLongPress}
      delayLongPress={300}
      accessibilityRole="button"
      accessibilityLabel={[name, STATUS_WORDS[effectiveStatus], resolvedFolder || agentText, age, showLivePreview ? preview : ""].filter(Boolean).join(", ")}
      accessibilityActions={[{
        name: "longpress",
        label: "Thread actions"
      }]}
      onAccessibilityAction={e => e.nativeEvent.actionName === "longpress" && onLongPress()}
      style={({
        pressed
      }) => [{
        flexDirection: "row",
        alignItems: "center",
        gap: 12,
        minHeight: 58,
        paddingHorizontal: 14,
        paddingVertical: 9,
        opacity: dim && !selected ? 0.76 : 1,
        backgroundColor: selected || pressed ? c.accentSoft : "transparent"
      }]}>

      <AgentLogo agent={thread.agent} size={24} />

      <View style={{
        flex: 1,
        gap: 2.5
      }}>
        <View style={{
          flexDirection: "row",
          alignItems: "center",
          gap: 8
        }}>
          <Text numberOfLines={1} style={{
            flex: 1,
            color: c.text,
            fontSize: 15.5,
            fontWeight: showLivePreview ? "600" : "500",
            letterSpacing: -0.2
          }}>{name}</Text>
          {!!age && <Text style={{
            fontSize: 12,
            color: c.textSecondary,
            fontVariant: ["tabular-nums"]
          }}>{age}</Text>}
          <StatusGlyph status={effectiveStatus} animate={animate} />
        </View>
        {!!secondaryLine && <Text numberOfLines={1} style={{
          color: effectiveStatus === "need" ? c.amberInk : showLivePreview ? c.textSecondary : c.textMuted,
          fontSize: showLivePreview ? 13.5 : 13,
          lineHeight: showLivePreview ? 18 : 17
        }}>{secondaryLine}</Text>}
      </View>
    </Pressable>;
  }
  return (
    <Pressable
      onPress={onPress}
      onLongPress={onLongPress}
      delayLongPress={300}
      accessibilityRole="button"
      accessibilityLabel={[name, cloud ? cloud.detailLine : STATUS_WORDS[status], agentText, age, preview].filter(Boolean).join(", ")}
      accessibilityActions={[{ name: "longpress", label: "Thread actions" }]}
      onAccessibilityAction={(e) => e.nativeEvent.actionName === "longpress" && onLongPress()}
      style={({ pressed }) => [
        styles.row,
        squircle(15),
        {
          backgroundColor: selected || pressed ? c.accentSoft : "transparent",
          opacity: dim && !selected ? 0.66 : 1,
        },
      ]}
    >
      <View style={styles.line}>
        <View style={styles.lead}>
          {cloud && !cloud.isConfirmedLiveWorking && effectiveStatus === "idle" ? (
            <Cloud size={13} color={c.textMuted} strokeWidth={2} />
          ) : (
            <StatusGlyph status={effectiveStatus} animate={animate} />
          )}
        </View>
        <Text style={[styles.name, { color: c.text }]} numberOfLines={1}>
          {name}
        </Text>
        {!!age && <Text style={[styles.age, { color: c.textMuted }]}>{age}</Text>}
      </View>
      <View style={styles.line}>
        <View style={styles.lead} />
        <AgentLogo agent={thread.agent} size={13} />
        <Text style={[styles.agent, { color: c.textSecondary }]} numberOfLines={1}>
          {agentText}
        </Text>
        <Text style={[styles.sep, { color: c.textMuted }]}>·</Text>
        <ThreadPill thread={thread} status={effectiveStatus} macOnline={macOnline} now={now} />
        <Text style={[styles.preview, { color: c.textMuted }]} numberOfLines={1}>
          {preview}
        </Text>
      </View>
    </Pressable>
  );
}

/** Minimal 2-line row for a settled past session fetched over the relay. */
export function PastSessionRow({
  session,
  now,
  onPress,
}: {
  session: MobilePastSession;
  now: number;
  onPress: () => void;
}) {
  const { c } = useTheme();
  const age = threadAge(session.lastActivityAt, now);
  const subtitle = session.folderName || agentLabel(session.agent);
  return (
    <Pressable
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={[session.title, "settled", subtitle, age].filter(Boolean).join(", ")}
      style={({ pressed }) => [
        {
          flexDirection: "row",
          alignItems: "center",
          gap: 12,
          minHeight: 58,
          paddingHorizontal: 14,
          paddingVertical: 9,
          opacity: pressed ? 1 : 0.76,
          backgroundColor: pressed ? c.accentSoft : "transparent",
        },
      ]}
    >
      <AgentLogo agent={session.agent} size={24} />
      <View style={{ flex: 1, gap: 2.5 }}>
        <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
          <Text
            numberOfLines={1}
            style={{
              flex: 1,
              color: c.text,
              fontSize: 15.5,
              fontWeight: "400",
              letterSpacing: -0.2,
            }}
          >
            {session.title}
          </Text>
          {!!age && (
            <Text style={{ fontSize: 12, color: c.textSecondary, fontVariant: ["tabular-nums"] }}>
              {age}
            </Text>
          )}
          <Check size={13} color={c.textMuted} strokeWidth={2.2} />
        </View>
        {!!subtitle && (
          <Text numberOfLines={1} style={{ color: c.textMuted, fontSize: 13, lineHeight: 17 }}>
            {subtitle}
          </Text>
        )}
      </View>
    </Pressable>
  );
}

/** Done, Working or Needs you, as a small tinted pill. Nothing for a thread that hasn't said anything yet. */
export function ThreadPill({
  thread,
  status,
  idle,
  macOnline = true,
  now,
}: {
  thread: MobileThread;
  status: ThreadStatus;
  idle?: ReactNode;
  macOnline?: boolean;
  now?: number;
}) {
  const { c } = useTheme();
  const cloud = describeMobileCloudExecution(thread.execution, { macOnline, now });
  if (cloud) {
    if (cloud.stateTone === "warn") return <Pill color={c.amberInk} background={c.amberSoft} label={cloud.stateLabel} />;
    if (cloud.stateTone === "ok") return <Pill color={c.greenInk} background={c.greenSoft} label={cloud.stateLabel} />;
    if (cloud.stateTone === "err") return <Pill color={c.red} background={c.accentSoft} label={cloud.stateLabel} />;
    return <Pill color={c.textSecondary} background={c.accentSoft} label={cloud.stateLabel} />;
  }
  if (status === "need") return <Pill color={c.amberInk} background={c.amberSoft} label="Needs you" />;
  if (status === "run") return <Pill color={c.textSecondary} background={c.accentSoft} label="Working" />;
  // A terminal agent says so in its glyph and preview; "Done" would claim a turn the phone can't see.
  if (isTerminalThread(thread)) return idle ?? null;
  if (idle !== undefined) return idle;
  return thread.lastReply ? <Pill color={c.greenInk} background={c.greenSoft} label="Done" /> : null;
}

export function Pill({ label, color, background }: { label: string; color: string; background: string }) {
  return (
    <View style={[styles.pill, { backgroundColor: background }]}>
      <Text style={[styles.pillText, { color }]}>{label}</Text>
    </View>
  );
}

function StatusGlyph({ status, animate }: { status: ThreadStatus; animate: boolean }) {
  const { c } = useTheme();
  switch (status) {
    case "need":
      return <View style={[styles.dot, { backgroundColor: c.amber }]} />;
    case "unread":
      return <View style={[styles.dot, { backgroundColor: c.blue }]} />;
    case "run":
      return <Spinner animate={animate} />;
    case "terminal":
      return <SquareTerminal size={13} color={c.textMuted} strokeWidth={2} />;
    case "done":
      return <Check size={14} color={c.green} strokeWidth={2.6} />;
    default:
      return <View style={[styles.hollow, { borderColor: c.textMuted }]} />;
  }
}

const SPIN = 11;

function Spinner({ animate }: { animate: boolean }) {
  const { c } = useTheme();
  const turn = useSharedValue(0);
  useEffect(() => {
    if (!animate) return;
    turn.value = 0;
    turn.value = withRepeat(withTiming(1, { duration: 1100, easing: Easing.linear }), -1, false);
    return () => cancelAnimation(turn);
  }, [animate, turn]);
  const style = useAnimatedStyle(() => ({ transform: [{ rotate: `${turn.value * 360}deg` }] }));
  const r = SPIN / 2 - 1;
  const around = 2 * Math.PI * r;
  return (
    <Animated.View style={style}>
      <Svg width={SPIN} height={SPIN}>
        <Circle cx={SPIN / 2} cy={SPIN / 2} r={r} stroke={c.text} strokeOpacity={0.2} strokeWidth={1.6} fill="none" />
        <Circle
          cx={SPIN / 2}
          cy={SPIN / 2}
          r={r}
          stroke={c.text}
          strokeWidth={1.6}
          strokeLinecap="round"
          strokeDasharray={`${around * 0.3} ${around}`}
          fill="none"
        />
      </Svg>
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  row: { paddingLeft: 8, paddingRight: 11, paddingVertical: 9, gap: 4 },
  line: { flexDirection: "row", alignItems: "center" },
  lead: { width: 16, marginRight: 9, alignItems: "center", justifyContent: "center" },
  name: { flex: 1, fontSize: 15, fontWeight: "600", letterSpacing: -0.25 },
  age: { marginLeft: 8, fontSize: 12, fontVariant: ["tabular-nums"] },
  agent: { marginLeft: 6, fontSize: 12.5, fontWeight: "500" },
  sep: { marginHorizontal: 5, fontSize: 12.5 },
  pill: { borderRadius: 999, paddingHorizontal: 7, paddingVertical: 1.5, marginRight: 6 },
  pillText: { fontSize: 10.5, fontWeight: "600", letterSpacing: 0.05 },
  preview: { flex: 1, fontSize: 12.5 },
  dot: { width: 7, height: 7, borderRadius: 3.5 },
  hollow: { width: 8, height: 8, borderRadius: 4, borderWidth: 1.3, opacity: 0.7 },
});
