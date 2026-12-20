import { useEffect } from "react";
import { StyleSheet, View, type DimensionValue, type StyleProp, type ViewStyle } from "react-native";
import Animated, {
  Easing,
  useAnimatedStyle,
  useSharedValue,
  withDelay,
  withRepeat,
  withSequence,
  withTiming,
} from "react-native-reanimated";
import { squircle } from "./Glass";
import { useTheme } from "./theme";

/**
 * Smooth Apple-style squircle shimmer skeleton primitive.
 * Replaces blank screens and plain "Loading..." text everywhere in the app.
 */
export function ShimmerBox({
  width = "100%",
  height = 14,
  radius = 10,
  delay = 0,
  style,
}: {
  width?: DimensionValue;
  height?: number;
  radius?: number;
  delay?: number;
  style?: StyleProp<ViewStyle>;
}) {
  const { dark } = useTheme();
  const pulse = useSharedValue(0.36);

  useEffect(() => {
    pulse.value = withDelay(
      delay,
      withRepeat(
        withSequence(
          withTiming(0.84, { duration: 780, easing: Easing.inOut(Easing.ease) }),
          withTiming(0.34, { duration: 780, easing: Easing.inOut(Easing.ease) }),
        ),
        -1,
        false,
      ),
    );
  }, [delay, pulse]);

  const anim = useAnimatedStyle(() => ({ opacity: pulse.value }));
  const fill = dark ? "rgba(255, 255, 255, 0.085)" : "rgba(28, 25, 23, 0.075)";

  return <Animated.View style={[{ width, height, backgroundColor: fill }, squircle(radius), anim, style]} />;
}

/** Realistic chat conversation shimmer skeleton while a thread first hydrates. */
export function ChatSkeleton({ topPadding = 100 }: { topPadding?: number }) {
  const { c } = useTheme();
  return (
    <View style={[styles.chatWrap, { paddingTop: topPadding }]} accessibilityLabel="Loading conversation">
      {/* Timestamp divider */}
      <View style={styles.center}>
        <ShimmerBox width={94} height={11} radius={6} delay={0} />
      </View>

      {/* Right-aligned user bubble */}
      <View style={styles.userAlign}>
        <View style={[styles.userCard, squircle(20), { backgroundColor: c.surface, borderColor: c.borderSubtle }]}>
          <ShimmerBox width="86%" height={13} radius={6} delay={40} />
          <ShimmerBox width="54%" height={13} radius={6} delay={90} />
        </View>
      </View>

      {/* Assistant multi-line reply + tool step card */}
      <View style={styles.assistantBlock}>
        <View style={[styles.toolCard, squircle(16), { backgroundColor: c.surface, borderColor: c.borderSubtle }]}>
          <ShimmerBox width={20} height={20} radius={7} delay={80} />
          <ShimmerBox width="52%" height={12} radius={6} delay={120} />
        </View>
        <ShimmerBox width="94%" height={13} radius={6} delay={140} />
        <ShimmerBox width="88%" height={13} radius={6} delay={180} />
        <ShimmerBox width="64%" height={13} radius={6} delay={220} />
      </View>

      {/* Second turn */}
      <View style={styles.userAlign}>
        <View style={[styles.userCardShort, squircle(20), { backgroundColor: c.surface, borderColor: c.borderSubtle }]}>
          <ShimmerBox width="78%" height={13} radius={6} delay={240} />
        </View>
      </View>

      <View style={styles.assistantBlock}>
        <ShimmerBox width="91%" height={13} radius={6} delay={280} />
        <ShimmerBox width="76%" height={13} radius={6} delay={320} />
      </View>
    </View>
  );
}

/** Drawer skeleton while workdesks & threads are first connecting. */
export function DrawerSkeleton() {
  const { c } = useTheme();
  return (
    <View style={styles.drawerWrap} accessibilityLabel="Loading workdesks">
      {/* Manager hero card skeleton */}
      <View style={[styles.heroSkeleton, squircle(22), { backgroundColor: c.surface, borderColor: c.borderSubtle }]}>
        <ShimmerBox width={42} height={42} radius={14} delay={0} />
        <View style={{ flex: 1, gap: 8 }}>
          <ShimmerBox width="66%" height={14} radius={6} delay={60} />
          <ShimmerBox width="88%" height={11} radius={6} delay={120} />
        </View>
      </View>

      {/* Quick access 3-tile row */}
      <View style={styles.row3}>
        <ShimmerBox width="31%" height={60} radius={18} delay={100} />
        <ShimmerBox width="31%" height={60} radius={18} delay={160} />
        <ShimmerBox width="31%" height={60} radius={18} delay={220} />
      </View>

      {/* Section label */}
      <ShimmerBox width={82} height={10} radius={5} delay={180} style={{ marginTop: 6 }} />

      {/* Thread rows */}
      {[0, 1, 2].map((i) => (
        <View key={i} style={[styles.threadSkeleton, squircle(18), { backgroundColor: c.surface, borderColor: c.borderSubtle }]}>
          <ShimmerBox width={34} height={34} radius={11} delay={180 + i * 70} />
          <View style={{ flex: 1, gap: 7 }}>
            <ShimmerBox width={i === 1 ? "58%" : "72%"} height={13} radius={6} delay={210 + i * 70} />
            <ShimmerBox width="44%" height={11} radius={5} delay={240 + i * 70} />
          </View>
        </View>
      ))}
    </View>
  );
}

