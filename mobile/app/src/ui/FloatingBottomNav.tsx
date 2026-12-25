import * as Haptics from "expo-haptics";
import { useIsFocused } from "expo-router";
import { Laptop, ListChecks, MessageCircle } from "lucide-react-native";
import { useEffect } from "react";
import { Pressable, StyleSheet, Text, useWindowDimensions, View } from "react-native";
import Animated, {
  Extrapolation,
  interpolate,
  useAnimatedStyle,
  useSharedValue,
  withSpring,
  withTiming,
  type SharedValue,
} from "react-native-reanimated";
import { useLink } from "../link/app";
import { useGlassesConfig } from "../voice/glassesConfig";
import { glassesSession, useGlasses } from "../voice/glassesSession";
import { GlassSurface } from "./Glass";
import { useTheme } from "./theme";
import { useKeyboardOpen } from "./useKeyboardOpen";
import { CompanionPortrait } from "./voice/CompanionPortrait";
import { useRegisterCompanionDock } from "./voice/useCompanionDock";
import { useStage } from "./voice/useStage";

export type BottomNavTab = "chat" | "tasks";

/**
 * One set of measurements for everything on the bottom edge. The nav capsule,
 * the Devices circle, the collapsed Chat circle and a one-line composer are
 * all `BAR_HEIGHT` tall, so they line up in one row and in two.
 */
export const BAR_HEIGHT = 54;
export const BAR_GAP = 10;
export const BAR_EDGE = 14;
/** How far the composer moves right to make room for the collapsed Chat circle. */
export const COLLAPSED_INSET = BAR_HEIGHT + BAR_GAP;

/** Critically damped: quick to settle, with no wobble while text is moving. */
export const BAR_SPRING = { damping: 32, stiffness: 270, mass: 0.9 } as const;

/** Distance from the screen's bottom edge to the bar, tucked close to the home indicator. */
export function barBottom(safeBottom: number): number {
  return Math.max(safeBottom - 8, 12);
}

const PAD = 5;
const RADIUS = BAR_HEIGHT / 2;
const TAB_HEIGHT = BAR_HEIGHT - PAD * 2;

const TABS: ReadonlyArray<{ id: BottomNavTab; label: string; icon: typeof MessageCircle }> = [
  { id: "chat", label: "Chat", icon: MessageCircle },
  { id: "tasks", label: "Tasks", icon: ListChecks },
];

/**
 * The companion's place in the bar. One tap talks, on the full screen. A minimized call
 * stays here with its light around it: tap to go back to it, touch and hold to end it.
 */
function CompanionButton() {
  const { companionName, companionAvatar } = useGlassesConfig();
  const live = useGlasses((v) => v.live);
  const asking = useGlasses((v) => v.live && v.askKey !== null);
  const stage = useStage();

  const press = () => {
    void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
    if (live) glassesSession().reopen();
    else glassesSession().openPreview();
  };
  const end = () => {
    void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Warning);
    glassesSession().end();
  };

  return (
    <Pressable
      onPress={press}
      // Always there: were it gone once the call ends, letting go would count as a tap and start another.
      onLongPress={live ? end : press}
      delayLongPress={450}
      accessibilityRole="button"
      accessibilityLabel={live ? `${companionName}: ${stage.short}${asking ? ". An agent needs you" : ""}` : `Talk to ${companionName}`}
      accessibilityHint={live ? "Opens the conversation" : undefined}
      accessibilityActions={live ? [{ name: "end", label: "End call" }] : undefined}
      onAccessibilityAction={(e) => {
        if (e.nativeEvent.actionName === "end") end();
      }}
      style={({ pressed }) => ({ transform: [{ scale: pressed ? 0.94 : 1 }] })}
    >
      <GlassSurface radius={RADIUS} shape="circle" interactive style={styles.circle}>
        {/* At rest it's only the face. On a call the ring says what it's doing, and amber that an agent needs you: nothing floats above. */}
        <CompanionPortrait choice={companionAvatar} size={46} live={live} />
      </GlassSurface>
    </Pressable>
  );
}

/**
 * Floating Liquid Glass bottom navigation:
 * - A capsule [Chat | Tasks] with a sliding active pill
 * - The companion: tap to talk, and where a minimized call lives
 * - A matching Devices circle with the live dot and the cross-device waiting badge
 * - In chat, `collapse` (0 → 1) morphs the capsule into a single Chat circle at
 *   the left edge so the composer can sit in the same row
 */
