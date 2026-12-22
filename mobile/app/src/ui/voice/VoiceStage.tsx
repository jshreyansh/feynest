import * as Haptics from "expo-haptics";
import { StatusBar } from "expo-status-bar";
import {
  Bluetooth,
  Captions,
  CaptionsOff,
  Check,
  ChevronDown,
  CircleAlert,
  Headphones,
  Maximize2,
  Mic,
  MicOff,
  Minimize2,
  Phone,
  PhoneOff,
  Square,
  Volume2,
  X,
  type LucideIcon,
} from "lucide-react-native";
import { memo, useCallback, useEffect, useRef, useState } from "react";
import { ActivityIndicator, FlatList, Pressable, StyleSheet, Text, useWindowDimensions, View, type NativeScrollEvent, type NativeSyntheticEvent } from "react-native";
import { Gesture, GestureDetector, GestureHandlerRootView } from "react-native-gesture-handler";
import Animated, { Easing, interpolate, runOnJS, useAnimatedStyle, useReducedMotion, useSharedValue, withSpring, withTiming } from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { FullWindowOverlay } from "react-native-screens";
import type { AudioRouteKind } from "../../../modules/feynest-voice";
import { useLink } from "../../link/app";
import { useGlassesConfig } from "../../voice/glassesConfig";
import { glassesSession, useGlasses } from "../../voice/glassesSession";
import { micButtonOf, routeName, stageOf, type Stage } from "../../voice/stageState";
import type { Detent, TranscriptEntry } from "../../voice/transcript";
import { circle, GlassSurface, squircle } from "../Glass";
import { alpha, palettes, type, useTheme } from "../theme";
import { AskCard, needsFaceId, useFocusedAsk } from "./AskCard";
import { MiniWave, VoiceOrb } from "./VoiceOrb";

/** Concierge is dark whatever the phone's setting, like a call screen. */
const c = palettes.dark;

const ROUTE_ICON: Record<AudioRouteKind, LucideIcon> = { bluetooth: Bluetooth, speaker: Volume2, earpiece: Phone, wired: Headphones };

const tap = () => void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);

function useStage(): Stage {
  const mode = useGlasses((v) => v.mode);
  const phase = useGlasses((v) => v.phase);
  const muted = useGlasses((v) => v.muted);
  const onHold = useGlasses((v) => v.onHold);
  const { ask } = useFocusedAsk();
  return stageOf({ mode, phase, muted, onHold }, ask?.kind === "approval" && !needsFaceId(ask));
}

/** A button on the sheet. The sheet is the glass; what sits on it is only tinted. */
function BarButton({
  icon: Icon,
  label,
  onPress,
  on,
  tint,
  color = c.text,
  disabled,
  fill,
}: {
  icon: LucideIcon;
  label: string;
  onPress: () => void;
  on?: boolean;
  tint?: string;
  color?: string;
  disabled?: boolean;
  fill?: boolean;
}) {
  return (
    <Pressable
      onPress={() => {
        tap();
        onPress();
      }}
      disabled={disabled}
      hitSlop={4}
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ disabled: !!disabled, ...(on === undefined ? {} : { selected: on }) }}
      style={({ pressed }) => [styles.button, circle(40), { backgroundColor: tint ?? "transparent", transform: [{ scale: pressed ? 0.92 : 1 }] }]}
    >
      <Icon size={18} color={disabled ? c.textMuted : color} {...(fill ? { fill: color } : {})} />
    </Pressable>
  );
}

