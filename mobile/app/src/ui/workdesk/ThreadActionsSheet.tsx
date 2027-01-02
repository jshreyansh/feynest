import { BlurView } from "expo-blur";
import * as Haptics from "expo-haptics";
import { ArrowUpRight, CircleCheck, Crown, Undo2 } from "lucide-react-native";
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { ActivityIndicator, Modal, Pressable, StyleSheet, Text, View } from "react-native";
import Animated, {
  Easing,
  interpolate,
  runOnJS,
  useAnimatedStyle,
  useSharedValue,
  withSpring,
  withTiming,
} from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import type { MobileThread } from "../../../../../shared/mobile-protocol";
import { settle, unsettle } from "../../chat/threadInbox";
import { canSettle } from "../../chat/threadInboxModel";
import { macLink, useLink } from "../../link/app";
import { AgentLogo } from "../AgentLogo";
import { GlassSurface } from "../Glass";
import { agentLabel, alpha, cleanManagerName, useTheme } from "../theme";

export interface ThreadActionsTarget {
  thread: MobileThread;
  settled: boolean;
  /** Who manages this workdesk now, if anyone: making this thread the manager replaces them. */
  managerName: string | null;
}

/** What a long press on a thread offers. The phone's version of the desktop row's Settle button and menu. */
export function ThreadActionsSheet({
  target,
  onClose,
  onOpen,
}: {
  target: ThreadActionsTarget | null;
  onClose: () => void;
  onOpen: (terminalId: string) => void;
}) {
  if (!target) return null;
  return <Actions key={target.thread.terminalId} target={target} onClose={onClose} onOpen={onOpen} />;
}

function Actions({
  target: { thread, settled, managerName },
  onClose,
  onOpen,
}: {
  target: ThreadActionsTarget;
  onClose: () => void;
  onOpen: (terminalId: string) => void;
}) {
  const { c, dark } = useTheme();
  const insets = useSafeAreaInsets();
  const macOnline = useLink((s) => s.macOnline);
  const [assigning, setAssigning] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const shown = useSharedValue(0);
  const closing = useRef(false);

  useEffect(() => {
    shown.value = withSpring(1, { damping: 30, stiffness: 340, mass: 0.9 });
  }, [shown]);

  /** Slides away first, then does what was asked, so the list changes in plain view. */
  const close = useCallback(
    (then?: () => void) => {
      if (closing.current) return;
      closing.current = true;
      const finish = () => {
        onClose();
        then?.();
      };
      shown.value = withTiming(0, { duration: 190, easing: Easing.in(Easing.quad) }, () => runOnJS(finish)());
    },
    [onClose, shown],
  );

  const backdropStyle = useAnimatedStyle(() => ({ opacity: Math.min(1, shown.value) }));
  const sheetStyle = useAnimatedStyle(() => ({
    transform: [{ translateY: interpolate(shown.value, [0, 1], [360, 0]) }],
  }));

  const makeManager = async () => {
    setAssigning(true);
    setError(null);
    void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
    try {
      await macLink().assignManager({ workdeskId: thread.workdeskId, terminalId: thread.terminalId });
      void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
      close();
    } catch (e) {
      setAssigning(false);
      setError(e instanceof Error ? e.message : "Couldn't make this thread the manager.");
    }
  };

  const name = cleanManagerName(thread.name);
  const settleable = canSettle(thread);
  const glassTint = alpha(c.surfaceElevated, dark ? 0.34 : 0.44);

  return (
    <Modal visible transparent animationType="none" statusBarTranslucent onRequestClose={() => close()}>
      <Animated.View style={[StyleSheet.absoluteFill, backdropStyle]}>
        <BlurView intensity={dark ? 38 : 48} tint={dark ? "dark" : "light"} style={StyleSheet.absoluteFill} />
        <View
          pointerEvents="none"
          style={[StyleSheet.absoluteFill, { backgroundColor: dark ? "rgba(0,0,0,0.40)" : "rgba(0,0,0,0.16)" }]}
        />
        <Pressable style={StyleSheet.absoluteFill} onPress={() => close()} accessibilityLabel="Close thread actions" />
      </Animated.View>
      <Animated.View
        style={[styles.sheet, { paddingBottom: Math.max(insets.bottom - 2, 12) }, sheetStyle]}
        pointerEvents="box-none"
        accessibilityViewIsModal
      >
        <GlassSurface radius={26} effect="regular" style={[styles.card, { borderColor: c.border }]}>
          <View pointerEvents="none" style={[StyleSheet.absoluteFill, { backgroundColor: glassTint }]} />
          <View style={styles.head}>
            <AgentLogo agent={thread.agent} size={22} />
            <View style={styles.flex}>
              <Text style={[styles.title, { color: c.text }]} numberOfLines={1}>
                {name}
              </Text>
              <Text style={[styles.meta, { color: c.textMuted }]} numberOfLines={1}>
                {[agentLabel(thread.agent), thread.folderName].filter(Boolean).join(" · ")}
              </Text>
            </View>
          </View>

          <Action
            icon={
              settled ? (
                <Undo2 size={18} color={c.text} strokeWidth={1.9} />
              ) : (
                <CircleCheck size={18} color={c.text} strokeWidth={1.9} />
              )
            }
            label={settled ? "Restore" : "Settle thread"}
            detail={
              settled
                ? "Moves it back to active threads"
                : settleable
                  ? "Moves it to Settled until something new happens"
                  : thread.openAsks > 0
                    ? "It's waiting for your reply"
                    : "It's still working"
            }
            disabled={!settled && !settleable}
            onPress={() => {
              void Haptics.selectionAsync();
              close(() => (settled ? unsettle(thread) : settle(thread)));
            }}
          />
          {!thread.isManager && thread.agent !== "terminal" && (
            <Action
              icon={
                assigning ? (
                  <ActivityIndicator size="small" color={c.textSecondary} />
                ) : (
                  <Crown size={18} color={c.text} strokeWidth={1.9} />
                )
              }
              label="Make manager"
              detail={
                error ?? (!macOnline ? "Your Mac is away" : managerName ? `Takes over from ${managerName}` : "Runs this workdesk for you")
              }
              detailColor={error ? c.red : undefined}
              disabled={!macOnline || assigning}
              onPress={() => void makeManager()}
            />
          )}
          <Action
            icon={<ArrowUpRight size={18} color={c.text} strokeWidth={1.9} />}
            label="Open thread"
            onPress={() => {
              void Haptics.selectionAsync();
              close(() => onOpen(thread.terminalId));
            }}
          />
        </GlassSurface>

        <Pressable
          onPress={() => close()}
          accessibilityRole="button"
          style={({ pressed }) => ({ transform: [{ scale: pressed ? 0.985 : 1 }] })}
        >
          <GlassSurface radius={22} effect="regular" style={[styles.cancel, { borderColor: c.border }]}>
            <View pointerEvents="none" style={[StyleSheet.absoluteFill, { backgroundColor: glassTint }]} />
            <Text style={[styles.cancelText, { color: c.text }]}>Cancel</Text>
          </GlassSurface>
        </Pressable>
      </Animated.View>
    </Modal>
  );
}

