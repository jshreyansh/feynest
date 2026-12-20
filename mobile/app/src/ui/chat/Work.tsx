import { Brain, Check, ChevronDown, ChevronRight, CircleAlert, CornerDownRight, Image as ImageIcon, MessageSquareText, TerminalSquare, X } from "lucide-react-native";
import { memo, useState } from "react";
import { FlatList, Modal, Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import type { Step, WorkSummary } from "../../chat/phoneThread";
import { GlassSurface } from "../Glass";
import { Pulse, WorkingMark } from "../Pulse";
import { type, useTheme } from "../theme";
import { Picture } from "./Picture";

/**
 * Threaded work-summary line tucked neatly above an assistant card (Claude Duet style:
 * `↳ Ran 6 steps ›`). Tap to inspect thinking, commands, files, and tool outputs.
 */
export const WorkRow = memo(function WorkRow({ work, terminalId }: { work: WorkSummary; terminalId: string }) {
  const { c } = useTheme();
  const [open, setOpen] = useState(false);
  return (
    <>
      <Pressable
        onPress={() => setOpen(true)}
        hitSlop={8}
        style={({ pressed }) => [styles.row, { opacity: pressed ? 0.65 : 1 }]}
        accessibilityRole="button"
        accessibilityLabel={`${work.label}. Show the steps.`}
      >
        <Pulse on={work.running} style={styles.rowInner}>
          {work.running ? (
            <WorkingMark color={c.warmAccent} size={4} />
          ) : (
            <CornerDownRight size={13} color={c.textMuted} />
          )}
          <Text style={[styles.rowText, { color: c.textMuted }]} numberOfLines={1}>
            {work.label}
          </Text>
          <ChevronRight size={13} color={c.textMuted} />
        </Pulse>
      </Pressable>
      {open && <StepsSheet steps={work.steps} title={work.label} open onClose={() => setOpen(false)} terminalId={terminalId} />}
    </>
  );
});

export function StepsSheet({ steps, title, open, onClose, terminalId }: { steps: Step[]; title: string; open: boolean; onClose: () => void; terminalId: string }) {
  const { c } = useTheme();
  const insets = useSafeAreaInsets();
  if (!open) return null;
  return (
    <Modal visible animationType="slide" presentationStyle="pageSheet" onRequestClose={onClose}>
      <View style={[styles.sheet, { backgroundColor: c.bg }]}>
        <View style={styles.grabberWrap}>
          <View style={[styles.grabber, { backgroundColor: c.textFaint }]} />
        </View>
        <View style={[styles.sheetHead, { borderBottomColor: c.borderSubtle }]}>
          <View style={{ flex: 1 }}>
            <Text style={[styles.sheetTitle, { color: c.text }]}>{title}</Text>
            <Text style={[styles.sheetSub, { color: c.textMuted }]}>
              {steps.length} {steps.length === 1 ? "item" : "items"}
            </Text>
          </View>
          <Pressable onPress={onClose} hitSlop={10} accessibilityLabel="Close" style={({ pressed }) => ({ opacity: pressed ? 0.78 : 1 })}>
            <GlassSurface radius={18} interactive style={styles.closeBtn}>
              <X size={17} color={c.text} />
            </GlassSurface>
          </Pressable>
        </View>
        <FlatList
          data={steps}
          keyExtractor={(s) => s.key}
          contentContainerStyle={{ padding: 14, paddingBottom: insets.bottom + 24, gap: 8 }}
          initialNumToRender={20}
          maxToRenderPerBatch={15}
          windowSize={7}
          renderItem={({ item }) => <StepLine step={item} terminalId={terminalId} />}
        />
      </View>
    </Modal>
  );
}

function StepLine({ step, terminalId }: { step: Step; terminalId: string }) {
  const { c } = useTheme();
  const [open, setOpen] = useState(false);
  if (step.kind === "picture") {
    return (
      <View style={[styles.stepCard, { backgroundColor: c.surfaceElevated, borderColor: c.borderSubtle }]}>
        <ImageIcon size={15} color={c.textMuted} style={styles.icon} />
        <View style={{ flex: 1 }}>
          <Picture terminalId={terminalId} refName={step.ref} small />
        </View>
      </View>
    );
  }
  if (step.kind === "said") {
    return (
      <View style={[styles.stepCard, { backgroundColor: c.surfaceElevated, borderColor: c.borderSubtle }]}>
        <MessageSquareText size={15} color={c.textMuted} style={styles.icon} />
        <Text style={[styles.said, { color: c.text }]}>{step.text}</Text>
      </View>
    );
  }
  if (step.kind === "thought") {
    const long = step.text.length > 240;
    return (
      <Pressable
        style={[styles.stepCard, { backgroundColor: c.surface, borderColor: c.borderSubtle }]}
        onPress={() => long && setOpen(!open)}
      >
        <Brain size={15} color={c.textMuted} style={styles.icon} />
        <Pulse on={step.live} style={{ flex: 1 }}>
          <Text style={[styles.thought, { color: c.textSecondary }]} numberOfLines={open || !long ? undefined : 4}>
            {step.text || "Thinking"}
          </Text>
        </Pulse>
      </Pressable>
    );
  }
  const Icon = step.status === "running" ? TerminalSquare : step.status === "error" ? CircleAlert : Check;
  const tint = step.status === "error" ? c.red : step.status === "running" ? c.green : c.textMuted;
  const hasMore = !!step.output || (step.detail?.length ?? 0) > 60;
  return (
    <View style={[styles.toolWrap, { backgroundColor: c.surfaceElevated, borderColor: c.borderSubtle }]}>
      <Pressable style={styles.step} onPress={() => hasMore && setOpen(!open)} accessibilityRole="button">
        <Icon size={15} color={tint} style={styles.icon} />
        <View style={{ flex: 1, gap: 3 }}>
          <Pulse on={step.status === "running"} style={styles.toolHead}>
            <Text style={[styles.toolTitle, { color: step.status === "error" ? c.red : c.text }]}>{step.title}</Text>
            {step.subagentSteps > 0 && <Text style={[styles.meta, { color: c.textMuted }]}>{step.subagentSteps} inside</Text>}
            {hasMore && (open ? <ChevronDown size={14} color={c.textMuted} /> : <ChevronRight size={14} color={c.textMuted} />)}
          </Pulse>
          {step.detail && (
            <Text style={[styles.detail, { color: c.textMuted }]} numberOfLines={open ? undefined : 1}>
              {step.detail}
            </Text>
          )}
        </View>
      </Pressable>
      {open && step.output && (
        <ScrollView horizontal style={[styles.output, { backgroundColor: c.codeBg, borderColor: c.borderSubtle }]} contentContainerStyle={{ padding: 10 }}>
          <Text style={[styles.outputText, { color: c.textSecondary }]} selectable>
            {step.output}
          </Text>
        </ScrollView>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  row: {
    alignSelf: "flex-start",
    paddingHorizontal: 4,
    paddingVertical: 2,
    marginBottom: 2,
  },
  rowInner: { flexDirection: "row", alignItems: "center", gap: 6 },
  rowText: { fontSize: type.caption, fontWeight: "500" },
  sheet: { flex: 1 },
  grabberWrap: { alignItems: "center", paddingTop: 8, paddingBottom: 2 },
  grabber: { width: 36, height: 4, borderRadius: 2 },
  sheetHead: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingHorizontal: 16,
    paddingVertical: 12,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  sheetTitle: { fontSize: type.title, fontWeight: "600" },
  sheetSub: { fontSize: type.caption, marginTop: 1 },
  closeBtn: { width: 36, height: 36, alignItems: "center", justifyContent: "center" },
  stepCard: {
    flexDirection: "row",
    gap: 10,
    paddingHorizontal: 12,
    paddingVertical: 10,
    borderRadius: 14,
    borderCurve: "continuous",
    borderWidth: StyleSheet.hairlineWidth,
    alignItems: "flex-start",
  },
  toolWrap: {
    borderRadius: 14,
    borderCurve: "continuous",
    borderWidth: StyleSheet.hairlineWidth,
    paddingHorizontal: 12,
    paddingVertical: 10,
    gap: 8,
  },
  step: { flexDirection: "row", gap: 10, alignItems: "flex-start" },
  icon: { marginTop: 2 },
  said: { flex: 1, fontSize: type.small, lineHeight: 20 },
  thought: { fontSize: type.small, lineHeight: 20, fontStyle: "italic" },
  toolHead: { flexDirection: "row", alignItems: "center", gap: 6 },
  toolTitle: { fontSize: type.small, fontWeight: "500", flexShrink: 1 },
  meta: { fontSize: type.caption },
  detail: { fontFamily: type.mono, fontSize: 12 },
  output: { borderRadius: 11, borderCurve: "continuous", borderWidth: StyleSheet.hairlineWidth, maxHeight: 260 },
  outputText: { fontFamily: type.mono, fontSize: 12, lineHeight: 17 },
});
