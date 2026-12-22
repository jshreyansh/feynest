import * as Haptics from "expo-haptics";
import { Bell, Check, ChevronDown, ChevronRight, Leaf, Play, ShieldCheck, Sparkles, type LucideIcon } from "lucide-react-native";
import { useEffect, useState } from "react";
import { Pressable, StyleSheet, Switch, Text, TextInput, View } from "react-native";
import {
  BYOK_SLOTS,
  clearByokKey,
  conciergeStatus,
  loadByokSaved,
  readByokKey,
  saveByokKey,
  setGlasses,
  useByokSaved,
  useGlassesConfig,
  type VoiceEngine,
  type VoiceProvider,
} from "../../voice/glassesConfig";
import { isNativeVoiceAvailable } from "../../../modules/feynest-voice";
import { REALTIME_VOICES, testOpenAIKey, type KeyTest, type RealtimeTier } from "../../voice/providers/openaiRealtime";
import { sampleVoice, voicesFor, type VoiceChoice } from "../../voice/speak";
import { GlassSurface, squircle } from "../Glass";
import { type, useTheme } from "../theme";

const LANG = "en-US";

const ENGINES: Array<{ value: VoiceEngine; label: string; hint: string }> = [
  { value: "openai", label: "OpenAI Realtime", hint: "Natural back-and-forth, with your own key" },
  { value: "apple", label: "Apple Built-in (Free)", hint: "On-device only, zero API cost" },
  { value: "muse", label: "Meta Muse (soon)", hint: "$0.02/min · Save a key for when it's ready" },
];

const TIERS: Array<{ value: RealtimeTier; label: string; cost: string }> = [
  { value: "mini", label: "Mini", cost: "~$0.03/min · 3× cheaper" },
  { value: "full", label: "Full", cost: "~$0.12/min · Flagship" },
];

function Sep() {
  const { c } = useTheme();
  return <View style={[styles.sep, { backgroundColor: c.borderSubtle }]} />;
}

function Choice({ label, hint, on, onPress }: { label: string; hint?: string; on: boolean; onPress: () => void }) {
  const { c } = useTheme();
  return (
    <Pressable
      onPress={() => {
        void Haptics.selectionAsync();
        onPress();
      }}
      accessibilityRole="radio"
      accessibilityLabel={label}
      accessibilityState={{ selected: on }}
      style={({ pressed }) => [styles.choice, squircle(12), { backgroundColor: on ? c.accentSoft : "transparent", opacity: pressed ? 0.75 : 1 }]}
    >
      <View style={{ flex: 1, gap: 1 }}>
        <Text style={[styles.choiceLabel, { color: c.text }]}>{label}</Text>
        {hint ? <Text style={[styles.hint, { color: c.textMuted }]}>{hint}</Text> : null}
      </View>
      {on && <Check size={16} color={c.text} />}
    </Pressable>
  );
}

function SmallButton({ label, onPress, disabled, strong }: { label: string; onPress: () => void; disabled?: boolean; strong?: boolean }) {
  const { c } = useTheme();
  return (
    <Pressable
      onPress={onPress}
      disabled={disabled}
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ disabled: !!disabled }}
      style={({ pressed }) => [
        styles.button,
        squircle(10),
        { backgroundColor: strong ? c.accent : c.surface, borderColor: strong ? c.accent : c.border, opacity: disabled ? 0.45 : pressed ? 0.8 : 1 },
      ]}
    >
      <Text style={[styles.buttonText, { color: strong ? c.accentForeground : c.text }]}>{label}</Text>
    </Pressable>
  );
}

