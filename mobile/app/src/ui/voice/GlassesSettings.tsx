import * as Haptics from "expo-haptics";
import { Image } from "expo-image";
import { Check, ChevronDown, ChevronRight, Compass, Glasses, Play, ShieldCheck } from "lucide-react-native";
import { useEffect, useState, useSyncExternalStore } from "react";
import { ActivityIndicator, AppState, Pressable, StyleSheet, Switch, Text, TextInput, View } from "react-native";
import Animated, { cancelAnimation, Easing, useAnimatedStyle, useReducedMotion, useSharedValue, withDelay, withRepeat, withTiming } from "react-native-reanimated";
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
  type IdleTimeoutMinutes,
  type NoiseReductionMode,
  type VoiceEngine,
  type VoiceProvider,
} from "../../voice/glassesConfig";
import { isCallKitAvailable, isNativeVoiceAvailable } from "../../../modules/feynest-voice";
import { checkGlassesCameraPermission, registerGlasses, requestGlassesCameraPermission, unregisterGlasses } from "../../../modules/feynest-glasses";
import { glassesStatus, glassesVision, useGlassesState, visionErrorDetail, visionErrorWords, type GlassesVisionShot } from "../../voice/glassesVision";
import { voicePreview } from "../../voice/glassesSession";
import { REALTIME_VOICES, testOpenAIKey, type KeyTest, type RealtimeTier, type RealtimeVoice } from "../../voice/providers/openaiRealtime";
import { isMuseVoice, MUSE_VOICES, museVoiceName, testMuseKey } from "../../voice/providers/museRealtime";
import { sampleVoice, voicesFor, type VoiceChoice } from "../../voice/speak";
import { previewHint, voiceName, type PreviewState } from "../../voice/voicePreview";
import { GlassSurface, squircle } from "../Glass";
import { type, useTheme } from "../theme";

const LANG = "en-US";

const ENGINES: Array<{ value: VoiceEngine; label: string; hint: string }> = [
  { value: "openai", label: "OpenAI Realtime", hint: "Natural back-and-forth, with your own key" },
  { value: "apple", label: "Apple Built-in (Free)", hint: "On-device only, zero API cost" },
  { value: "muse", label: "Meta Muse Realtime", hint: "$0.02/min · Voice only, with your own key" },
];

const TIERS: Array<{ value: RealtimeTier; label: string; cost: string }> = [
  { value: "mini", label: "Mini", cost: "~$0.03/min · 3× cheaper" },
  { value: "full", label: "Full", cost: "~$0.12/min · Flagship" },
];

const IDLE: Array<{ value: IdleTimeoutMinutes; label: string; spoken: string }> = [
  { value: 1, label: "1m", spoken: "1 minute" },
  { value: 3, label: "3m", spoken: "3 minutes" },
  { value: 10, label: "10m", spoken: "10 minutes" },
];

const NOISE: Array<{ value: NoiseReductionMode; label: string; spoken: string }> = [
  { value: "auto", label: "Auto", spoken: "Auto" },
  { value: "near", label: "Headset", spoken: "Headset, near-field" },
  { value: "far", label: "Speaker", spoken: "Speaker, far-field" },
  { value: "off", label: "Off", spoken: "Off" },
];

/** A row of compact pills, one chosen. */
function Segments<T extends string | number>({
  label,
  options,
  value,
  onChange,
}: {
  label: string;
  options: ReadonlyArray<{ value: T; label: string; spoken: string }>;
  value: T;
  onChange: (value: T) => void;
}) {
  const { c } = useTheme();
  return (
    <View style={styles.segments} accessibilityRole="radiogroup" accessibilityLabel={label}>
      {options.map((o) => {
        const on = o.value === value;
        return (
          <Pressable
            key={String(o.value)}
            onPress={() => {
              if (on) return;
              void Haptics.selectionAsync();
              onChange(o.value);
            }}
            accessibilityRole="radio"
            accessibilityLabel={o.spoken}
            accessibilityState={{ selected: on }}
            style={({ pressed }) => [
              styles.segment,
              squircle(10),
              { backgroundColor: on ? c.accentSoft : c.surface, borderColor: on ? c.text : c.borderSubtle, opacity: pressed ? 0.78 : 1 },
            ]}
          >
            <Text style={[styles.segmentText, { color: on ? c.text : c.textSecondary, fontWeight: on ? "600" : "500" }]}>{o.label}</Text>
          </Pressable>
        );
      })}
    </View>
  );
}

