import { AssistantRuntimeProvider, MessagePrimitive, ThreadPrimitive, useExternalStoreRuntime, type AppendMessage, type MessageState } from "@assistant-ui/react-native";
import { router, useLocalSearchParams } from "expo-router";
import { ArrowDown, ChevronLeft, RotateCw, Trash2 } from "lucide-react-native";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { FlatList, Pressable, StyleSheet, Text, View, type NativeScrollEvent, type NativeSyntheticEvent } from "react-native";
import { KeyboardAvoidingView } from "react-native-keyboard-controller";
import Animated, { FadeIn, FadeOut } from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { liveStatus, phoneMessages, type PhoneMessage, type WorkSummary } from "../../chat/phoneThread";
import { macLink, useLink } from "../../link/app";
import type { ChatView, OutPicture } from "../../link/macLink";
import { Markdown } from "../../ui/Markdown";
import { WorkingMark } from "../../ui/Pulse";
import { Composer } from "../../ui/chat/Composer";
import { Dock } from "../../ui/chat/Dock";
import { Picture } from "../../ui/chat/Picture";
import { StatusPill } from "../../ui/chat/StatusPill";
import { StepsSheet, WorkRow } from "../../ui/chat/Work";
import { Notice } from "../../ui/Notice";
import { type, useTheme } from "../../ui/theme";

const EMPTY: ChatView = { messages: [], running: false, asks: [], activity: null, pending: [], loaded: false };

/**
 * One manager's chat. Reads like Claude's own apps: each reply up front as
 * rich text, with what the agent did to get there folded into a line above
 * it. While it works, a live line at the top says what it's doing now.
 * Questions and permissions wait in the tray over the text box.
 */
