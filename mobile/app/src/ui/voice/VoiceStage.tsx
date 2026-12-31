import * as Haptics from "expo-haptics";
import { router, usePathname, type Href } from "expo-router";
import { StatusBar } from "expo-status-bar";
import {
  ArrowDown,
  Bluetooth,
  Check,
  ChevronDown,
  CircleAlert,
  Glasses,
  Headphones,
  ImageOff,
  Maximize2,
  MessageSquareText,
  Mic,
  MicOff,
  Minimize2,
  Phone,
  PhoneOff,
  SlidersHorizontal,
  Square,
  Volume2,
  X,
  type LucideIcon,
} from "lucide-react-native";
import { Image } from "expo-image";
import { memo, useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { ActivityIndicator, FlatList, Pressable, ScrollView, StyleSheet, Text, useWindowDimensions, View, type NativeScrollEvent, type NativeSyntheticEvent } from "react-native";
import { Gesture, GestureDetector, GestureHandlerRootView } from "react-native-gesture-handler";
import Animated, { Easing, interpolate, runOnJS, useAnimatedStyle, useDerivedValue, useReducedMotion, useSharedValue, withSpring, withTiming, type SharedValue } from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { FullWindowOverlay } from "react-native-screens";
import type { AudioRouteKind } from "../../../modules/feynest-voice";
import { useLink } from "../../link/app";
import { useGlassesConfig } from "../../voice/glassesConfig";
import { glassesSession, useGlasses } from "../../voice/glassesSession";
import { glassesConnected, useGlassesState } from "../../voice/glassesVision";
import { toolLabel } from "../../voice/providers/openaiRealtime";
import { micButtonOf, routeName, type Stage } from "../../voice/stageState";
import { framingOf } from "../../voice/companion";
import { latestLine, subtitleAt, type Detent, type PhotoTranscriptEntry, type SpokenEntry, type TranscriptEntry } from "../../voice/transcript";
import { circle, GlassSurface, squircle } from "../Glass";
import { PhotoViewer } from "../PhotoViewer";
import { alpha, palettes, type, useTheme } from "../theme";
import { AskCard, useFocusedAsk } from "./AskCard";
import { Companion3DStage } from "./Companion3DStage";
import { CompanionPortrait } from "./CompanionPortrait";
import { CompanionSetup } from "./CompanionSetup";
import { SILVER } from "./LiveCompanion";
import { useCompanionDock } from "./useCompanionDock";
import { useStage } from "./useStage";
import { MiniWave } from "./VoiceOrb";

/** The conversation is dark whatever the phone's setting, like a call screen. */
const c = palettes.dark;

const ROUTE_ICON: Record<AudioRouteKind, LucideIcon> = { bluetooth: Bluetooth, speaker: Volume2, earpiece: Phone, wired: Headphones };

const tap = () => void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);

/** A button on the sheet. There the sheet is the glass and it's only tinted; `floating` over the full screen, it has its own, filled in while it's `on`. */
function BarButton({
  icon: Icon,
  label,
  onPress,
  on,
  tint,
  color = c.text,
  disabled,
  fill,
  floating,
}: {
  icon: LucideIcon;
  label: string;
  onPress: () => void;
  on?: boolean;
  tint?: string;
  color?: string;
  disabled?: boolean;
  fill?: boolean;
  floating?: boolean;
}) {
  const filled = !!floating && !!on;
  const ink = disabled ? c.textMuted : filled ? c.accentForeground : color;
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
      {floating && <GlassSurface radius={20} shape="circle" effect="clear" scheme="dark" tintColor={filled ? alpha(c.accent, 0.88) : alpha(c.bg, 0.42)} style={StyleSheet.absoluteFill} />}
      <Icon size={18} color={ink} {...(fill ? { fill: ink } : {})} />
    </Pressable>
  );
}

/** "Listening · Mini", and on the full screen where the sound is too: "RB Meta 039N · Listening · Mini". */
function StatusLine({ stage, full }: { stage: Stage; full: boolean }) {
  const route = useGlasses((v) => v.audioRoute);
  const mode = useGlasses((v) => v.mode);
  const standby = useGlasses((v) => v.standby);
  const { provider, realtimeTier } = useGlassesConfig();
  const Icon = route ? ROUTE_ICON[route.kind] : Volume2;
  // The tiers are OpenAI's: Muse has the one model.
  const paid = provider === "muse" ? "Meta Muse" : realtimeTier === "full" ? "Full" : "Mini";
  const realtime = standby ? provider === "openai" || provider === "muse" : mode === "realtime";
  const engine = realtime ? paid : "Apple";
  const confirming = stage.orb === "confirming";
  // What to say to allow it matters more than where the sound is.
  const line = standby
    ? `${full ? `${routeName(route)} · ` : ""}Ready · ${engine}`
    : confirming
      ? stage.label
      : `${full ? `${routeName(route)} · ` : ""}${stage.label} · ${engine}`;
  return (
    <View style={[styles.status, full && [styles.statusPill, squircle(11), { backgroundColor: alpha(c.bg, 0.5) }]]}>
      {full && <Icon size={11} color={confirming ? c.amberInk : c.textSecondary} />}
      <Text style={[styles.statusText, { color: confirming ? c.amberInk : c.textSecondary }]} numberOfLines={1} accessibilityLiveRegion="polite">
        {line}
      </Text>
    </View>
  );
}

