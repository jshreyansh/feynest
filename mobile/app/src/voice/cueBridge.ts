import type { NativeAudioBridge, NativeAudioCallbacks } from "../../modules/feynest-voice/bridge";
import { cueMs, cuePcm, type CueName } from "./earcons";

/**
 * One microphone and speaker for a whole conversation, however many times its
 * connection is replaced.
 *
 * Each connection gets its own view of it from `attach`. When one drops, only
 * its view lets go: the audio keeps running, so the phone call stays up in a
 * pocket, and what's said meanwhile is kept in memory for the next connection.
 * It's never written anywhere. `stop` is the only thing that ends the audio.
 *
 * It also plays the small sounds (earcons.ts) and keeps them to itself: a
 * sound is never reported as her talking, moves her mouth, or ends a reply,
 * and it's gone before her first word. Pure, tested in
 * tests/mobile-glasses-voice.test.ts.
 */

/** Said while there's no connection. The oldest goes first. */
export const MIC_BUFFER_MS = 20_000;
/** Kept from before the first word, so it isn't clipped. */
const LEAD_MS = 300;
/** On the native meter, about -34 dB: someone talking near the phone or glasses. */
const VOICE_LEVEL = 0.4;
/** Less than this is a cough or a door. */
const SPEECH_MS = 240;
/** This much quiet after words means they've finished a thought. */
const PAUSE_MS = 500;
/** The native side reports the end of a cut-off sound a moment late. */
const LATE_END_MS = 400;

const chunkMs = (base64: string): number => ((base64.length * 3) / 4 - (base64.endsWith("==") ? 2 : base64.endsWith("=") ? 1 : 0)) / 48;

export interface HeardWhileAway {
  chunks: string[];
  /** There are words in it, as far as loudness can tell. */
  speech: boolean;
}

/** Sounds the native module plays itself, in builds that can. */
export interface NativeCues {
  playCue(name: string): void;
  stopCue(): void;
}

/** The module's own sounds when this build has them, else null. */
export function nativeCuesOf(module: unknown): NativeCues | null {
  const m = module as Partial<NativeCues> | null | undefined;
  return typeof m?.playCue === "function" && typeof m.stopCue === "function" ? { playCue: (n) => m.playCue!(n), stopCue: () => m.stopCue!() } : null;
}

export interface CueBridgeDeps {
  create: (callbacks: NativeAudioCallbacks) => NativeAudioBridge;
  nativeCues?: () => NativeCues | null;
  /** They said something while there was no connection, and paused. */
  onHeardAway?: () => void;
  /** The microphone or speaker failed while there was no connection to tell. */
  onErrorAway?: (message: string) => void;
}

interface View {
  callbacks: NativeAudioCallbacks;
  onChunk: ((base64: string) => void) | null;
}

export class CueBridge {
  private readonly real: NativeAudioBridge;
  private view: View | null = null;
  /** The native audio was started and not stopped. */
  private started = false;
  private paused = false;
  private interrupted = false;
  /** A reply is playing, or about to. */
  private speech = false;
  private cueUntil = 0;
  private tookOverAt = 0;
  private level = 0;

  private away: Array<{ pcm: string; ms: number; loud: boolean }> = [];
  private awayMs = 0;
  private loudMs = 0;
  private quietMs = 0;
  private told = false;

  constructor(private readonly d: CueBridgeDeps) {
    this.real = d.create({
      onInputLevel: (v) => {
        this.level = v;
        this.view?.callbacks.onInputLevel?.(v);
      },
      onOutputLevel: (v) => {
        if (this.speech) this.view?.callbacks.onOutputLevel?.(v);
      },
      onOutputVisemes: (v) => {
        if (this.speech) this.view?.callbacks.onOutputVisemes?.(v);
      },
      onPlaybackEnd: () => {
        if (!this.speech) return void (this.cueUntil = 0);
        // The cut-off sound's end, arriving after her first word was sent.
        if (Date.now() - this.tookOverAt < LATE_END_MS) return void (this.tookOverAt = 0);
        this.speech = false;
        this.view?.callbacks.onPlaybackEnd?.();
      },
      onInterruption: (active) => {
        this.interrupted = active;
        if (active) this.cueUntil = 0;
        this.view?.callbacks.onInterruption?.(active);
      },
      onError: (message) => {
        this.started = false;
        if (this.view) this.view.callbacks.onError?.(message);
        else this.d.onErrorAway?.(message);
      },
    });
  }

  /** The audio is on, and nothing else has it. */
  get running(): boolean {
    return this.started && !this.paused && !this.interrupted;
  }

  /** Someone is talking near the phone or glasses. */
  get hearing(): boolean {
    return this.level >= VOICE_LEVEL;
  }

  /** Lets the phone's own recogniser have the microphone while no connection does. */
  async lend(): Promise<void> {
    if (!this.started || this.paused) return;
    this.stopCue();
    this.paused = true;
    await this.real.pause();
  }

  async back(): Promise<void> {
    if (!this.started || !this.paused) return;
    this.paused = false;
    await this.real.resume();
  }

  /**
   * iOS stops the audio when any phone call ends, even one that only tried to
   * ring over this one. Starts it again; it does nothing when it's still running.
   */
  async revive(): Promise<boolean> {
    if (!this.running) return false;
    await this.real.resume();
    return true;
  }