/** "RB Meta 039N · Listening · Mini". */
function StatusLine({ stage, pill }: { stage: Stage; pill: boolean }) {
  const route = useGlasses((v) => v.audioRoute);
  const mode = useGlasses((v) => v.mode);
  const { realtimeTier } = useGlassesConfig();
  const Icon = route ? ROUTE_ICON[route.kind] : Volume2;
  const engine = mode === "realtime" ? (realtimeTier === "full" ? "Full" : "Mini") : "Apple";
  const confirming = stage.orb === "confirming";
  // What to say to allow it matters more than where the sound is.
  const line = confirming ? stage.label : `${routeName(route)} · ${stage.label} · ${engine}`;
  return (
    <View style={[styles.status, pill && [styles.statusPill, squircle(11), { backgroundColor: c.accentSoft }]]}>
      <Icon size={11} color={confirming ? c.amberInk : c.textSecondary} />
      <Text style={[styles.statusText, { color: confirming ? c.amberInk : c.textSecondary }]} numberOfLines={1} accessibilityLiveRegion="polite">
        {line}
      </Text>
    </View>
  );
}

function Header({ detent }: { detent: Detent }) {
  const stage = useStage();
  const captions = useGlasses((v) => v.captionsEnabled);
  const full = detent === "full";
  const s = glassesSession();
  return (
    <View style={styles.header}>
      <VoiceOrb state={stage.orb} size={full ? 44 : 38} c={c} />
      <View style={styles.titles}>
        <Text style={[styles.title, { color: c.text }]} numberOfLines={1} accessibilityRole="header">
          Concierge
        </Text>
        <StatusLine stage={stage} pill={full} />
      </View>
      {full && (
        <BarButton
          icon={captions ? Captions : CaptionsOff}
          label={captions ? "Hide words beside the floating orb" : "Show words beside the floating orb"}
          on={captions}
          color={captions ? c.text : c.textSecondary}
          onPress={() => s.toggleCaptions()}
        />
      )}
      <BarButton icon={full ? Minimize2 : Maximize2} label={full ? "Half screen" : "Full screen"} onPress={() => s.setDetent(full ? "half" : "full")} />
      <BarButton icon={ChevronDown} label="Minimize to floating orb" onPress={() => s.minimize()} />
    </View>
  );
}

const Entry = memo(function Entry({ e }: { e: TranscriptEntry }) {
  if (e.kind === "tool") {
    return (
      <View style={[styles.tool, squircle(12), { backgroundColor: alpha(c.accent, 0.06) }]} accessible accessibilityLabel={e.done ? `${e.label.replace(/…$/, "")}, done` : e.label}>
        {e.done ? <Check size={12} color={c.green} strokeWidth={2.6} /> : <ActivityIndicator size="small" color={c.textSecondary} style={styles.spinner} />}
        <Text style={[styles.toolText, { color: e.done ? c.textMuted : c.textSecondary }]}>{e.done ? e.label.replace(/…$/, "") : e.label}</Text>
      </View>
    );
  }
  if (e.kind === "you") {
    return (
      <View style={[styles.you, squircle(18), { backgroundColor: alpha(c.accent, 0.12), borderColor: c.borderSubtle }]}>
        <Text style={[styles.words, { color: c.text }]} selectable accessibilityLabel={`You: ${e.text}`}>
          {e.text}
        </Text>
      </View>
    );
  }
  return (
    <Text style={[styles.words, styles.agent, { color: c.text }]} selectable accessibilityLabel={`Concierge: ${e.text}`}>
      {e.text}
    </Text>
  );
});

const keyOf = (e: TranscriptEntry) => e.id;
const renderEntry = ({ item }: { item: TranscriptEntry }) => <Entry e={item} />;
/** This close to the end still counts as reading the newest line. */
const NEAR_END = 48;

function Hint() {
  const waiting = useLink((s) => s.devices.reduce((n, d) => (d.online ? n + d.asks.length : n), 0));
  const line = waiting
    ? `${waiting === 1 ? "One thing needs" : `${waiting} things need`} you. Ask “what's waiting?”`
    : "Ask “what's running?”, or about any thread, task or Mac by name.";
  return <Text style={[styles.words, styles.hint, { color: c.textSecondary }]}>{line}</Text>;
}