/** The companion's own page, with the conversation minimized: out of the way first, as the page opens under this sheet. */
function useOpenPage(): () => void {
  const onItsPage = usePathname() === "/concierge";
  return () => {
    glassesSession().leaveForPage();
    if (!onItsPage) router.push("/concierge?from=voice" as Href);
  };
}

const LOOKING = toolLabel("look_through_glasses");

function Header({ detent, reading, onReading }: { detent: Detent; reading: boolean; onReading: (on: boolean) => void }) {
  const stage = useStage();
  const standby = useGlasses((v) => v.standby);
  const full = detent === "full";
  const { companionName } = useGlassesConfig();
  const openPage = useOpenPage();
  const glasses = useGlassesState();
  const looking = useGlasses((v) => v.toolActivity !== null && v.toolActivity === LOOKING) || glasses.liveVisionActive;
  const s = glassesSession();
  return (
    <View style={styles.header}>
      <Pressable
        onPress={() => {
          tap();
          openPage();
        }}
        accessibilityRole="button"
        accessibilityLabel={`${companionName}. ${standby ? "Ready" : stage.label}`}
        accessibilityHint={standby ? "Opens its page" : "Opens its page. The conversation goes on"}
        style={({ pressed }) => [styles.who, { transform: [{ scale: pressed ? 0.98 : 1 }] }]}
      >
        <Text style={[styles.title, { color: c.text }]} numberOfLines={1}>
          {companionName}
        </Text>
        <StatusLine stage={stage} full={full} />
      </Pressable>
      {!standby && full && <BarButton floating icon={MessageSquareText} label="Full transcript" on={reading} onPress={() => onReading(!reading)} />}
      {!standby && glassesConnected(glasses) && (
        <BarButton floating={full} icon={Glasses} label="Look through your glasses" on={looking} tint={looking && !full ? alpha(c.accent, 0.14) : undefined} onPress={() => s.lookNow()} />
      )}
      <BarButton floating={full} icon={SlidersHorizontal} label={`${companionName} settings`} onPress={openPage} />
      <BarButton floating={full} icon={full ? Minimize2 : Maximize2} label={full ? "Half screen" : "Full screen"} onPress={() => s.setDetent(full ? "half" : "full")} />
      <BarButton floating={full} icon={standby ? X : ChevronDown} label={standby ? "Close" : "Minimize"} onPress={() => (standby ? s.end() : s.minimize())} />
    </View>
  );
}

/**
 * From nothing to the stage's own dark, or back, so words can be read over the companion with no
 * line where they begin. It's there after `by` of the way, `strength` dark. A `band` is dark in its middle only.
 * The view's own background, so it always reaches the edges: an SVG keeps the size it was first drawn at, and
 * as the sheet grew to the full screen that left a strip unshaded down the right.
 */
function Fade({ to, by = 1, strength }: { to: "dark" | "clear" | "band"; by?: number; strength: number }) {
  const stop = (at: number, opacity: number) => ({ color: alpha(c.bg, opacity), positions: [`${at * 100}%`] });
  const colorStops = [stop(0, to === "clear" ? strength : 0), stop(by / 2, to === "band" ? strength : strength / 2), stop(by, to === "dark" ? strength : 0)];
  return <View style={[StyleSheet.absoluteFill, { backgroundImage: [{ type: "linear-gradient", direction: "to bottom", colorStops }] }]} />;
}

/** The room for the companion above the words: in points on the half sheet, down to a share of the screen on the full one. */
const ROOM_HALF = 170;
/** On the half sheet while a question or permission waits: all of its card has to fit. */
const ROOM_ASKED = 96;
/** With the whole conversation open on the full screen, its words take the rest. */
const ROOM_READING = 0.42;
/** With subtitles only, where the orb stands: above the middle, like a face. */
const ROOM_SUBTITLES = 0.62;
/** How far above the words the full screen's shade begins. */
const SCRIM_RISE = 96;

// ── Photos in the transcript ─────────────────────────────────────────

/** The photo open full screen over the call, by its transcript id. */
let viewingId: string | null = null;
const viewingListeners = new Set<() => void>();
function setViewing(id: string | null): void {
  if (viewingId === id) return;
  viewingId = id;
  for (const l of viewingListeners) l();
}
const subscribeViewing = (l: () => void) => {
  viewingListeners.add(l);
  return () => viewingListeners.delete(l);
};
const useViewingId = () => useSyncExternalStore(subscribeViewing, () => viewingId, () => null);

const PHOTO_MAX_W = 220;

