import { cleanCompanionName, DEFAULT_COMPANION, DEFAULT_COMPANION_NAME, isCompanionChoice, type CompanionChoice } from "./companion";
import { DEFAULT_REALTIME_TIER, isRealtimeVoice, REALTIME_VOICE, type RealtimeTier, type RealtimeVoice } from "./providers/openaiRealtime";
import { DEFAULT_MUSE_VOICE, isMuseVoice, museVoiceName } from "./providers/museRealtime";
import { voiceName } from "./voicePreview";

/**
 * What Concierge's settings are, how stored ones are read, and when a paid
 * voice may be used. glassesConfig.ts keeps them on the phone.
 *
 * Pure (no React Native), tested in tests/mobile-glasses-voice.test.ts.
 */

/** What speaks and listens. Apple's does whenever the chosen one can't (liveCall.ts). */
export type VoiceEngine = "openai" | "apple" | "muse";

/** Minutes of quiet before a live call goes to standby. */
export type IdleTimeoutMinutes = 1 | 3 | 10;
export const isIdleTimeout = (v: unknown): v is IdleTimeoutMinutes => v === 1 || v === 3 || v === 10;

/** What OpenAI takes out of the microphone. "auto" goes by where the sound comes from. */
export type NoiseReductionMode = "auto" | "near" | "far" | "off";
export const isNoiseReduction = (v: unknown): v is NoiseReductionMode => v === "auto" || v === "near" || v === "far" || v === "off";

export interface GlassesConfig {
  /**
   * An agent that needs the person rings this iPhone like a phone call. Off until they turn it on,
   * and it only rings: a conversation opens when they answer.
   */
  ringMe: boolean;
  /** Those always use the iPhone's own voice, so only a tap on Talk can cost anything. */
  announceFreeOnly: boolean;
  provider: VoiceEngine;
  /** An iOS voice identifier, or null for the best one for the language. */
  voiceId: string | null;
  /** Whose voice OpenAI Realtime speaks in. */
  realtimeVoice: RealtimeVoice;
  /** Whose voice Meta Muse speaks in: one of Meta's voice ids. */
  museVoice: string;
  /** Mini (~3x cheaper) by default; Full for flagship quality. */
  realtimeTier: RealtimeTier;
  /** What the person calls it. Always through `cleanCompanionName`. */
  companionName: string;
  /** Who it is on the big stage: a 3D character, or the orb. */
  companionAvatar: CompanionChoice;
  /** The name was chosen, or skipped, once. */
  setupDone: boolean;
  /** A live call with nothing going on closes its paid connection after this long. */
  idleMinutes: IdleTimeoutMinutes;
  noiseReduction: NoiseReductionMode;
}

export const DEFAULT_GLASSES: GlassesConfig = Object.freeze({
  ringMe: false,
  announceFreeOnly: true,
  provider: "openai",
  voiceId: null,
  realtimeVoice: REALTIME_VOICE,
  museVoice: DEFAULT_MUSE_VOICE,
  realtimeTier: DEFAULT_REALTIME_TIER,
  companionName: DEFAULT_COMPANION_NAME,
  companionAvatar: DEFAULT_COMPANION,
  setupDone: false,
  idleMinutes: 3,
  noiseReduction: "auto",
}) as GlassesConfig;