/** Everything said and done, with the ask on the line at the end of it. Follows the newest line unless you scrolled up to read. */
function TranscriptList() {
  const transcript = useGlasses((v) => v.transcript);
  const askKey = useGlasses((v) => v.askKey);
  const { ask, macId } = useFocusedAsk();
  const list = useRef<FlatList<TranscriptEntry>>(null);
  const following = useRef(true);

  const follow = useCallback(() => {
    if (following.current) list.current?.scrollToEnd({ animated: true });
  }, []);
  const onScroll = useCallback((e: NativeSyntheticEvent<NativeScrollEvent>) => {
    const { contentOffset, contentSize, layoutMeasurement } = e.nativeEvent;
    following.current = contentOffset.y + layoutMeasurement.height >= contentSize.height - NEAR_END;
  }, []);

  // Something needs you: bring it into view wherever you were reading.
  useEffect(() => {
    if (!askKey) return;
    following.current = true;
    follow();
  }, [askKey, follow]);

  return (
    <FlatList
      ref={list}
      data={transcript}
      keyExtractor={keyOf}
      renderItem={renderEntry}
      style={styles.list}
      contentContainerStyle={styles.listContent}
      ListEmptyComponent={ask ? undefined : Hint}
      ListFooterComponent={ask && macId ? <AskCard ask={ask} macId={macId} c={c} /> : undefined}
      onScrollBeginDrag={() => {
        following.current = false;
      }}
      onMomentumScrollEnd={onScroll}
      onScrollEndDrag={onScroll}
      onContentSizeChange={follow}
      onLayout={follow}
      indicatorStyle="white"
      keyboardShouldPersistTaps="handled"
    />
  );
}

function CallBar() {
  const mode = useGlasses((v) => v.mode);
  const phase = useGlasses((v) => v.phase);
  const muted = useGlasses((v) => v.muted);
  const onHold = useGlasses((v) => v.onHold);
  const speakerOn = useGlasses((v) => v.speakerOn);
  const route = useGlasses((v) => v.audioRoute);
  const mic = micButtonOf({ mode, phase, muted, onHold });
  const s = glassesSession();
  return (
    <View style={[styles.bar, squircle(26), { backgroundColor: alpha(c.accent, 0.08), borderColor: c.borderSubtle }]}>
      <BarButton
        icon={route && !speakerOn ? ROUTE_ICON[route.kind] : Volume2}
        label={speakerOn ? "Turn speaker off" : "Turn speaker on"}
        on={speakerOn}
        tint={speakerOn && mode === "realtime" ? alpha(c.accent, 0.16) : undefined}
        disabled={mode !== "realtime" || phase === "connecting"}
        onPress={() => s.toggleSpeaker()}
      />
      <View style={styles.wave}>
        <MiniWave color={muted ? c.textMuted : phase === "speaking" ? c.text : c.green} />
      </View>
      <BarButton
        icon={mic.icon === "stop" ? Square : mic.icon === "micOff" ? MicOff : Mic}
        fill={mic.icon === "stop"}
        label={mic.label}
        on={mic.on}
        tint={mic.on ? alpha(mode === "realtime" ? c.accent : c.green, 0.2) : alpha(c.accent, 0.08)}
        disabled={mic.disabled}
        onPress={() => s.toggleMute()}
      />
      <BarButton icon={PhoneOff} label="End" tint={alpha(c.red, 0.24)} color={c.red} onPress={() => s.end()} />
    </View>
  );
}

function Notice() {
  const notice = useGlasses((v) => v.notice);
  if (!notice) return null;
  return (
    <Pressable
      onPress={() => glassesSession().dismissNotice()}
      style={[styles.notice, squircle(14), { backgroundColor: c.amberSoft }]}
      accessibilityRole="alert"
      accessibilityHint="Dismisses this"
    >
      <CircleAlert size={15} color={c.amberInk} />
      <Text style={[styles.noticeText, { color: c.amberInk }]}>{notice}</Text>
    </Pressable>
  );
}

