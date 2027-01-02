import * as Clipboard from "expo-clipboard";
import * as Haptics from "expo-haptics";
import { router, useLocalSearchParams } from "expo-router";
import { ChevronLeft, MessageSquare } from "lucide-react-native";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ActivityIndicator, FlatList, Pressable, StyleSheet, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { phoneMessages, type PhoneMessage } from "../chat/phoneThread";
import { macLink, useLink } from "../link/app";
import { AgentLogo } from "../ui/AgentLogo";
import { EdgeFade } from "../ui/EdgeFade";
import { GlassSurface, squircle } from "../ui/Glass";
import { Markdown } from "../ui/Markdown";
import { Notice } from "../ui/Notice";
import { ChatSkeleton } from "../ui/Skeleton";
import { ChatWallpaper, useTextBacking } from "../ui/WallpaperLayers";
import { WorkRow } from "../ui/chat/Work";
import { agentLabel, alpha, cleanManagerName, useTheme, type } from "../ui/theme";
import { OnWallpaper, useWallpaperShown } from "../ui/wallpaper";

interface PastEntry {
  message: PhoneMessage;
  timestamp: string | null;
}

function formatTimestamp(at: Date | undefined, prev: Date | undefined): string | null {
  if (!at || Number.isNaN(at.getTime())) return null;
  if (prev && !Number.isNaN(prev.getTime()) && at.getTime() - prev.getTime() < 20 * 60_000) return null;
  const now = new Date();
  const time = at.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
  if (at.toDateString() === now.toDateString()) return `Today ${time}`;
  const yesterday = new Date(now);
  yesterday.setDate(now.getDate() - 1);
  if (at.toDateString() === yesterday.toDateString()) return `Yesterday ${time}`;
  return `${at.toLocaleDateString([], { month: "short", day: "numeric" })} ${time}`;
}

/**
 * Read-only viewer for a settled historical session fetched over the relay:
 * - Supports progressive scroll-to-top batch loading (`open_past_session` with `nextBefore`)
 * - Offers a 1-tap "Continue chat" action when `canContinue` is true, resuming it live on the Mac
 */