/** When a quiet call steps down to standby, and how hard the live voice filters the room. */
function Listening() {
  const { c } = useTheme();
  const { idleMinutes, noiseReduction } = useGlassesConfig();
  return (
    <Section title="Listening">
      <View style={styles.engine}>
        <Text style={[styles.choiceLabel, { color: c.text }]}>Standby after silence</Text>
        <Segments label="Standby after silence" options={IDLE} value={idleMinutes} onChange={(next) => setGlasses({ idleMinutes: next })} />
        <Text style={[styles.hint, { color: c.textMuted }]}>Soft chime 10s before dropping to standby</Text>
      </View>
      <Sep />
      <View style={styles.engine}>
        <Text style={[styles.choiceLabel, { color: c.text }]}>Noise reduction (OpenAI)</Text>
        <Segments label="Noise reduction" options={NOISE} value={noiseReduction} onChange={(next) => setGlasses({ noiseReduction: next })} />
        <Text style={[styles.hint, { color: c.textMuted }]}>Auto uses near-field on glasses and earbuds</Text>
      </View>
    </Section>
  );
}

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

function PlayingBar({ i, color }: { i: number; color: string }) {
  const still = useReducedMotion();
  const tall = useSharedValue(still ? 0.7 : 0.35);
  useEffect(() => {
    if (still) return;
    tall.value = withDelay(i * 110, withRepeat(withTiming(1, { duration: 300 + i * 50, easing: Easing.inOut(Easing.quad) }), -1, true));
    return () => cancelAnimation(tall);
  }, [i, still, tall]);
  const style = useAnimatedStyle(() => ({ transform: [{ scaleY: tall.value }] }));
  return <Animated.View style={[styles.playingBar, { backgroundColor: color }, style]} />;
}

/** One voice. A tap chooses it and says a line in it; a tap while it talks stops it. */
function VoiceChip({ voice, on, phase, onPress }: { voice: RealtimeVoice; on: boolean; phase: PreviewState["phase"]; onPress: () => void }) {
  const { c } = useTheme();
  const ink = on ? c.accentForeground : c.text;
  return (
    <Pressable
      onPress={onPress}
      accessibilityRole="radio"
      accessibilityLabel={voiceName(voice)}
      accessibilityHint={phase === "idle" ? "Chooses it and plays a sample" : "Stops the sample"}
      accessibilityState={{ selected: on, busy: phase === "loading" }}
      style={({ pressed }) => [styles.voice, squircle(12), { backgroundColor: on ? c.accent : c.surface, borderColor: on ? c.accent : c.border, opacity: pressed ? 0.75 : 1 }]}
    >
      {/* One size in every state, so the row never shifts. */}
      <View style={styles.voiceMark}>
        {phase === "loading" ? (
          <ActivityIndicator size="small" color={ink} style={styles.voiceSpinner} />
        ) : phase === "playing" ? (
          [0, 1, 2].map((i) => <PlayingBar key={i} i={i} color={ink} />)
        ) : (
          <Play size={9} color={on ? ink : c.textMuted} fill={on ? ink : c.textMuted} />
        )}
      </View>
      <Text style={[styles.voiceText, { color: ink }]}>{voiceName(voice)}</Text>
    </Pressable>
  );
}

/** Whose voice OpenAI's live call has, each a tap away from being heard. It takes effect on the next call. */
function RealtimeVoices() {
  const { c } = useTheme();
  const { realtimeVoice } = useGlassesConfig();
  const hasKey = useByokSaved().openai;
  const preview = useSyncExternalStore(voicePreview.subscribe, voicePreview.getState, voicePreview.getState);
  const hint = previewHint(preview);

  // Quiet when you leave, and a hint about a missing key goes when there is one.
  useEffect(() => () => voicePreview.stop(), [hasKey]);
  useEffect(() => {
    const sub = AppState.addEventListener("change", (s) => s === "background" && voicePreview.stop());
    return () => sub.remove();
  }, []);

  const tap = (voice: RealtimeVoice) => {
    void Haptics.selectionAsync();
    setGlasses({ realtimeVoice: voice });
    void voicePreview.tap(voice);
  };
  return (
    <View style={styles.engine}>
      <Text style={[styles.choiceLabel, { color: c.text }]}>Speaks as</Text>
      <View style={styles.voices} accessibilityRole="radiogroup" accessibilityLabel="OpenAI voice">
        {REALTIME_VOICES.map((v) => (
          <VoiceChip key={v} voice={v} on={v === realtimeVoice} phase={v === preview.voice ? preview.phase : "idle"} onPress={() => tap(v)} />
        ))}
      </View>
      {hint && (
        <Pressable
          onPress={() => preview.voice && tap(preview.voice)}
          disabled={preview.hint !== "failed"}
          hitSlop={8}
          accessibilityRole={preview.hint === "failed" ? "button" : "text"}
          accessibilityLiveRegion="polite"
        >
          <Text style={[styles.hint, { color: c.textMuted }]}>{hint}</Text>
        </Pressable>
      )}
    </View>
  );
}