/** The seconds before a read-back sends itself, and the way out of it. */
function Sending() {
  const countdown = useGlasses((v) => v.countdown);
  const draft = useGlasses((v) => v.draft);
  if (countdown === null || !draft) return null;
  return (
    <View style={[styles.sending, squircle(18), { backgroundColor: c.accentSoft }]}>
      <Text style={[styles.sendingText, { color: c.text }]}>Sending in {countdown}…</Text>
      <Pressable
        onPress={() => {
          tap();
          glassesSession().cancelDraft();
        }}
        hitSlop={12}
        accessibilityRole="button"
        accessibilityLabel="Cancel sending"
      >
        <Text style={[styles.sendingText, { color: c.red }]}>Cancel</Text>
      </Pressable>
    </View>
  );
}

const HALF = 0.52;
const HALF_MARGIN = 8;
const HALF_RADIUS = 34;
const SHEET_SPRING = { damping: 26, stiffness: 240, mass: 0.9 };

/**
 * The sheet, half or full. Its height is the one thing that moves, on the UI
 * thread, so the handle follows a finger and the call bar stays at its foot.
 * It is only ever sized and moved, never faded: Liquid Glass loses its
 * backdrop under an animated opacity.
 */
function Sheet({ detent, onGone }: { detent: Detent; onGone: () => void }) {
  const insets = useSafeAreaInsets();
  const { height } = useWindowDimensions();
  const still = useReducedMotion();
  const half = Math.round(height * HALF);
  const tall = useSharedValue(detent === "full" ? height : half);
  // How far it's pushed below its place; `height` is out of sight.
  const down = useSharedValue(height);
  const from = useSharedValue(0);

  useEffect(() => {
    if (detent === "orb") {
      down.value = withTiming(height, { duration: still ? 0 : 240, easing: Easing.in(Easing.cubic) }, (done) => {
        if (done) runOnJS(onGone)();
      });
      return;
    }
    const to = detent === "full" ? height : half;
    tall.value = still ? to : withSpring(to, SHEET_SPRING);
    down.value = still ? 0 : withSpring(0, SHEET_SPRING);
  }, [detent, height, half, still, tall, down, onGone]);

  const land = (to: Detent) => {
    tap();
    glassesSession().setDetent(to);
  };

  const drag = Gesture.Pan()
    .activeOffsetY([-6, 6])
    .onStart(() => {
      from.value = tall.value - down.value;
    })
    .onUpdate((e) => {
      const seen = Math.min(from.value - e.translationY, height);
      tall.value = Math.max(seen, half);
      down.value = Math.max(half - seen, 0);
    })
    .onEnd((e) => {
      const heading = tall.value - down.value - e.velocityY * 0.18;
      const to: Detent = heading < half * 0.68 ? "orb" : heading > (half + height) / 2 ? "full" : "half";
      // Back where it was: the store has nothing new to say, so it settles here.
      if (to === detent) {
        tall.value = withSpring(to === "full" ? height : half, SHEET_SPRING);
        down.value = withSpring(0, SHEET_SPRING);
      } else runOnJS(land)(to);
    });

  const frame = useAnimatedStyle(() => {
    const p = Math.min(Math.max((tall.value - half) / (height - half), 0), 1);
    const margin = HALF_MARGIN * (1 - p);
    return {
      height: Math.max(tall.value - margin * 2, 0),
      left: margin,
      right: margin,
      bottom: margin,
      borderRadius: HALF_RADIUS * (1 - p),
      transform: [{ translateY: down.value }],
    };
  });
  // Over a bright chat the glass alone isn't enough to read on; full screen is solid.
  const veil = useAnimatedStyle(() => ({ opacity: interpolate(tall.value, [half, height], [0.62, 1], "clamp") }));
  const room = useAnimatedStyle(() => ({
    paddingTop: interpolate(tall.value, [half, height], [0, insets.top], "clamp"),
    paddingBottom: interpolate(tall.value, [half, height], [12, Math.max(insets.bottom, 12)], "clamp"),
  }));

  return (
    <Animated.View style={[styles.sheet, frame]} pointerEvents={detent === "orb" ? "none" : "auto"} accessibilityViewIsModal={detent === "full"}>
      <GlassSurface radius={HALF_RADIUS} scheme="dark" style={StyleSheet.absoluteFill} />
      <Animated.View pointerEvents="none" style={[StyleSheet.absoluteFill, { backgroundColor: c.bg }, veil]} />
      <Animated.View style={[styles.sheetBody, room]}>
        <GestureDetector gesture={drag}>
          <View>
            <View style={styles.grip}>
              <View style={[styles.handle, { backgroundColor: alpha(c.accent, 0.28) }]} />
            </View>
            <Header detent={detent} />
          </View>
        </GestureDetector>
        <Notice />
        <TranscriptList />
        <Sending />
        <CallBar />
      </Animated.View>
    </Animated.View>
  );
}