export default function PastSessionScreen() {
  const params = useLocalSearchParams<{
    workdeskId?: string;
    sessionKey?: string;
    title?: string;
    agent?: string;
    folderName?: string;
    canContinue?: string;
  }>();
  const workdeskId = String(params.workdeskId ?? "");
  const sessionKey = String(params.sessionKey ?? "");
  const title = cleanManagerName(String(params.title ?? "Settled chat"));
  const agent = String(params.agent ?? "claude");
  const folderName = String(params.folderName ?? "");
  const canContinue = params.canContinue === "1";

  const { c, dark } = useTheme();
  const insets = useSafeAreaInsets();
  const wallpaperShown = useWallpaperShown();
  const link = macLink();
  const macOnline = useLink((s) => s.macOnline);
  const cacheKey = `${workdeskId}|${sessionKey}`;
  const session = useLink((s) => s.pastSessions[cacheKey]);

  const [continuing, setContinuing] = useState(false);
  const [continueError, setContinueError] = useState<string | null>(null);
  const attemptedKeyRef = useRef<string | null>(null);

  useEffect(() => {
    if (!workdeskId || !sessionKey || !macOnline) return;
    if (session?.loaded || session?.loading || session?.error) return;
    if (attemptedKeyRef.current === cacheKey) return;
    attemptedKeyRef.current = cacheKey;
    link.openPastSession(workdeskId, sessionKey);
  }, [workdeskId, sessionKey, cacheKey, macOnline, session?.loaded, session?.loading, session?.error, link]);

  const retryOpen = useCallback(() => {
    if (!workdeskId || !sessionKey || !macOnline) return;
    void Haptics.selectionAsync();
    attemptedKeyRef.current = cacheKey;
    link.openPastSession(workdeskId, sessionKey);
  }, [workdeskId, sessionKey, cacheKey, macOnline, link]);

  const entries = useMemo<PastEntry[]>(() => {
    if (!session?.messages.length) return [];
    const msgs = phoneMessages({ messages: session.messages, pending: [], running: false });
    const ordered: PastEntry[] = msgs.map((m, i) => ({
      message: m,
      timestamp: formatTimestamp(m.createdAt, i > 0 ? msgs[i - 1].createdAt : undefined),
    }));
    return ordered.reverse();
  }, [session?.messages]);

  const loadOlder = useCallback(() => {
    if (!workdeskId || !sessionKey || !macOnline) return;
    if (!session?.hasMore || session.loadingOlder) return;
    link.openPastSession(workdeskId, sessionKey, { loadOlder: true });
  }, [workdeskId, sessionKey, macOnline, session?.hasMore, session?.loadingOlder, link]);

  const onContinue = useCallback(async () => {
    if (!canContinue || !macOnline || continuing || !workdeskId || !sessionKey) return;
    setContinuing(true);
    setContinueError(null);
    void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
    try {
      const thread = await link.continuePastSession(workdeskId, sessionKey);
      void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
      router.replace({ pathname: "/chat/[id]", params: { id: thread.terminalId } });
    } catch (e) {
      setContinueError(e instanceof Error ? e.message : "Couldn't continue this chat on your Mac.");
    } finally {
      setContinuing(false);
    }
  }, [canContinue, macOnline, continuing, workdeskId, sessionKey, link]);

  const headerTop = insets.top + 8;
  const headerClearance = headerTop + 62;
  const bottomBarHeight = Math.max(insets.bottom, 16) + 76;

  const keyExtractor = useCallback((item: PastEntry) => item.message.id, []);
  const renderItem = useCallback(
    ({ item }: { item: PastEntry }) => (
      <PastMessageRow
        entry={item}
        onCopy={(text) => {
          void Clipboard.setStringAsync(text);
          void Haptics.selectionAsync();
          link.showNotice("Copied to clipboard.");
        }}
      />
    ),
    [link],
  );

  return (
    <View style={[styles.screen, { backgroundColor: c.bg }]}>
      <ChatWallpaper />
      <OnWallpaper.Provider value={wallpaperShown}>
        {session?.loaded || entries.length > 0 ? (
          <FlatList
            data={entries}
            inverted
            keyExtractor={keyExtractor}
            renderItem={renderItem}
            style={{ flex: 1 }}
            contentContainerStyle={{
              paddingHorizontal: 16,
              paddingTop: bottomBarHeight + 12,
              paddingBottom: headerClearance + 12,
              gap: 14,
            }}
            onEndReachedThreshold={0.35}
            onEndReached={loadOlder}
            ListEmptyComponent={
              <View style={styles.emptyWrap}>
                <Text style={[styles.emptyText, { color: c.textMuted }]}>No messages recorded in this session.</Text>
              </View>
            }
            ListFooterComponent={
              session?.loadingOlder ? (
                <View style={styles.olderWrap}>
                  <ActivityIndicator size="small" color={c.textSecondary} />
                  <Text style={[styles.olderText, { color: c.textSecondary }]}>Loading earlier messages…</Text>
                </View>
              ) : session?.hasMore ? (
                <Pressable
                  disabled={!macOnline}
                  onPress={loadOlder}
                  accessibilityRole="button"
                  accessibilityLabel="Load earlier messages"
                  style={({ pressed }) => [styles.olderWrap, { opacity: !macOnline ? 0.45 : pressed ? 0.7 : 1 }]}
                >
                  <Text style={[styles.olderText, { color: c.textSecondary }]}>Load earlier messages</Text>
                </Pressable>
              ) : entries.length > 0 ? (
                <View style={styles.olderWrap}>
                  <Text style={[styles.olderText, { color: c.textMuted }]}>Beginning of conversation</Text>
                </View>
              ) : undefined
            }
          />
        ) : session?.error ? (
          <View style={[styles.emptyWrap, { paddingTop: headerClearance, gap: 12 }]}>
            <Text style={[styles.emptyText, { color: c.textSecondary }]}>{session.error}</Text>
            {macOnline && (
              <Pressable
                onPress={retryOpen}
                accessibilityRole="button"
                accessibilityLabel="Try again"
                style={({ pressed }) => [
                  styles.retryBtn,
                  squircle(14),
                  { backgroundColor: c.accentSoft, opacity: pressed ? 0.72 : 1 },
                ]}
              >
                <Text style={[styles.retryText, { color: c.text }]}>Try again</Text>
              </Pressable>
            )}
          </View>
        ) : session?.loading || (macOnline && !session?.loaded) ? (
          <ChatSkeleton topPadding={headerClearance} />
        ) : (
          <View style={[styles.emptyWrap, { paddingTop: headerClearance }]}>
            <Text style={[styles.emptyText, { color: c.textMuted }]}>Your Mac is away. Reconnect to read this history.</Text>
          </View>
        )}
      </OnWallpaper.Provider>

      {/* Top gradient scrim */}
      <View pointerEvents="none" style={[styles.topScrim, { height: insets.top + 92 }]}>
        <EdgeFade color={c.bg} direction="top" strength={wallpaperShown ? 0.88 : 1} />
      </View>

      {/* Floating header */}
      <View style={[styles.header, { paddingTop: headerTop }]} pointerEvents="box-none">
        <Pressable
          onPress={() => {
            void Haptics.selectionAsync();
            router.back();
          }}
          hitSlop={10}
          accessibilityRole="button"
          accessibilityLabel="Back"
        >
          <GlassSurface radius={22} shape="circle" effect="clear" interactive style={styles.backBtn}>
            <ChevronLeft size={21} color={c.text} />
          </GlassSurface>
        </Pressable>

        <GlassSurface radius={20} effect="regular" style={[styles.titlePill, { borderColor: c.borderSubtle }]}>
          <AgentLogo agent={agent} size={18} />
          <View style={{ flex: 1, minWidth: 0 }}>
            <Text style={[styles.titleText, { color: c.text }]} numberOfLines={1}>
              {title}
            </Text>
            <Text style={[styles.subText, { color: c.textSecondary }]} numberOfLines={1}>
              {[folderName || agentLabel(agent), "Settled"].filter(Boolean).join(" · ")}
            </Text>
          </View>
        </GlassSurface>

        <View style={{ width: 44 }} />
      </View>

      {/* Bottom continue / read-only bar */}
      <View style={[styles.bottomWrap, { paddingBottom: Math.max(insets.bottom, 14) }]} pointerEvents="box-none">
        <View pointerEvents="none" style={[styles.bottomScrim, { height: bottomBarHeight + 28 }]}>
          <EdgeFade color={c.bg} direction="bottom" strength={wallpaperShown ? 0.65 : 1} />
        </View>
        <Notice />
        <GlassSurface
          radius={22}
          effect="regular"
          style={[
            styles.footerCard,
            {
              borderColor: c.border,
              backgroundColor: alpha(c.surfaceElevated, dark ? 0.44 : 0.62),
            },
          ]}
        >
          <View style={{ flex: 1, gap: 2 }}>
            <Text style={[styles.footerTitle, { color: c.text }]}>Read-only history</Text>
            <Text style={[styles.footerSub, { color: continueError ? c.red : c.textSecondary }]} numberOfLines={2}>
              {continueError
                ? continueError
                : canContinue
                  ? macOnline
                    ? "Resume on your Mac to keep chatting."
                    : "Wake your Mac to continue this chat."
                  : agent === "kimi"
                    ? "Kimi history is read-only on iPhone."
                    : "This session's folder is no longer available."}
            </Text>
          </View>

          {canContinue && (
            <Pressable
              onPress={() => void onContinue()}
              disabled={!macOnline || continuing}
              accessibilityRole="button"
              accessibilityLabel="Continue chat"
              style={({ pressed }) => [
                styles.continueBtn,
                squircle(14),
                {
                  backgroundColor: macOnline ? c.accent : c.surfaceHover,
                  opacity: pressed ? 0.8 : 1,
                },
              ]}
            >
              {continuing ? (
                <ActivityIndicator size="small" color={c.accentForeground} />
              ) : (
                <>
                  <MessageSquare size={14} color={macOnline ? c.accentForeground : c.textMuted} />
                  <Text style={[styles.continueText, { color: macOnline ? c.accentForeground : c.textMuted }]}>
                    Continue chat
                  </Text>
                </>
              )}
            </Pressable>
          )}
        </GlassSurface>
      </View>
    </View>
  );
}

