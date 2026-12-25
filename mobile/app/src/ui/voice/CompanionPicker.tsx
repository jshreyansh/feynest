import * as Haptics from "expo-haptics";
import { Pressable, StyleSheet, Text, TextInput, View } from "react-native";
import { COMPANION_CHOICES, COMPANION_NAME_MAX, DEFAULT_COMPANION_NAME, type CompanionChoice } from "../../voice/companion";
import { squircle } from "../Glass";
import { alpha, palettes, type, type Palette } from "../theme";
import { CompanionPortrait } from "./CompanionPortrait";

/** What the companion is called. Used by the first Talk and by Rename. */
export function NameField({ value, onChange, autoFocus, center, c }: { value: string; onChange: (name: string) => void; autoFocus?: boolean; center?: boolean; c: Palette }) {
  return (
    <TextInput
      value={value}
      onChangeText={onChange}
      autoFocus={autoFocus}
      placeholder={DEFAULT_COMPANION_NAME}
      placeholderTextColor={c.textMuted}
      accessibilityLabel="Name"
      maxLength={COMPANION_NAME_MAX}
      autoCapitalize="words"
      autoCorrect={false}
      spellCheck={false}
      returnKeyType="done"
      selectTextOnFocus
      clearButtonMode={center ? "never" : "while-editing"}
      style={[styles.input, squircle(14), { color: c.text, backgroundColor: alpha(c.accent, 0.07), borderColor: c.borderSubtle }, center && styles.center]}
    />
  );
}

const PREVIEW = 72;

/** Everyone it can be, each as you'll see it, side by side. */
export function AvatarPicker({ value, onChange, c }: { value: CompanionChoice; onChange: (companion: CompanionChoice) => void; c: Palette }) {
  return (
    <View accessibilityRole="radiogroup" accessibilityLabel="Companion" style={styles.cards}>
      {COMPANION_CHOICES.map(({ id, label, detail }) => {
        const on = id === value;
        return (
          <Pressable
            key={id}
            onPress={() => {
              if (on) return;
              void Haptics.selectionAsync();
              onChange(id);
            }}
            accessibilityRole="radio"
            accessibilityLabel={detail ? `${label}, ${detail}` : label}
            accessibilityState={{ selected: on }}
            style={({ pressed }) => [
              styles.card,
              squircle(20),
              { backgroundColor: on ? c.surfaceElevated : alpha(c.accent, 0.05), borderColor: on ? c.accent : c.borderSubtle, transform: [{ scale: pressed ? 0.97 : 1 }] },
              on && [styles.lifted, { shadowColor: palettes.dark.drawerBg }],
            ]}
          >
            <CompanionPortrait choice={id} size={PREVIEW} />
            <Text style={[styles.label, { color: on ? c.text : c.textSecondary }]} numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.8}>
              {label}
              {detail && <Text style={[styles.detail, { color: on ? c.textSecondary : c.textMuted }]}> {detail}</Text>}
            </Text>
          </Pressable>
        );
      })}
    </View>
  );
}

const styles = StyleSheet.create({
  cards: { flexDirection: "row", gap: 8 },
  // The same width each, whatever its name.
  card: { flex: 1, minWidth: 0, alignItems: "center", gap: 9, paddingTop: 13, paddingBottom: 11, paddingHorizontal: 2, borderWidth: 1.5 },
  lifted: { shadowOpacity: 0.18, shadowRadius: 10, shadowOffset: { width: 0, height: 4 } },
  label: { fontSize: type.small, fontWeight: "600" },
  detail: { fontWeight: "400" },
  input: { height: 50, paddingHorizontal: 14, borderWidth: StyleSheet.hairlineWidth, fontSize: type.title, fontWeight: "600" },
  center: { textAlign: "center" },
});