/** Whose voice Meta Muse has. Any other voice of Meta's works by its ID. It takes effect on the next call. */
function MuseVoices() {
  const { c } = useTheme();
  const { museVoice } = useGlassesConfig();
  const preset = MUSE_VOICES.find((v) => v.id === museVoice);
  const [open, setOpen] = useState(!preset);
  const [draft, setDraft] = useState("");
  const custom = draft.trim().toLowerCase();
  const pick = (id: string) => {
    void Haptics.selectionAsync();
    setGlasses({ museVoice: id });
  };
  const chip = (id: string, label: string, on: boolean, onPress: () => void, detail?: string) => (
    <Pressable
      key={id}
      onPress={onPress}
      accessibilityRole="radio"
      accessibilityLabel={detail ? `${label}. ${detail}` : label}
      accessibilityState={{ selected: on }}
      style={({ pressed }) => [styles.voice, styles.museVoice, squircle(12), { backgroundColor: on ? c.accent : c.surface, borderColor: on ? c.accent : c.border, opacity: pressed ? 0.75 : 1 }]}
    >
      <Text style={[styles.voiceText, { color: on ? c.accentForeground : c.text }]}>{label}</Text>
    </Pressable>
  );
  return (
    <View style={styles.engine}>
      <Text style={[styles.choiceLabel, { color: c.text }]}>Speaks as</Text>
      <View style={styles.voices} accessibilityRole="radiogroup" accessibilityLabel="Meta Muse voice">
        {MUSE_VOICES.map((v) => chip(v.id, v.label, v.id === museVoice, () => pick(v.id), v.detail))}
        {chip("other", preset ? "Other…" : museVoiceName(museVoice), !preset, () => setOpen((o) => !o))}
      </View>
      <Text style={[styles.hint, { color: c.textMuted }]}>{preset ? `${preset.detail}. Hear it on your next call.` : "Your own choice. If Meta doesn't have it, you'll hear Jade."}</Text>
      {open && (
        <View style={styles.row}>
          <TextInput
            value={draft}
            onChangeText={setDraft}
            placeholder="Voice ID from Meta's list"
            placeholderTextColor={c.textMuted}
            accessibilityLabel="Meta Muse voice ID"
            autoCapitalize="none"
            autoCorrect={false}
            style={[styles.input, squircle(10), { flex: 1, color: c.text, backgroundColor: c.surface, borderColor: c.border }]}
          />
          <SmallButton
            label="Use"
            disabled={!isMuseVoice(custom)}
            onPress={() => {
              pick(custom);
              setDraft("");
            }}
          />
        </View>
      )}
    </View>
  );
}

/** Off until it's asked for: a phone-style call when an agent is waiting on you. */
function RingMe() {
  const { c } = useTheme();
  const { ringMe } = useGlassesConfig();
  const canRing = isCallKitAvailable();
  return (
    <Section title="Calls">
      <View style={[styles.engine, styles.row]}>
        <View style={{ flex: 1, gap: 2 }}>
          <Text style={[styles.choiceLabel, { color: canRing ? c.text : c.textMuted }]}>Ring me when agents need me</Text>
          <Text style={[styles.hint, { color: c.textMuted }]}>Phone-style call on your iPhone & glasses when an agent asks a question or permission while locked</Text>
          {!canRing && <Text style={[styles.hint, { color: c.textMuted }]}>Comes with the next app update.</Text>}
        </View>
        <Switch
          value={ringMe}
          disabled={!canRing && !ringMe}
          accessibilityLabel="Ring me when agents need me"
          onValueChange={(next) => {
            void Haptics.selectionAsync();
            setGlasses({ ringMe: next });
          }}
        />
      </View>
    </Section>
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

/** Which live voices Talk could use now: a key is saved and this build can hold a live call. */
function useLiveVoices(): Readonly<Record<VoiceProvider, boolean>> {
  const saved = useByokSaved();
  useEffect(() => {
    // The key's own field says when the Keychain can't be read.
    void loadByokSaved().catch(() => {});
  }, []);
  const live = isNativeVoiceAvailable();
  return { openai: saved.openai && live, muse: saved.muse && live };
}

/** "OpenAI Mini · Marin" or "Meta Muse · Jade": what Talk would use right now. */
export const useConciergeStatus = (): string => conciergeStatus(useGlassesConfig(), useLiveVoices());

function Engine() {
  const { provider } = useGlassesConfig();
  const live = isNativeVoiceAvailable();
  const saved = useByokSaved();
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
              : saved.openai
                ? "Live voice is active. Calls auto-end after 60s of silence to save credits. Your key stays in this iPhone's Keychain."
                : "Save a key for live voice. Until then Talk uses Apple's voice. Your key stays in this iPhone's Keychain."
          }
        />
      )}
      {provider === "openai" && live && <RealtimeVoices />}
      {provider === "muse" && (
        <KeyField
          key="muse"
          provider="muse"
          test={testMuseKey}
          note={
            !live
              ? "Live Meta Muse voice starts with the next app update. Until then Talk uses Apple's voice. Your key stays in this iPhone's Keychain."
              : saved.muse
                ? "Live voice is active. Muse can't see photos, so it sends what your glasses see to an agent. Your key stays in this iPhone's Keychain."
                : "Save a key for live voice. Until then Talk uses Apple's voice. Your key stays in this iPhone's Keychain."
          }
        />
      )}
      {provider === "muse" && live && <MuseVoices />}
      {provider === "apple" && <AppleVoices />}
    </Section>
  );
}