const ORB_BUBBLE = 68;
const EDGE_GAP = 14;
/** Where the orb was left, for the next time it's shown. */
let parked: { right: boolean; y: number | null } = { right: true, y: null };

/**
 * The floating orb: the rest of the app stays usable while you talk. Drag it
 * to either edge; tap it for the sheet.
 */
function FloatingVoiceOrb() {
  const { c: app } = useTheme();
  const insets = useSafeAreaInsets();
  const { width, height } = useWindowDimensions();
  const still = useReducedMotion();
  const stage = useStage();
  const activity = useGlasses((v) => v.toolActivity);
  const agentLine = useGlasses((v) => v.agentLine);
  const captions = useGlasses((v) => v.captionsEnabled);
  const asking = useGlasses((v) => v.askKey !== null);

  const minY = insets.top + 56;
  const maxY = Math.max(minY, height - insets.bottom - ORB_BUBBLE - 96);
  const leftEdge = EDGE_GAP;
  const rightEdge = Math.max(EDGE_GAP, width - ORB_BUBBLE - EDGE_GAP);

  const [onRight, setOnRight] = useState(parked.right);
  const posX = useSharedValue(parked.right ? rightEdge : leftEdge);
  const posY = useSharedValue(Math.min(Math.max(parked.y ?? maxY, minY), maxY));
  const dragX = useSharedValue(0);
  const dragY = useSharedValue(0);
  const scale = useSharedValue(still ? 1 : 0.72);

  useEffect(() => {
    scale.value = withSpring(1, { damping: 16, stiffness: 210 });
  }, [scale]);

  // The phone was turned: back to the edge it was on.
  useEffect(() => {
    posX.value = parked.right ? rightEdge : leftEdge;
    posY.value = Math.min(Math.max(posY.value, minY), maxY);
  }, [rightEdge, leftEdge, minY, maxY, posX, posY]);

  const open = () => {
    tap();
    glassesSession().setDetent("half");
  };
  const park = (right: boolean, y: number) => {
    parked = { right, y };
    setOnRight(right);
  };

  const pan = Gesture.Pan()
    .minDistance(6)
    .onStart(() => {
      dragX.value = posX.value;
      dragY.value = posY.value;
      scale.value = withSpring(1.06, { damping: 18, stiffness: 260 });
    })
    .onUpdate((e) => {
      posX.value = Math.min(Math.max(dragX.value + e.translationX, 0), width - ORB_BUBBLE);
      posY.value = Math.min(Math.max(dragY.value + e.translationY, minY), maxY);
    })
    .onEnd((e) => {
      const right = posX.value + e.velocityX * 0.12 + ORB_BUBBLE / 2 >= width / 2;
      const y = Math.min(Math.max(posY.value + e.velocityY * 0.08, minY), maxY);
      posX.value = withSpring(right ? rightEdge : leftEdge, { damping: 18, stiffness: 210 });
      posY.value = withSpring(y, { damping: 18, stiffness: 210 });
      scale.value = withSpring(1, { damping: 18, stiffness: 240 });
      runOnJS(park)(right, y);
    });
  const gesture = Gesture.Race(
    pan,
    Gesture.Tap().onEnd(() => {
      runOnJS(open)();
    }),
  );

  // Moved and scaled, never faded: Liquid Glass loses its backdrop under an animated opacity.
  const place = useAnimatedStyle(() => ({ transform: [{ translateX: posX.value }, { translateY: posY.value }, { scale: scale.value }] }));

  const words = asking
    ? "Needs you · Tap"
    : (activity ?? (captions && agentLine && (stage.orb === "speaking" || stage.orb === "listening") ? agentLine : stage.short));
  const tone = stage.orb === "confirming" || asking ? app.amber : stage.orb === "listening" ? app.green : app.textSecondary;

  return (
    <Animated.View pointerEvents="box-none" style={[styles.floatAnchor, place]}>
      {/* Hangs off the orb's inner side, so it can't move the orb or leave the screen. */}
      <Pressable
        onPress={open}
        accessibilityRole="button"
        accessibilityLabel={`Concierge: ${stage.short}${asking ? ". An agent needs you" : ""}. Opens the conversation`}
        style={({ pressed }) => [styles.floatCaptionWrap, onRight ? styles.floatCaptionLeft : styles.floatCaptionRight, { transform: [{ scale: pressed ? 0.96 : 1 }] }]}
      >
        <GlassSurface radius={17} style={[styles.floatCaption, { maxWidth: Math.min(210, width - ORB_BUBBLE - EDGE_GAP * 2 - 8) }]}>
          <View style={[circle(7), { backgroundColor: tone }]} />
          <Text style={[styles.floatCaptionText, { color: app.text }]} numberOfLines={1}>
            {words}
          </Text>
        </GlassSurface>
      </Pressable>

      <View style={styles.floatOrbBox}>
        <GestureDetector gesture={gesture}>
          <View accessible accessibilityRole="button" accessibilityLabel={`Concierge orb: ${stage.short}. Tap to open, drag to move`}>
            <GlassSurface radius={ORB_BUBBLE / 2} shape="circle" effect="clear" interactive scheme="dark" style={styles.floatBubble}>
              <VoiceOrb state={stage.orb} size={62} c={c} />
            </GlassSurface>
          </View>
        </GestureDetector>

        <Pressable
          onPress={() => {
            tap();
            glassesSession().end();
          }}
          hitSlop={10}
          accessibilityRole="button"
          accessibilityLabel="End call"
          style={({ pressed }) => [styles.floatClose, onRight ? styles.floatCloseRight : styles.floatCloseLeft, { transform: [{ scale: pressed ? 0.9 : 1 }] }]}
        >
          <GlassSurface radius={12} shape="circle" effect="clear" interactive scheme="dark" tintColor={alpha(c.red, 0.34)} style={styles.floatCloseGlass}>
            <X size={11} color={c.red} strokeWidth={2.6} />
          </GlassSurface>
        </Pressable>
      </View>
    </Animated.View>
  );
}