/** Reads stored settings, keeping only values it understands. */
export function parseGlasses(raw: unknown): GlassesConfig {
  if (typeof raw !== "string" || !raw) return DEFAULT_GLASSES;
  let v: Record<string, unknown>;
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== "object") return DEFAULT_GLASSES;
    v = parsed as Record<string, unknown>;
  } catch {
    return DEFAULT_GLASSES;
  }
  const realtimeVoice = isRealtimeVoice(v.realtimeVoice) ? v.realtimeVoice : REALTIME_VOICE;
  // Him isn't offered any more: Her takes over, in a voice of her own.
  const wasHim = v.companionAvatar === "him";
  return {
    // Only a plain "on" rings.
    ringMe: v.ringMe === true,
    // Anything but a plain "off" keeps it free.
    announceFreeOnly: v.announceFreeOnly !== false,
    provider: v.provider === "apple" || v.provider === "muse" ? v.provider : "openai",
    voiceId: typeof v.voiceId === "string" && v.voiceId ? v.voiceId : null,
    realtimeVoice: wasHim ? voiceForCompanion("her", realtimeVoice) : realtimeVoice,
    museVoice: isMuseVoice(v.museVoice) ? v.museVoice : DEFAULT_MUSE_VOICE,
    realtimeTier: v.realtimeTier === "full" ? "full" : "mini",
    companionName: cleanCompanionName(v.companionName),
    companionAvatar: isCompanionChoice(v.companionAvatar) ? v.companionAvatar : DEFAULT_COMPANION,
    setupDone: v.setupDone === true,
    idleMinutes: isIdleTimeout(v.idleMinutes) ? v.idleMinutes : DEFAULT_GLASSES.idleMinutes,
    noiseReduction: isNoiseReduction(v.noiseReduction) ? v.noiseReduction : DEFAULT_GLASSES.noiseReduction,
  };
}

const FEMALE_VOICES: ReadonlySet<RealtimeVoice> = new Set(["marin", "coral", "sage"]);
export const DEFAULT_FEMALE_VOICE: RealtimeVoice = "marin";

/** Gives Her a female voice when she's picked, keeping one already chosen. The orb speaks in any. */
export function voiceForCompanion(choice: CompanionChoice, current: RealtimeVoice): RealtimeVoice {
  return choice === "orb" || FEMALE_VOICES.has(current) ? current : DEFAULT_FEMALE_VOICE;
}

/** Applies a settings update, cleaning the name and keeping the voice matched when switching companions. */
export function applyGlassesPatch(current: GlassesConfig, patch: Partial<GlassesConfig>): GlassesConfig {
  const next: GlassesConfig = { ...current, ...patch };
  next.companionName = cleanCompanionName(next.companionName);
  if (!isMuseVoice(next.museVoice)) next.museVoice = current.museVoice;
  if (!isIdleTimeout(next.idleMinutes)) next.idleMinutes = current.idleMinutes;
  if (!isNoiseReduction(next.noiseReduction)) next.noiseReduction = current.noiseReduction;
  if (patch.companionAvatar !== undefined && patch.companionAvatar !== current.companionAvatar && patch.realtimeVoice === undefined) {
    next.realtimeVoice = voiceForCompanion(patch.companionAvatar, current.realtimeVoice);
  }
  return next;
}

/** Why a conversation opens: the person asked for it (Talk, Siri, or answering a call), or an agent needs them. */
export type OpenReason = "talk" | "ring";

/** Whether this conversation may open a paid voice. A tap on Talk always may; a ring only when that was turned on. */
export const mayUsePaidVoice = (why: OpenReason, config: Pick<GlassesConfig, "announceFreeOnly">): boolean => why === "talk" || !config.announceFreeOnly;

/** "OpenAI Mini · Marin" or "Meta Muse · Jade", for the Settings row. */
export function conciergeStatus(config: GlassesConfig, keys: Readonly<Record<"openai" | "muse", boolean>>): string {
  if (config.provider === "apple" || !keys[config.provider]) return "Apple Built-in";
  if (config.provider === "muse") return `Meta Muse · ${museVoiceName(config.museVoice)}`;
  return `OpenAI ${config.realtimeTier === "full" ? "Full" : "Mini"} · ${voiceName(config.realtimeVoice)}`;
}

/** What the paired Macs are told about ringing this phone. Null: nothing yet, iOS hasn't given its address. */
export function ringTarget(ringMe: boolean, voip: { token: string | null; sandbox: boolean }): { token: string | null; sandbox: boolean } | null {
  if (!ringMe) return { token: null, sandbox: false };
  return voip.token ? { token: voip.token, sandbox: voip.sandbox } : null;
}
