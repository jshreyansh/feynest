import { Check, ChevronUp, Laptop, ListChecks, MessageCircle, Terminal } from "lucide-react-native";
import { useEffect } from "react";
import { StyleSheet, Text, View } from "react-native";
import Animated, { cancelAnimation, Easing, useAnimatedStyle, useReducedMotion, useSharedValue, withRepeat, withTiming } from "react-native-reanimated";
import { AgentOrbit, ManagerMark } from "../../AgentLogo";
import { GlassSurface, circle, squircle } from "../../Glass";
import { alpha, type, useTheme } from "../../theme";
import { CompanionPortrait } from "../../voice/CompanionPortrait";
import { Drift, type ShowcaseProps } from "./Fit";

const BAR = 50;

function LiveDot({ active }: { active: boolean }) {
  const { c } = useTheme();
  const still = useReducedMotion();
  const pulse = useSharedValue(0);
  useEffect(() => {
    if (!active || still) return;
    pulse.value = 0;
    pulse.value = withRepeat(withTiming(1, { duration: 1500, easing: Easing.out(Easing.quad) }), -1, false);
    return () => {
      cancelAnimation(pulse);
      pulse.value = 0;
    };
  }, [active, still, pulse]);
  const ring = useAnimatedStyle(() => ({ opacity: 0.55 * (1 - pulse.value), transform: [{ scale: 1 + 1.7 * pulse.value }] }));
  return (
    <View style={styles.live}>
      <Animated.View style={[styles.liveRing, { backgroundColor: c.green }, ring]} />
      <View style={[styles.liveCore, { backgroundColor: c.green }]} />
    </View>
  );
}

/** The manager's chat as the app draws it, with the activity lip and the bottom bar over it. A picture, not a control. */
export function ChatShowcase({ active, index, position }: ShowcaseProps) {
  const { c, dark } = useTheme();
  const markEdge = dark ? c.surfaceElevated : c.surface;
  return (
    <View
      pointerEvents="none"
      accessible
      accessibilityLabel="A chat with your manager: checkout pricing refactored, 64 tests passed, two workers running."
      style={[styles.screen, squircle(28), { backgroundColor: alpha(c.bg, 0.72), borderColor: c.border }]}
    >
      <View style={[styles.head, { borderBottomColor: c.borderSubtle }]}>
        <ManagerMark agent="claude" size={21} bare ringColor={c.bg} />
        <View style={styles.flex}>
          <Text style={[styles.headName, { color: c.text }]}>Manager</Text>
          <Text style={[styles.headSub, { color: c.textMuted }]}>Tacit · Release</Text>
        </View>
        <LiveDot active={active} />
        <Text style={[styles.headState, { color: c.greenInk }]}>Working</Text>
      </View>

      <View style={styles.thread}>
        <View style={[styles.bubble, squircle(18), { backgroundColor: c.userBubble, borderColor: c.userBubbleBorder }]}>
          <Text style={[styles.message, { color: c.userBubbleText }]}>Ship the new pricing page.</Text>
        </View>
        <Text style={[styles.message, { color: c.text }]}>
          Refactored checkout pricing and verified <Text style={styles.strong}>64 unit tests</Text> across mobile and Watch.
        </Text>
        <View style={[styles.tool, squircle(11), { backgroundColor: c.accentSoft, borderColor: c.borderSubtle }]}>
          <Terminal size={13} color={c.textSecondary} strokeWidth={2} />
          <Text style={[styles.toolName, { color: c.textSecondary }]}>Bash</Text>
          <Text style={[styles.toolRun, { color: c.text }]}>pnpm test</Text>
          <Text style={[styles.toolName, { color: c.textSecondary }]}>64 passed</Text>
          <Check size={13} color={c.green} strokeWidth={2.8} />
        </View>
      </View>

      <Drift index={index} position={position} by={44}>
        <GlassSurface radius={20} effect="regular" style={styles.lip}>
          <AgentOrbit agent="claude" size={22} active={active} />
          <Text style={[styles.lipText, { color: c.text }]} numberOfLines={1}>
            2 workers · Claude, Codex
          </Text>
          <LiveDot active={active} />
          <ChevronUp size={14} color={c.textMuted} />
        </GlassSurface>
      </Drift>

      <Drift index={index} position={position} by={88}>
        <View style={styles.bar}>
          <GlassSurface radius={BAR / 2} style={styles.capsule}>
            <View style={[styles.tab, styles.tabOn, { backgroundColor: dark ? c.accentSoft : c.surface, borderColor: c.borderSubtle }]}>
              <MessageCircle size={20} color={c.text} strokeWidth={2.1} />
            </View>
            <View style={styles.tab}>
              <ListChecks size={20} color={c.textSecondary} strokeWidth={1.8} />
            </View>
          </GlassSurface>
          <GlassSurface radius={BAR / 2} shape="circle" style={styles.round}>
            <CompanionPortrait choice="her" size={42} />
          </GlassSurface>
          <GlassSurface radius={BAR / 2} shape="circle" style={styles.round}>
            <View>
              <Laptop size={20} color={c.text} strokeWidth={1.8} />
              <View style={[styles.online, { backgroundColor: c.green, borderColor: markEdge }]} />
            </View>
          </GlassSurface>
        </View>
      </Drift>
    </View>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  screen: { borderWidth: StyleSheet.hairlineWidth, paddingBottom: 14 },
  head: { flexDirection: "row", alignItems: "center", gap: 10, paddingHorizontal: 16, paddingVertical: 11, borderBottomWidth: StyleSheet.hairlineWidth },
  headName: { fontSize: 15, fontWeight: "600", letterSpacing: -0.25 },
  headSub: { fontSize: 11.5, marginTop: 1 },
  headState: { fontSize: 12, fontWeight: "600" },
  thread: { paddingHorizontal: 16, paddingTop: 14, paddingBottom: 16, gap: 12 },
  bubble: { alignSelf: "flex-end", paddingHorizontal: 13, paddingVertical: 8, borderWidth: StyleSheet.hairlineWidth, borderBottomRightRadius: 7 },
  message: { fontSize: type.body, lineHeight: 22 },
  strong: { fontWeight: "600" },
  tool: { alignSelf: "flex-start", flexDirection: "row", alignItems: "center", gap: 7, paddingHorizontal: 10, paddingVertical: 7, borderWidth: StyleSheet.hairlineWidth },
  toolName: { fontSize: 12, fontWeight: "500" },
  toolRun: { fontFamily: type.mono, fontSize: 11.5 },
  lip: { marginHorizontal: 22, flexDirection: "row", alignItems: "center", gap: 9, paddingHorizontal: 14, paddingVertical: 8 },
  lipText: { flex: 1, fontSize: 12.5, fontWeight: "500" },
  live: { width: 7, height: 7 },
  liveRing: { position: "absolute", width: 7, height: 7, borderRadius: 3.5 },
  liveCore: { width: 7, height: 7, borderRadius: 3.5 },
  bar: { flexDirection: "row", gap: 9, marginTop: 9, paddingHorizontal: 12 },
  capsule: { flex: 1, height: BAR, padding: 5, flexDirection: "row" },
  tab: { flex: 1, alignItems: "center", justifyContent: "center", borderRadius: 20, borderCurve: "continuous" },
  tabOn: { borderWidth: StyleSheet.hairlineWidth },
  round: { ...circle(BAR), alignItems: "center", justifyContent: "center" },
  online: { position: "absolute", right: -3, bottom: -1, width: 10, height: 10, borderRadius: 5, borderWidth: 2 },
});
