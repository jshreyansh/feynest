import { BlurView } from "expo-blur";
import * as Clipboard from "expo-clipboard";
import * as Haptics from "expo-haptics";
import { Check, Copy, CornerUpLeft, Share2, X } from "lucide-react-native";
import { useEffect, useState } from "react";
import { Modal, Pressable, ScrollView, Share, StyleSheet, Text, TextInput, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { GlassSurface, squircle } from "../Glass";
import { type, useTheme } from "../theme";

export interface FocusedMessage {
  role: "user" | "assistant";
  text: string;
}

/**
 * Claude Duet-style long-press focus overlay:
 * - Blurs the chat backdrop and elevates the held message card
 * - Renders the text inside a read-only multiline `<TextInput editable={false} />`
 *   so iOS provides native draggable blue handles for partial word/sentence selection
 *   right via JS OTA (zero native rebuild)
 * - Monochrome action menu: Reply / Quote · Copy · Share (zero emoji reactions)
 */
export function MessageFocusOverlay({
  message,
  onClose,
  onQuote,
}: {
  message: FocusedMessage | null;
  onClose: () => void;
  onQuote: (quotedText: string) => void;
}) {
  const { c, dark } = useTheme();
  const insets = useSafeAreaInsets();
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    setCopied(false);
  }, [message]);

  if (!message) return null;

  const handleCopy = () => {
    void Clipboard.setStringAsync(message.text);
    void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
    setCopied(true);
    setTimeout(() => {
      setCopied(false);
      onClose();
    }, 340);
  };

  const handleQuote = () => {
    void Haptics.selectionAsync();
    const firstLines = message.text.trim().split("\n").slice(0, 3).join("\n").slice(0, 220);
    onQuote(firstLines);
    onClose();
  };

  const handleShare = () => {
    void Haptics.selectionAsync();
    void Share.share({ message: message.text }).catch(() => {});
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
          {/* Hint + Close pill */}
          <View style={styles.topRow}>
            <Text style={[styles.hint, { color: dark ? "rgba(255,255,255,0.72)" : "rgba(0,0,0,0.68)" }]}>
              Drag to select part of the message
            </Text>
            <Pressable
              onPress={onClose}
              hitSlop={10}
              style={({ pressed }) => ({ opacity: pressed ? 0.72 : 1 })}
              accessibilityLabel="Close"
            >
              <GlassSurface radius={17} style={styles.closeBtn}>
                <X size={16} color={c.text} />
              </GlassSurface>
            </Pressable>
          </View>

          {/* Elevated message card with true iOS UITextView partial selection */}
          <View
            style={[
              styles.card,
              squircle(22),
              {
                backgroundColor:
                  message.role === "user"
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
                value={message.text}
                editable={false}
                multiline
                scrollEnabled={false}
                selectTextOnFocus={false}
                style={[
                  styles.selectableText,
                  { color: message.role === "user" ? c.userBubbleText : c.text },
                ]}
              />
            </ScrollView>
          </View>

          {/* Crisp Monochrome Action Menu (zero emoji reactions) */}
          <GlassSurface radius={20} style={[styles.menu, { borderColor: c.border }]}>
            <Pressable
              onPress={handleQuote}
              style={({ pressed }) => [styles.menuRow, { opacity: pressed ? 0.68 : 1 }]}
              accessibilityRole="button"
            >
              <CornerUpLeft size={16} color={c.text} strokeWidth={2} />
              <Text style={[styles.menuLabel, { color: c.text }]}>Reply / Quote</Text>
            </Pressable>

            <View style={[styles.sep, { backgroundColor: c.borderSubtle }]} />

            <Pressable
              onPress={handleCopy}
              style={({ pressed }) => [styles.menuRow, { opacity: pressed ? 0.68 : 1 }]}
              accessibilityRole="button"
            >
              {copied ? <Check size={16} color={c.green} strokeWidth={2.4} /> : <Copy size={16} color={c.text} strokeWidth={2} />}
              <Text style={[styles.menuLabel, { color: copied ? c.green : c.text }]}>
                {copied ? "Copied" : "Copy"}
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

const styles = StyleSheet.create({
  root: { flex: 1 },
  content: {
    flex: 1,
    justifyContent: "center",
    paddingHorizontal: 18,
    gap: 12,
  },
  topRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingHorizontal: 4,
  },
  hint: { fontSize: 12.5, fontWeight: "600" },
  closeBtn: { width: 34, height: 34, alignItems: "center", justifyContent: "center" },
  card: {
    borderWidth: StyleSheet.hairlineWidth,
    paddingHorizontal: 16,
    paddingVertical: 14,
    maxHeight: "56%",
    shadowColor: "#000",
    shadowOpacity: 0.3,
    shadowRadius: 20,
    shadowOffset: { width: 0, height: 10 },
  },
  cardScroll: { maxHeight: 360 },
  selectableText: {
    fontSize: type.body,
    lineHeight: 23,
    padding: 0,
  },
  menu: {
    alignSelf: "flex-start",
    minWidth: 204,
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
