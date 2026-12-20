import * as Haptics from "expo-haptics";
import * as Speech from "expo-speech";
import { Bot, Check, ChevronDown, ChevronUp, CircleDot, ListChecks, Mic, ScanFace, Square, SquareCheck, Terminal, Waves } from "lucide-react-native";
import { useEffect, useRef, useState } from "react";
import { Pressable, ScrollView, StyleSheet, Text, TextInput, View } from "react-native";
import Animated, { FadeIn, FadeOut, LinearTransition } from "react-native-reanimated";
import type { MobileActivity, MobileApprovalAsk, MobileAsk, MobileQuestionAsk } from "../../../../../shared/mobile-protocol";
import { macLink } from "../../link/app";
import { RISK_LABEL } from "../../link/words";
import { type, useTheme } from "../theme";
import { useDictation } from "../useDictation";

/**
 * The tray over the text box, like desktop Feynest's dock. It holds one
 * question or permission at a time ("1 of 3"), and under it a line for what
 * runs beside the chat: the plan, shells and monitors it left going, helper
 * agents and board tasks. Tap that line to see them all.
 */
export function Dock({ asks, activity }: { asks: readonly MobileAsk[]; activity: MobileActivity | null }) {
  const [index, setIndex] = useState(0);
  const i = Math.min(index, Math.max(0, asks.length - 1));
  const ask = asks[i];
  const hasActivity = !!activity && (activity.jobs.length > 0 || (activity.plan?.length ?? 0) > 0 || activity.tasks.length > 0);
  if (!ask && !hasActivity) return null;
  return (
    <Animated.View layout={LinearTransition.duration(180)} style={styles.dock}>
      {hasActivity && <ActivityLine activity={activity!} />}
      {ask && (
        <Animated.View key={`${ask.terminalId}:${ask.requestId}`} entering={FadeIn.duration(160)} exiting={FadeOut.duration(120)}>
          {ask.kind === "approval" ? <ApprovalCard ask={ask} /> : <QuestionCard ask={ask} />}
          {asks.length > 1 && (
            <View style={styles.pager}>
              <Pager label={`${i + 1} of ${asks.length}`} onPrev={i > 0 ? () => setIndex(i - 1) : undefined} onNext={i < asks.length - 1 ? () => setIndex(i + 1) : undefined} />
            </View>
          )}
        </Animated.View>
      )}
    </Animated.View>
  );
}

function Pager({ label, onPrev, onNext }: { label: string; onPrev?: () => void; onNext?: () => void }) {
  const { c } = useTheme();
  return (
    <View style={styles.pagerRow}>
      <Pressable onPress={onPrev} disabled={!onPrev} hitSlop={8} accessibilityLabel="Previous question">
        <Text style={[styles.pagerArrow, { color: onPrev ? c.textSecondary : c.textFaint }]}>‹</Text>
      </Pressable>
      <Text style={[styles.caption, { color: c.textMuted }]}>{label}</Text>
      <Pressable onPress={onNext} disabled={!onNext} hitSlop={8} accessibilityLabel="Next question">
        <Text style={[styles.pagerArrow, { color: onNext ? c.textSecondary : c.textFaint }]}>›</Text>
      </Pressable>
    </View>
  );
}

function Card({ children, tone }: { children: React.ReactNode; tone?: "risk" }) {
  const { c } = useTheme();
  return <View style={[styles.card, { backgroundColor: c.surface, borderColor: tone === "risk" ? c.amber : c.border }]}>{children}</View>;
}

function Button({ label, onPress, primary, icon, disabled }: { label: string; onPress: () => void; primary?: boolean; icon?: React.ReactNode; disabled?: boolean }) {
  const { c } = useTheme();
  return (
    <Pressable
      onPress={onPress}
      disabled={disabled}
      style={({ pressed }) => [
        styles.button,
        { backgroundColor: primary ? c.accent : c.surfaceHover, opacity: disabled ? 0.5 : pressed ? 0.8 : 1 },
      ]}
      accessibilityRole="button"
    >
      {icon}
      <Text style={[styles.buttonText, { color: primary ? c.accentForeground : c.text }]}>{label}</Text>
    </Pressable>
  );
}

// ── Permissions ────────────────────────────────────────────────