/** One API key, kept in the iPhone's Keychain. The saved key is never shown again. */
function KeyField({ provider, test, note }: { provider: VoiceProvider; test?: (key: string) => Promise<KeyTest>; note: string }) {
  const { c } = useTheme();
  const saved = useByokSaved()[provider];
  const slot = BYOK_SLOTS.find((s) => s.provider === provider);
  const [draft, setDraft] = useState("");
  const [testing, setTesting] = useState(false);
  const [line, setLine] = useState<KeyTest | null>(null);
  useEffect(() => {
    void loadByokSaved().catch(() => setLine({ ok: false, message: "Couldn't read the Keychain." }));
  }, []);
  if (!slot) return null;

  const fail = (e: unknown, otherwise: string) => setLine({ ok: false, message: e instanceof Error && e.message ? e.message : otherwise });
  const save = () => {
    void saveByokKey(provider, draft)
      .then(() => {
        setDraft("");
        setLine({ ok: true, message: "Saved on this iPhone." });
      })
      .catch((e: unknown) => fail(e, "Couldn't save that key."));
  };
  const runTest = async () => {
    if (!test) return;
    setTesting(true);
    setLine(null);
    try {
      // What's typed is tested before it's saved; otherwise the saved key.
      setLine(await test(draft.trim() || ((await readByokKey(provider)) ?? "")));
    } catch (e) {
      fail(e, "Couldn't test that key.");
    } finally {
      setTesting(false);
    }
  };
  const remove = () => {
    void clearByokKey(provider)
      .then(() => setLine(null))
      .catch((e: unknown) => fail(e, "Couldn't remove that key."));
  };

  return (
    <View style={styles.engine}>
      <View style={styles.keyHead}>
        <Text style={[styles.choiceLabel, { color: c.text, flex: 1 }]}>{slot.label} API key</Text>
        {saved && (
          <Pressable onPress={remove} hitSlop={10} accessibilityRole="button" accessibilityLabel={`Remove ${slot.label} key`}>
            <Text style={[styles.hint, { color: c.red }]}>Remove</Text>
          </Pressable>
        )}
      </View>
      <TextInput
        value={draft}
        onChangeText={(t) => {
          setDraft(t);
          setLine(null);
        }}
        placeholder={saved ? "Saved. Paste a new key to replace it" : slot.hint}
        placeholderTextColor={c.textMuted}
        accessibilityLabel={`${slot.label} API key`}
        secureTextEntry
        autoCapitalize="none"
        autoCorrect={false}
        textContentType="password"
        style={[styles.input, squircle(10), { color: c.text, backgroundColor: c.surface, borderColor: c.border }]}
      />
      <View style={styles.buttons}>
        <SmallButton label="Save" onPress={save} disabled={!draft.trim()} strong />
        {test && <SmallButton label={testing ? "Testing…" : "Test"} onPress={() => void runTest()} disabled={testing || (!draft.trim() && !saved)} />}
      </View>
      {line && (
        <Text style={[styles.hint, { color: line.ok ? c.greenInk : c.red }]} accessibilityLiveRegion="polite">
          {line.message}
        </Text>
      )}
      <Text style={[styles.hint, { color: c.textMuted }]}>{note}</Text>
    </View>
  );
}

/** Apple's voices on this iPhone, each with a sample. */
function AppleVoices() {
  const { c } = useTheme();
  const voiceId = useGlassesConfig().voiceId;
  const [open, setOpen] = useState(false);
  const [voices, setVoices] = useState<VoiceChoice[] | null>(null);
  useEffect(() => {
    void voicesFor(LANG)
      .then(setVoices)
      .catch(() => setVoices([]));
  }, []);
  const name = voiceId ? (voices?.find((v) => v.identifier === voiceId)?.name ?? "Chosen voice") : "Best available";
  const pick = (id: string | null) => {
    setGlasses({ voiceId: id });
    sampleVoice(id, LANG);
  };
  return (
    <View style={styles.engine}>
      <View style={styles.row}>
        <Pressable
          onPress={() => setOpen((o) => !o)}
          accessibilityRole="button"
          accessibilityLabel={`Voice: ${name}`}
          accessibilityState={{ expanded: open }}
          style={({ pressed }) => [styles.rowMain, { opacity: pressed ? 0.7 : 1 }]}
        >
          <Text style={[styles.choiceLabel, { color: c.text, flex: 1 }]} numberOfLines={1}>
            {name}
          </Text>
          {open ? <ChevronDown size={16} color={c.textMuted} /> : <ChevronRight size={16} color={c.textMuted} />}
        </Pressable>
        <Pressable
          onPress={() => {
            void Haptics.selectionAsync();
            sampleVoice(voiceId, LANG);
          }}
          hitSlop={10}
          accessibilityRole="button"
          accessibilityLabel="Play a sample"
          style={({ pressed }) => ({ opacity: pressed ? 0.7 : 1 })}
        >
          <GlassSurface radius={15} shape="circle" effect="clear" interactive style={styles.play}>
            <Play size={13} color={c.text} fill={c.text} />
          </GlassSurface>
        </Pressable>
      </View>
      {open && (
        <View style={styles.choices}>
          <Choice label="Best available" hint="The highest-quality voice on this iPhone" on={voiceId === null} onPress={() => pick(null)} />
          {(voices ?? []).slice(0, 10).map((v) => (
            <Choice key={v.identifier} label={v.name} hint={v.quality === "Default" ? undefined : v.quality} on={voiceId === v.identifier} onPress={() => pick(v.identifier)} />
          ))}
        </View>
      )}
    </View>
  );
}