export function FloatingBottomNav({
  activeTab,
  onSelectTab,
  onOpenDevices,
  collapse,
  collapsed = false,
  onExpand,
  covered = false,
  above = 0,
}: {
  /** Null on a page that isn't in the bar (Artifacts): neither tab is marked. */
  activeTab: BottomNavTab | null;
  onSelectTab: (tab: BottomNavTab) => void;
  onOpenDevices: () => void;
  /** 0 = full bar, 1 = single Chat circle. Leave out where the bar never collapses. */
  collapse?: SharedValue<number>;
  /** The state `collapse` is heading to, for taps and VoiceOver. */
  collapsed?: boolean;
  onExpand?: () => void;
  /** Something the screen opened is over the bar, or the screen has put it away: a minimized call floats instead. */
  covered?: boolean;
  /** How tall what sits right above the bar is, such as a composer. */
  above?: number;
}) {
  const { c, dark } = useTheme();
  const { width: windowWidth } = useWindowDimensions();
  const macOnline = useLink((s) => s.macOnline);
  const connection = useLink((s) => s.connection);
  const workdesks = useLink((s) => s.workdesks);
  const otherDevicesWaiting = useLink((s) => s.otherDevicesWaiting);

  const tasksNeedYou = workdesks.reduce((sum, w) => sum + w.taskCounts.needs, 0);
  const isLive = connection.kind === "live" && macOnline;

  const devicesOpen = useLink((s) => s.devicesSheetOpen);
  const focused = useIsFocused();
  const keyboardOpen = useKeyboardOpen();
  useRegisterCompanionDock(focused && !covered && !collapsed && !keyboardOpen && !devicesOpen, above);

  const fullWidth = windowWidth - BAR_EDGE * 2 - (BAR_HEIGHT + BAR_GAP) * 2;
  const tabWidth = (fullWidth - PAD * 2) / TABS.length;

  const still = useSharedValue(0);
  const k = collapse ?? still;

  const activeIndex = TABS.findIndex((t) => t.id === activeTab);
  const slide = useSharedValue(Math.max(activeIndex, 0));
  const marked = useSharedValue(activeIndex < 0 ? 0 : 1);
  useEffect(() => {
    marked.value = withTiming(activeIndex < 0 ? 0 : 1, { duration: 180 });
    if (activeIndex >= 0) slide.value = withSpring(activeIndex, BAR_SPRING);
  }, [activeIndex, slide, marked]);

  // The capsule closes ahead of the composer coming down, so they barely cross.
  const capsuleStyle = useAnimatedStyle(() => ({
    width: interpolate(k.value, [0, 0.72], [fullWidth, BAR_HEIGHT], Extrapolation.CLAMP),
  }));
  const chatStyle = useAnimatedStyle(() => ({
    width: interpolate(k.value, [0, 0.72], [tabWidth, TAB_HEIGHT], Extrapolation.CLAMP),
  }));
  const restStyle = useAnimatedStyle(() => ({
    opacity: interpolate(k.value, [0, 0.34], [1, 0], Extrapolation.CLAMP),
  }));
  const indicatorStyle = useAnimatedStyle(() => ({
    opacity: marked.value * interpolate(k.value, [0.2, 0.7], [1, 0], Extrapolation.CLAMP),
    width: interpolate(k.value, [0, 0.72], [tabWidth, TAB_HEIGHT], Extrapolation.CLAMP),
    transform: [{ translateX: slide.value * tabWidth }],
  }));
  // The companion and Devices leave together. Scaled, never faded: Liquid Glass loses its backdrop under an animated opacity.
  const circleStyle = useAnimatedStyle(() => ({
    transform: [{ scale: interpolate(k.value, [0, 0.5], [1, 0], Extrapolation.CLAMP) }],
  }));

  const markEdge = dark ? "#1b1b1f" : "#ffffff";

  const tab = (item: (typeof TABS)[number]) => {
    const active = activeTab === item.id;
    const Icon = item.icon;
    const needs = item.id === "tasks" && tasksNeedYou > 0;
    const expands = item.id === "chat" && collapsed;
    return (
      <Pressable
        onPress={() => {
          void Haptics.selectionAsync();
          if (expands) onExpand?.();
          else onSelectTab(item.id);
        }}
        hitSlop={{ top: PAD, bottom: PAD }}
        accessibilityRole={expands ? "button" : "tab"}
        accessibilityState={expands ? undefined : { selected: active }}
        accessibilityLabel={expands ? "Show navigation" : needs ? `${item.label}, ${tasksNeedYou} need you` : item.label}
        style={({ pressed }) => [styles.tab, pressed && styles.pressed]}
      >
        <View>
          <Icon size={22} color={active ? c.text : c.textSecondary} strokeWidth={active ? 2.1 : 1.8} />
          {needs && <View style={[styles.tabDot, { backgroundColor: c.amber, borderColor: markEdge }]} />}
        </View>
      </Pressable>
    );
  };

  return (
    <View style={styles.row} pointerEvents="box-none">
      <Animated.View style={[styles.capsule, capsuleStyle]}>
        <GlassSurface radius={RADIUS} interactive style={StyleSheet.absoluteFill}>
          <Animated.View
            pointerEvents="none"
            style={[
              styles.indicator,
              {
                backgroundColor: dark ? "rgba(255,255,255,0.13)" : "rgba(255,255,255,0.92)",
                borderColor: dark ? "rgba(255,255,255,0.10)" : "rgba(0,0,0,0.07)",
              },
              !dark && styles.indicatorLift,
              indicatorStyle,
            ]}
          />
          <Animated.View style={[styles.slot, { left: PAD }, chatStyle]}>{tab(TABS[0])}</Animated.View>
          <Animated.View
            style={[styles.slot, { left: PAD + tabWidth, width: tabWidth }, restStyle]}
            pointerEvents={collapsed ? "none" : "auto"}
            accessibilityElementsHidden={collapsed}
            importantForAccessibility={collapsed ? "no-hide-descendants" : "auto"}
          >
            {tab(TABS[1])}
          </Animated.View>
        </GlassSurface>
      </Animated.View>

      <View
        style={styles.circles}
        pointerEvents={collapsed ? "none" : "box-none"}
        accessibilityElementsHidden={collapsed}
        importantForAccessibility={collapsed ? "no-hide-descendants" : "auto"}
      >
        <Animated.View style={circleStyle}>
          <CompanionButton />
        </Animated.View>
        <Animated.View style={circleStyle}>
          <Pressable
            onPress={() => {
              void Haptics.selectionAsync();
              onOpenDevices();
            }}
            accessibilityRole="button"
            accessibilityLabel={otherDevicesWaiting > 0 ? `Devices, ${otherDevicesWaiting} waiting` : "Devices"}
            style={({ pressed }) => pressed && styles.pressed}
          >
            <GlassSurface radius={RADIUS} shape="circle" interactive style={styles.circle}>
              <View>
                <Laptop size={22} color={c.text} strokeWidth={1.8} />
                <View
                  style={[
                    styles.liveDot,
                    {
                      backgroundColor: isLive ? c.green : connection.kind === "connecting" ? c.amber : c.textMuted,
                      borderColor: markEdge,
                    },
                  ]}
                />
              </View>
            </GlassSurface>
            {/* Sits on the rim, outside the glass, so the circle never clips it */}
            {otherDevicesWaiting > 0 && (
              <View style={[styles.badge, { backgroundColor: c.accent, borderColor: c.bg }]}>
                <Text style={[styles.badgeText, { color: c.accentForeground }]}>
                  {otherDevicesWaiting > 9 ? "9+" : otherDevicesWaiting}
                </Text>
              </View>
            )}
          </Pressable>
        </Animated.View>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  row: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    height: BAR_HEIGHT,
    paddingHorizontal: BAR_EDGE,
  },
  capsule: { height: BAR_HEIGHT },
  indicator: {
    position: "absolute",
    top: PAD,
    left: PAD,
    height: TAB_HEIGHT,
    borderRadius: TAB_HEIGHT / 2,
    borderCurve: "continuous",
    borderWidth: StyleSheet.hairlineWidth,
  },
  indicatorLift: {
    shadowColor: "#000",
    shadowOpacity: 0.08,
    shadowRadius: 6,
    shadowOffset: { width: 0, height: 2 },
  },
  slot: { position: "absolute", top: PAD, height: TAB_HEIGHT },
  circles: { flexDirection: "row", gap: BAR_GAP },
  tab: { flex: 1, alignItems: "center", justifyContent: "center" },
  pressed: { opacity: 0.62 },
  tabDot: {
    position: "absolute",
    top: -3,
    right: -5,
    width: 9,
    height: 9,
    borderRadius: 4.5,
    borderWidth: 1.5,
  },
  circle: { width: BAR_HEIGHT, height: BAR_HEIGHT, alignItems: "center", justifyContent: "center" },
  liveDot: {
    position: "absolute",
    bottom: -1,
    right: -3,
    width: 10,
    height: 10,
    borderRadius: 5,
    borderWidth: 2,
  },
  badge: {
    position: "absolute",
    top: -3,
    right: -3,
    minWidth: 20,
    height: 20,
    borderRadius: 10,
    paddingHorizontal: 4,
    alignItems: "center",
    justifyContent: "center",
    borderWidth: 2,
  },
  badgeText: { fontSize: 10.5, fontWeight: "800", lineHeight: 13 },
});