const joinNames = (names: readonly string[]): string =>
  names.length <= 1 ? (names[0] ?? "") : `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;

/** Where a photo went, in a few words: "Shown to Chief of Staff · Sent to Claude", or "Captured" before either. */
export function photoDestinations(e: Pick<PhotoTranscriptEntry, "status" | "shownTo" | "sentTo">): string {
  const parts: string[] = [];
  if (e.shownTo) parts.push(`Shown to ${e.shownTo}`);
  const sent = e.sentTo.filter(Boolean);
  if (sent.length) parts.push(`Sent to ${joinNames(sent)}`);
  return parts.length ? parts.join(" · ") : "Captured";
}

/** A photo from the glasses or the phone, at its own shape, with where it went beneath it. Tap to look closely. */
const PhotoEntry = memo(function PhotoEntry({ e }: { e: PhotoTranscriptEntry }) {
  const [failed, setFailed] = useState(false);
  useEffect(() => setFailed(false), [e.uri]);
  const ratio = Math.min(4 / 3, Math.max(3 / 4, e.width > 0 && e.height > 0 ? e.width / e.height : 4 / 3));
  const where = photoDestinations(e);

  return (
    <View style={styles.photo}>
      {failed ? (
        <View style={[styles.photoGone, squircle(16), { backgroundColor: c.surface, borderColor: c.borderSubtle }]} accessible accessibilityLabel="Photo no longer available">
          <ImageOff size={15} color={c.textMuted} strokeWidth={2} />
          <Text style={[styles.photoMeta, { color: c.textMuted }]}>Photo no longer available</Text>
        </View>
      ) : (
        <Pressable
          onPress={() => {
            tap();
            setViewing(e.id);
          }}
          accessibilityRole="imagebutton"
          accessibilityLabel={`Photo. ${e.status === "failed" ? "Not sent" : e.status === "sending" ? "Sending" : where}. Opens it full screen.`}
          style={({ pressed }) => [
            styles.photoFrame,
            squircle(16),
            { aspectRatio: ratio, backgroundColor: c.surface, borderColor: c.borderSubtle, transform: [{ scale: pressed ? 0.98 : 1 }] },
          ]}
        >
          <Image source={{ uri: e.uri }} style={StyleSheet.absoluteFill} contentFit="cover" transition={160} onError={() => setFailed(true)} accessibilityIgnoresInvertColors />
        </Pressable>
      )}
      <View style={styles.photoCaption}>
        {e.status === "sending" ? (
          <>
            <ActivityIndicator size="small" color={c.textSecondary} style={styles.spinner} />
            <Text style={[styles.photoMeta, { color: c.textSecondary }]}>Sending…</Text>
          </>
        ) : e.status === "failed" ? (
          <>
            <CircleAlert size={12} color={c.amberInk} strokeWidth={2.4} />
            <Text style={[styles.photoMeta, { color: c.amberInk }]}>Not sent</Text>
            <Pressable
              onPress={() => {
                tap();
                glassesSession().retryPhoto(e.id);
              }}
              hitSlop={8}
              accessibilityRole="button"
              accessibilityLabel="Retry sending the photo"
              style={({ pressed }) => [styles.retry, squircle(11), { backgroundColor: alpha(c.text, pressed ? 0.2 : 0.12) }]}
            >
              <Text style={[styles.retryText, { color: c.text }]}>Retry</Text>
            </Pressable>
          </>
        ) : (
          <Text style={[styles.photoMeta, { color: c.textMuted }]} numberOfLines={2}>
            {where}
          </Text>
        )}
      </View>
    </View>
  );
});

/** The open photo, over the sheet, in the stage's own overlay. Closes itself if the photo leaves the transcript. */
function TranscriptPhotoViewer() {
  const id = useViewingId();
  const entry = useGlasses((v) => (id ? (v.transcript.find((t) => t.id === id && t.kind === "photo") ?? null) : null));
  useEffect(() => {
    if (id && !entry) setViewing(null);
  }, [id, entry]);
  // Nothing stays open behind a call that ended.
  useEffect(() => () => setViewing(null), []);
  if (!entry || entry.kind !== "photo") return null;
  const caption = entry.status === "failed" ? "Not sent" : entry.status === "sending" ? "Sending…" : photoDestinations(entry);
  return <PhotoViewer uri={entry.uri} width={entry.width} height={entry.height} caption={caption} onClose={() => setViewing(null)} />;
}

const Entry = memo(function Entry({ e }: { e: TranscriptEntry }) {
  const { companionName } = useGlassesConfig();
  if (e.kind === "photo") return <PhotoEntry e={e} />;
  if (e.kind === "tool") {
    return (
      <View style={[styles.tool, squircle(12), { backgroundColor: alpha(c.accent, 0.06) }]} accessible accessibilityLabel={e.done ? `${e.label.replace(/…$/, "")}, done` : e.label}>
        {e.done ? <Check size={12} color={SILVER.main} strokeWidth={2.6} /> : <ActivityIndicator size="small" color={c.textSecondary} style={styles.spinner} />}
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
    <Text style={[styles.words, styles.agent, { color: c.text }]} selectable accessibilityLabel={`${companionName}: ${e.text}`}>
      {e.text}
    </Text>
  );
});

const keyOf = (e: TranscriptEntry) => e.id;
const renderEntry = ({ item }: { item: TranscriptEntry }) => <Entry e={item} />;
/** This close to the end still counts as reading the newest line. */
const NEAR_END = 48;
const nearEnd = ({ contentOffset, contentSize, layoutMeasurement }: NativeScrollEvent): boolean =>
  contentOffset.y + layoutMeasurement.height >= contentSize.height - NEAR_END;

function Hint() {
  const waiting = useLink((s) => s.devices.reduce((n, d) => (d.online ? n + d.asks.length : n), 0));
  const line = waiting
    ? `${waiting === 1 ? "One thing needs" : `${waiting} things need`} you. Ask “what's waiting?”`
    : "Ask “what's running?”, or about any thread, task or Mac by name.";
  return <Text style={[styles.words, styles.hint, { color: c.textSecondary }]}>{line}</Text>;
}