export default function ChatScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const terminalId = String(id);
  const { c } = useTheme();
  const insets = useSafeAreaInsets();
  const link = macLink();
  const chat = useLink((s) => s.chats[terminalId]) ?? EMPTY;
  const manager = useLink((s) => s.managers.find((m) => m.terminalId === terminalId));
  const macOnline = useLink((s) => s.macOnline);
  const connection = useLink((s) => s.connection);

  useEffect(() => {
    link.openChat(terminalId);
  }, [link, terminalId, connection.kind]);

  const messages = useMemo(() => phoneMessages(chat), [chat]);
  const status = useMemo(() => liveStatus(chat), [chat]);
  const liveWork = useMemo(() => lastWork(messages), [messages]);
  const [stepsOpen, setStepsOpen] = useState(false);

  const onNew = useCallback(
    async (m: AppendMessage) => {
      const text = m.content.map((p) => (p.type === "text" ? p.text : "")).join("");
      link.say(terminalId, text, "typed");
    },
    [link, terminalId],
  );
  const runtime = useExternalStoreRuntime<PhoneMessage>({
    messages,
    convertMessage: (m) => m as never,
    isRunning: chat.running,
    onNew,
    onCancel: async () => link.stop(terminalId),
  });

  const list = useRef<FlatList | null>(null);
  const [away, setAway] = useState(false);
  const onScroll = (e: NativeSyntheticEvent<NativeScrollEvent>) => {
    const { contentOffset, contentSize, layoutMeasurement } = e.nativeEvent;
    setAway(contentSize.height - contentOffset.y - layoutMeasurement.height > 240);
  };

  const send = (text: string, pictures: OutPicture[]) => {
    const ok = link.say(terminalId, text, "typed", pictures);
    if (ok) requestAnimationFrame(() => list.current?.scrollToEnd({ animated: true }));
    return ok;
  };

  const name = manager?.name ?? "Manager";
  const sub = !macOnline ? "Your Mac is away. Messages wait for it." : manager?.workdeskName ?? "";
  const canWrite = manager ? manager.chat : true;

  return (
    <AssistantRuntimeProvider runtime={runtime}>
      <KeyboardAvoidingView behavior="padding" style={[styles.screen, { backgroundColor: c.bg }]}>
        <View style={[styles.header, { paddingTop: insets.top + 4, borderBottomColor: c.border, backgroundColor: c.bg }]}>
          <Pressable onPress={() => router.back()} hitSlop={12} accessibilityLabel="Back" style={styles.back}>
            <ChevronLeft size={26} color={c.text} />
          </Pressable>
          <View style={{ flex: 1 }}>
            <Text style={[styles.title, { color: c.text }]} numberOfLines={1}>
              {name}
            </Text>
            {!!sub && (
              <Text style={[styles.sub, { color: macOnline ? c.textMuted : c.amber }]} numberOfLines={1}>
                {sub}
              </Text>
            )}
          </View>
        </View>
        {status && <StatusPill status={status} onPress={liveWork ? () => setStepsOpen(true) : undefined} />}

        <View style={{ flex: 1 }}>
          {chat.loaded || messages.length ? (
            <ThreadPrimitive.MessagesFlatList
              ref={list}
              style={{ flex: 1 }}
              contentContainerStyle={{ paddingHorizontal: 16, paddingTop: 12, paddingBottom: 16, gap: 18 }}
              keyboardDismissMode="interactive"
              keyboardShouldPersistTaps="handled"
              onScroll={onScroll}
              scrollEventThrottle={64}
              autoScroll
              scrollToBottomOnInitialize
              scrollToBottomOnRunStart
              maintainVisibleContentPosition={{ minIndexForVisible: 0, autoscrollToTopThreshold: 120 }}
            >
              {({ message }) => (message.role === "user" ? <UserRow message={message} terminalId={terminalId} /> : <AssistantRow message={message} terminalId={terminalId} />)}
            </ThreadPrimitive.MessagesFlatList>
          ) : (
            <View style={styles.empty}>
              {connection.kind === "live" && macOnline ? <WorkingMark color={c.textMuted} /> : <Text style={[styles.sub, { color: c.textMuted, textAlign: "center" }]}>The chat shows here once your Mac is connected.</Text>}
            </View>
          )}
          {away && (
            <Animated.View entering={FadeIn} exiting={FadeOut} style={styles.downWrap} pointerEvents="box-none">
              <Pressable onPress={() => list.current?.scrollToEnd({ animated: true })} style={[styles.down, { backgroundColor: c.surface, borderColor: c.border }]} accessibilityLabel="Go to the latest message">
                <ArrowDown size={18} color={c.text} />
              </Pressable>
            </Animated.View>
          )}
        </View>

        <Notice />
        <Dock asks={chat.asks} activity={chat.activity} />
        <View style={{ paddingBottom: Math.max(insets.bottom, 8) }}>
          {canWrite ? (
            <Composer running={chat.running} placeholder={`Message ${name}`} onSend={send} onStop={() => link.stop(terminalId)} onNotice={(w) => link.showNotice(w)} />
          ) : (
            <Text style={[styles.readOnly, { color: c.textMuted }]}>This one runs in a terminal on your Mac, so you can watch it here but not write to it.</Text>
          )}
        </View>
        {liveWork && <StepsSheet steps={liveWork.steps} title={liveWork.label} open={stepsOpen} onClose={() => setStepsOpen(false)} terminalId={terminalId} />}
      </KeyboardAvoidingView>
    </AssistantRuntimeProvider>
  );
}

/** The work behind the newest reply, for the live line's tap. */
function lastWork(messages: PhoneMessage[]): WorkSummary | null {
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i];
    if (m.role === "user") return null;
    for (let j = m.content.length - 1; j >= 0; j--) {
      const p = m.content[j];
      if (p.type === "data-work") return p.data;
    }
  }
  return null;
}

type Custom = NonNullable<PhoneMessage["metadata"]>["custom"];