function ApprovalCard({ ask }: { ask: MobileApprovalAsk }) {
  const { c } = useTheme();
  const link = macLink();
  const [showDetail, setShowDetail] = useState(false);
  const [busy, setBusy] = useState(false);
  const needsFaceId = ask.risk !== null || !ask.allowVia.includes("tap");
  const canVoice = ask.allowVia.includes("voice");
  const voice = useVoiceAllow(ask);
  const allow = async () => {
    setBusy(true);
    void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
    try {
      await link.allowByTap(ask);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Card tone={ask.risk ? "risk" : undefined}>
      <Text style={[styles.kicker, { color: ask.risk ? c.amber : c.textMuted }]}>{ask.risk ? RISK_LABEL[ask.risk] : `Wants to use ${ask.toolName}`}</Text>
      <Text style={[styles.title, { color: c.text }]}>{ask.readBack}</Text>
      {!!ask.detail && (
        <Pressable onPress={() => setShowDetail(!showDetail)} hitSlop={4}>
          <Text style={[styles.detail, { backgroundColor: c.code, color: c.textSecondary }]} numberOfLines={showDetail ? 12 : 2}>
            {ask.detail}
          </Text>
        </Pressable>
      )}
      {voice.state !== "idle" && <Text style={[styles.caption, { color: voice.state === "failed" ? c.red : c.textSecondary }]}>{voice.words}</Text>}
      <View style={styles.actions}>
        <Button label="Deny" onPress={() => link.deny(ask, "tap")} disabled={busy} />
        {canVoice && <Button label="" icon={<Mic size={16} color={c.text} />} onPress={voice.run} disabled={busy || voice.state === "listening" || voice.state === "reading"} />}
        <Button label="Allow once" primary onPress={allow} disabled={busy} icon={needsFaceId ? <ScanFace size={16} color={c.accentForeground} /> : undefined} />
      </View>
      <Text style={[styles.foot, { color: c.textMuted }]}>Always-allow is set on your Mac only.</Text>
    </Card>
  );
}

/**
 * Allow by voice: the Mac hands back the exact words, the phone reads them
 * out, and the person says "confirm". The Mac checks the word itself.
 */
function useVoiceAllow(ask: MobileApprovalAsk): { state: "idle" | "reading" | "listening" | "sent" | "failed"; words: string; run: () => void } {
  const [state, setState] = useState<"idle" | "reading" | "listening" | "sent" | "failed">("idle");
  const [words, setWords] = useState("");
  const token = useRef<string | null>(null);
  const heard = useRef("");
  const dictation = useDictation((text, final) => {
    heard.current = text;
    setWords(`Heard: ${text}`);
    if (final && token.current) {
      macLink().allowByVoice(ask, token.current, text);
      token.current = null;
      setState("sent");
    }
  });
  useEffect(() => {
    if (state === "listening" && !dictation.listening && token.current) {
      // Stopped without a final result: send what was heard, the Mac decides.
      if (heard.current) {
        macLink().allowByVoice(ask, token.current, heard.current);
        setState("sent");
      } else {
        setState("failed");
        setWords("I didn't hear anything, so nothing was allowed.");
      }
      token.current = null;
    }
  }, [dictation.listening, state, ask]);
  useEffect(() => () => void Speech.stop(), []);
  const run = () => {
    setState("reading");
    setWords("Asking your Mac");
    macLink()
      .prepareVoiceAllow(ask)
      .then(({ readBack, token: t }) => {
        token.current = t;
        heard.current = "";
        setWords(`${readBack}. Say "confirm" to allow.`);
        Speech.speak(`${readBack}. Say confirm to allow.`, {
          onDone: () => {
            setState("listening");
            void dictation.start().then((ok) => {
              if (!ok) {
                setState("failed");
                setWords(dictation.error ?? "The microphone isn't available.");
              }
            });
          },
        });
      })
      .catch((e: Error) => {
        setState("failed");
        setWords(e.message);
      });
  };
  return { state, words, run };
}

// ── Questions ──────────────────────────────────────────────────

function QuestionCard({ ask }: { ask: MobileQuestionAsk }) {
  const { c } = useTheme();
  const link = macLink();
  const [picked, setPicked] = useState<Record<string, string[]>>({});
  const [other, setOther] = useState<Record<string, string>>({});
  if (ask.secret) {
    return (
      <Card>
        <Text style={[styles.kicker, { color: c.textMuted }]}>Question</Text>
        <Text style={[styles.title, { color: c.text }]}>{ask.questions[0]?.question ?? "Your manager has a private question."}</Text>
        <Text style={[styles.caption, { color: c.textSecondary }]}>This one asks for a secret, so it's answered on your Mac.</Text>
      </Card>
    );
  }
  const only = ask.questions.length === 1 ? ask.questions[0] : null;
  // One question with plain choices: a tap is the answer.
  const tapSends = !!only && !!only.options?.length && !only.multiSelect && !only.allowOther;
  const answers = (): Record<string, string[]> => {
    const out: Record<string, string[]> = {};
    for (const q of ask.questions) {
      const list = [...(picked[q.id] ?? [])];
      const typed = other[q.id]?.trim();
      if (typed) list.push(typed);
      if (list.length) out[q.id] = list;
    }
    return out;
  };
  const ready = ask.questions.every((q) => (picked[q.id]?.length ?? 0) > 0 || !!other[q.id]?.trim());
  const toggle = (qid: string, label: string, multi: boolean) => {
    void Haptics.selectionAsync();
    if (tapSends && only) {
      link.answer(ask, { [only.id]: [label] }, "tap");
      return;
    }
    setPicked((p) => {
      const cur = p[qid] ?? [];
      const next = multi ? (cur.includes(label) ? cur.filter((x) => x !== label) : [...cur, label]) : [label];
      return { ...p, [qid]: next };
    });
  };
  return (
    <Card>
      <ScrollView style={{ maxHeight: 340 }} contentContainerStyle={{ gap: 14 }} keyboardShouldPersistTaps="handled">
        {ask.questions.map((q) => (
          <View key={q.id} style={{ gap: 8 }}>
            {!!q.header && <Text style={[styles.kicker, { color: c.textMuted }]}>{q.header}</Text>}
            <Text style={[styles.title, { color: c.text }]}>{q.question}</Text>
            {q.options?.map((o) => {
              const on = picked[q.id]?.includes(o.label) ?? false;
              const Icon = q.multiSelect ? (on ? SquareCheck : Square) : on ? Check : CircleDot;
              return (
                <Pressable key={o.label} onPress={() => toggle(q.id, o.label, q.multiSelect)} style={[styles.option, { borderColor: on ? c.accent : c.border, backgroundColor: on ? c.accentSoft : "transparent" }]} accessibilityRole="button">
                  {!tapSends && <Icon size={16} color={on ? c.text : c.textMuted} style={{ marginTop: 2 }} />}
                  <View style={{ flex: 1 }}>
                    <Text style={[styles.optionLabel, { color: c.text }]}>
                      {o.label}
                      {o.recommended ? <Text style={{ color: c.textMuted, fontWeight: "400" }}>  Suggested</Text> : null}
                    </Text>
                    {!!o.description && <Text style={[styles.caption, { color: c.textSecondary }]}>{o.description}</Text>}
                  </View>
                </Pressable>
              );
            })}
            {(q.allowOther || !q.options?.length) && (
              <TextInput
                value={other[q.id] ?? ""}
                onChangeText={(t) => setOther((o) => ({ ...o, [q.id]: t }))}
                placeholder="Your answer"
                placeholderTextColor={c.textMuted}
                multiline
                style={[styles.input, { color: c.text, borderColor: c.border, backgroundColor: c.bg }]}
              />
            )}
          </View>
        ))}
      </ScrollView>
      {!tapSends && (
        <View style={styles.actions}>
          <Button label="Skip" onPress={() => link.answer(ask, null, "tap")} />
          <Button label="Send" primary disabled={!ready} onPress={() => link.answer(ask, answers(), "tap")} />
        </View>
      )}
    </Card>
  );
}

// ── What runs beside the chat ──────────────────────────────────

function ActivityLine({ activity }: { activity: MobileActivity }) {
  const { c } = useTheme();
  const [open, setOpen] = useState(false);
  const running = activity.jobs.filter((j) => j.state === "running");
  const plan = activity.plan ?? [];
  const done = plan.filter((s) => s.status === "done").length;
  const bits = [
    plan.length ? `Plan ${done} of ${plan.length}` : null,
    running.length ? `${running.length} running` : activity.jobs.length ? `${activity.jobs.length} finished` : null,
    activity.tasks.length ? `${activity.tasks.length} ${activity.tasks.length === 1 ? "task" : "tasks"}` : null,
  ].filter(Boolean);
  return (
    <View style={[styles.activity, { backgroundColor: c.surface, borderColor: c.border }]}>
      <Pressable onPress={() => setOpen(!open)} style={styles.activityHead} accessibilityRole="button" accessibilityLabel={`${bits.join(", ")}. ${open ? "Hide" : "Show"} details.`}>
        {running.length ? <Waves size={14} color={c.textSecondary} /> : <ListChecks size={14} color={c.textSecondary} />}
        <Text style={[styles.activityText, { color: c.textSecondary }]} numberOfLines={1}>
          {bits.join(" · ")}
        </Text>
        {open ? <ChevronDown size={14} color={c.textMuted} /> : <ChevronUp size={14} color={c.textMuted} />}
      </Pressable>
      {open && (
        <ScrollView style={{ maxHeight: 260 }} contentContainerStyle={{ gap: 10, paddingTop: 8 }}>
          {plan.length > 0 && (
            <View style={{ gap: 4 }}>
              {plan.map((s, n) => (
                <Text key={n} style={[styles.planStep, { color: s.status === "done" ? c.textMuted : c.text, textDecorationLine: s.status === "done" ? "line-through" : "none", fontWeight: s.status === "active" ? "600" : "400" }]}>
                  {s.status === "done" ? "✓" : s.status === "active" ? "●" : "○"}  {s.text}
                </Text>
              ))}
            </View>
          )}
          {activity.jobs.map((j) => {
            const Icon = j.kind === "agent" || j.kind === "workflow" ? Bot : Terminal;
            return (
              <View key={j.id} style={styles.job}>
                <Icon size={14} color={j.state === "failed" ? c.red : c.textMuted} style={{ marginTop: 2 }} />
                <View style={{ flex: 1 }}>
                  <Text style={[styles.jobName, { color: c.text }]} numberOfLines={1}>
                    {j.name}
                  </Text>
                  <Text style={[styles.caption, { color: c.textMuted }]} numberOfLines={2}>
                    {[jobState(j.state), j.summary ?? j.detail].filter(Boolean).join(" · ")}
                  </Text>
                </View>
              </View>
            );
          })}
          {activity.tasks.map((t) => (
            <View key={t.id} style={styles.job}>
              <ListChecks size={14} color={c.textMuted} style={{ marginTop: 2 }} />
              <View style={{ flex: 1 }}>
                <Text style={[styles.jobName, { color: c.text }]} numberOfLines={1}>
                  #{t.n} {t.title}
                </Text>
                <Text style={[styles.caption, { color: c.textMuted }]}>
                  {t.column}
                  {t.partsTotal ? ` · ${t.partsDone} of ${t.partsTotal} parts` : ""}
                </Text>
              </View>
            </View>
          ))}
        </ScrollView>
      )}
    </View>
  );
}

function jobState(s: MobileActivity["jobs"][number]["state"]): string {
  return s === "running" ? "Running" : s === "done" ? "Done" : s === "failed" ? "Failed" : "Stopped";
}

const styles = StyleSheet.create({
  dock: { gap: 8, paddingHorizontal: 12, paddingBottom: 6 },
  card: { borderRadius: 16, borderWidth: StyleSheet.hairlineWidth, padding: 14, gap: 8 },
  kicker: { fontSize: type.caption, fontWeight: "600", textTransform: "uppercase", letterSpacing: 0.4 },
  title: { fontSize: type.body, lineHeight: 22, fontWeight: "500" },
  detail: { fontFamily: type.mono, fontSize: 12, lineHeight: 17, padding: 8, borderRadius: 8, overflow: "hidden" },
  caption: { fontSize: type.caption, lineHeight: 16 },
  foot: { fontSize: 11, textAlign: "center" },
  actions: { flexDirection: "row", gap: 8, justifyContent: "flex-end", marginTop: 2 },
  button: { flexDirection: "row", alignItems: "center", gap: 6, paddingHorizontal: 16, paddingVertical: 10, borderRadius: 12, minHeight: 40 },
  buttonText: { fontSize: type.small, fontWeight: "600" },
  option: { flexDirection: "row", gap: 10, padding: 10, borderRadius: 12, borderWidth: StyleSheet.hairlineWidth },
  optionLabel: { fontSize: type.small, fontWeight: "500" },
  input: { borderWidth: StyleSheet.hairlineWidth, borderRadius: 10, paddingHorizontal: 10, paddingVertical: 8, fontSize: type.small, maxHeight: 110 },
  pager: { alignItems: "center", paddingTop: 4 },
  pagerRow: { flexDirection: "row", alignItems: "center", gap: 14 },
  pagerArrow: { fontSize: 22, lineHeight: 22 },
  activity: { borderRadius: 14, borderWidth: StyleSheet.hairlineWidth, paddingHorizontal: 12, paddingVertical: 8 },
  activityHead: { flexDirection: "row", alignItems: "center", gap: 8 },
  activityText: { flex: 1, fontSize: type.caption, fontWeight: "500" },
  planStep: { fontSize: type.small, lineHeight: 20 },
  job: { flexDirection: "row", gap: 8 },
  jobName: { fontSize: type.small, fontWeight: "500" },
});