type GlassesAction = "connect" | "allow" | "disconnect" | "snap";

/** The glasses' camera: connecting it in the Meta AI app, allowing it, and one photo to see that it works. */
function MetaGlasses() {
  const { c } = useTheme();
  const { companionName } = useGlassesConfig();
  const state = useGlassesState();
  const { line, connected } = glassesStatus(state);
  const [doing, setDoing] = useState<GlassesAction | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  /** What the glasses' SDK said, small, under the words. */
  const [detail, setDetail] = useState<string | null>(null);
  const [shot, setShot] = useState<GlassesVisionShot | null>(null);
  const registered = state.available && state.registrationState === "registered";
  const allowed = state.cameraPermission === "granted";

  useEffect(() => {
    // It can only be looked up while they're connected. A refusal arrives as state.
    if (connected) void checkGlassesCameraPermission().catch(() => {});
  }, [connected]);

  const run = async (action: GlassesAction, work: () => Promise<unknown>, words: (e: unknown) => string) => {
    void Haptics.selectionAsync();
    setDoing(action);
    setFailed(null);
    setDetail(null);
    try {
      await work();
    } catch (e) {
      setFailed(words(e));
      setDetail(visionErrorDetail(e));
    } finally {
      setDoing(null);
    }
  };
  const connect = () => run("connect", registerGlasses, () => "Couldn't connect through Meta AI. Check that it's installed and Developer Mode is on, then try again.");
  const allow = () =>
    run(
      "allow",
      async () => {
        if ((await requestGlassesCameraPermission()) !== "granted") setFailed("The camera wasn't allowed. You can allow it in Meta AI.");
      },
      () => "Couldn't ask Meta AI for the camera. Try again.",
    );
  const disconnect = () =>
    run(
      "disconnect",
      async () => {
        await unregisterGlasses();
        setShot(null);
        glassesVision.drop();
      },
      () => "Couldn't disconnect the glasses. Try again.",
    );
  const snap = () => run("snap", async () => setShot(await glassesVision.capture()), visionErrorWords);

  if (!state.available) return null;

  return (
    <Section title="Meta Ray-Ban Glasses">
      <View style={styles.engine}>
        <View style={styles.keyHead} accessible accessibilityLiveRegion="polite" accessibilityLabel={`Glasses: ${line}`}>
          <Glasses size={16} color={connected ? c.greenInk : c.textMuted} />
          <Text style={[styles.choiceLabel, { color: state.available ? c.text : c.textMuted, flex: 1 }]}>{line}</Text>
        </View>
        <Text style={[styles.hint, { color: c.textMuted }]}>
          {!state.available
            ? "Glasses vision comes with a Feynest build that includes Meta's glasses support."
            : !registered
              ? "Turn on Developer Mode in Meta AI → Settings → App Info (tap version 5×), then tap Connect."
              : `Say “look at this” to ${companionName}, or “show this to Claude”. A photo is only taken when you ask.`}
        </Text>
        {state.available && (
          <View style={styles.buttons}>
            {!registered && <SmallButton label={doing === "connect" ? "Opening Meta AI…" : "Connect Glasses"} strong disabled={doing !== null} onPress={() => void connect()} />}
            {connected && !allowed && <SmallButton label={doing === "allow" ? "Asking…" : "Allow Camera"} strong disabled={doing !== null} onPress={() => void allow()} />}
            {connected && allowed && <SmallButton label={doing === "snap" ? "Taking photo…" : "Test Snap"} strong disabled={doing !== null} onPress={() => void snap()} />}
            {registered && <SmallButton label={doing === "disconnect" ? "Disconnecting…" : "Disconnect"} disabled={doing !== null} onPress={() => void disconnect()} />}
          </View>
        )}
        {failed && (
          <Text style={[styles.hint, { color: c.red }]} accessibilityLiveRegion="polite">
            {failed}
          </Text>
        )}
        {failed && detail && (
          <Text style={[styles.detail, { color: c.textMuted }]} selectable accessibilityLabel={`Details: ${detail}`}>
            {detail}
          </Text>
        )}
        {shot && connected && (
          <Image
            source={{ uri: shot.picture.uri }}
            style={[styles.snap, squircle(12), { aspectRatio: shot.picture.width / shot.picture.height, borderColor: c.border }]}
            contentFit="cover"
            accessibilityLabel="The photo your glasses just took"
          />
        )}
      </View>
    </Section>
  );
}

