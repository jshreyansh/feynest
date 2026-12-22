import {
  cleanCompanionName,
  DEFAULT_COMPANION_NAME,
  isCompanionLook,
  isCompanionPhoto,
  isOrbPaletteId,
  type CompanionLook,
  type OrbPaletteId,
} from "./companion";
import { DEFAULT_REALTIME_TIER, isRealtimeVoice, REALTIME_VOICE, type RealtimeTier, type RealtimeVoice } from "./providers/openaiRealtime";

/**
 * What Concierge's settings are, how stored ones are read, and when a paid
 * voice may be used. glassesConfig.ts keeps them on the phone.
 *
 * Pure (no React Native), tested in tests/mobile-glasses-voice.test.ts.
 */

/** What speaks and listens. Apple's does whenever the chosen one can't (liveCall.ts). */
export type VoiceEngine = "openai" | "apple" | "muse";

export interface GlassesConfig {
  /** Questions and permissions speak up by themselves while Feynest is open. */
  ringMe: boolean;
  /** Those always use the iPhone's own voice, so only a tap on Talk can cost anything. */
  announceFreeOnly: boolean;
  provider: VoiceEngine;
  /** An iOS voice identifier, or null for the best one for the language. */
  voiceId: string | null;
  /** Whose voice OpenAI Realtime speaks in. */
  realtimeVoice: RealtimeVoice;
  /** Mini (~3x cheaper) by default; Full for flagship quality. */
  realtimeTier: RealtimeTier;
  /** What the person calls it. Always through `cleanCompanionName`. */
  companionName: string;
  companionLook: CompanionLook;
  orbPalette: OrbPaletteId;
  /** A small square JPEG as a data URI, for the photo look. Never leaves the phone. */
  photoUri: string | null;
  /** The name and look were chosen, or skipped, once. */
  setupDone: boolean;
}

export const DEFAULT_GLASSES: GlassesConfig = Object.freeze({
  // Off until asked for: ringing speaks out loud and opens the microphone.
  ringMe: false,
  announceFreeOnly: true,
  provider: "openai",
  voiceId: null,
  realtimeVoice: REALTIME_VOICE,
  realtimeTier: DEFAULT_REALTIME_TIER,
  companionName: DEFAULT_COMPANION_NAME,
  companionLook: "orb",
  orbPalette: "obsidian",
  photoUri: null,
  setupDone: false,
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
  return {
    // Before there was one switch: Glasses mode on, and "Call me for" not "Nothing".
    ringMe: typeof v.ringMe === "boolean" ? v.ringMe : v.enabled === true && v.callFor !== "none",
    // Anything but a plain "off" keeps it free.
    announceFreeOnly: v.announceFreeOnly !== false,
    provider: v.provider === "apple" || v.provider === "muse" ? v.provider : "openai",
    voiceId: typeof v.voiceId === "string" && v.voiceId ? v.voiceId : null,
    realtimeVoice: isRealtimeVoice(v.realtimeVoice) ? v.realtimeVoice : REALTIME_VOICE,
    realtimeTier: v.realtimeTier === "full" ? "full" : "mini",
    companionName: cleanCompanionName(v.companionName),
    companionLook: isCompanionLook(v.companionLook) ? v.companionLook : "orb",
    orbPalette: isOrbPaletteId(v.orbPalette) ? v.orbPalette : "obsidian",
    photoUri: isCompanionPhoto(v.photoUri) ? v.photoUri : null,
    setupDone: v.setupDone === true,
  };
}

/** Why a conversation opens: the person tapped Talk, or an agent needs them. */
export type OpenReason = "talk" | "ring";

/** Whether this conversation may open a paid voice. A tap on Talk always may; a ring only when that was turned on. */
export const mayUsePaidVoice = (why: OpenReason, config: Pick<GlassesConfig, "announceFreeOnly">): boolean => why === "talk" || !config.announceFreeOnly;

/** "OpenAI Mini · Auto-announce Free", for the Settings row. */
export function conciergeStatus(config: GlassesConfig, hasOpenAIKey: boolean): string {
  const paid = config.provider === "openai" && hasOpenAIKey;
  const engine = paid ? `OpenAI ${config.realtimeTier === "full" ? "Full" : "Mini"}` : "Apple Built-in";
  const alerts = !config.ringMe ? "Off" : paid && !config.announceFreeOnly ? "On" : "Free";
  return `${engine} · Auto-announce ${alerts}`;
}