function PastMessageRow({
  entry,
  onCopy,
}: {
  entry: PastEntry;
  onCopy: (text: string) => void;
}) {
  const { c } = useTheme();
  const backing = useTextBacking();
  const { message, timestamp } = entry;
  const textContent = message.content
    .filter((p): p is Extract<PhoneMessage["content"][number], { type: "text" }> => p.type === "text")
    .map((p) => p.text)
    .join("\n\n");

  return (
    <View style={{ gap: 8 }}>
      {timestamp && (
        <View style={[styles.timestampWrap, backing]}>
          <Text style={[styles.timestamp, { color: backing ? c.textSecondary : c.textMuted }]}>{timestamp}</Text>
        </View>
      )}
      {message.role === "user" ? (
        <View style={styles.userWrap}>
          {textContent ? (
            <Pressable
              onLongPress={() => onCopy(textContent)}
              style={[
                styles.bubble,
                squircle(20),
                { borderBottomRightRadius: 7, backgroundColor: c.userBubble, borderColor: c.userBubbleBorder },
              ]}
            >
              <Text style={[styles.userText, { color: c.userBubbleText }]}>{textContent}</Text>
            </Pressable>
          ) : null}
        </View>
      ) : (
        <View style={[styles.assistantWrap, backing]}>
          {message.content.map((part, idx) => {
            if (part.type === "data-work") {
              return (
                <WorkRow
                  key={`w-${idx}`}
                  work={part.data}
                  terminalId=""
                />
              );
            }
            if (part.type === "text") {
              return (
                <Pressable key={`t-${idx}`} onLongPress={() => onCopy(part.text)}>
                  <Markdown text={part.text} />
                </Pressable>
              );
            }
            if (part.type === "data-note") {
              return (
                <Text key={`n-${idx}`} style={[styles.noteText, { color: c.textMuted }]}>
                  {part.data.text}
                </Text>
              );
            }
            if (part.type === "data-turn-note") {
              return (
                <Text key={`tn-${idx}`} style={[styles.noteText, { color: c.textMuted }]}>
                  {part.data.kind === "interrupted" ? "Stopped" : part.data.error || "Stopped with an error"}
                </Text>
              );
            }
            return null;
          })}
        </View>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1 },
  topScrim: { position: "absolute", top: 0, left: 0, right: 0, zIndex: 5 },
  header: {
    position: "absolute",
    top: 0,
    left: 0,
    right: 0,
    zIndex: 10,
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    paddingHorizontal: 14,
  },
  backBtn: { width: 44, height: 44, alignItems: "center", justifyContent: "center" },
  titlePill: {
    flex: 1,
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    paddingHorizontal: 14,
    paddingVertical: 8,
    borderWidth: StyleSheet.hairlineWidth,
  },
  titleText: { fontSize: 14.5, fontWeight: "600", letterSpacing: -0.2 },
  subText: { fontSize: 12 },
  bottomWrap: {
    position: "absolute",
    left: 0,
    right: 0,
    bottom: 0,
    zIndex: 10,
    paddingHorizontal: 14,
  },
  bottomScrim: { position: "absolute", left: 0, right: 0, bottom: 0 },
  footerCard: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    paddingHorizontal: 15,
    paddingVertical: 12,
    borderWidth: StyleSheet.hairlineWidth,
  },
  footerTitle: { fontSize: type.small, fontWeight: "600" },
  footerSub: { fontSize: 12, lineHeight: 16 },
  continueBtn: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    paddingHorizontal: 13,
    paddingVertical: 10,
  },
  continueText: { fontSize: 13.5, fontWeight: "600" },
  emptyWrap: { flex: 1, alignItems: "center", justifyContent: "center", paddingHorizontal: 28, paddingVertical: 40 },
  emptyText: { fontSize: type.small, textAlign: "center" },
  retryBtn: { paddingHorizontal: 16, paddingVertical: 9 },
  retryText: { fontSize: 13.5, fontWeight: "600" },
  olderWrap: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 8,
    paddingVertical: 12,
  },
  olderText: { fontSize: type.caption, fontWeight: "500" },
  timestampWrap: { alignSelf: "center", paddingHorizontal: 8, paddingVertical: 2, borderRadius: 8 },
  timestamp: { fontSize: 11.5, fontWeight: "500" },
  userWrap: { alignItems: "flex-end", gap: 6 },
  bubble: {
    maxWidth: "84%",
    paddingHorizontal: 14,
    paddingVertical: 10,
    borderWidth: StyleSheet.hairlineWidth,
  },
  userText: { fontSize: type.body, lineHeight: 22 },
  assistantWrap: { gap: 8, paddingHorizontal: 2 },
  noteText: { fontSize: 12.5, fontStyle: "italic" },
});
