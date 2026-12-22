import * as Haptics from "expo-haptics";
import { CircleAlert, RotateCcw, ScanFace, ShieldCheck } from "lucide-react-native";
import { Pressable, StyleSheet, Text, View } from "react-native";
import type { MobileApprovalAsk, MobileAsk } from "../../../../../shared/mobile-protocol";
import { macLink, useLink } from "../../link/app";
import { RISK_LABEL } from "../../link/words";
import { glassesSession, useGlasses } from "../../voice/glassesSession";
import { askKeyOf } from "../../voice/signalPool";
import { squircle } from "../Glass";
import { alpha, stripMarkdown, type, type Palette } from "../theme";

/** The ask on the line, from whichever Mac has it (the link's own objects; nothing new made here). */
export function useFocusedAsk(): { ask: MobileAsk | null; macId: string | null } {
  const key = useGlasses((v) => v.askKey);
  const macId = useLink((s) => (key ? (s.devices.find((d) => d.asks.some((a) => askKeyOf(d.macId, a) === key))?.macId ?? null) : null));
  const ask = useLink((s) => (key && macId ? (s.devices.find((d) => d.macId === macId)?.asks.find((a) => askKeyOf(macId, a) === key) ?? null) : null));
  return { ask, macId };
}

/** It can only be allowed with Face ID, never by voice. */
export const needsFaceId = (ask: MobileApprovalAsk): boolean => !!ask.risk || !ask.allowVia.includes("voice");

function Chip({ c, label, hint, color, strong, onPress }: { c: Palette; label: string; hint: string; color?: string; strong?: boolean; onPress: () => void }) {
  return (
    <Pressable
      onPress={() => {
        void Haptics.selectionAsync();
        onPress();
      }}
      accessibilityRole="button"
      accessibilityLabel={hint}
      style={({ pressed }) => [styles.chip, squircle(14), { backgroundColor: strong ? c.accentSoft : c.surface, borderColor: strong ? c.border : c.borderSubtle, opacity: pressed ? 0.72 : 1 }]}
    >
      <Text style={[styles.chipText, { color: color ?? c.text }]} numberOfLines={1}>
        {label}
      </Text>
    </Pressable>
  );
}

/** The question or permission on the line, answerable by tap as well as by voice. It sits on the sheet's glass, so it isn't glass itself. */
export function AskCard({ ask, macId, c }: { ask: MobileAsk; macId: string; c: Palette }) {
  const from = useGlasses((v) => v.askFrom);
  if (ask.kind !== "question" && ask.kind !== "approval") return null;
  const link = () => macLink().linkFor(macId);
  const isApproval = ask.kind === "approval";
  const risky = isApproval && needsFaceId(ask);
  const first = isApproval ? null : ask.questions[0];
  const title = isApproval ? "Permission" : ask.questions.length > 1 ? `${ask.questions.length} questions` : "Question";
  const options = first?.options ?? null;
  const tappable = !isApproval && ask.questions.length === 1 && !first?.multiSelect && !ask.secret && !!options?.length;
  return (
    <View style={[styles.card, squircle(20), { backgroundColor: alpha(c.accent, 0.07), borderColor: c.border }]}>
      <View style={styles.head}>
        {isApproval ? <ShieldCheck size={15} color={risky ? c.amber : c.textSecondary} /> : <CircleAlert size={15} color={c.textSecondary} />}
        <Text style={[styles.title, { color: c.textSecondary }]} numberOfLines={1}>
          {from ? `${title} · ${from}` : title}
        </Text>
        <Pressable onPress={() => glassesSession().repeatPrompt()} hitSlop={14} accessibilityRole="button" accessibilityLabel="Say it again">
          <RotateCcw size={15} color={c.textSecondary} />
        </Pressable>
      </View>
      <Text style={[styles.body, { color: c.text }]}>
        {isApproval ? ask.readBack : stripMarkdown(first?.question ?? "")}
      </Text>
      {tappable && first && options ? (
        <View style={styles.row}>
          {options.slice(0, 4).map((o, i) => (
            <Chip
              key={o.label}
              c={c}
              label={`${i + 1}. ${o.label}`}
              hint={`Option ${i + 1}: ${o.label}`}
              strong={o.recommended}
              onPress={() => link()?.answer(ask, { [first.id]: [o.label] }, "tap")}
            />
          ))}
        </View>
      ) : options?.length ? (
        <Text style={[styles.hint, { color: c.textSecondary }]} numberOfLines={2}>
          {options.map((o, i) => `${i + 1}. ${o.label}${o.recommended ? " (recommended)" : ""}`).join("   ")}
        </Text>
      ) : null}
      {!isApproval && ask.secret && <Text style={[styles.hint, { color: c.amberInk }]}>Answer this one on your Mac.</Text>}
      {isApproval && (
        <>
          <View style={styles.head}>
            {risky && <ScanFace size={14} color={c.amberInk} />}
            <Text style={[styles.hint, { flex: 1, color: risky ? c.amberInk : c.textSecondary }]}>
              {risky ? `${ask.risk ? `${RISK_LABEL[ask.risk]}. ` : ""}Needs Face ID.` : "Say “confirm” to allow, or “deny”."}
            </Text>
          </View>
          <View style={styles.row}>
            <Chip c={c} label="Deny" hint="Deny permission" color={c.red} onPress={() => link()?.deny(ask, "tap")} />
            {risky && <Chip c={c} label="Allow with Face ID" hint="Allow once with Face ID" strong onPress={() => void link()?.allowByTap(ask)} />}
          </View>
        </>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  card: { padding: 14, gap: 10, borderWidth: StyleSheet.hairlineWidth },
  head: { flexDirection: "row", alignItems: "center", gap: 7 },
  title: { flex: 1, fontSize: type.caption, fontWeight: "600" },
  body: { fontSize: type.body, lineHeight: 21 },
  hint: { fontSize: type.caption, lineHeight: 17 },
  row: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
  chip: { minHeight: 38, justifyContent: "center", paddingHorizontal: 14, borderWidth: StyleSheet.hairlineWidth, maxWidth: "100%" },
  chipText: { fontSize: type.small, fontWeight: "600" },
});