/** Everything said and done, with the ask on the line at the end of it. Follows the newest line unless you scrolled up to read. */
function TranscriptList({ asks, full }: { asks: boolean; full: boolean }) {
  const transcript = useGlasses((v) => v.transcript);
  const askKey = useGlasses((v) => v.askKey);
  const { ask, macId } = useFocusedAsk();
  const list = useRef<FlatList<TranscriptEntry>>(null);
  const following = useRef(true);

  const [away, setAway] = useState(false);

  const follow = useCallback(() => {
    if (following.current) list.current?.scrollToEnd({ animated: true });
  }, []);
  // Only a finger takes it away from the end: catching up with a new line isn't leaving it.
  const onScroll = useCallback((e: NativeSyntheticEvent<NativeScrollEvent>) => {
    if (!following.current) setAway(!nearEnd(e.nativeEvent));
  }, []);
  const onRest = useCallback((e: NativeSyntheticEvent<NativeScrollEvent>) => {
    following.current = nearEnd(e.nativeEvent);
    setAway(!following.current);
  }, []);
  const toLatest = useCallback(() => {
    following.current = true;
    setAway(false);
    follow();
  }, [follow]);

  // Something needs you: bring it into view wherever you were reading.
  useEffect(() => {
    if (askKey) toLatest();
  }, [askKey, toLatest]);

  return (
    <View style={styles.transcript}>
      <FlatList
        ref={list}
        data={transcript}
        keyExtractor={keyOf}
        renderItem={renderEntry}
        style={styles.list}
        contentContainerStyle={styles.listContent}
        ListEmptyComponent={ask ? undefined : Hint}
        ListFooterComponent={asks && ask && macId ? <AskCard ask={ask} macId={macId} c={c} /> : undefined}
        onScrollBeginDrag={() => {
          following.current = false;
        }}
        onScroll={onScroll}
        scrollEventThrottle={64}
        onMomentumScrollEnd={onRest}
        onScrollEndDrag={onRest}
        onContentSizeChange={follow}
        onLayout={follow}
        indicatorStyle="white"
        keyboardShouldPersistTaps="handled"
      />
      {/* Lines leave under it. On the half sheet it stays inside the list, clear of the character's chest. */}
      <View pointerEvents="none" style={[styles.topFade, !full && styles.topFadeHalf]}>
        <Fade to="band" strength={full ? 0.8 : 0.5} />
      </View>
      {away && (
        <Pressable
          onPress={() => {
            tap();
            toLatest();
          }}
          hitSlop={8}
          accessibilityRole="button"
          accessibilityLabel="Go to the latest"
          style={({ pressed }) => [styles.latest, squircle(16), { backgroundColor: c.surfaceElevated, borderColor: c.border, transform: [{ scale: pressed ? 0.95 : 1 }] }]}
        >
          <ArrowDown size={13} color={c.text} />
          <Text style={[styles.latestText, { color: c.text }]}>Latest</Text>
        </Pressable>
      )}
    </View>
  );
}

