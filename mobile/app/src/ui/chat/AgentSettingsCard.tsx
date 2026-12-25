import * as Haptics from "expo-haptics";
import { Check, ChevronDown, ScanFace } from "lucide-react-native";
import { useEffect, useState } from "react";
import { ActivityIndicator, Pressable, StyleSheet, Text, View } from "react-native";
import type { MobileChatSettings } from "../../../../../shared/mobile-protocol";
import { macLink, useLink } from "../../link/app";
import { squircle } from "../Glass";
import { alpha, type, useTheme } from "../theme";

type Row = "model" | "effort" | "mode";
type Choice = { id: string; label: string; description?: string; faceId?: boolean };

const effortLabel = (id: string): string => (id === "xhigh" ? "Extra high" : id.charAt(0).toUpperCase() + id.slice(1));

/** What an agent runs with (its model, effort and permissions), and what else it offers. Lives in the top orb's sheet. */
export function AgentSettingsCard({ terminalId, settings, macOnline }: { terminalId: string; settings: MobileChatSettings | undefined; macOnline: boolean }) {
  const { c, dark } = useTheme();
  const features = useLink((s) => s.macFeatures);
  const [open, setOpen] = useState<Row | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setOpen(null);
    setBusy(null);
    setError(null);
  }, [terminalId]);

  const card = [styles.card, squircle(18), { backgroundColor: alpha(c.accent, dark ? 0.07 : 0.05), borderColor: c.borderSubtle }];
  // Before the Mac has said what it can do, there's nothing true to show.
  if (!features) return null;
  if (!features.includes("chat_settings") || !settings) {
    return (
      <View style={card}>
        <Text style={[styles.heading, { color: c.textMuted }]}>MODEL AND PERMISSIONS</Text>
        <Text style={[styles.note, { color: c.textSecondary }]}>
          {features.includes("chat_settings")
            ? "These show here once the agent is running in chat."
            : "Update Feynest on your Mac to see and change them here."}
        </Text>
      </View>
    );
  }

  const model = settings.models.find((m) => m.id === settings.model) ?? settings.models.find((m) => m.isDefault) ?? null;
  const mode = settings.modes.find((m) => m.id === settings.mode) ?? null;
  const applied = settings.appliedMode ? settings.modes.find((m) => m.id === settings.appliedMode) : null;
  const effort = settings.effort ?? model?.defaultEffort ?? null;
  const rows: Array<{ row: Row; title: string; value: string; current: string | null; choices: Choice[] }> = [
    { row: "model", title: "Model", value: model?.label ?? settings.model ?? "Default", current: model?.id ?? settings.model, choices: settings.models },
    { row: "effort", title: "Effort", value: effort ? effortLabel(effort) : "Default", current: effort, choices: (model?.efforts ?? []).map((id) => ({ id, label: effortLabel(id) })) },
    {
      row: "mode",
      title: "Permissions",
      value: mode?.label ?? settings.mode ?? "Default",
      current: settings.mode,
      choices: settings.modes.map((m) => ({ ...m, faceId: m.needsFaceId })),
    },
  ];

  const pick = async (row: Row, choice: Choice) => {
    void Haptics.selectionAsync();
    setError(null);
    setBusy(choice.id);
    try {
      await macLink().configureChat(terminalId, { [row]: choice.id }, `${choice.label}: ${choice.description ?? "change what this agent may do"}`);
      setOpen(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : "That didn't change.");
    } finally {
      setBusy(null);
    }
  };

  return (
    <View style={card}>
      {rows
        .filter((r) => r.choices.length > 0)
        .map((r, i) => {
          const expanded = open === r.row;
          return (
            <View key={r.row} style={i > 0 ? { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: c.borderSubtle } : null}>
              <Pressable
                onPress={() => {
                  void Haptics.selectionAsync();
                  setError(null);
                  setOpen(expanded ? null : r.row);
                }}
                style={({ pressed }) => [styles.row, { opacity: pressed ? 0.7 : 1 }]}
                accessibilityRole="button"
                accessibilityState={{ expanded }}
                accessibilityLabel={`${r.title}: ${r.value}. Change`}
              >
                <Text style={[styles.rowTitle, { color: c.textSecondary }]}>{r.title}</Text>
                <Text style={[styles.rowValue, { color: c.text }]} numberOfLines={1}>
                  {r.value}
                </Text>
                <ChevronDown size={14} color={c.textMuted} style={{ transform: [{ rotate: expanded ? "180deg" : "0deg" }] }} />
              </Pressable>
              {r.row === "mode" && applied && (
                <Text style={[styles.note, { color: c.textMuted, paddingBottom: 8 }]}>{`Still ${applied.label} until its next turn.`}</Text>
              )}
              {expanded && (
                <View style={styles.choices}>
                  {r.choices.map((choice) => {
                    const on = choice.id === r.current;
                    return (
                      <Pressable
                        key={choice.id}
                        onPress={() => void (on ? setOpen(null) : pick(r.row, choice))}
                        disabled={!macOnline || busy !== null}
                        style={({ pressed }) => [
                          styles.choice,
                          squircle(12),
                          { backgroundColor: on ? c.accentSoft : pressed ? c.surfaceHover : "transparent", opacity: !macOnline ? 0.5 : 1 },
                        ]}
                        accessibilityRole="radio"
                        accessibilityState={{ checked: on, disabled: !macOnline }}
                      >
                        <View style={{ flex: 1, gap: 1 }}>
                          <Text style={[styles.choiceLabel, { color: c.text }]}>{choice.label}</Text>
                          {!!choice.description && <Text style={[styles.note, { color: c.textMuted }]}>{choice.description}</Text>}
                        </View>
                        {busy === choice.id ? (
                          <ActivityIndicator size="small" color={c.textMuted} />
                        ) : on ? (
                          <Check size={15} color={c.text} />
                        ) : choice.faceId ? (
                          <ScanFace size={15} color={c.textMuted} accessibilityLabel="Needs Face ID" />
                        ) : null}
                      </Pressable>
                    );
                  })}
                </View>
              )}
            </View>
          );
        })}
      {!!error && <Text style={[styles.note, { color: c.red, paddingBottom: 8 }]}>{error}</Text>}
    </View>
  );
}

const styles = StyleSheet.create({
  card: { paddingHorizontal: 14, paddingVertical: 4, borderWidth: StyleSheet.hairlineWidth },
  heading: { fontSize: 11, fontWeight: "700", letterSpacing: 0.7, paddingTop: 8 },
  note: { fontSize: type.caption, lineHeight: 17, paddingVertical: 2 },
  row: { flexDirection: "row", alignItems: "center", gap: 8, minHeight: 44 },
  rowTitle: { fontSize: type.small, fontWeight: "500" },
  rowValue: { flex: 1, textAlign: "right", fontSize: type.small, fontWeight: "600" },
  choices: { gap: 2, paddingBottom: 8, marginHorizontal: -6 },
  choice: { flexDirection: "row", alignItems: "center", gap: 10, paddingHorizontal: 10, paddingVertical: 9, minHeight: 44 },
  choiceLabel: { fontSize: type.small, fontWeight: "600" },
});