function Action({
  icon,
  label,
  detail,
  detailColor,
  disabled = false,
  onPress,
}: {
  icon: ReactNode;
  label: string;
  detail?: string;
  detailColor?: string;
  disabled?: boolean;
  onPress: () => void;
}) {
  const { c } = useTheme();
  return (
    <Pressable
      onPress={onPress}
      disabled={disabled}
      accessibilityRole="button"
      accessibilityState={{ disabled }}
      style={({ pressed }) => [
        styles.action,
        { borderTopColor: c.borderSubtle, backgroundColor: pressed ? c.accentSoft : "transparent" },
      ]}
    >
      <View style={[styles.actionIcon, disabled && styles.dimmed]}>{icon}</View>
      <View style={styles.flex}>
        <Text style={[styles.actionLabel, { color: c.text }, disabled && styles.dimmed]}>{label}</Text>
        {!!detail && (
          <Text style={[styles.meta, { color: detailColor ?? c.textMuted }]} numberOfLines={2}>
            {detail}
          </Text>
        )}
      </View>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1, gap: 1.5 },
  sheet: { position: "absolute", left: 0, right: 0, bottom: 0, paddingHorizontal: 10, gap: 8 },
  card: { borderWidth: StyleSheet.hairlineWidth, overflow: "hidden" },
  head: { flexDirection: "row", alignItems: "center", gap: 13, paddingHorizontal: 18, paddingVertical: 14 },
  title: { fontSize: 15.5, fontWeight: "600", letterSpacing: -0.25 },
  meta: { fontSize: 12.5, lineHeight: 17 },
  action: {
    flexDirection: "row",
    alignItems: "center",
    gap: 13,
    minHeight: 56,
    paddingHorizontal: 18,
    paddingVertical: 10,
    borderTopWidth: StyleSheet.hairlineWidth,
  },
  actionIcon: { width: 22, alignItems: "center" },
  actionLabel: { fontSize: 15.5, fontWeight: "500", letterSpacing: -0.2 },
  dimmed: { opacity: 0.42 },
  cancel: { height: 52, alignItems: "center", justifyContent: "center", borderWidth: StyleSheet.hairlineWidth },
  cancelText: { fontSize: 16, fontWeight: "600", letterSpacing: -0.2 },
});