function CallBar({ floating }: { floating: boolean }) {
  const standby = useGlasses((v) => v.standby);
  const mode = useGlasses((v) => v.mode);
  const phase = useGlasses((v) => v.phase);
  const muted = useGlasses((v) => v.muted);
  const onHold = useGlasses((v) => v.onHold);
  const speakerOn = useGlasses((v) => v.speakerOn);
  const route = useGlasses((v) => v.audioRoute);
  const mic = micButtonOf({ mode, phase, muted, onHold });
  const s = glassesSession();
  if (standby) {
    return (
      <View style={[styles.bar, squircle(26), { backgroundColor: floating ? "transparent" : alpha(c.accent, 0.08), borderColor: c.borderSubtle }]}>
        {floating && <GlassSurface radius={26} effect="clear" scheme="dark" tintColor={alpha(c.bg, 0.42)} style={StyleSheet.absoluteFill} />}
        <Pressable
          onPress={() => {
            tap();
            s.talk();
          }}
          accessibilityRole="button"
          accessibilityLabel="Start talking"
          style={({ pressed }) => [styles.startBtn, squircle(20), { backgroundColor: c.accent, transform: [{ scale: pressed ? 0.97 : 1 }] }]}
        >
          <Mic size={17} color={c.accentForeground} strokeWidth={2.3} />
          <Text style={[styles.startBtnText, { color: c.accentForeground }]}>Start talking</Text>
        </Pressable>
        <BarButton icon={X} label="Close" tint={alpha(c.accent, 0.1)} color={c.textSecondary} onPress={() => s.end()} />
      </View>
    );
  }
  return (
    <View style={[styles.bar, squircle(26), { backgroundColor: floating ? "transparent" : alpha(c.accent, 0.08), borderColor: c.borderSubtle }]}>
      {floating && <GlassSurface radius={26} effect="clear" scheme="dark" tintColor={alpha(c.bg, 0.42)} style={StyleSheet.absoluteFill} />}
      <BarButton
        icon={route && !speakerOn ? ROUTE_ICON[route.kind] : Volume2}
        label={speakerOn ? "Turn speaker off" : "Turn speaker on"}
        on={speakerOn}
        tint={speakerOn && mode === "realtime" ? alpha(c.accent, 0.16) : undefined}
        disabled={mode !== "realtime" || phase === "connecting"}
        onPress={() => s.toggleSpeaker()}
      />
      <View style={styles.wave}>
        <MiniWave color={muted ? c.textMuted : phase === "speaking" ? SILVER.highlight : SILVER.main} />
      </View>
      <BarButton
        icon={mic.icon === "stop" ? Square : mic.icon === "micOff" ? MicOff : Mic}
        fill={mic.icon === "stop"}
        label={mic.label}
        on={mic.on}
        tint={mic.on ? alpha(mode === "realtime" ? c.accent : SILVER.main, 0.2) : alpha(c.accent, 0.08)}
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

/** What was just said, a few lines at a time, at about the pace it's spoken. */
function Subtitle({ line }: { line: SpokenEntry }) {
  const { companionName } = useGlassesConfig();
  const [, turn] = useState(0);
  const { text, next } = subtitleAt(line, Date.now() - line.at);
  useEffect(() => {
    if (next === null) return;
    const t = setTimeout(() => turn((n) => n + 1), next);
    return () => clearTimeout(t);
  }, [text, next]);
  return (
    <Text style={[styles.words, styles.subtitleText, { color: line.kind === "you" ? c.textSecondary : c.text }]} numberOfLines={3} accessibilityLabel={`${line.kind === "you" ? "You" : companionName}: ${line.text}`}>
      {text}
    </Text>
  );
}

/** The full screen without the conversation over it: what it's doing, and the last words or the ask on the line. */
function SubtitleArea({ onOpen }: { onOpen: () => void }) {
  const { height } = useWindowDimensions();
  const standby = useGlasses((v) => v.standby);
  const line = useGlasses((v) => latestLine(v.transcript));
  const activity = useGlasses((v) => v.toolActivity);
  const { ask, macId } = useFocusedAsk();
  const asked = !!macId && (ask?.kind === "question" || ask?.kind === "approval");
  if (standby && !asked) return null;
  return (
    <View pointerEvents="box-none" style={styles.subtitles}>
      {activity && (
        <View style={[styles.tool, styles.activity, squircle(13), { backgroundColor: alpha(c.bg, 0.62) }]} accessibilityLiveRegion="polite">
          <ActivityIndicator size="small" color={c.textSecondary} style={styles.spinner} />
          <Text style={[styles.toolText, { color: c.text }]}>{activity}</Text>
        </View>
      )}
      {asked && ask && macId ? (
        <ScrollView style={[styles.asked, squircle(20), { maxHeight: height * 0.46, backgroundColor: alpha(c.bg, 0.72) }]} bounces={false} keyboardShouldPersistTaps="handled" indicatorStyle="white">
          <AskCard ask={ask} macId={macId} c={c} />
        </ScrollView>
      ) : (
        <Pressable
          onPress={() => {
            tap();
            onOpen();
          }}
          accessibilityRole="button"
          accessibilityHint="Shows the whole conversation"
          style={({ pressed }) => [styles.subtitle, squircle(18), { backgroundColor: alpha(c.bg, 0.55), transform: [{ scale: pressed ? 0.98 : 1 }] }]}
        >
          {line ? <Subtitle key={line.id} line={line} /> : <Hint />}
        </Pressable>
      )}
    </View>
  );
}

const HALF = 0.58;
/** On a small phone half isn't enough for the companion and a few lines. */
const HALF_MIN = 480;
const GRIP = 18;
const HEADER = 46;
const HALF_MARGIN = 8;
const HALF_RADIUS = 34;
/** Under the call bar on the half sheet. */
const HALF_FOOT = 12;
/** The call bar's height. */
const BAR = 52;
const SHEET_SPRING = { damping: 26, stiffness: 240, mass: 0.9 };

/**
 * The sheet, half or full. Its height is the one thing that moves, on the UI
 * thread, so the handle follows a finger and the call bar stays at its foot.
 * It is only ever sized and moved, never faded: Liquid Glass loses its
 * backdrop under an animated opacity.
 *
 * It's there for the whole call. As the floating orb it waits below the screen
 * (`away`) with only the character in it, paused, so opening it loads nothing.
 */
function Sheet({ detent, away, onGone }: { detent: Detent; away: boolean; onGone: () => void }) {
  const insets = useSafeAreaInsets();
  const { height } = useWindowDimensions();
  const still = useReducedMotion();
  const half = Math.round(Math.max(height * HALF, Math.min(HALF_MIN, height * 0.72)));
  const tall = useSharedValue(detent === "full" ? height : half);
  // How far it's pushed below its place; `height` is out of sight.
  const down = useSharedValue(height);
  const from = useSharedValue(0);
  // Sliding away it still looks as it did; out of sight it's made ready for the half sheet.
  const [last, setLast] = useState<Detent>(detent);
  if (detent !== "orb" && detent !== last) setLast(detent);
  const look: Detent = detent !== "orb" ? detent : away ? "half" : last;
  const full = look === "full";
  const { companionName } = useGlassesConfig();
  const openPage = useOpenPage();
  const { ask } = useFocusedAsk();
  const asked = ask?.kind === "question" || ask?.kind === "approval";

  // The full screen starts with subtitles only, and keeps what you chose for the rest of the call.
  const [reading, setReading] = useState(false);
  // Nothing said yet and nothing asked: only the companion and Start talking, at either size. Sliding away, it stays as it was.
  const standby = useGlasses((v) => v.standby);
  const [quiet, setQuiet] = useState(standby && !asked);
  if (detent !== "orb" && quiet !== (standby && !asked)) setQuiet(standby && !asked);
  const listed = !quiet && (!full || reading);
  /** 1 with the conversation under the companion, 0 with subtitles only. */
  const words = useSharedValue(listed ? 1 : 0);
  // The list stays until it has folded away.
  const [folded, setFolded] = useState(!listed);
  if (listed && folded) setFolded(false);
  useEffect(() => {
    words.value = withTiming(listed ? 1 : 0, { duration: still ? 0 : 320, easing: Easing.inOut(Easing.cubic) }, (done) => {
      if (done && !listed) runOnJS(setFolded)(true);
    });
  }, [listed, still, words]);

  const lowRoom = asked ? ROOM_ASKED : quiet ? half - HALF_MARGIN * 2 - HALF_FOOT - BAR - (GRIP + HEADER) : ROOM_HALF;
  const low = useSharedValue(lowRoom);
  useEffect(() => {
    low.value = withTiming(lowRoom, { duration: 260 });
  }, [lowRoom, low]);

  /** 0 at half, 1 at full. */
  const grown = useDerivedValue(() => Math.min(Math.max((tall.value - half) / (height - half), 0), 1));

  const bar = GRIP + HEADER;
  const readingRoom = Math.max(height * ROOM_READING - insets.top - bar, ROOM_ASKED);
  const openRoom = height * ROOM_SUBTITLES - insets.top - bar;
  /** The part of the stage that's in the clear. */
  const stageTop = useDerivedValue(() => bar + insets.top * grown.value);
  const stageRoom = useDerivedValue(() => interpolate(grown.value, [0, 1], [low.value, openRoom + (readingRoom - openRoom) * words.value]));

  useEffect(() => {
    if (detent === "orb") {
      down.value = withTiming(height, { duration: still ? 0 : 240, easing: Easing.in(Easing.cubic) }, (done) => {
        if (!done) return;
        tall.value = half;
        runOnJS(onGone)();
      });
      return;
    }
    const to = detent === "full" ? height : half;
    // Coming up from below the screen, it's already the right size.
    tall.value = still || down.value >= height ? to : withSpring(to, SHEET_SPRING);
    down.value = still ? 0 : withSpring(0, SHEET_SPRING);
  }, [detent, height, half, still, tall, down, onGone]);

  const land = (to: Detent) => {
    tap();
    glassesSession().setDetent(to);
  };

  // One for the bar, one for the stage behind it: a gesture can only be on one view.
  const makeDrag = () => Gesture.Pan()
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
    const p = grown.value;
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
  const veil = useAnimatedStyle(() => ({ opacity: interpolate(grown.value, [0, 1], [0.62, 1]) }));
  const room = useAnimatedStyle(() => ({
    paddingTop: interpolate(grown.value, [0, 1], [0, insets.top]),
    paddingBottom: interpolate(grown.value, [0, 1], [HALF_FOOT, Math.max(insets.bottom, HALF_FOOT)]),
  }));

  const upper = useAnimatedStyle(() => ({ flexGrow: 1 - words.value, flexBasis: bar + interpolate(grown.value, [0, 1], [low.value, readingRoom]) }));
  const lower = useAnimatedStyle(() => ({ flexGrow: words.value }));
  // The full screen's shades reach up over the character's legs. The half sheet shows it head to chest, so there
  // nothing is shaded above the words themselves.
  const above = useAnimatedStyle(() => ({ opacity: grown.value }));
  const scrim = useAnimatedStyle(() => ({ top: -SCRIM_RISE * grown.value }));
  const foot = useAnimatedStyle(() => ({ opacity: interpolate(grown.value, [0, 1], [0.4, 1]) }));
  const shadeFull = useAnimatedStyle(() => ({ opacity: words.value * grown.value }));
  const shadeHalf = useAnimatedStyle(() => ({ opacity: words.value * (1 - grown.value) }));

  return (
    <Animated.View
      style={[styles.sheet, frame]}
      pointerEvents={detent === "orb" ? "none" : "auto"}
      accessibilityViewIsModal={detent === "full"}
      accessibilityElementsHidden={detent === "orb"}
      importantForAccessibility={detent === "orb" ? "no-hide-descendants" : "auto"}
    >
      <GlassSurface radius={HALF_RADIUS} scheme="dark" style={StyleSheet.absoluteFill} />
      <Animated.View pointerEvents="none" style={[StyleSheet.absoluteFill, { backgroundColor: c.bg }, veil]} />
      <GestureDetector gesture={makeDrag()}>
        <View style={StyleSheet.absoluteFill}>
          {/* On the full screen the companion is what you look at: a stray touch doesn't leave it. Its name still opens its page. */}
          <Pressable
            style={StyleSheet.absoluteFill}
            onPress={() => {
              if (full) return setReading(false);
              tap();
              openPage();
            }}
            disabled={full && !reading}
            accessible={!full}
            accessibilityRole="button"
            accessibilityLabel={companionName}
            accessibilityHint="Opens its page. The conversation goes on"
          />
        </View>
      </GestureDetector>
      <Companion3DStage fallbackSize={220} top={stageTop} room={stageRoom} framing={framingOf(look)} paused={detent === "orb"} away={away} brief={asked && !full} />
      {!away && (
        <Animated.View pointerEvents="box-none" style={[styles.sheetBody, room]}>
          <Animated.View pointerEvents="none" style={[styles.vignette, { height: bar + insets.top + 36 }, above]}>
            <Fade to="clear" strength={0.72} />
          </Animated.View>
          <Animated.View pointerEvents="box-none" style={[styles.upper, upper]}>
            <GestureDetector gesture={makeDrag()}>
              <View>
                <View style={styles.grip}>
                  <View style={[styles.handle, { backgroundColor: alpha(c.accent, 0.28) }]} />
                </View>
                <Header detent={look} reading={reading} onReading={setReading} />
              </View>
            </GestureDetector>
          </Animated.View>
          <Animated.View pointerEvents="box-none" style={[styles.lower, lower]}>
            <Animated.View pointerEvents="none" style={[styles.scrim, scrim]}>
              <Animated.View style={[StyleSheet.absoluteFill, foot]}>
                <Fade to="dark" strength={0.82} />
              </Animated.View>
              <Animated.View style={[StyleSheet.absoluteFill, shadeFull]}>
                <Fade to="dark" by={0.36} strength={0.74} />
              </Animated.View>
              <Animated.View style={[StyleSheet.absoluteFill, shadeHalf]}>
                <Fade to="dark" by={0.14} strength={0.74} />
              </Animated.View>
            </Animated.View>
            {!folded && <TranscriptList asks={listed} full={full} />}
            {!listed && <SubtitleArea onOpen={() => setReading(true)} />}
            <Notice />
            <Sending />
            <CallBar floating={full} />
          </Animated.View>
        </Animated.View>
      )}
    </Animated.View>
  );
}

const ORB_BUBBLE = 80;
const EDGE_GAP = 14;
/** Where the orb was left, for the next time it's shown. */
let parked: { right: boolean; y: number | null } = { right: true, y: null };

/**
 * The floating orb, where there's no bottom bar to hold the companion: the rest of the app
 * stays usable while you talk. Drag it to either edge; tap it to open the conversation.
 */
function FloatingVoiceOrb() {
  const { c: app, dark } = useTheme();
  const { companionName, companionAvatar } = useGlassesConfig();
  const insets = useSafeAreaInsets();
  const { width, height } = useWindowDimensions();
  const still = useReducedMotion();
  const stage = useStage();
  const activity = useGlasses((v) => v.toolActivity);
  const agentLine = useGlasses((v) => v.agentLine);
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
    glassesSession().reopen();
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
    : (activity ?? (agentLine && (stage.orb === "speaking" || stage.orb === "listening") ? agentLine : stage.short));
  const tone = stage.orb === "confirming" || asking ? app.amber : stage.orb === "listening" || stage.orb === "speaking" ? (dark ? SILVER.main : SILVER.depth) : app.textSecondary;

  return (
    <Animated.View pointerEvents="box-none" style={[styles.floatAnchor, place]}>
      {/* Hangs off the orb's inner side, so it can't move the orb or leave the screen. */}
      <Pressable
        onPress={open}
        accessibilityRole="button"
        accessibilityLabel={`${companionName}: ${stage.short}${asking ? ". An agent needs you" : ""}. Opens the conversation`}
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
          <View accessible accessibilityRole="button" accessibilityLabel={`${companionName}: ${stage.short}. Tap to open, drag to move`}>
            <GlassSurface radius={ORB_BUBBLE / 2} shape="circle" effect="clear" interactive scheme="dark" style={styles.floatBubble}>
              <CompanionPortrait choice={companionAvatar} size={74} live />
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
 * The conversation, over everything, in one of three sizes: minimized (in the bottom bar, or floating), a sheet
 * over the lower half with the app still in use above it, or the full screen.
 */
export function VoiceStage() {
  const present = useGlasses((v) => (v.live || v.standby) && v.sheetOpen);
  const chosen = useGlasses((v) => v.detent);
  const detent: Detent = present ? chosen : "orb";
  const open = detent !== "orb";
  // Below the screen, or not there yet. The sheet is kept for the whole call, and after it until it has slid away.
  const [away, setAway] = useState(true);
  if (open && away) setAway(false);
  const gone = useCallback(() => setAway(true), []);
  const dock = useCompanionDock();

  // Its own page is a modal, so it shows the setup itself. It has the call at its top too, so nothing floats over it.
  const onItsPage = usePathname() === "/concierge";
  const setup = onItsPage ? null : <CompanionSetup />;

  if (away && !present) return setup;
  return (
    <FullWindowOverlay unstable_accessibilityContainerViewIsModal={detent === "full"}>
      <GestureHandlerRootView pointerEvents="box-none" style={StyleSheet.absoluteFill}>
        <Sheet detent={detent} away={away} onGone={gone} />
        {!onItsPage && present && !open && !dock.docked && <FloatingVoiceOrb />}
        {open && <TranscriptPhotoViewer />}
        {detent === "full" && <StatusBar style="light" />}
      </GestureHandlerRootView>
    </FullWindowOverlay>
  );
}

const styles = StyleSheet.create({
  sheet: { position: "absolute", overflow: "hidden", borderCurve: "continuous" },
  sheetBody: { flex: 1, paddingHorizontal: 14 },
  vignette: { position: "absolute", top: 0, left: 0, right: 0 },
  // Over the shades: the name and buttons are never dimmed.
  upper: { flexShrink: 1, minHeight: GRIP + HEADER, zIndex: 2 },
  lower: { flexShrink: 0, gap: 8 },
  // Runs to the foot of the sheet. On the full screen it starts well above the words, so nothing shows where it begins.
  scrim: { position: "absolute", bottom: -48, left: -14, right: -14 },
  subtitles: { alignItems: "center", gap: 8 },
  subtitle: { maxWidth: "96%", paddingHorizontal: 16, paddingVertical: 10 },
  subtitleText: { textAlign: "center" },
  activity: { alignSelf: "center" },
  asked: { alignSelf: "stretch", flexGrow: 0 },
  grip: { height: GRIP, alignItems: "center", justifyContent: "center" },
  handle: { width: 38, height: 5, borderRadius: 2.5 },
  header: { flexDirection: "row", alignItems: "center", gap: 6, minHeight: HEADER },
  who: { flex: 1, minWidth: 0, gap: 2, paddingLeft: 4, alignItems: "flex-start" },
  title: { fontSize: type.title, fontWeight: "600", letterSpacing: -0.2 },
  status: { flexDirection: "row", alignItems: "center", gap: 5, maxWidth: "100%" },
  statusPill: { height: 22, paddingHorizontal: 8 },
  statusText: { flexShrink: 1, fontSize: type.caption },
  button: { alignItems: "center", justifyContent: "center" },
  notice: { flexDirection: "row", alignItems: "flex-start", gap: 8, paddingHorizontal: 12, paddingVertical: 10 },
  noticeText: { flex: 1, fontSize: type.caption, lineHeight: 17 },
  transcript: { flex: 1, minHeight: 0 },
  // To the sheet's edges, so its scroll bar is at the side of the screen and not beside the words.
  list: { flex: 1, marginHorizontal: -14 },
  topFade: { position: "absolute", top: -26, left: -14, right: -14, height: 52 },
  topFadeHalf: { top: -4, height: 32 },
  latest: { position: "absolute", bottom: 8, alignSelf: "center", flexDirection: "row", alignItems: "center", gap: 5, height: 32, paddingHorizontal: 13, borderWidth: StyleSheet.hairlineWidth },
  latestText: { fontSize: type.caption, fontWeight: "600" },
  listContent: { flexGrow: 1, gap: 12, paddingHorizontal: 18, paddingTop: 30, paddingBottom: 10 },
  words: { fontSize: type.body, lineHeight: 22 },
  agent: { alignSelf: "flex-start", maxWidth: "94%" },
  you: { alignSelf: "flex-end", maxWidth: "84%", paddingHorizontal: 13, paddingVertical: 8, borderWidth: StyleSheet.hairlineWidth },
  hint: { textAlign: "center", paddingHorizontal: 18 },
  tool: { alignSelf: "flex-start", flexDirection: "row", alignItems: "center", gap: 6, height: 26, paddingHorizontal: 10 },
  toolText: { fontSize: type.caption, fontWeight: "500" },
  spinner: { transform: [{ scale: 0.6 }], width: 12, height: 12 },
  photo: { alignSelf: "flex-start", width: PHOTO_MAX_W, maxWidth: "84%", gap: 6 },
  photoFrame: { width: "100%", overflow: "hidden", borderWidth: StyleSheet.hairlineWidth },
  photoGone: { flexDirection: "row", alignItems: "center", gap: 7, height: 44, paddingHorizontal: 12, borderWidth: StyleSheet.hairlineWidth },
  photoCaption: { flexDirection: "row", alignItems: "center", gap: 6, minHeight: 22, paddingHorizontal: 2 },
  photoMeta: { flexShrink: 1, fontSize: type.caption, fontWeight: "500" },
  retry: { height: 22, paddingHorizontal: 10, alignItems: "center", justifyContent: "center", marginLeft: 2 },
  retryText: { fontSize: type.caption, fontWeight: "600" },
  sending: { alignSelf: "center", flexDirection: "row", alignItems: "center", gap: 14, height: 36, paddingHorizontal: 16 },
  sendingText: { fontSize: type.small, fontWeight: "500" },
  bar: { height: BAR, flexDirection: "row", alignItems: "center", gap: 8, paddingHorizontal: 6, borderWidth: StyleSheet.hairlineWidth },
  startBtn: { flex: 1, height: 40, flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 8, paddingHorizontal: 16 },
  startBtnText: { fontSize: type.small, fontWeight: "600", letterSpacing: -0.1 },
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
