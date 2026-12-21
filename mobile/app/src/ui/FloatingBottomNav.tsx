import * as Haptics from "expo-haptics";
import { Laptop, Layers, ListChecks, MessageSquare } from "lucide-react-native";
import { useEffect } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import Animated, { useAnimatedStyle, useSharedValue, withSpring, withTiming } from "react-native-reanimated";
import { useLink } from "../link/app";
import { GlassSurface } from "./Glass";
import { useTheme } from "./theme";

export type BottomNavTab = "chat" | "tasks" | "artifacts";

const NAV_SPRING = { damping: 24, stiffness: 280, mass: 0.85 };

/**
 * Claude Duet-inspired floating Liquid Glass bottom navigation:
 * - Left capsule: icon-only [Chat | Tasks | Artifacts]
 * - Right circle: [Devices] laptop button with live status dot & cross-device waiting badge
 * - Smoothly glides away while scrolling in chat (`visible={false}`) and returns at bottom
 */
export function FloatingBottomNav({
  activeTab,
  visible = true,
  onSelectTab,
  onOpenDevices,
  bottomOffset = 0,
}: {
  activeTab: BottomNavTab;
  visible?: boolean;
  onSelectTab: (tab: BottomNavTab) => void;
  onOpenDevices: () => void;
  bottomOffset?: number;
}) {
  const { c, dark } = useTheme();
  const macOnline = useLink((s) => s.macOnline);
  const connection = useLink((s) => s.connection);
  const workdesks = useLink((s) => s.workdesks);
  const otherDevicesWaiting = useLink((s) => s.otherDevicesWaiting);

  const tasksNeedYou = workdesks.reduce((sum, w) => sum + w.taskCounts.needs, 0);
  const isLive = connection.kind === "live" && macOnline;

  const progress = useSharedValue(visible ? 1 : 0);
  useEffect(() => {
    progress.value = visible
      ? withSpring(1, NAV_SPRING)
      : withTiming(0, { duration: 170 });
  }, [visible, progress]);

  const animStyle = useAnimatedStyle(() => ({
    opacity: progress.value,
    transform: [{ translateY: (1 - progress.value) * 34 }, { scale: 0.96 + progress.value * 0.04 }],
  }));

  const items: Array<{ id: BottomNavTab; label: string; icon: typeof MessageSquare; dot?: boolean }> = [
    { id: "chat", label: "Chat", icon: MessageSquare },
    { id: "tasks", label: "Tasks", icon: ListChecks, dot: tasksNeedYou > 0 },
    { id: "artifacts", label: "Artifacts", icon: Layers },
  ];

  const activePillBg = dark ? "rgba(255,255,255,0.14)" : "rgba(0,0,0,0.09)";

  return (
    <Animated.View
      pointerEvents={visible ? "box-none" : "none"}
      style={[styles.wrap, { paddingBottom: bottomOffset }, animStyle]}
    >
      {/* Left 3-icon Liquid Glass Pill */}
      <GlassSurface radius={26} interactive style={styles.pill}>
        {items.map((item) => {
          const active = activeTab === item.id;
          const Icon = item.icon;
          return (
            <Pressable
              key={item.id}
              onPress={() => {
                void Haptics.selectionAsync();
                onSelectTab(item.id);
              }}
              accessibilityRole="tab"
              accessibilityState={{ selected: active }}
              accessibilityLabel={item.label}
              style={({ pressed }) => [
                styles.tabBtn,
                active && { backgroundColor: activePillBg },
                pressed && { opacity: 0.72 },
              ]}
            >
              <Icon
                size={19}
                color={active ? c.text : c.textMuted}
                strokeWidth={active ? 2.15 : 1.85}
              />
              {item.dot && !active && (
                <View style={[styles.tabDot, { backgroundColor: c.amber, borderColor: c.bg }]} />
              )}
            </Pressable>
          );
        })}
      </GlassSurface>

      {/* Right Circular Liquid Glass Devices Button */}
      <Pressable
        onPress={() => {
          void Haptics.selectionAsync();
          onOpenDevices();
        }}
        accessibilityRole="button"
        accessibilityLabel="Devices"
        style={({ pressed }) => ({ opacity: pressed ? 0.78 : 1 })}
      >
        <GlassSurface radius={25} interactive style={styles.deviceBtn}>
          <Laptop size={19} color={c.text} strokeWidth={1.95} />
          <View
            style={[
              styles.liveDot,
              {
                backgroundColor: isLive ? c.green : connection.kind === "connecting" ? c.amber : c.textMuted,
                borderColor: dark ? "#141417" : "#ffffff",
              },
            ]}
          />
          {otherDevicesWaiting > 0 && (
            <View style={[styles.badge, { backgroundColor: c.amber, borderColor: dark ? "#141417" : "#ffffff" }]}>
              <Text style={styles.badgeText}>{otherDevicesWaiting > 9 ? "9+" : otherDevicesWaiting}</Text>
            </View>
          )}
        </GlassSurface>
      </Pressable>
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  wrap: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingHorizontal: 18,
    paddingTop: 4,
    gap: 12,
  },
  pill: {
    flexDirection: "row",
    alignItems: "center",
    padding: 4,
    gap: 3,
    height: 50,
  },
  tabBtn: {
    width: 52,
    height: 42,
    borderRadius: 21,
    alignItems: "center",
    justifyContent: "center",
    position: "relative",
  },
  tabDot: {
    position: "absolute",
    top: 9,
    right: 12,
    width: 6.5,
    height: 6.5,
    borderRadius: 3.5,
    borderWidth: 1,
  },
  deviceBtn: {
    width: 50,
    height: 50,
    alignItems: "center",
    justifyContent: "center",
    position: "relative",
  },
  liveDot: {
    position: "absolute",
    bottom: 10,
    right: 10,
    width: 8,
    height: 8,
    borderRadius: 4,
    borderWidth: 1.5,
  },
  badge: {
    position: "absolute",
    top: 4,
    right: 4,
    minWidth: 16,
    height: 16,
    borderRadius: 8,
    paddingHorizontal: 4,
    alignItems: "center",
    justifyContent: "center",
    borderWidth: 1.5,
  },
  badgeText: {
    color: "#111111",
    fontSize: 9.5,
    fontWeight: "800",
    lineHeight: 11,
  },
});
