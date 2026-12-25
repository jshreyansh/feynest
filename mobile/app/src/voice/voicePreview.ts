import type { RealtimeVoice } from "./providers/openaiRealtime";

/**
 * One tap on a voice in Settings says a short line in it, once per voice from
 * OpenAI and from memory after that. The native engine opens the microphone
 * to play anything, so it's muted first: nothing heard here is ever sent.
 *
 * Pure (glassesSession.ts brings the phone), tested in tests/mobile-glasses-voice.test.ts.
 */

export const PREVIEW_LINE = "Ready when you are.";
export const PREVIEW_MODEL = "gpt-4o-mini-tts";
const SPEECH_URL = "https://api.openai.com/v1/audio/speech";
const FETCH_MS = 12_000;
/** 24 kHz, 16-bit, mono. */
const BYTES_PER_MS = 48;
/** 100 ms: whole samples, and whole base64 groups. */
const CHUNK_BYTES = 4_800;
/** The end of playback is an event; this is for when it never comes (a phone call took the audio). */
const END_GRACE_MS = 2_500;

/** 16-bit PCM as the native player takes it. A last half sample is dropped. */
export function pcmChunks(pcm: ArrayBuffer): string[] {
  const bytes = new Uint8Array(pcm, 0, pcm.byteLength - (pcm.byteLength % 2));
  const chunks: string[] = [];
  for (let i = 0; i < bytes.length; i += CHUNK_BYTES) chunks.push(btoa(String.fromCharCode(...bytes.subarray(i, i + CHUNK_BYTES))));
  return chunks;
}

export type PreviewHint = "next_conversation" | "no_key" | "failed";

export interface PreviewState {
  /** The voice being fetched or played, or the one the hint is about. */
  voice: RealtimeVoice | null;
  phase: "idle" | "loading" | "playing";
  hint: PreviewHint | null;
}

const IDLE: PreviewState = Object.freeze({ voice: null, phase: "idle", hint: null });

export const voiceName = (voice: string): string => voice.charAt(0).toUpperCase() + voice.slice(1);

/** The quiet line under the voices. */
export function previewHint({ voice, hint }: PreviewState): string | null {
  if (hint === "next_conversation") return `${voiceName(voice ?? "")} selected · Applies next conversation`;
  if (hint === "no_key") return "Save an OpenAI key above to preview voices";
  if (hint === "failed") return "Preview unavailable · Tap to retry";
  return null;
}

export interface PreviewAudio {
  startCapture(onChunk: (base64: string) => void): void | Promise<void>;
  stopCapture(): void;
  playPcmChunk(base64: string): void;
}

export interface VoicePreviewDeps {
  /** A conversation has the audio: it's never touched then. */
  isLive: () => boolean;
  readKey: () => Promise<string | null>;
  /** Frees the microphone and speaker from whatever else in the app has them. */
  prepare: () => Promise<void>;
  audio: (callbacks: { onPlaybackEnd: () => void; onError: () => void }) => PreviewAudio;
  setNativeMuted: (muted: boolean) => void;
  fetcher?: typeof fetch;
}

export class VoicePreview {
  private state: PreviewState = IDLE;
  private listeners = new Set<() => void>();
  private cache = new Map<RealtimeVoice, string[]>();
  /** Changes with every tap and stop, so whatever was under way before does nothing more. */
  private gen = 0;
  private abort: AbortController | null = null;
  private bridge: PreviewAudio | null = null;
  private timer: ReturnType<typeof setTimeout> | null = null;

  constructor(private d: VoicePreviewDeps) {}

  getState = (): PreviewState => this.state;
  subscribe = (l: () => void): (() => void) => {
    this.listeners.add(l);
    return () => void this.listeners.delete(l);
  };

  private show(state: PreviewState): void {
    if (this.state === state) return;
    this.state = state;
    for (const l of this.listeners) l();
  }

  /** Silence, and no hint. Lets go of the audio only if it's ours. */
  stop(): void {
    this.halt();
    this.show(IDLE);
  }

  private halt(): void {
    this.gen++;
    this.abort?.abort();
    this.abort = null;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    const bridge = this.bridge;
    this.bridge = null;
    // Unmutes too: the native side forgets the mute when it stops.
    bridge?.stopCapture();
  }

  /** Plays a voice, or stops it if it's the one on now. */
  async tap(voice: RealtimeVoice): Promise<void> {
    const same = this.state.voice === voice && this.state.phase !== "idle";
    this.halt();
    if (same) return this.show(IDLE);
    if (this.d.isLive()) return this.show({ voice, phase: "idle", hint: "next_conversation" });
    const gen = this.gen;
    const stale = () => gen !== this.gen;
    this.show({ voice, phase: "loading", hint: null });
    try {
      const chunks = this.cache.get(voice) ?? (await this.load(voice, stale));
      if (stale()) return;
      if (!chunks) return this.show({ voice, phase: "idle", hint: "no_key" });
      await this.d.prepare();
      if (stale()) return;
      const bridge = this.d.audio({
        onPlaybackEnd: () => {
          if (!stale()) this.stop();
        },
        onError: () => {
          if (!stale()) this.fail(voice);
        },
      });
      this.bridge = bridge;
      // Before the engine starts, so not one chunk of the microphone gets out.
      this.d.setNativeMuted(true);
      await bridge.startCapture(() => {});
      if (stale()) return;
      for (const chunk of chunks) bridge.playPcmChunk(chunk);
      this.show({ voice, phase: "playing", hint: null });
      const ms = chunks.reduce((n, chunk) => n + (chunk.length * 3) / 4, 0) / BYTES_PER_MS;
      this.timer = setTimeout(() => this.stop(), ms + END_GRACE_MS);
    } catch {
      if (!stale()) this.fail(voice);
    }
  }

  private fail(voice: RealtimeVoice): void {
    this.halt();
    this.show({ voice, phase: "idle", hint: "failed" });
  }

  /** Null when no key is saved. */
  private async load(voice: RealtimeVoice, stale: () => boolean): Promise<string[] | null> {
    const key = await this.d.readKey();
    if (!key || stale()) return null;
    const abort = new AbortController();
    this.abort = abort;
    const timer = setTimeout(() => abort.abort(), FETCH_MS);
    try {
      const res = await (this.d.fetcher ?? fetch)(SPEECH_URL, {
        method: "POST",
        headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
        body: JSON.stringify({ model: PREVIEW_MODEL, voice, input: PREVIEW_LINE, response_format: "pcm" }),
        signal: abort.signal,
      });
      if (!res.ok) throw new Error(`OpenAI answered ${res.status}`);
      const chunks = pcmChunks(await res.arrayBuffer());
      if (!chunks.length) throw new Error("OpenAI sent no sound");
      this.cache.set(voice, chunks);
      return chunks;
    } finally {
      clearTimeout(timer);
      if (this.abort === abort) this.abort = null;
    }
  }
}
