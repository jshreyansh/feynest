import * as Haptics from "expo-haptics";
import { Glasses, Laptop, Monitor, Plus, Server, Smartphone, Watch, type LucideIcon } from "lucide-react-native";
import { useState } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { GlassSurface, squircle } from "../../Glass";
import { type, useTheme } from "../../theme";
import { Drift, type ShowcaseProps } from "./Fit";

const GROW = 1.12;

const MACHINES: readonly { name: string; detail: string; Icon: LucideIcon }[] = [
  { name: "Personal", detail: "MacBook Pro · 2 workdesks", Icon: Laptop },
  { name: "Work", detail: "Work Studio · 3 workdesks", Icon: Monitor },
  { name: "Cloud VM", detail: "Linux VM · 1 workdesk", Icon: Server },
];

/** Two rows of two. */
const SURFACES: readonly (readonly { name: string; Icon: LucideIcon; beta?: boolean }[])[] = [
  [
    { name: "Laptops & PCs", Icon: Laptop },
    { name: "iPhone", Icon: Smartphone },
  ],
  [
    { name: "Apple Watch", Icon: Watch },
    { name: "Meta Glasses", Icon: Glasses, beta: true },
  ],
];

/** The devices sheet with sample machines in it, and everything that reaches them. */
export function DevicesShowcase({ index, position, onPairPress, pairHint }: ShowcaseProps & { onPairPress: () => void; pairHint: string }) {
  const { c } = useTheme();
  const [picked, setPicked] = useState("Personal");
  const pick = (name: string) => {
    void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
    setPicked(name);
  };
  return (
    <View style={styles.stack}>
      <GlassSurface radius={22} effect="regular" style={styles.machines}>
        <View style={styles.head}>
          <Text maxFontSizeMultiplier={GROW} numberOfLines={1} style={[styles.title, { color: c.text }]}>
            Machines running Feynest
          </Text>
          {/* The pager or the scanner ticks as it opens, so this has no haptic of its own. */}
          <Pressable
            onPress={onPairPress}
            hitSlop={8}
            accessibilityRole="button"
            accessibilityLabel="Pair a machine"
            accessibilityHint={pairHint}
            style={({ pressed }) => [styles.pairPill, squircle(16), { backgroundColor: pressed ? c.surfaceHover : c.accentSoft, borderColor: c.border }]}
          >
            <Plus size={14} color={c.text} strokeWidth={2.4} />
            <Text maxFontSizeMultiplier={GROW} style={[styles.pairPillText, { color: c.text }]}>
              Pair
            </Text>
          </Pressable>
        </View>
        {MACHINES.map(({ name, detail, Icon }) => {
          const on = picked === name;
          return (
            <Pressable
              key={name}
              onPress={() => pick(name)}
              accessibilityRole="button"
              accessibilityState={{ selected: on }}
              accessibilityLabel={`${name}, ${detail}, online`}
              style={({ pressed }) => [styles.machine, squircle(16), (on || pressed) && { backgroundColor: c.accentSoft }]}
            >
              <View style={[styles.tile, squircle(10), { backgroundColor: c.accentSoft }]}>
                <Icon size={17} color={on ? c.text : c.textSecondary} strokeWidth={1.9} />
              </View>
              <View style={styles.flex}>
                <Text maxFontSizeMultiplier={GROW} numberOfLines={1} style={[styles.name, { color: c.text }]}>
                  {name}
                </Text>
                <Text maxFontSizeMultiplier={GROW} numberOfLines={1} style={[styles.detail, { color: c.textSecondary }]}>
                  {detail}
                </Text>
              </View>
              <View style={[styles.dot, { backgroundColor: c.green }]} />
              <Text maxFontSizeMultiplier={GROW} style={[styles.online, { color: c.textSecondary }]}>
                Online
              </Text>
            </Pressable>
          );
        })}
      </GlassSurface>

      <Drift index={index} position={position} by={20}>
        <GlassSurface radius={20} effect="regular" style={styles.surfaces}>
          <Text maxFontSizeMultiplier={GROW} style={[styles.label, { color: c.textSecondary }]}>
            CONNECTED SURFACES
          </Text>
          {SURFACES.map((row) => (
            <View key={row[0].name} style={styles.row}>
              {row.map(({ name, Icon, beta }) => (
                <View key={name} accessible accessibilityLabel={beta ? `${name}, beta` : name} style={[styles.surface, squircle(13), { backgroundColor: c.accentSoft }]}>
                  <Icon size={16} color={c.text} strokeWidth={1.9} />
                  <View style={styles.surfaceLabel}>
                    <Text allowFontScaling={false} numberOfLines={1} style={[styles.surfaceName, { color: c.text }]}>
                      {name}
                    </Text>
                    {beta && (
                      <View style={[styles.beta, { backgroundColor: c.amberSoft }]}>
                        <Text allowFontScaling={false} style={[styles.betaText, { color: c.onboardingKicker }]}>
                          Beta
                        </Text>
                      </View>
                    )}
                  </View>
                </View>
              ))}
            </View>
          ))}
        </GlassSurface>
      </Drift>
    </View>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  stack: { gap: 12 },
  machines: { padding: 6, gap: 2 },
  head: { flexDirection: "row", alignItems: "center", gap: 10, paddingLeft: 10, paddingRight: 6, paddingTop: 6, paddingBottom: 4 },
  title: { flex: 1, fontSize: 15.5, fontWeight: "700", letterSpacing: -0.3 },
  pairPill: { height: 32, paddingHorizontal: 11, flexDirection: "row", alignItems: "center", gap: 5, borderWidth: StyleSheet.hairlineWidth },
  pairPillText: { fontSize: 13, fontWeight: "600", letterSpacing: -0.1 },
  machine: { flexDirection: "row", alignItems: "center", paddingHorizontal: 10, paddingVertical: 8 },
  tile: { width: 34, height: 34, marginRight: 11, alignItems: "center", justifyContent: "center" },
  name: { fontSize: 15, lineHeight: 19, fontWeight: "600", letterSpacing: -0.2 },
  detail: { fontSize: 12.5, lineHeight: 17 },
  dot: { width: 6.5, height: 6.5, borderRadius: 3.5, marginLeft: 8, marginRight: 6 },
  online: { fontSize: 12.5 },
  surfaces: { paddingHorizontal: 6, paddingTop: 11, paddingBottom: 6, gap: 6 },
  label: { paddingHorizontal: 10, paddingBottom: 2, fontFamily: type.mono, fontSize: 10, lineHeight: 13, letterSpacing: 0.6 },
  row: { flexDirection: "row", gap: 6 },
  // On a 375-point screen a chip is 154 wide, and "Meta Glasses" with its Beta takes 151.
  surface: { flex: 1, height: 38, flexDirection: "row", alignItems: "center", gap: 8, paddingHorizontal: 9 },
  surfaceLabel: { flex: 1, flexDirection: "row", alignItems: "center", gap: 4 },
  surfaceName: { flexShrink: 1, fontSize: 12.5, fontWeight: "500", letterSpacing: -0.1 },
  beta: { borderRadius: 6, paddingHorizontal: 3.5, paddingVertical: 1.5 },
  betaText: { fontSize: 9, fontWeight: "700" },
});
