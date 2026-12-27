import { BlurView } from "expo-blur";
import * as Clipboard from "expo-clipboard";
import * as Haptics from "expo-haptics";
import { Check, Copy, CornerUpLeft, Share2, X } from "lucide-react-native";
import { useEffect, useMemo, useState } from "react";
import Animated, { FadeIn, FadeOut } from "react-native-reanimated";
import { Modal, Pressable, ScrollView, Share, StyleSheet, Text, TextInput, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { CHAT_REACTIONS, REACTION_MEANING, type ChatReactionEmoji } from "../../../../../shared/chat-reactions";
import { plainRich, richText, type RichRun } from "../../chat/richText";
import { GlassSurface, squircle } from "../Glass";
import { type, useTheme } from "../theme";

export interface FocusedMessage {
  role: "user" | "assistant";
  text: string;
  /** A finished reply the person can react to. */
  messageId?: string;
  reaction?: ChatReactionEmoji;
}

/**
 * Claude Duet-style long-press focus overlay:
 * - Blurs the chat backdrop and elevates the held message card
 * - Renders the text inside a read-only multiline `<TextInput editable={false} />`
 *   so iOS provides native draggable blue handles for partial word/sentence selection
 *   right via JS OTA (zero native rebuild). A reply's markdown is shown as nested
 *   styled `Text` runs (headings, bold, italic, code, link labels) with no symbols,
 *   and every action reads the same clean `plainText` the runs spell, so a selection's
 *   offsets slice exactly what's on screen
 * - Selecting something swaps the card's hint for a `Copy | Quote` pill that acts on
 *   just that part. It takes the place of the system callout, which can't offer Quote
 * - Monochrome action menu: Reply · Copy full message · Share
 * - Four light reactions above it on a finished reply; tapping the one already there takes it back
 */
export function MessageFocusOverlay({
  message,
  onClose,
  onQuote,
  onReact,
}: {
  message: FocusedMessage | null;
  onClose: () => void;
  onQuote: (quotedText: string) => void;
  onReact?: (emoji: ChatReactionEmoji | null) => void;
}) {
  const { c, dark } = useTheme();
  const insets = useSafeAreaInsets();
  const [copied, setCopied] = useState<"part" | "all" | null>(null);
  const [range, setRange] = useState({ start: 0, end: 0 });

  useEffect(() => {
    setCopied(null);
    setRange({ start: 0, end: 0 });
  }, [message]);

  // Leaves "Copied" up long enough to read, and never closes a message opened since.
  useEffect(() => {
    if (!copied) return;
    const t = setTimeout(onClose, 420);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [copied]);

  // What the person typed stays as typed; an agent's markdown is shown clean.
  const rich = useMemo(
    () => (!message ? null : message.role === "user" ? plainRich(message.text) : richText(message.text)),
    [message],
  );

  if (!message || !rich) return null;

  const plain = rich.plainText;
  const selected = range.end > range.start ? plain.slice(range.start, range.end).trim() : "";
  const mine = message.role === "user";
  const cardText = mine ? c.userBubbleText : c.text;

  const handleCopy = (what: "part" | "all") => {
    void Clipboard.setStringAsync(what === "part" ? selected : plain);
    void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
    setCopied(what);
  };

  const handleQuote = () => {
    void Haptics.selectionAsync();
    onQuote(selected || plain.trim());
    onClose();
  };

  const handleShare = () => {
    void Haptics.selectionAsync();
    void Share.share({ message: plain }).catch(() => {});
  };

  return (
    <Modal visible transparent animationType="fade" onRequestClose={onClose}>
      <View style={styles.root}>
        <BlurView intensity={dark ? 44 : 58} tint={dark ? "dark" : "light"} style={StyleSheet.absoluteFill} />
        <View
          pointerEvents="none"
          style={[StyleSheet.absoluteFill, { backgroundColor: dark ? "rgba(0,0,0,0.52)" : "rgba(0,0,0,0.22)" }]}
        />
        <Pressable style={StyleSheet.absoluteFill} onPress={onClose} accessibilityLabel="Close focus view" />

        <View
          style={[
            styles.content,
            {
              paddingTop: insets.top + 24,
              paddingBottom: Math.max(insets.bottom, 22),
            },
          ]}
          pointerEvents="box-none"
        >
          <Pressable
            onPress={onClose}
            hitSlop={10}
            style={({ pressed }) => [styles.close, { opacity: pressed ? 0.72 : 1 }]}
            accessibilityRole="button"
            accessibilityLabel="Close"
          >
            <GlassSurface radius={19} shape="circle" effect="clear" interactive style={styles.closeBtn}>
              <X size={17} color={c.text} strokeWidth={2.1} />
            </GlassSurface>
          </Pressable>

          {/* Elevated message card with true iOS UITextView partial selection */}
          <View
            style={[
              styles.card,
              squircle(22),
              {
                backgroundColor:
                  mine
                    ? c.userBubble
                    : dark
                      ? "#17171b"
                      : "#ffffff",
                borderColor: c.border,
              },
            ]}
          >
            <ScrollView style={styles.cardScroll} showsVerticalScrollIndicator>
              <TextInput
                editable={false}
                multiline
                scrollEnabled={false}
                contextMenuHidden
                onSelectionChange={(e) => setRange(e.nativeEvent.selection)}
                style={[styles.selectableText, { color: cardText }]}
                accessibilityHint="Select part of the text to quote or copy only that"
              >
                {rich.runs.map((run, i) => (
                  <Text key={i} style={runStyle(run, c, mine, cardText)}>
                    {run.text}
                  </Text>
                ))}
              </TextInput>
            </ScrollView>

            {/* One fixed-height strip: the hint, or the actions for what's selected. The card never jumps. */}
            <View style={[styles.cardFoot, { borderTopColor: mine ? "rgba(255,255,255,0.12)" : c.borderSubtle }]}>
              {selected ? (
                <Animated.View
                  key="actions"
                  entering={FadeIn.duration(130)}
                  exiting={FadeOut.duration(90)}
                  style={[
                    styles.selPill,
                    squircle(17),
                    { backgroundColor: mine ? "#ffffff" : c.accent },
                  ]}
                >
                  <Pressable
                    onPress={() => handleCopy("part")}
                    hitSlop={{ top: 8, bottom: 8, left: 8 }}
                    style={({ pressed }) => [styles.selBtn, { opacity: pressed ? 0.6 : 1 }]}
                    accessibilityRole="button"
                    accessibilityLabel="Copy selection"
                  >
                    <Text style={[styles.selText, { color: mine ? "#09090b" : c.accentForeground }]}>
                      {copied === "part" ? "Copied" : "Copy"}
                    </Text>
                  </Pressable>
                  <View style={[styles.selSep, { backgroundColor: mine ? "#09090b" : c.accentForeground }]} />
                  <Pressable
                    onPress={handleQuote}
                    hitSlop={{ top: 8, bottom: 8, right: 8 }}
                    style={({ pressed }) => [styles.selBtn, { opacity: pressed ? 0.6 : 1 }]}
                    accessibilityRole="button"
                    accessibilityLabel="Quote selection"
                  >
                    <Text style={[styles.selText, { color: mine ? "#09090b" : c.accentForeground }]}>Quote</Text>
                  </Pressable>
                </Animated.View>
              ) : (
                <Animated.Text
                  key="hint"
                  entering={FadeIn.duration(130)}
                  style={[styles.hint, { color: mine ? "rgba(255,255,255,0.58)" : c.textMuted }]}
                >
                  Hold a word to select part of it
                </Animated.Text>
              )}
            </View>
          </View>

          {onReact && (
            <GlassSurface radius={22} style={[styles.reactions, { borderColor: c.border }]}>
              {CHAT_REACTIONS.map((emoji) => {
                const on = message.reaction === emoji;
                return (
                  <Pressable
                    key={emoji}
                    onPress={() => {
                      void Haptics.selectionAsync();
                      onReact(on ? null : emoji);
                      onClose();
                    }}
                    style={({ pressed }) => [styles.reactionBtn, { backgroundColor: on ? c.accentSoft : "transparent", opacity: pressed ? 0.6 : 1 }]}
                    accessibilityRole="button"
                    accessibilityState={{ selected: on }}
                    accessibilityLabel={`React: ${REACTION_MEANING[emoji]}`}
                  >
                    <Text style={styles.reactionText}>{emoji}</Text>
                  </Pressable>
                );
              })}
            </GlassSurface>
          )}

          {/* Crisp Monochrome Action Menu */}
          <GlassSurface radius={20} style={[styles.menu, { borderColor: c.border }]}>
            <Pressable
              onPress={handleQuote}
              style={({ pressed }) => [styles.menuRow, { opacity: pressed ? 0.68 : 1 }]}
              accessibilityRole="button"
            >
              <CornerUpLeft size={16} color={c.text} strokeWidth={2} />
              <Text style={[styles.menuLabel, { color: c.text }]}>
                {selected ? "Reply to selection" : "Reply"}
              </Text>
            </Pressable>

            <View style={[styles.sep, { backgroundColor: c.borderSubtle }]} />

            <Pressable
              onPress={() => handleCopy("all")}
              style={({ pressed }) => [styles.menuRow, { opacity: pressed ? 0.68 : 1 }]}
              accessibilityRole="button"
            >
              {copied === "all" ? (
                <Check size={16} color={c.text} strokeWidth={2.4} />
              ) : (
                <Copy size={16} color={c.text} strokeWidth={2} />
              )}
              <Text style={[styles.menuLabel, { color: c.text }]}>
                {copied === "all" ? "Copied" : "Copy full message"}
              </Text>
            </Pressable>

            <View style={[styles.sep, { backgroundColor: c.borderSubtle }]} />

            <Pressable
              onPress={handleShare}
              style={({ pressed }) => [styles.menuRow, { opacity: pressed ? 0.68 : 1 }]}
              accessibilityRole="button"
            >
              <Share2 size={16} color={c.text} strokeWidth={2} />
              <Text style={[styles.menuLabel, { color: c.text }]}>Share</Text>
            </Pressable>
          </GlassSurface>
        </View>
      </View>
    </Modal>
  );
}

const HEADING_SIZE = { 1: 21, 2: 19, 3: 17.5 } as const;

function runStyle(run: RichRun, c: ReturnType<typeof useTheme>["c"], mine: boolean, cardText: string) {
  const s = run.style;
  const decoration =
    s.strike && s.link
      ? ("underline line-through" as const)
      : s.strike
        ? ("line-through" as const)
        : s.link
          ? ("underline" as const)
          : undefined;
  return {
    color: s.quote && !mine ? c.textSecondary : cardText,
    ...(s.heading ? { fontSize: HEADING_SIZE[s.heading], letterSpacing: -0.3 } : null),
    ...(s.bold ? { fontWeight: "700" as const } : null),
    ...(s.italic ? { fontStyle: "italic" as const } : null),
    ...(decoration ? { textDecorationLine: decoration } : null),
    ...(s.code
      ? { fontFamily: type.mono, fontSize: s.block ? 13.5 : 14.5, ...(mine ? null : { backgroundColor: c.codeBg }) }
      : null),
  };
}

const styles = StyleSheet.create({
  root: { flex: 1 },
  content: {
    flex: 1,
    justifyContent: "center",
    paddingHorizontal: 18,
    gap: 12,
  },
  close: { alignSelf: "flex-end" },
  closeBtn: { width: 38, height: 38, alignItems: "center", justifyContent: "center" },
  card: {
    borderWidth: StyleSheet.hairlineWidth,
    paddingHorizontal: 16,
    paddingTop: 15,
    maxHeight: "60%",
    shadowColor: "#000",
    shadowOpacity: 0.3,
    shadowRadius: 20,
    shadowOffset: { width: 0, height: 10 },
  },
  cardScroll: { flexGrow: 0, flexShrink: 1 },
  cardFoot: {
    height: 50,
    marginTop: 12,
    alignItems: "center",
    justifyContent: "center",
    borderTopWidth: StyleSheet.hairlineWidth,
  },
  hint: { fontSize: type.caption, fontWeight: "500" },
  selPill: { flexDirection: "row", alignItems: "center", height: 34 },
  selBtn: { height: 34, paddingHorizontal: 17, justifyContent: "center" },
  selText: { fontSize: 13.5, fontWeight: "600", letterSpacing: -0.1 },
  selSep: { width: StyleSheet.hairlineWidth, height: 16, opacity: 0.35 },
  selectableText: {
    fontSize: type.body,
    lineHeight: 23,
    padding: 0,
  },
  reactions: { alignSelf: "flex-start", flexDirection: "row", padding: 4, gap: 2, borderWidth: StyleSheet.hairlineWidth },
  reactionBtn: { width: 44, height: 44, borderRadius: 22, alignItems: "center", justifyContent: "center" },
  reactionText: { fontSize: 22 },
  menu: {
    alignSelf: "flex-start",
    minWidth: 216,
    paddingVertical: 4,
    borderWidth: StyleSheet.hairlineWidth,
  },
  menuRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 11,
    paddingHorizontal: 15,
    paddingVertical: 12,
  },
  menuLabel: { fontSize: 15, fontWeight: "600", letterSpacing: -0.15 },
  sep: { height: StyleSheet.hairlineWidth, marginHorizontal: 12 },
});