/** Whose voice it has, and what it may do. */
export function GlassesSettings() {
  const { c } = useTheme();
  const { companionName } = useGlassesConfig();
  return (
    <View style={{ gap: 20 }}>
      <Engine />
      <Listening />
      <RingMe />
      <MetaGlasses />
      <Section title="Capabilities & safety">
        <View style={styles.fact}>
          <Compass size={16} color={c.textMuted} style={styles.factIcon} />
          <Text style={[styles.foot, { color: c.textSecondary }]}>
            {companionName} knows every paired Mac, Production and Dev: workdesks, managers, threads, tasks, schedules and artifacts. Ask what's running, answer questions, start work, or have it open a chat on your phone.
          </Text>
        </View>
        <Sep />
        <View style={styles.fact}>
          <ShieldCheck size={16} color={c.textMuted} style={styles.factIcon} />
          <Text style={[styles.foot, { color: c.textSecondary }]}>
            {companionName} never allows a permission by itself: it reads it out and waits for your “confirm”. Risky permissions always need Face ID on your phone.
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
  sep: { height: StyleSheet.hairlineWidth },
  hint: { fontSize: type.caption, lineHeight: 17 },
  detail: { fontSize: type.micro, lineHeight: 15 },
  choices: { gap: 4 },
  choice: { flexDirection: "row", alignItems: "center", gap: 10, paddingHorizontal: 10, paddingVertical: 9 },
  choiceLabel: { fontSize: type.small, fontWeight: "500" },
  engine: { gap: 8, paddingHorizontal: 10 },
  tierRow: { flexDirection: "row", gap: 8 },
  segments: { flexDirection: "row", gap: 6 },
  segment: { flex: 1, height: 34, alignItems: "center", justifyContent: "center", paddingHorizontal: 6, borderWidth: StyleSheet.hairlineWidth },
  segmentText: { fontSize: type.small, letterSpacing: -0.1 },
  tierCard: { flex: 1, paddingHorizontal: 11, paddingVertical: 9, borderWidth: StyleSheet.hairlineWidth, gap: 2 },
  tierTop: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 6 },
  voices: { flexDirection: "row", flexWrap: "wrap", gap: 6 },
  voice: { height: 34, flexDirection: "row", alignItems: "center", gap: 6, paddingLeft: 10, paddingRight: 12, borderWidth: StyleSheet.hairlineWidth },
  museVoice: { paddingLeft: 12 },
  voiceMark: { width: 13, height: 12, flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 2 },
  voiceSpinner: { transform: [{ scale: 0.6 }] },
  playingBar: { width: 2.5, height: 12, borderRadius: 1.25 },
  voiceText: { fontSize: type.small, fontWeight: "500" },
  play: { width: 30, height: 30, alignItems: "center", justifyContent: "center" },
  keyHead: { flexDirection: "row", alignItems: "center", gap: 8 },
  input: { height: 40, paddingHorizontal: 10, borderWidth: StyleSheet.hairlineWidth, fontSize: type.small },
  buttons: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
  snap: { height: 180, borderWidth: StyleSheet.hairlineWidth },
  button: { height: 36, paddingHorizontal: 16, borderWidth: StyleSheet.hairlineWidth, alignItems: "center", justifyContent: "center" },
  buttonText: { fontSize: type.small, fontWeight: "600" },
  fact: { flexDirection: "row", gap: 10 },
  factIcon: { marginTop: 1 },
  foot: { flex: 1, fontSize: type.caption, lineHeight: 17 },
});