/**
 * Concierge, over everything, in one of three sizes: the floating orb, a sheet
 * over the lower half with the app still in use above it, or the full screen.
 */
export function VoiceStage() {
  const present = useGlasses((v) => v.live && v.sheetOpen);
  const chosen = useGlasses((v) => v.detent);
  const detent: Detent = present ? chosen : "orb";
  const open = detent !== "orb";
  // The sheet stays until it has slid away.
  const [mounted, setMounted] = useState(open);
  if (open && !mounted) setMounted(true);
  const gone = useCallback(() => setMounted(false), []);

  if (!mounted && !present) return null;
  return (
    <FullWindowOverlay unstable_accessibilityContainerViewIsModal={detent === "full"}>
      <GestureHandlerRootView pointerEvents="box-none" style={StyleSheet.absoluteFill}>
        {present && !open && <FloatingVoiceOrb />}
        {mounted && <Sheet detent={detent} onGone={gone} />}
        {detent === "full" && <StatusBar style="light" />}
      </GestureHandlerRootView>
    </FullWindowOverlay>
  );
}

const styles = StyleSheet.create({
  sheet: { position: "absolute", overflow: "hidden", borderCurve: "continuous" },
  sheetBody: { flex: 1, paddingHorizontal: 14, gap: 8 },
  grip: { height: 18, alignItems: "center", justifyContent: "center" },
  handle: { width: 38, height: 5, borderRadius: 2.5 },
  header: { flexDirection: "row", alignItems: "center", gap: 4, minHeight: 46 },
  titles: { flex: 1, minWidth: 0, gap: 2, marginLeft: 8, alignItems: "flex-start" },
  title: { fontSize: type.title, fontWeight: "600", letterSpacing: -0.2 },
  status: { flexDirection: "row", alignItems: "center", gap: 5, maxWidth: "100%" },
  statusPill: { height: 22, paddingHorizontal: 8 },
  statusText: { flexShrink: 1, fontSize: type.caption },
  button: { alignItems: "center", justifyContent: "center" },
  notice: { flexDirection: "row", alignItems: "flex-start", gap: 8, paddingHorizontal: 12, paddingVertical: 10 },
  noticeText: { flex: 1, fontSize: type.caption, lineHeight: 17 },
  list: { flex: 1 },
  listContent: { flexGrow: 1, gap: 12, paddingHorizontal: 4, paddingTop: 6, paddingBottom: 10 },
  words: { fontSize: type.body, lineHeight: 22 },
  agent: { alignSelf: "flex-start", maxWidth: "94%" },
  you: { alignSelf: "flex-end", maxWidth: "84%", paddingHorizontal: 13, paddingVertical: 8, borderWidth: StyleSheet.hairlineWidth },
  hint: { textAlign: "center", paddingHorizontal: 18, paddingTop: 18 },
  tool: { alignSelf: "flex-start", flexDirection: "row", alignItems: "center", gap: 6, height: 26, paddingHorizontal: 10 },
  toolText: { fontSize: type.caption, fontWeight: "500" },
  spinner: { transform: [{ scale: 0.6 }], width: 12, height: 12 },
  sending: { alignSelf: "center", flexDirection: "row", alignItems: "center", gap: 14, height: 36, paddingHorizontal: 16 },
  sendingText: { fontSize: type.small, fontWeight: "500" },
  bar: { height: 52, flexDirection: "row", alignItems: "center", gap: 8, paddingHorizontal: 6, borderWidth: StyleSheet.hairlineWidth },
  wave: { flex: 1, alignItems: "center", justifyContent: "center" },
  floatAnchor: { position: "absolute", top: 0, left: 0, width: ORB_BUBBLE, height: ORB_BUBBLE },
  floatOrbBox: { width: ORB_BUBBLE, height: ORB_BUBBLE },
  floatBubble: { width: ORB_BUBBLE, height: ORB_BUBBLE, alignItems: "center", justifyContent: "center" },
  floatCaptionWrap: { position: "absolute", top: (ORB_BUBBLE - 34) / 2 },
  floatCaptionLeft: { right: ORB_BUBBLE + 8 },
  floatCaptionRight: { left: ORB_BUBBLE + 8 },
  floatCaption: { flexDirection: "row", alignItems: "center", gap: 7, height: 34, paddingHorizontal: 12 },
  floatCaptionText: { fontSize: type.caption, fontWeight: "600", flexShrink: 1 },
  floatClose: { position: "absolute", top: -4 },
  floatCloseRight: { right: -4 },
  floatCloseLeft: { left: -4 },
  floatCloseGlass: { width: 24, height: 24, alignItems: "center", justifyContent: "center" },
});
