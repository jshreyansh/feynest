import type { RealtimeAudioBridge } from "../../src/voice/providers/openaiRealtime";

/**
 * The Swift module (ios/FeynestVoiceModule.swift) as the live voice engine
 * and CallKit / PushKit / Siri phone-call bridge use it. Pure, so tests can
 * stand in for the native side; `index.ts` finds the real one.
 */

export type AudioRouteKind = "bluetooth" | "speaker" | "earpiece" | "wired";
export interface AudioRoute {
  name: string;
  kind: AudioRouteKind;
}

export interface VoiceVisemes {
  aa: number;
  ih: number;
  ou: number;
  ee: number;
  oh: number;
}

export interface VoipTokenInfo {
  token: string | null;
  sandbox: boolean;
}

export interface IncomingCallEvent {
  uuid: string;
  callerName: string;
  roomId?: string;
  terminalId?: string;
  kind?: string;
}

export interface CallActionEvent {
  uuid: string;
}

export interface CallMuteEvent {
  uuid: string;
  muted: boolean;
}

export interface SiriCallEvent {
  targetName?: string;
}

export type CueName = "shutter" | "looking" | "working" | "thinking_pulse" | "reconnecting" | "heard" | "ready" | "warning" | "attention" | "barge_in";

export interface CueOptions {
  loop?: boolean;
  volume?: number;
}

export type NetworkPathKind = "wifi" | "cellular" | "other";

export interface NetworkPathEvent {
  status: "satisfied" | "unsatisfied";
  kind: NetworkPathKind;
}

export interface NativeVoiceEvents {
  onAudioChunk: { pcmBase64: string; level: number };
  onOutputLevel: { level: number; playing: boolean; visemes?: VoiceVisemes };
  onRouteChange: AudioRoute;
  onInterruption: { active: boolean };
  onAudioError: { message: string };
  onVoipToken: VoipTokenInfo;
  onIncomingCall: IncomingCallEvent;
  onCallAnswered: CallActionEvent;
  onCallEnded: CallActionEvent;
  onCallMuted: CallMuteEvent;
  onSiriCallRequested: SiriCallEvent;
  onNetworkPath: NetworkPathEvent;
}

export interface Subscription {
  remove(): void;
}

export interface NativeVoice {
  /** These three join the native queue at once, in the order they're called. */
  start(): void;
  pause(): void;
  stop(): void;
  /** Resolves when everything asked so far has happened; rejects if the last start failed. */
  settled(): Promise<void>;
  beginReply(): void;
  playPcmChunk(base64: string): void;
  flushPlayback(): number;
  setMuted(muted: boolean): void;
  setSpeakerOutput(useSpeaker: boolean): void;
  getAudioRoute(): AudioRoute;
  isCallKitAvailable?(): boolean;
  startOutgoingCall?(displayName: string): Promise<string | null>;
  endNativeCall?(uuid?: string): Promise<void>;
  setCallMuted?(muted: boolean): Promise<void>;
  getVoipToken?(): VoipTokenInfo;
  donateSiriCallShortcut?(companionName: string): void;
  flushPendingCallEvents?(): void;
  playCue?(name: CueName, loop: boolean, volume: number): void;
  stopCue?(fadeMs: number): void;
  addListener<K extends keyof NativeVoiceEvents>(event: K, listener: (e: NativeVoiceEvents[K]) => void): Subscription;
}

export interface NativeAudioCallbacks {
  /** The person's voice, 0…1. */
  onInputLevel?: (level: number) => void;
  /** The reply as it's heard, 0…1. */
  onOutputLevel?: (level: number) => void;
  /** Real-time vowel weights estimated from the audible reply, when this build supports it. */
  onOutputVisemes?: (visemes: VoiceVisemes) => void;
  /** Everything queued has been heard. */
  onPlaybackEnd?: () => void;
  /** A phone call, Siri or an alarm took the audio, or gave it back. */
  onInterruption?: (active: boolean) => void;
  /** The mic or speaker is gone and didn't come back. */
  onError?: (message: string) => void;
}

export interface NativeAudioBridge extends RealtimeAudioBridge {
  beginReply(): void;
  isPlaying(): boolean;
  /** Lets go of the mic, so the phone's own recogniser can have it. */
  pause(): Promise<void>;
  resume(): Promise<void>;
}

export function makeAudioBridge(native: NativeVoice, callbacks: NativeAudioCallbacks = {}): NativeAudioBridge {
  let subs: Subscription[] = [];
  let playing = false;
  const drop = () => {
    for (const s of subs) s.remove();
    subs = [];
    playing = false;
  };
  return {
    async startCapture(onChunk) {
      drop();
      subs = [
        native.addListener("onAudioChunk", (e) => {
          callbacks.onInputLevel?.(e.level);
          onChunk(e.pcmBase64);
        }),
        native.addListener("onOutputLevel", (e) => {
          const ended = playing && !e.playing;
          playing = e.playing;
          callbacks.onOutputLevel?.(e.level);
          if (e.visemes) callbacks.onOutputVisemes?.(e.visemes);
          if (ended) callbacks.onPlaybackEnd?.();
        }),
        native.addListener("onInterruption", (e) => callbacks.onInterruption?.(e.active)),
        native.addListener("onAudioError", (e) => callbacks.onError?.(e.message)),
      ];
      native.start();
      await native.settled();
    },
    stopCapture() {
      drop();
      native.stop();
    },
    playPcmChunk(base64) {
      playing = true;
      native.playPcmChunk(base64);
    },
    flushPlayback() {
      playing = false;
      return native.flushPlayback();
    },
    beginReply: () => native.beginReply(),
    isPlaying: () => playing,
    async pause() {
      playing = false;
      native.pause();
      await native.settled();
    },
    async resume() {
      native.start();
      await native.settled();
    },
  };
}
