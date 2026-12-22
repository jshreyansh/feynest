import * as Clipboard from "expo-clipboard";
import * as Haptics from "expo-haptics";
import { Check, Copy, X } from "lucide-react-native";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Modal,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
  type LayoutChangeEvent,
  type ScrollViewInstance,
  type NativeScrollEvent,
  type NativeSyntheticEvent,
} from "react-native";
import Animated, { useAnimatedStyle, useSharedValue } from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { GlassSurface, squircle } from "../Glass";
import { Markdown, markdownSections } from "../Markdown";
import { alpha, useTheme } from "../theme";

/** Roughly 230 words a minute, the way reading apps count it. */
function readingTime(text: string): string {
  const words = text.trim().split(/\s+/).filter(Boolean).length;
  const min = Math.max(1, Math.round(words / 230));
  return `${min} min read`;
}

/**
 * A long reply, opened for reading: full screen, roomier type, selectable text, a hairline
 * progress bar, and a chip for each heading that jumps straight to it. The chip for the
 * section you're in follows along as you scroll.
 */
export function ReaderSheet({
  text,
  title,
  visible,
  onClose,
}: {
  text: string;
  title: string;
  visible: boolean;
  onClose: () => void;
}) {
  const { c, dark } = useTheme();
  const insets = useSafeAreaInsets();
  const sections = useMemo(() => markdownSections(text), [text]);
  const headed = useMemo(() => sections.filter((s) => s.heading), [sections]);
  const offsets = useRef<number[]>([]);
  const scrollRef = useRef<ScrollViewInstance | null>(null);
  const chipsRef = useRef<ScrollViewInstance | null>(null);
  const chipX = useRef<number[]>([]);
  const [current, setCurrent] = useState(0);
  const [copied, setCopied] = useState(false);
  const progress = useSharedValue(0);

  useEffect(() => {
    if (!visible) return;
    offsets.current = [];
    chipX.current = [];
    setCurrent(0);
    setCopied(false);
    progress.value = 0;
  }, [visible, text, progress]);

  const onSectionLayout = useCallback(
    (i: number) => (e: LayoutChangeEvent) => {
      offsets.current[i] = e.nativeEvent.layout.y;
    },
    [],
  );

  const jumpTo = useCallback(
    (sectionIndex: number) => {
      void Haptics.selectionAsync();
      const y = offsets.current[sectionIndex] ?? 0;
      scrollRef.current?.scrollTo({ y: Math.max(0, y - 8), animated: true });
    },
    [],
  );

  const onScroll = useCallback(
    (e: NativeSyntheticEvent<NativeScrollEvent>) => {
      const { contentOffset, contentSize, layoutMeasurement } = e.nativeEvent;
      const max = Math.max(1, contentSize.height - layoutMeasurement.height);
      progress.value = Math.min(1, Math.max(0, contentOffset.y / max));
      // The section whose heading is at or above the top third is the one being read.
      const probe = contentOffset.y + layoutMeasurement.height * 0.28;
      let at = 0;
      sections.forEach((s, i) => {
        if (s.heading && (offsets.current[i] ?? Infinity) <= probe) at = headed.indexOf(s);
      });
      if (at !== current && at >= 0) {
        setCurrent(at);
        const x = chipX.current[at];
        if (x != null) chipsRef.current?.scrollTo({ x: Math.max(0, x - 24), animated: true });
      }
    },
    [current, headed, progress, sections],
  );

  const barStyle = useAnimatedStyle(() => ({ width: `${progress.value * 100}%` }));

  const onCopy = () => {
    void Clipboard.setStringAsync(text);
    void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
    setCopied(true);
    setTimeout(() => setCopied(false), 1600);
  };

  if (!visible) return null;

  return (
    <Modal visible animationType="slide" presentationStyle="pageSheet" onRequestClose={onClose}>
      <View style={[styles.sheet, { backgroundColor: c.bg }]}>
        <View style={styles.grabberWrap}>
          <View style={[styles.grabber, { backgroundColor: c.textFaint }]} />
        </View>

        <View style={styles.head}>
          <View style={{ flex: 1, gap: 2 }}>
            <Text style={[styles.kicker, { color: c.textMuted }]}>READER · {readingTime(text).toUpperCase()}</Text>
            <Text style={[styles.title, { color: c.text }]} numberOfLines={1}>
              {title}
            </Text>
          </View>
          <Pressable
            onPress={onCopy}
            hitSlop={8}
            style={({ pressed }) => [styles.copy, squircle(12), { backgroundColor: dark ? "rgba(255,255,255,0.08)" : "rgba(0,0,0,0.06)", opacity: pressed ? 0.7 : 1 }]}
            accessibilityRole="button"
            accessibilityLabel="Copy the whole reply"
          >
            {copied ? <Check size={13} color={c.green} /> : <Copy size={13} color={c.textSecondary} />}
            <Text style={[styles.copyText, { color: copied ? c.green : c.text }]}>{copied ? "Copied" : "Copy"}</Text>
          </Pressable>
          <Pressable
            onPress={() => {
              void Haptics.selectionAsync();
              onClose();
            }}
            hitSlop={10}
            accessibilityLabel="Close reader"
            style={({ pressed }) => ({ opacity: pressed ? 0.78 : 1 })}
          >
            <GlassSurface radius={18} interactive style={styles.close}>
              <X size={17} color={c.text} />
            </GlassSurface>
          </Pressable>
        </View>

        {headed.length >= 2 && (
          <ScrollView
            ref={chipsRef}
            horizontal
            showsHorizontalScrollIndicator={false}
            contentContainerStyle={styles.chips}
            style={styles.chipsBar}
          >
            {headed.map((s, i) => {
              const on = i === current;
              return (
                <Pressable
                  key={`${i}-${s.heading}`}
                  onLayout={(e) => {
                    chipX.current[i] = e.nativeEvent.layout.x;
                  }}
                  onPress={() => jumpTo(sections.indexOf(s))}
                  style={({ pressed }) => [
                    styles.chip,
                    squircle(11),
                    {
                      backgroundColor: on ? c.accent : alpha(c.text, dark ? 0.08 : 0.055),
                      opacity: pressed ? 0.72 : 1,
                    },
                  ]}
                  accessibilityRole="button"
                  accessibilityState={{ selected: on }}
                  accessibilityLabel={`Jump to ${s.heading}`}
                >
                  <Text style={[styles.chipNum, { color: on ? c.accentForeground : c.textMuted }]}>§{i + 1}</Text>
                  <Text style={[styles.chipText, { color: on ? c.accentForeground : c.textSecondary }]} numberOfLines={1}>
                    {s.heading}
                  </Text>
                </Pressable>
              );
            })}
          </ScrollView>
        )}

        <View style={[styles.track, { backgroundColor: c.borderSubtle }]}>
          <Animated.View style={[styles.bar, { backgroundColor: c.textSecondary }, barStyle]} />
        </View>

        <ScrollView
          ref={scrollRef}
          onScroll={onScroll}
          scrollEventThrottle={32}
          contentContainerStyle={[styles.body, { paddingBottom: insets.bottom + 48 }]}
        >
          {sections.map((s, i) => (
            <View key={i} onLayout={onSectionLayout(i)}>
              <Markdown text={s.text} variant="reader" foldCode={false} />
            </View>
          ))}
        </ScrollView>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  sheet: { flex: 1 },
  grabberWrap: { alignItems: "center", paddingTop: 8, paddingBottom: 2 },
  grabber: { width: 36, height: 4, borderRadius: 2 },
  head: { flexDirection: "row", alignItems: "center", gap: 10, paddingHorizontal: 18, paddingTop: 10, paddingBottom: 12 },
  kicker: { fontSize: 10.5, fontWeight: "700", letterSpacing: 0.8 },
  title: { fontSize: 17, fontWeight: "600", letterSpacing: -0.25 },
  copy: { flexDirection: "row", alignItems: "center", gap: 5, paddingHorizontal: 10, paddingVertical: 7 },
  copyText: { fontSize: 12.5, fontWeight: "600" },
  close: { width: 36, height: 36, alignItems: "center", justifyContent: "center" },
  chipsBar: { flexGrow: 0 },
  chips: { flexDirection: "row", gap: 6, paddingHorizontal: 18, paddingBottom: 10 },
  chip: { flexDirection: "row", alignItems: "center", gap: 6, paddingHorizontal: 10, paddingVertical: 6, maxWidth: 220 },
  chipNum: { fontSize: 11, fontWeight: "700", fontVariant: ["tabular-nums"] },
  chipText: { fontSize: 12.5, fontWeight: "600", flexShrink: 1 },
  track: { height: StyleSheet.hairlineWidth * 2, marginHorizontal: 0, overflow: "hidden" },
  bar: { height: "100%" },
  body: { paddingHorizontal: 22, paddingTop: 18, maxWidth: 720, alignSelf: "center", width: "100%" },
});
