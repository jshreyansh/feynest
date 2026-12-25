import * as Haptics from "expo-haptics";
import { useCallback, useEffect, useState, type ComponentType } from "react";
import { AppState, Pressable, StyleSheet, Text, View } from "react-native";
import Animated, { useAnimatedStyle, useSharedValue, withTiming, type SharedValue } from "react-native-reanimated";
import { FeynestAvatarView, isNativeAvatarAvailable, type AvatarFraming, type AvatarStatusEvent, type FeynestAvatarViewProps } from "../../../modules/feynest-avatar";
import { avatarLoadOf, avatarStateOf, COMPANION_MODELS, type AvatarLoad, type CompanionCharacter } from "../../voice/companion";
import { useGlassesConfig } from "../../voice/glassesConfig";
import { useGlasses } from "../../voice/glassesSession";
import { squircle } from "../Glass";
import { alpha, palettes, type } from "../theme";
import { LiveCompanion } from "./LiveCompanion";
import { useStage } from "./useStage";

/** Dark like the stage it stands on. */
const c = palettes.dark;

interface StageProps {
  /** The orb's size with the sheet fully open, when that's the choice, in builds without 3D, and until the character is here. */
  fallbackSize: number;
  /** The part of the stage nothing lies over: where it starts, and its height. The orb and the words stand in the middle of it. */
  top: SharedValue<number>;
  room: SharedValue<number>;
  framing: AvatarFraming;
  paused?: boolean;
  /** Out of sight: the character is kept ready, and nothing else is drawn. */
  away?: boolean;
  /** No room for words: just who's there. */
  brief?: boolean;
}

/** The app is in front. Nobody sees a frame drawn while it isn't. */
function useAppActive(): boolean {
  const [active, setActive] = useState(AppState.currentState === "active");
  useEffect(() => {
    const sub = AppState.addEventListener("change", (s) => setActive(s === "active"));
    return () => sub.remove();
  }, []);
  return active;
}

const ORB_MIN = 56;

/** The orb, drawn once at full size and scaled to the room there is, less what's `kept` for its glow and the words under it. */
function Orb({ size, room, kept }: { size: number; room: SharedValue<number>; kept: number }) {
  const box = useAnimatedStyle(() => {
    const d = Math.min(size, Math.max(ORB_MIN, room.value - kept));
    return { width: d, height: d };
  });
  const scale = useAnimatedStyle(() => ({ transform: [{ scale: Math.min(size, Math.max(ORB_MIN, room.value - kept)) / size }] }));
  return (
    <Animated.View style={[styles.center, box]}>
      <Animated.View style={[{ width: size, height: size }, scale]}>
        <LiveCompanion size={size} seamless />
      </Animated.View>
    </Animated.View>
  );
}

const sameLoad = (a: AvatarLoad, b: AvatarLoad): boolean => a.phase === b.phase && a.progress === b.progress && a.detail === b.detail;