/** Mini (~3× cheaper) vs Full flagship model, taking effect on the next call. */
function RealtimeTierPicker() {
  const { c } = useTheme();
  const { realtimeTier } = useGlassesConfig();
  return (
    <View style={styles.engine} accessibilityRole="radiogroup" accessibilityLabel="OpenAI voice model">
      <Text style={[styles.choiceLabel, { color: c.text }]}>Model</Text>
      <View style={styles.tierRow}>
        {TIERS.map((t) => {
          const on = t.value === realtimeTier;
          return (
            <Pressable
              key={t.value}
              onPress={() => {
                void Haptics.selectionAsync();
                setGlasses({ realtimeTier: t.value });
              }}
              accessibilityRole="radio"
              accessibilityLabel={`${t.label} (${t.cost})`}
              accessibilityState={{ selected: on }}
              style={({ pressed }) => [
                styles.tierCard,
                squircle(12),
                { backgroundColor: on ? c.accentSoft : c.surface, borderColor: on ? c.text : c.borderSubtle, opacity: pressed ? 0.78 : 1 },
              ]}
            >
              <View style={styles.tierTop}>
                <Text style={[styles.choiceLabel, { color: c.text, fontWeight: "600" }]}>{t.label}</Text>
                {on && <Check size={14} color={c.text} />}
              </View>
              <Text style={[styles.hint, { color: c.textMuted }]}>{t.cost}</Text>
            </Pressable>
          );
        })}
      </View>
    </View>
  );
}

/** Whose voice OpenAI's live call has. It takes effect on the next call. */
function RealtimeVoices() {
  const { c } = useTheme();
  const { realtimeVoice } = useGlassesConfig();
  return (
    <View style={styles.engine} accessibilityRole="radiogroup" accessibilityLabel="OpenAI voice">
      <Text style={[styles.choiceLabel, { color: c.text }]}>Speaks as</Text>
      <View style={styles.voices}>
        {REALTIME_VOICES.map((v) => {
          const on = v === realtimeVoice;
          const name = v.charAt(0).toUpperCase() + v.slice(1);
          return (
            <Pressable
              key={v}
              onPress={() => {
                void Haptics.selectionAsync();
                setGlasses({ realtimeVoice: v });
              }}
              accessibilityRole="radio"
              accessibilityLabel={name}
              accessibilityState={{ selected: on }}
              style={({ pressed }) => [styles.voice, squircle(12), { backgroundColor: on ? c.accent : c.surface, borderColor: on ? c.accent : c.border, opacity: pressed ? 0.75 : 1 }]}
            >
              <Text style={[styles.voiceText, { color: on ? c.accentForeground : c.text }]}>{name}</Text>
            </Pressable>
          );
        })}
      </View>
    </View>
  );
}

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  const { c } = useTheme();
  return (
    <View style={{ gap: 6 }}>
      <Text style={[styles.section, { color: c.textMuted }]} accessibilityRole="header">
        {title}
      </Text>
      <GlassSurface radius={20} style={styles.group}>
        {children}
      </GlassSurface>
    </View>
  );
}

function IconWell({ icon: Icon }: { icon: LucideIcon }) {
  const { c } = useTheme();
  return (
    <View style={[styles.icon, squircle(11), { backgroundColor: c.surface }]}>
      <Icon size={18} color={c.textSecondary} />
    </View>
  );
}

function Toggle({ icon, label, hint, on, onChange }: { icon: LucideIcon; label: string; hint: string; on: boolean; onChange: (next: boolean) => void }) {
  const { c } = useTheme();
  return (
    <View style={styles.row}>
      <IconWell icon={icon} />
      <View style={{ flex: 1 }}>
        <Text style={[styles.value, { color: c.text }]}>{label}</Text>
        <Text style={[styles.hint, { color: c.textMuted }]}>{hint}</Text>
      </View>
      <Switch
        value={on}
        onValueChange={(next) => {
          void Haptics.selectionAsync();
          onChange(next);
        }}
        accessibilityLabel={label}
        accessibilityHint={hint}
      />
    </View>
  );
}

/** "OpenAI Mini · Auto-announce Free": what Talk and alerts would use right now. */
export function useConciergeStatus(): string {
  const config = useGlassesConfig();
  const hasKey = useByokSaved().openai;
  useEffect(() => {
    // The key's own field says when the Keychain can't be read.
    void loadByokSaved().catch(() => {});
  }, []);
  return conciergeStatus(config, hasKey && isNativeVoiceAvailable());
}

function HandsFree() {
  const { ringMe, announceFreeOnly } = useGlassesConfig();
  return (
    <Section title="Hands-free">
      <Toggle icon={Bell} label="Auto-announce asks" hint="Speaks incoming questions & permissions hands-free" on={ringMe} onChange={(next) => setGlasses({ ringMe: next })} />
      {ringMe && (
        <>
          <Sep />
          <Toggle
            icon={Leaf}
            label="Use free iPhone voice for alerts"
            hint="Keeps API credits strictly for when you tap Talk"
            on={announceFreeOnly}
            onChange={(next) => setGlasses({ announceFreeOnly: next })}
          />
        </>
      )}
    </Section>
  );
}

