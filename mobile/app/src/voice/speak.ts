import * as Speech from "expo-speech";

/**
 * The phone's own voice, for Glasses mode. Picks the best voice installed for
 * the language (Premium, then Enhanced, then any), speaks one line at a time
 * from a queue, and says whether it's talking, so the session can ignore its
 * own voice coming back through the microphone (the echo guard).
 */

export interface VoiceChoice {
  identifier: string;
  name: string;
  quality: "Premium" | "Enhanced" | "Default";
  language: string;
}

const QUALITY_RANK: Record<VoiceChoice["quality"], number> = { Premium: 0, Enhanced: 1, Default: 2 };

function qualityOf(v: Speech.Voice): VoiceChoice["quality"] {
  // expo-speech reports Enhanced for both; Premium voices carry it in their identifier.
  if (/premium/i.test(v.identifier)) return "Premium";
  return v.quality === Speech.VoiceQuality.Enhanced || /enhanced/i.test(v.identifier) ? "Enhanced" : "Default";
}

let voicesCache: VoiceChoice[] | null = null;

/** Voices for `lang` ("en-US"; any "en-*" when none match exactly), best first. */
export async function voicesFor(lang: string): Promise<VoiceChoice[]> {
  voicesCache ??= (await Speech.getAvailableVoicesAsync()).map((v) => ({
    identifier: v.identifier,
    name: v.name,
    quality: qualityOf(v),
    language: v.language,
  }));
  const want = lang.toLowerCase();
  const base = want.split("-")[0];
  const exact = voicesCache.filter((v) => v.language.toLowerCase().replace("_", "-") === want);
  const near = exact.length ? exact : voicesCache.filter((v) => v.language.toLowerCase().startsWith(base));
  // Novelty voices (Bells, Bubbles, Whisper…) are com.apple.speech.synthesis; real ones are com.apple.voice / ttsbundle.
  const usable = near.filter((v) => !/speech\.synthesis\.voice\./i.test(v.identifier));
  return (usable.length ? usable : near).slice().sort((a, b) => QUALITY_RANK[a.quality] - QUALITY_RANK[b.quality] || a.name.localeCompare(b.name));
}

/** The voice to use: the chosen one if it's still installed, else the best for the language. */
export async function pickVoice(lang: string, chosen: string | null): Promise<VoiceChoice | null> {
  const list = await voicesFor(lang);
  return (chosen ? list.find((v) => v.identifier === chosen) : undefined) ?? list[0] ?? null;
}

type Line = { text: string; resolve: (said: boolean) => void };

let queue: Line[] = [];
let current: Line | null = null;
let speaking = false;
let voice: string | undefined;
let language = "en-US";
const listeners = new Set<(speaking: boolean) => void>();

function setSpeaking(next: boolean): void {
  if (speaking === next) return;
  speaking = next;
  for (const l of listeners) l(next);
}

export function isSpeaking(): boolean {
  return speaking;
}

/** Hears when the phone starts and stops talking. */
export function onSpeakingChange(l: (speaking: boolean) => void): () => void {
  listeners.add(l);
  return () => void listeners.delete(l);
}

export function setVoice(identifier: string | null, lang = "en-US"): void {
  voice = identifier ?? undefined;
  language = lang;
}

function next(): void {
  if (current) return;
  const line = queue.shift();
  if (!line) {
    setSpeaking(false);
    return;
  }
  current = line;
  setSpeaking(true);
  const finish = (said: boolean) => {
    if (current !== line) return;
    current = null;
    line.resolve(said);
    next();
  };
  Speech.speak(line.text, {
    language,
    voice,
    rate: 1.02,
    // Shares the recogniser's session (play-and-record, echo cancelled), so listening and talking can overlap.
    useApplicationAudioSession: true,
    onDone: () => finish(true),
    onStopped: () => finish(false),
    onError: () => finish(false),
  });
}

/** Queues a line. Resolves true once it's been said, false if it was cut off. */
export function speak(text: string): Promise<boolean> {
  const t = text.trim();
  if (!t) return Promise.resolve(true);
  return new Promise((resolve) => {
    queue.push({ text: t, resolve });
    next();
  });
}

/** Says `text` now, dropping whatever was queued or being said. */
export function speakNow(text: string): Promise<boolean> {
  stopSpeaking();
  return speak(text);
}

/** Stops talking and empties the queue. */
export function stopSpeaking(): void {
  const dropped = queue;
  queue = [];
  for (const l of dropped) l.resolve(false);
  const line = current;
  current = null;
  line?.resolve(false);
  setSpeaking(false);
  void Speech.stop();
}

/** A short sample of a voice, for Settings. */
export function sampleVoice(identifier: string | null, lang = "en-US"): void {
  void Speech.stop();
  Speech.speak("Done. The tests pass and the fix is on your branch.", { language: lang, voice: identifier ?? undefined, rate: 1.02 });
}