function UserRow({ message, terminalId }: { message: MessageState; terminalId: string }) {
  const { c } = useTheme();
  const custom = (message.metadata?.custom ?? {}) as Custom;
  const failed = custom.pending === "failed";
  return (
    <View style={[styles.userWrap, { opacity: custom.pending && !failed ? 0.6 : 1 }]}>
      <MessagePrimitive.Parts>
        {({ part }) => {
          if (part.type === "text") {
            return (
              <View style={[styles.bubble, { backgroundColor: c.userBubble }]}>
                <Text style={[styles.userText, { color: c.text }]} selectable>
                  {part.text}
                </Text>
              </View>
            );
          }
          if (part.type === "data" && part.name === "picture") return <View style={styles.userPicture}><Picture terminalId={terminalId} refName={(part.data as { ref: string }).ref} small /></View>;
          if (part.type === "data" && part.name === "photo") {
            const d = part.data as { uri: string; width: number; height: number };
            return <View style={styles.userPicture}><Picture terminalId={terminalId} uri={d.uri} width={d.width} height={d.height} small /></View>;
          }
          return <></>;
        }}
      </MessagePrimitive.Parts>
      {custom.pending === "waiting" && <Text style={[styles.meta, { color: c.textMuted }]}>Waiting for your Mac</Text>}
      {custom.steered && <Text style={[styles.meta, { color: c.textMuted }]}>Sent while it was working</Text>}
      {failed && (
        <View style={styles.failRow}>
          <Text style={[styles.meta, { color: c.red, flexShrink: 1 }]}>{custom.error ?? "Not sent."}</Text>
          <Pressable onPress={() => macLink().retry(terminalId, custom.localId!)} hitSlop={8} style={styles.failBtn} accessibilityLabel="Send again">
            <RotateCw size={14} color={c.text} />
            <Text style={[styles.meta, { color: c.text }]}>Retry</Text>
          </Pressable>
          <Pressable onPress={() => macLink().discard(terminalId, custom.localId!)} hitSlop={8} style={styles.failBtn} accessibilityLabel="Remove">
            <Trash2 size={14} color={c.textMuted} />
          </Pressable>
        </View>
      )}
    </View>
  );
}

function AssistantRow({ message, terminalId }: { message: MessageState; terminalId: string }) {
  const { c } = useTheme();
  const running = message.status?.type === "running";
  return (
    <View style={styles.assistant}>
      <MessagePrimitive.Parts>
        {({ part }) => {
          if (part.type === "text") {
            if (!part.text) return running ? <WorkingMark color={c.textMuted} /> : <></>;
            return <Markdown text={part.text} />;
          }
          if (part.type !== "data") return <></>;
          switch (part.name) {
            case "work":
              return <WorkRow work={part.data as WorkSummary} terminalId={terminalId} />;
            case "picture":
              return <Picture terminalId={terminalId} refName={(part.data as { ref: string }).ref} />;
            case "note":
              return <Text style={[styles.note, { color: c.textMuted }]}>{(part.data as { text: string }).text}</Text>;
            case "turn-note": {
              const d = part.data as { kind: "interrupted" | "error"; error?: string };
              return (
                <Text style={[styles.meta, { color: d.kind === "error" ? c.red : c.textMuted }]}>
                  {d.kind === "error" ? (d.error ? `It stopped with an error: ${d.error}` : "It stopped with an error.") : "Stopped."}
                </Text>
              );
            }
            default:
              return <></>;
          }
        }}
      </MessagePrimitive.Parts>
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1 },
  header: { flexDirection: "row", alignItems: "center", gap: 4, paddingHorizontal: 8, paddingBottom: 10, borderBottomWidth: StyleSheet.hairlineWidth },
  back: { padding: 4 },
  title: { fontSize: type.title, fontWeight: "600" },
  sub: { fontSize: type.caption },
  empty: { flex: 1, alignItems: "center", justifyContent: "center", padding: 32 },
  userWrap: { alignItems: "flex-end", gap: 6, paddingLeft: 48 },
  bubble: { borderRadius: 20, paddingHorizontal: 14, paddingVertical: 9, maxWidth: "100%" },
  userText: { fontSize: type.body, lineHeight: 22 },
  userPicture: { width: 180 },
  assistant: { gap: 8 },
  note: { fontSize: type.caption, textAlign: "center", paddingVertical: 2 },
  meta: { fontSize: type.caption },
  failRow: { flexDirection: "row", alignItems: "center", gap: 12 },
  failBtn: { flexDirection: "row", alignItems: "center", gap: 4 },
  readOnly: { fontSize: type.small, textAlign: "center", paddingHorizontal: 24, paddingVertical: 12 },
  downWrap: { position: "absolute", bottom: 10, left: 0, right: 0, alignItems: "center" },
  down: { width: 38, height: 38, borderRadius: 19, borderWidth: StyleSheet.hairlineWidth, alignItems: "center", justifyContent: "center" },
});
