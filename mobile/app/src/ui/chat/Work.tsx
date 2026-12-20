import { Brain, Check, ChevronDown, ChevronRight, CircleAlert, Image as ImageIcon, MessageSquareText, TerminalSquare, X } from "lucide-react-native";
import { useState } from "react";
import { Modal, Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import type { Step, WorkSummary } from "../../chat/phoneThread";
import { Pulse } from "../Pulse";
import { type, useTheme } from "../theme";
import { Picture } from "./Picture";

/**
 * Everything the agent did for this reply, folded into one line. Tap it to
 * see the steps: its thinking, the commands, files and pages, and what came
 * back. The reply itself stays up front.
 */
export function WorkRow({ work, terminalId }: { work: WorkSummary; terminalId: string }) {
  const { c } = useTheme();
  const [open, setOpen] = useState(false);
  return (
    <>
      <Pressable onPress={() => setOpen(true)} hitSlop={6} style={styles.row} accessibilityRole="button" accessibilityLabel={`${work.label}. Show the steps.`}>
        <Pulse on={work.running} style={styles.rowInner}>
          <Text style={[styles.rowText, { color: c.textSecondary }]}>{work.label}</Text>
          <ChevronRight size={15} color={c.textMuted} />
        </Pulse>
      </Pressable>
      <StepsSheet steps={work.steps} title={work.label} open={open} onClose={() => setOpen(false)} terminalId={terminalId} />
    </>
  );
}

export function StepsSheet({ steps, title, open, onClose, terminalId }: { steps: Step[]; title: string; open: boolean; onClose: () => void; terminalId: string }) {
  const { c } = useTheme();
  const insets = useSafeAreaInsets();
  return (
    <Modal visible={open} animationType="slide" presentationStyle="pageSheet" onRequestClose={onClose}>
      <View style={[styles.sheet, { backgroundColor: c.bg }]}>
        <View style={[styles.sheetHead, { borderBottomColor: c.border }]}>
          <Text style={[styles.sheetTitle, { color: c.text }]}>{title}</Text>
          <Pressable onPress={onClose} hitSlop={10} accessibilityLabel="Close">
            <X size={20} color={c.textSecondary} />
          </Pressable>
        </View>
        <ScrollView contentContainerStyle={{ padding: 16, paddingBottom: insets.bottom + 24, gap: 6 }}>
          {steps.map((s) => (
            <StepLine key={s.key} step={s} terminalId={terminalId} />
          ))}
        </ScrollView>
      </View>
    </Modal>
  );
}

function StepLine({ step, terminalId }: { step: Step; terminalId: string }) {
  const { c } = useTheme();
  const [open, setOpen] = useState(false);
  if (step.kind === "picture") {
    return (
      <View style={styles.step}>
        <ImageIcon size={16} color={c.textMuted} style={styles.icon} />
        <View style={{ flex: 1 }}>
          <Picture terminalId={terminalId} refName={step.ref} small />
        </View>
      </View>
    );
  }
  if (step.kind === "said") {
    return (
      <View style={styles.step}>
        <MessageSquareText size={16} color={c.textMuted} style={styles.icon} />
        <Text style={[styles.said, { color: c.text }]}>{step.text}</Text>
      </View>
    );
  }
  if (step.kind === "thought") {
    const long = step.text.length > 240;
    return (
      <Pressable style={styles.step} onPress={() => long && setOpen(!open)}>
        <Brain size={16} color={c.textMuted} style={styles.icon} />
        <Pulse on={step.live} style={{ flex: 1 }}>
          <Text style={[styles.thought, { color: c.textSecondary }]} numberOfLines={open || !long ? undefined : 4}>
            {step.text || "Thinking"}
          </Text>
        </Pulse>
      </Pressable>
    );
  }
  const Icon = step.status === "running" ? TerminalSquare : step.status === "error" ? CircleAlert : Check;
  const tint = step.status === "error" ? c.red : step.status === "running" ? c.text : c.textMuted;
  const hasMore = !!step.output || (step.detail?.length ?? 0) > 60;
  return (
    <View>
      <Pressable style={styles.step} onPress={() => hasMore && setOpen(!open)} accessibilityRole="button">
        <Icon size={16} color={tint} style={styles.icon} />
        <View style={{ flex: 1, gap: 2 }}>
          <Pulse on={step.status === "running"} style={styles.toolHead}>
            <Text style={[styles.toolTitle, { color: step.status === "error" ? c.red : c.text }]}>{step.title}</Text>
            {step.subagentSteps > 0 && <Text style={[styles.meta, { color: c.textMuted }]}>{step.subagentSteps} inside</Text>}
            {hasMore && (open ? <ChevronDown size={14} color={c.textMuted} /> : <ChevronRight size={14} color={c.textMuted} />)}
          </Pulse>
          {step.detail && (
            <Text style={[styles.detail, { color: c.textSecondary }]} numberOfLines={open ? undefined : 1}>
              {step.detail}
            </Text>
          )}
        </View>
      </Pressable>
      {open && step.output && (
        <ScrollView horizontal style={[styles.output, { backgroundColor: c.code }]} contentContainerStyle={{ padding: 10 }}>
          <Text style={[styles.outputText, { color: c.textSecondary }]} selectable>
            {step.output}
          </Text>
        </ScrollView>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  row: { alignSelf: "flex-start", marginBottom: 6 },
  rowInner: { flexDirection: "row", alignItems: "center", gap: 2 },
  rowText: { fontSize: type.small, fontWeight: "500" },
  sheet: { flex: 1 },
  sheetHead: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", paddingHorizontal: 16, paddingVertical: 14, borderBottomWidth: StyleSheet.hairlineWidth },
  sheetTitle: { fontSize: type.title, fontWeight: "600" },
  step: { flexDirection: "row", gap: 10, paddingVertical: 6, alignItems: "flex-start" },
  icon: { marginTop: 2 },
  said: { flex: 1, fontSize: type.small, lineHeight: 20 },
  thought: { fontSize: type.small, lineHeight: 20, fontStyle: "italic" },
  toolHead: { flexDirection: "row", alignItems: "center", gap: 6 },
  toolTitle: { fontSize: type.small, fontWeight: "500" },
  meta: { fontSize: type.caption },
  detail: { fontFamily: type.mono, fontSize: 12 },
  output: { marginLeft: 26, borderRadius: 8, maxHeight: 260, marginBottom: 6 },
  outputText: { fontFamily: type.mono, fontSize: 12, lineHeight: 17 },
});