  /** A connection's own bridge. The one before it has no say any more. */
  attach(callbacks: NativeAudioCallbacks): NativeAudioBridge {
    const view: View = { callbacks, onChunk: null };
    this.view = view;
    const mine = () => this.view === view;
    return {
      startCapture: async (onChunk) => {
        if (!mine()) return;
        view.onChunk = onChunk;
        if (this.started && this.paused) {
          this.paused = false;
          return this.real.resume();
        }
        if (this.started) return;
        this.started = true;
        this.paused = false;
        this.interrupted = false;
        try {
          await this.real.startCapture((pcm) => this.heard(pcm));
        } catch (e) {
          this.started = false;
          throw e;
        }
      },
      // Only this connection lets go: `stop` ends the audio.
      stopCapture: () => {
        if (mine()) this.view = null;
      },
      playPcmChunk: (base64) => {
        if (!mine()) return;
        this.takeOver();
        this.speech = true;
        this.real.playPcmChunk(base64);
      },
      flushPlayback: () => {
        // Asked by a connection as it closes, after it let go: the speaker still has its last words.
        if (this.view && !mine()) return 0;
        const hers = this.speech;
        if (!hers && !this.cueOn) return 0;
        this.speech = false;
        this.cueUntil = 0;
        const heard = this.real.flushPlayback();
        return hers ? heard : 0;
      },
      beginReply: () => {
        if (mine() && !this.takeOver()) this.real.beginReply();
      },
      isPlaying: () => mine() && this.speech && this.real.isPlaying(),
      pause: async () => {
        // A connection that's gone can still be waiting on the phone's recogniser.
        this.stopCue();
        this.paused = true;
        this.speech = false;
        await this.real.pause();
      },
      resume: async () => {
        if (!mine() || !this.started) return;
        this.paused = false;
        await this.real.resume();
      },
    };
  }

  /** Ends the audio for good: hung up, standby, or Apple's voice takes over. */
  stop(): void {
    this.view = null;
    this.forget();
    this.speech = false;
    this.cueUntil = 0;
    this.interrupted = false;
    this.paused = false;
    if (!this.started) return;
    this.started = false;
    this.real.stopCapture();
  }

  // ── what's said with nobody on the line ─────────────────────────────────

  private heard(pcm: string): void {
    if (this.view?.onChunk) return this.view.onChunk(pcm);
    const ms = chunkMs(pcm);
    const loud = this.level >= VOICE_LEVEL;
    this.away.push({ pcm, ms, loud });
    this.awayMs += ms;
    if (loud) {
      this.loudMs += ms;
      this.quietMs = 0;
    } else {
      this.quietMs += ms;
    }
    while (this.awayMs > MIC_BUFFER_MS && this.away.length) this.dropFirst();
    // Until there's a word, only its lead-in is worth keeping.
    while (!this.loudMs && this.awayMs > LEAD_MS && this.away.length > 1) this.dropFirst();
    if (!this.told && this.loudMs >= SPEECH_MS && this.quietMs >= PAUSE_MS) {
      this.told = true;
      this.d.onHeardAway?.();
    }
  }

  private dropFirst(): void {
    const gone = this.away.shift();
    if (!gone) return;
    this.awayMs -= gone.ms;
    if (gone.loud) this.loudMs -= gone.ms;
  }

  /** Hands over what was said, in order, once. */
  takeHeard(): HeardWhileAway {
    const speech = this.loudMs >= SPEECH_MS;
    const chunks = speech ? this.away.map((c) => c.pcm) : [];
    this.forget();
    return { chunks, speech };
  }

  /** How much is being kept, in ms. */
  get heardMs(): number {
    return this.awayMs;
  }

  private forget(): void {
    this.away = [];
    this.awayMs = this.loudMs = this.quietMs = 0;
    this.told = false;
  }

  // ── the small sounds ────────────────────────────────────────────────────

  private get cueOn(): boolean {
    return Date.now() < this.cueUntil;
  }

  /** Plays one, if the audio is on and she isn't talking. Never starts the audio for it. */
  playCue(name: CueName): boolean {
    if (!this.running || this.speech || this.cueOn) return false;
    const native = this.d.nativeCues?.() ?? null;
    if (native) {
      native.playCue(name);
      return true;
    }
    // Its end is reported by the native side; this is for when it isn't.
    this.cueUntil = Date.now() + cueMs(name) + 600;
    this.real.beginReply();
    this.real.playPcmChunk(cuePcm(name));
    return true;
  }

  stopCue(): void {
    this.d.nativeCues?.()?.stopCue();
    if (!this.cueOn) return;
    this.cueUntil = 0;
    if (!this.speech) this.real.flushPlayback();
  }

  /** Her voice is next: whatever sound is on goes, and the reply is counted from here. True when there was one. */
  private takeOver(): boolean {
    if (this.speech) return false;
    this.d.nativeCues?.()?.stopCue();
    if (!this.cueOn) return false;
    this.cueUntil = 0;
    this.tookOverAt = Date.now();
    this.real.flushPlayback();
    this.real.beginReply();
    return true;
  }
}
