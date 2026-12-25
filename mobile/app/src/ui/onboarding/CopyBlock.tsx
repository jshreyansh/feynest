import { StyleSheet, Text, View } from "react-native";
import { type, useTheme } from "../theme";
import type { OnboardingBeat } from "./story";

/** Larger text settings still apply, up to where two lines stay two lines. */
const GROW = 1.12;

/** A stop's words. `error` takes the body's place, so nothing below it moves. */
export function CopyBlock({ beat, narrow, error, busy }: { beat: OnboardingBeat; narrow: boolean; error?: string; busy?: string }) {
  const { c } = useTheme();
  const headline = narrow ? styles.titleNarrow : styles.titleWide;
  return (
    <View style={styles.copy}>
      <Text maxFontSizeMultiplier={GROW} style={[styles.kicker, { color: c.onboardingKicker }]}>
        {beat.kicker}
      </Text>
      <Text accessibilityRole="header" maxFontSizeMultiplier={GROW} style={[styles.title, headline, { color: c.text }]}>
        {beat.title}
        <Text style={{ color: c.textSecondary }}>{beat.titleMore}</Text>
      </Text>
      <Text
        maxFontSizeMultiplier={GROW}
        // The longest body runs a word over two lines on the narrowest iPhones. A problem is always shown whole.
        {...(error || busy ? null : { numberOfLines: 2, adjustsFontSizeToFit: true, minimumFontScale: 0.8 })}
        accessibilityRole={error ? "alert" : undefined}
        accessibilityLiveRegion={error || busy ? "polite" : "none"}
        style={[styles.body, { color: error ? c.red : busy ? c.text : c.textSecondary }]}
      >
        {error ?? busy ?? beat.body}
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  copy: { flexShrink: 0, paddingHorizontal: 24, paddingTop: 12, paddingBottom: 14 },
  kicker: { fontFamily: type.mono, fontSize: 11, lineHeight: 15, letterSpacing: 0.7 },
  title: { marginTop: 7, fontWeight: "700", letterSpacing: -0.7 },
  // Two lines are always kept, so every stop's words sit on the same lines.
  titleWide: { fontSize: 28, lineHeight: 33, minHeight: 66 },
  titleNarrow: { fontSize: 26, lineHeight: 31, minHeight: 62 },
  body: { marginTop: 8, fontSize: 15, lineHeight: 21, minHeight: 42 },
});