/** Tasks board skeleton with filter pills + squircle task cards. */
export function TasksSkeleton() {
  const { c } = useTheme();
  return (
    <View style={styles.listWrap} accessibilityLabel="Loading tasks">
      <View style={styles.pillsRow}>
        <ShimmerBox width={62} height={30} radius={14} delay={0} />
        <ShimmerBox width={84} height={30} radius={14} delay={60} />
        <ShimmerBox width={74} height={30} radius={14} delay={120} />
      </View>
      {[0, 1, 2, 3].map((i) => (
        <View key={i} style={[styles.taskCard, squircle(20), { backgroundColor: c.surface, borderColor: c.borderSubtle }]}>
          <View style={styles.rowBetween}>
            <ShimmerBox width={54} height={18} radius={7} delay={i * 70} />
            <ShimmerBox width={68} height={18} radius={9} delay={i * 70 + 40} />
          </View>
          <ShimmerBox width="86%" height={15} radius={6} delay={i * 70 + 80} />
          <ShimmerBox width="52%" height={11} radius={5} delay={i * 70 + 120} />
        </View>
      ))}
    </View>
  );
}

/** Full task detail skeleton while fetching one task from Mac. */
export function TaskDetailSkeleton() {
  const { c } = useTheme();
  return (
    <View style={styles.listWrap} accessibilityLabel="Loading task details">
      <View style={styles.pillsRow}>
        <ShimmerBox width={56} height={22} radius={8} delay={0} />
        <ShimmerBox width={84} height={22} radius={11} delay={60} />
      </View>
      <ShimmerBox width="92%" height={20} radius={7} delay={80} />
      <ShimmerBox width="68%" height={20} radius={7} delay={120} />
      <View style={[styles.taskCard, squircle(18), { backgroundColor: c.surface, borderColor: c.borderSubtle, marginTop: 6 }]}>
        <ShimmerBox width="95%" height={13} radius={6} delay={140} />
        <ShimmerBox width="88%" height={13} radius={6} delay={180} />
        <ShimmerBox width="72%" height={13} radius={6} delay={220} />
      </View>
      <ShimmerBox width={90} height={11} radius={5} delay={240} style={{ marginTop: 8 }} />
      {[0, 1, 2].map((i) => (
        <View key={i} style={styles.checkRow}>
          <ShimmerBox width={18} height={18} radius={6} delay={260 + i * 60} />
          <ShimmerBox width={i === 2 ? "62%" : "82%"} height={13} radius={6} delay={290 + i * 60} />
        </View>
      ))}
    </View>
  );
}

/** 2-column squircle Artifacts gallery skeleton. */
export function ArtifactsSkeleton() {
  const { c } = useTheme();
  return (
    <View style={styles.gridWrap} accessibilityLabel="Loading artifacts">
      {[0, 1, 2, 3].map((i) => (
        <View key={i} style={[styles.artCard, squircle(20), { backgroundColor: c.surface, borderColor: c.borderSubtle }]}>
          <ShimmerBox width="100%" height={110} radius={14} delay={i * 75} />
          <ShimmerBox width="80%" height={13} radius={6} delay={i * 75 + 60} />
          <ShimmerBox width="48%" height={10} radius={5} delay={i * 75 + 110} />
        </View>
      ))}
    </View>
  );
}

/** Notes list skeleton. */
export function NotesSkeleton() {
  const { c } = useTheme();
  return (
    <View style={styles.listWrap} accessibilityLabel="Loading notes">
      {[0, 1, 2].map((i) => (
        <View key={i} style={[styles.taskCard, squircle(20), { backgroundColor: c.surface, borderColor: c.borderSubtle }]}>
          <ShimmerBox width="64%" height={15} radius={6} delay={i * 70} />
          <ShimmerBox width="92%" height={12} radius={5} delay={i * 70 + 50} />
          <ShimmerBox width="70%" height={12} radius={5} delay={i * 70 + 100} />
        </View>
      ))}
    </View>
  );
}

const styles = StyleSheet.create({
  chatWrap: { flex: 1, paddingHorizontal: 16, gap: 18 },
  center: { alignItems: "center" },
  userAlign: { alignItems: "flex-end" },
  userCard: { width: "74%", padding: 14, gap: 9, borderWidth: StyleSheet.hairlineWidth },
  userCardShort: { width: "56%", padding: 14, gap: 8, borderWidth: StyleSheet.hairlineWidth },
  assistantBlock: { gap: 10, paddingRight: 18 },
  toolCard: { flexDirection: "row", alignItems: "center", gap: 10, padding: 11, borderWidth: StyleSheet.hairlineWidth },
  drawerWrap: { gap: 12, paddingTop: 4 },
  heroSkeleton: { flexDirection: "row", alignItems: "center", gap: 12, padding: 14, borderWidth: StyleSheet.hairlineWidth },
  row3: { flexDirection: "row", justifyContent: "space-between", gap: 8 },
  threadSkeleton: { flexDirection: "row", alignItems: "center", gap: 11, padding: 12, borderWidth: StyleSheet.hairlineWidth },
  listWrap: { gap: 11 },
  pillsRow: { flexDirection: "row", gap: 8, marginBottom: 2 },
  taskCard: { padding: 15, gap: 10, borderWidth: StyleSheet.hairlineWidth },
  rowBetween: { flexDirection: "row", alignItems: "center", justifyContent: "space-between" },
  checkRow: { flexDirection: "row", alignItems: "center", gap: 10, paddingVertical: 4 },
  gridWrap: { flexDirection: "row", flexWrap: "wrap", gap: 10 },
  artCard: { width: "48%", padding: 10, gap: 9, borderWidth: StyleSheet.hairlineWidth },
});