function Engine() {
  const { provider } = useGlassesConfig();
  const live = isNativeVoiceAvailable();
  const hasKey = useByokSaved().openai;
  return (
    <Section title="Voice engine">
      <View style={styles.choices} accessibilityRole="radiogroup" accessibilityLabel="Voice engine">
        {ENGINES.map((e) => (
          <Choice key={e.value} label={e.label} hint={e.hint} on={provider === e.value} onPress={() => setGlasses({ provider: e.value })} />
        ))}
      </View>
      <Sep />
      {provider === "openai" && live && <RealtimeTierPicker />}
      {provider === "openai" && (
        <KeyField
          key="openai"
          provider="openai"
          test={testOpenAIKey}
          note={
            !live
              ? "Live OpenAI voice starts with the next app update. Until then Talk uses Apple's voice. Your key stays in this iPhone's Keychain."
              : hasKey
                ? "Live voice is active. Calls auto-end after 60s of silence to save credits. Your key stays in this iPhone's Keychain."
                : "Save a key for live voice. Until then Talk uses Apple's voice. Your key stays in this iPhone's Keychain."
          }
        />
      )}
      {provider === "openai" && live && <RealtimeVoices />}
      {provider === "muse" && <KeyField key="muse" provider="muse" note="Not available yet. Until then Talk uses Apple's voice. Your key stays in this iPhone's Keychain." />}
      {provider === "apple" && <AppleVoices />}
    </Section>
  );
}

/** Settings → Concierge: when it speaks up, whose voice it has, and what it may do. */
export function GlassesSettings() {
  const { c } = useTheme();
  return (
    <View style={{ gap: 20 }}>
      <HandsFree />
      <Engine />
      <Section title="Capabilities & safety">
        <View style={styles.fact}>
          <Sparkles size={16} color={c.textMuted} style={styles.factIcon} />
          <Text style={[styles.foot, { color: c.textSecondary }]}>
            Knows every paired Mac, Production and Dev: workdesks, managers, threads, tasks, schedules and artifacts. Ask what's running, answer questions, start work, or have it open a chat on your phone.
          </Text>
        </View>
        <Sep />
        <View style={styles.fact}>
          <ShieldCheck size={16} color={c.textMuted} style={styles.factIcon} />
          <Text style={[styles.foot, { color: c.textSecondary }]}>
            It never allows a permission by itself: it reads it out and waits for your “confirm”. Risky permissions always need Face ID on your phone.
          </Text>
        </View>
      </Section>
    </View>
  );
}

const styles = StyleSheet.create({
  section: { fontSize: type.micro, fontWeight: "600", textTransform: "uppercase", letterSpacing: 0.7, paddingHorizontal: 4 },
  group: { padding: 14, gap: 10 },
  row: { flexDirection: "row", alignItems: "center", gap: 12 },
  rowMain: { flex: 1, flexDirection: "row", alignItems: "center", gap: 8 },
  icon: { width: 38, height: 38, alignItems: "center", justifyContent: "center" },
  sep: { height: StyleSheet.hairlineWidth },
  value: { fontSize: type.body, fontWeight: "600" },
  hint: { fontSize: type.caption, lineHeight: 17 },
  choices: { gap: 4 },
  choice: { flexDirection: "row", alignItems: "center", gap: 10, paddingHorizontal: 10, paddingVertical: 9 },
  choiceLabel: { fontSize: type.small, fontWeight: "500" },
  engine: { gap: 8, paddingHorizontal: 10 },
  tierRow: { flexDirection: "row", gap: 8 },
  tierCard: { flex: 1, paddingHorizontal: 11, paddingVertical: 9, borderWidth: StyleSheet.hairlineWidth, gap: 2 },
  tierTop: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 6 },
  voices: { flexDirection: "row", flexWrap: "wrap", gap: 6 },
  voice: { height: 34, justifyContent: "center", paddingHorizontal: 12, borderWidth: StyleSheet.hairlineWidth },
  voiceText: { fontSize: type.small, fontWeight: "500" },
  play: { width: 30, height: 30, alignItems: "center", justifyContent: "center" },
  keyHead: { flexDirection: "row", alignItems: "center", gap: 8 },
  input: { height: 40, paddingHorizontal: 10, borderWidth: StyleSheet.hairlineWidth, fontSize: type.small },
  buttons: { flexDirection: "row", gap: 8 },
  button: { height: 36, paddingHorizontal: 16, borderWidth: StyleSheet.hairlineWidth, alignItems: "center", justifyContent: "center" },
  buttonText: { fontSize: type.small, fontWeight: "600" },
  fact: { flexDirection: "row", gap: 10 },
  factIcon: { marginTop: 1 },
  foot: { flex: 1, fontSize: type.caption, lineHeight: 17 },
});