/** One try at the character: the orb and how far along it is, until it's ready. */
function Avatar({ companion, View3D, fallbackSize, top, room, framing, paused, away, brief, onRetry }: StageProps & { companion: CompanionCharacter; View3D: ComponentType<FeynestAvatarViewProps>; onRetry: () => void }) {
  const working = useGlasses((v) => v.toolActivity !== null);
  const { orb } = useStage();
  const active = useAppActive();
  const model = COMPANION_MODELS[companion];
  const [load, setLoad] = useState<AvatarLoad>(() => avatarLoadOf({ phase: "idle" }, model.bytes));

  const onStatus = useCallback(
    (e: { nativeEvent: AvatarStatusEvent }) => {
      const next = avatarLoadOf(e.nativeEvent, model.bytes);
      setLoad((was) => (sameLoad(was, next) ? was : next));
    },
    [model.bytes],
  );

  // It comes in over the orb once its first frame is drawn, never half-made.
  const ready = load.phase === "ready";
  const seen = useSharedValue(0);
  useEffect(() => {
    seen.value = withTiming(ready ? 1 : 0, { duration: 180 });
  }, [ready, seen]);
  const shown = useAnimatedStyle(() => ({ opacity: seen.value }));
  const clear = useAnimatedStyle(() => ({ top: top.value, height: room.value }));
  const gone = useAnimatedStyle(() => ({ opacity: 1 - seen.value }));
  // The orb goes as the character comes, and is only dropped once it's out of sight.
  const [covered, setCovered] = useState(false);
  if (!ready && covered) setCovered(false);
  useEffect(() => {
    if (!ready) return;
    const t = setTimeout(() => setCovered(true), 220);
    return () => clearTimeout(t);
  }, [ready]);

  return (
    <>
      <Animated.View pointerEvents="none" style={[StyleSheet.absoluteFill, shown]}>
        <View3D
          companion={companion}
          state={avatarStateOf(orb, working)}
          framing={framing}
          modelUrl={model.url}
          modelSha256={model.sha256}
          modelBytes={model.bytes}
          paused={!!paused || !active}
          onStatus={onStatus}
          style={StyleSheet.absoluteFill}
        />
      </Animated.View>
      {!away && !covered && (
        <Animated.View pointerEvents="box-none" style={[styles.clear, styles.center, styles.waiting, clear, gone]}>
          <Orb size={fallbackSize} room={room} kept={brief ? 24 : 92} />
          {load.title && !brief && (
            <View pointerEvents="box-none" style={styles.words}>
              <Text style={[styles.title, { color: c.text }]} accessibilityLiveRegion={load.phase === "downloading" ? "none" : "polite"}>
                {load.title}
              </Text>
              {load.phase === "downloading" && (
                <View
                  accessibilityRole="progressbar"
                  accessibilityLabel="Downloading companion"
                  accessibilityValue={{ min: 0, max: 100, now: Math.round(load.progress * 100) }}
                  style={[styles.track, { backgroundColor: alpha(c.accent, 0.14) }]}
                >
                  <View style={[styles.fill, { backgroundColor: c.accent, width: `${load.progress * 100}%` }]} />
                </View>
              )}
              {load.detail && <Text style={[styles.detail, { color: c.textSecondary }]}>{load.detail}</Text>}
              {load.phase === "error" && (
                <Pressable
                  onPress={() => {
                    void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
                    onRetry();
                  }}
                  hitSlop={10}
                  accessibilityRole="button"
                  accessibilityLabel="Retry loading your companion"
                  style={({ pressed }) => [styles.retry, squircle(15), { backgroundColor: alpha(c.accent, 0.14), transform: [{ scale: pressed ? 0.95 : 1 }] }]}
                >
                  <Text style={[styles.title, { color: c.text }]}>Retry</Text>
                </Pressable>
              )}
            </View>
          )}
        </Animated.View>
      )}
    </>
  );
}

/**
 * The companion on the big stage: the silver orb if that's the choice, or
 * where this build has no 3D, and then nothing is loaded or downloaded. Else
 * the 3D character, with the orb in its place until it's there. The conversation never waits for it.
 *
 * It fills whatever it's put in. Touches go through to what's behind it, except on Retry.
 */
export function Companion3DStage(props: StageProps) {
  const { companionAvatar } = useGlassesConfig();
  const [tries, setTries] = useState(0);
  const { top, room, fallbackSize, brief, away } = props;
  const clear = useAnimatedStyle(() => ({ top: top.value, height: room.value }));
  const View3D = isNativeAvatarAvailable() ? FeynestAvatarView : null;
  return (
    <View pointerEvents="box-none" style={StyleSheet.absoluteFill}>
      {View3D && companionAvatar !== "orb" ? (
        // Another character, or another try, starts from nothing.
        <Avatar key={`${companionAvatar}:${tries}`} {...props} companion={companionAvatar} View3D={View3D} onRetry={() => setTries((n) => n + 1)} />
      ) : away ? null : (
        <Animated.View pointerEvents="none" style={[styles.clear, styles.center, clear]}>
          <Orb size={fallbackSize} room={room} kept={brief ? 24 : 50} />
        </Animated.View>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  clear: { position: "absolute", left: 0, right: 0 },
  center: { alignItems: "center", justifyContent: "center" },
  waiting: { gap: 12 },
  words: { alignItems: "center", gap: 5 },
  title: { fontSize: type.caption, fontWeight: "600", fontVariant: ["tabular-nums"] },
  detail: { fontSize: type.micro, fontVariant: ["tabular-nums"] },
  track: { width: 168, height: 3, borderRadius: 1.5, overflow: "hidden" },
  fill: { height: 3, borderRadius: 1.5 },
  retry: { height: 30, paddingHorizontal: 16, alignItems: "center", justifyContent: "center", marginTop: 2 },
});
