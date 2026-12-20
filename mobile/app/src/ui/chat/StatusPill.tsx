import { ChevronRight } from "lucide-react-native";
import { useEffect, useState } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import Animated, { FadeIn, FadeOut } from "react-native-reanimated";
import { elapsed, type LiveStatus } from "../../chat/phoneThread";
import { WorkingMark } from "../Pulse";
import { type, useTheme } from "../theme";

/**
 * The live line at the top while the manager works, the way Claude's apps
 * show it: what it's doing now ("Running a command"), how long the turn has
 * taken, and the plan step it's on. Tap it for the steps so far.
 */
export function StatusPill({ status, onPress }: { status: LiveStatus; onPress?: () => void }) {
  const { c } = useTheme();
  const now = useNow(status.startedAt !== null);
  const time = status.startedAt !== null ? elapsed(now - status.startedAt) : null;
  const tint = status.waiting ? c.amber : c.textSecondary;
  return (
    <Animated.View entering={FadeIn.duration(180)} exiting={FadeOut.duration(180)} style={styles.wrap}>
      <Pressable
        onPress={onPress}
        disabled={!onPress}
        style={[styles.pill, { backgroundColor: status.waiting ? c.amberSoft : c.surface, borderColor: c.border }]}
        accessibilityRole="button"
        accessibilityLabel={[status.label, time, status.step?.text].filter(Boolean).join(", ")}
      >
        {status.waiting ? <View style={[styles.dot, { backgroundColor: c.amber }]} /> : <WorkingMark color={c.textSecondary} size={5} />}
        <Text style={[styles.label, { color: status.waiting ? c.amber : c.text }]} numberOfLines={1}>
          {status.label}
        </Text>
        {time && <Text style={[styles.meta, { color: tint }]}>{time}</Text>}
        {onPress && <ChevronRight size={14} color={c.textMuted} />}
      </Pressable>
      {status.step && (
        <Text style={[styles.step, { color: c.textMuted }]} numberOfLines={1}>
          Step {status.step.n} of {status.step.of}: {status.step.text}
        </Text>
      )}
    </Animated.View>
  );
}

/** The clock, ticking once a second while it's shown. */
function useNow(on: boolean): number {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    if (!on) return;
    setNow(Date.now());
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [on]);
  return now;
}

const styles = StyleSheet.create({
  wrap: { alignItems: "center", gap: 4, paddingTop: 6, paddingBottom: 4 },
  pill: { flexDirection: "row", alignItems: "center", gap: 8, paddingHorizontal: 12, paddingVertical: 7, borderRadius: 999, borderWidth: StyleSheet.hairlineWidth, maxWidth: "92%" },
  dot: { width: 7, height: 7, borderRadius: 4 },
  label: { fontSize: type.small, fontWeight: "500", flexShrink: 1 },
  meta: { fontSize: type.caption, fontVariant: ["tabular-nums"] },
  step: { fontSize: type.caption, maxWidth: "88%" },
});
