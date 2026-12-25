import { ArrowRight, Check, ClipboardPaste, Compass, QrCode } from "lucide-react-native";
import { ActivityIndicator, Pressable, StyleSheet, Text, View } from "react-native";
import Animated, { Extrapolation, interpolate, useAnimatedStyle, type SharedValue } from "react-native-reanimated";
import { GlassSurface, squircle } from "../Glass";
import { useTheme } from "../theme";
import { LAST_BEAT, type OnboardingBeat } from "./story";

const INDICATOR = 34;
const CTA = 52;
const GAP = 10;
const SAMPLE = 48;
const PASTE = 40;

/** What the dock covers on every stop before Connect, over the bottom inset. */
export const DOCK_BASE = INDICATOR + CTA;

/** What Connect adds under the main button. */
export function secondaryHeight(sample: boolean): number {
  return sample ? GAP + SAMPLE + PASTE + 4 : PASTE + 4;
}

/** How far the dock has come up for Connect's extra buttons, in points. */
export function dockLift(position: number, extra: number): number {
  "worklet";
  return interpolate(position, [LAST_BEAT - 1, LAST_BEAT], [0, extra], Extrapolation.CLAMP);
}

function Dot({ index, position, color }: { index: number; position: SharedValue<number>; color: string }) {
  const style = useAnimatedStyle(() => {
    const away = Math.min(1, Math.abs(position.value - index));
    return { width: 20 - 14 * away, opacity: 1 - 0.76 * away };
  });
  return <Animated.View style={[styles.dot, { backgroundColor: color }, style]} />;
}

/**
 * The page dots, the main button, and Connect's other two ways in. Those wait
 * below the screen and the whole dock rises to make room for them, so the
 * stops before it hold no empty space. It only ever moves: Liquid Glass can't be faded.
 */
export function OnboardingDock({
  beats,
  position,
  nearest,
  bottom,
  showSteps,
  showSample,
  finish,
  busy,
  goTo,
  onScan,
  onTrySample,
  onPaste,
  onDone,
}: {
  beats: readonly OnboardingBeat[];
  position: SharedValue<number>;
  nearest: number;
  bottom: number;
  showSteps: boolean;
  showSample: boolean;
  /** The last stop ends the tour: Done, and none of the ways to pair. */
  finish: boolean;
  busy: boolean;
  goTo: (index: number) => void;
  onScan: () => void;
  onTrySample: () => void;
  onPaste: () => void;
  onDone: () => void;
}) {
  const { c } = useTheme();
  const last = beats.length - 1;
  const atEnd = nearest === last;
  const extra = finish ? 0 : secondaryHeight(showSample);
  const ending = finish ? "Done" : "Scan QR Code";
  const EndIcon = finish ? Check : QrCode;
  const hideBy = bottom + GAP;
  const rise = useAnimatedStyle(() => ({ transform: [{ translateY: extra - dockLift(position.value, extra) }] }));
  const tuck = useAnimatedStyle(() => ({ transform: [{ translateY: hideBy * (1 - dockLift(position.value, extra) / Math.max(1, extra)) }] }));
  const next = useAnimatedStyle(() => ({ opacity: interpolate(position.value, [last - 0.6, last - 0.4], [1, 0], Extrapolation.CLAMP) }));
  const end = useAnimatedStyle(() => ({ opacity: interpolate(position.value, [last - 0.6, last - 0.4], [0, 1], Extrapolation.CLAMP) }));

  return (
    <Animated.View pointerEvents="box-none" style={[styles.dock, { paddingBottom: bottom }, rise]}>
      {showSteps ? (
        <View
          style={styles.indicator}
          accessible
          accessibilityRole="adjustable"
          accessibilityLabel="Onboarding step"
          accessibilityValue={{ min: 1, max: beats.length, now: nearest + 1, text: `${nearest + 1} of ${beats.length}` }}
          accessibilityActions={[{ name: "increment" }, { name: "decrement" }]}
          onAccessibilityAction={(e) => !busy && goTo(nearest + (e.nativeEvent.actionName === "increment" ? 1 : -1))}
        >
          {beats.map((beat, i) => (
            <Pressable key={beat.key} onPress={() => goTo(i)} disabled={busy} hitSlop={{ top: 6, bottom: 6 }} style={styles.dotTarget}>
              <Dot index={i} position={position} color={c.text} />
            </Pressable>
          ))}
        </View>
      ) : (
        <View style={styles.indicator} />
      )}

      <Pressable
        onPress={() => (!atEnd ? goTo(nearest + 1) : finish ? onDone() : onScan())}
        disabled={busy}
        accessibilityRole="button"
        accessibilityLabel={atEnd ? ending : "Continue"}
        accessibilityState={{ disabled: busy, busy }}
        style={({ pressed }) => [styles.cta, squircle(16), { backgroundColor: c.accent, transform: [{ scale: pressed ? 0.98 : 1 }] }]}
      >
        {busy ? (
          <ActivityIndicator color={c.accentForeground} />
        ) : (
          <>
            <Animated.View style={[styles.ctaLabel, next]}>
              <Text style={[styles.ctaText, { color: c.accentForeground }]}>Continue</Text>
              <ArrowRight size={18} color={c.accentForeground} strokeWidth={2.2} />
            </Animated.View>
            <Animated.View style={[styles.ctaLabel, end]}>
              <EndIcon size={18} color={c.accentForeground} strokeWidth={2.2} />
              <Text style={[styles.ctaText, { color: c.accentForeground }]}>{ending}</Text>
            </Animated.View>
          </>
        )}
      </Pressable>

      {!finish && (
        <Animated.View
          style={[{ height: extra }, tuck]}
          pointerEvents={atEnd ? "auto" : "none"}
          accessibilityElementsHidden={!atEnd}
          importantForAccessibility={atEnd ? "auto" : "no-hide-descendants"}
        >
          {showSample && (
            <Pressable onPress={onTrySample} disabled={busy} accessibilityRole="button" style={({ pressed }) => [styles.sampleTarget, { transform: [{ scale: pressed ? 0.98 : 1 }] }]}>
              <GlassSurface radius={16} interactive style={styles.sample}>
                <Compass size={17} color={c.text} />
                <Text style={[styles.sampleText, { color: c.text }]}>Try Sample Workdesk</Text>
              </GlassSurface>
            </Pressable>
          )}
          <Pressable onPress={onPaste} disabled={busy} accessibilityRole="button" style={styles.paste}>
            <ClipboardPaste size={15} color={c.textSecondary} />
            <Text style={[styles.pasteText, { color: c.textSecondary }]}>Paste pairing link</Text>
          </Pressable>
        </Animated.View>
      )}
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  dock: { position: "absolute", left: 0, right: 0, bottom: 0, paddingHorizontal: 24 },
  indicator: { height: INDICATOR, flexDirection: "row", alignItems: "center", justifyContent: "center" },
  dotTarget: { height: INDICATOR, paddingHorizontal: 3, justifyContent: "center" },
  dot: { height: 6, borderRadius: 3 },
  cta: { height: CTA, alignItems: "center", justifyContent: "center" },
  ctaLabel: { position: "absolute", flexDirection: "row", alignItems: "center", gap: 8 },
  ctaText: { fontSize: 17, fontWeight: "600", letterSpacing: -0.3 },
  sampleTarget: { marginTop: GAP },
  sample: { height: SAMPLE, flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 8 },
  sampleText: { fontSize: 16, fontWeight: "600", letterSpacing: -0.25 },
  paste: { height: PASTE, marginTop: 4, flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 7 },
  pasteText: { fontSize: 14, fontWeight: "500" },
});
