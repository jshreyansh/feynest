import {
  makeAudioBridge,
  type AudioRoute,
  type CallActionEvent,
  type CallMuteEvent,
  type CueName,
  type CueOptions,
  type IncomingCallEvent,
  type NativeAudioBridge,
  type NativeAudioCallbacks,
  type NativeVoice,
  type NetworkPathEvent,
  type SiriCallEvent,
  type Subscription,
  type VoipTokenInfo,
} from "./bridge";

export type {
  AudioRoute,
  AudioRouteKind,
  CallActionEvent,
  CallMuteEvent,
  CueName,
  CueOptions,
  IncomingCallEvent,
  NativeAudioBridge,
  NativeAudioCallbacks,
  NetworkPathEvent,
  NetworkPathKind,
  SiriCallEvent,
  Subscription,
  VoiceVisemes,
  VoipTokenInfo,
} from "./bridge";

let native: NativeVoice | null = null;
try {
  native = require("expo-modules-core").requireOptionalNativeModule("FeynestVoice") as NativeVoice | null;
} catch {
  /* Node tests, web and older binaries intentionally have no native voice bridge. */
}

const NOTHING: Subscription = { remove: () => {} };
const NO_VOIP: VoipTokenInfo = Object.freeze({ token: null, sandbox: false });
let flushScheduled = false;

function scheduleColdStartFlush(): void {
  if (flushScheduled || !native?.flushPendingCallEvents) return;
  flushScheduled = true;
  queueMicrotask(() => {
    flushScheduled = false;
    try {
      native?.flushPendingCallEvents?.();
    } catch {
      /* Safe no-op on older builds. */
    }
  });
}

export const isNativeVoiceAvailable = (): boolean => native !== null;

/** Microphone and speaker for a live call. Check `isNativeVoiceAvailable()` first. */
export function createNativeAudioBridge(callbacks: NativeAudioCallbacks = {}): NativeAudioBridge {
  if (!native) throw new Error("This version of Feynest doesn't have live voice.");
  return makeAudioBridge(native, callbacks);
}

export const setNativeMuted = (muted: boolean): void => native?.setMuted(muted);

/** Where sound comes out now, or null when this build can't tell. */
export const getAudioRoute = (): AudioRoute | null => native?.getAudioRoute() ?? null;

/** True for the phone's speaker; false for the headset, or the earpiece without one. */
export const setSpeakerOutput = (useSpeaker: boolean): void => native?.setSpeakerOutput(useSpeaker);

export const onRouteChange = (listener: (route: AudioRoute) => void): Subscription => native?.addListener("onRouteChange", listener) ?? NOTHING;

export const onOutputLevel = (listener: (level: number) => void): Subscription => native?.addListener("onOutputLevel", (e) => listener(e.level)) ?? NOTHING;

// ── CallKit, PushKit VoIP & Siri ───────────────────────────────────────────

export const isCallKitAvailable = (): boolean => native?.isCallKitAvailable?.() ?? false;

export async function startOutgoingCall(displayName: string): Promise<string | null> {
  if (!native?.startOutgoingCall) return null;
  return native.startOutgoingCall(displayName);
}

export async function endNativeCall(uuid?: string): Promise<void> {
  if (!native?.endNativeCall) return;
  await native.endNativeCall(uuid);
}

export async function setCallMuted(muted: boolean): Promise<void> {
  if (!native?.setCallMuted) return;
  await native.setCallMuted(muted);
}

export function getVoipToken(): VoipTokenInfo {
  const info = native?.getVoipToken?.();
  if (!info) return NO_VOIP;
  return { token: typeof info.token === "string" && info.token ? info.token : null, sandbox: info.sandbox === true };
}

export function donateSiriCallShortcut(companionName: string): void {
  try {
    native?.donateSiriCallShortcut?.(companionName);
  } catch {
    /* Optional Siri donation never blocks a call. */
  }
}

export function onVoipToken(listener: (info: VoipTokenInfo) => void): Subscription {
  if (!native) return NOTHING;
  const sub = native.addListener("onVoipToken", listener);
  scheduleColdStartFlush();
  return sub;
}

export function onIncomingCall(listener: (event: IncomingCallEvent) => void): Subscription {
  if (!native) return NOTHING;
  const sub = native.addListener("onIncomingCall", listener);
  scheduleColdStartFlush();
  return sub;
}

export function onCallAnswered(listener: (event: CallActionEvent) => void): Subscription {
  if (!native) return NOTHING;
  const sub = native.addListener("onCallAnswered", listener);
  scheduleColdStartFlush();
  return sub;
}

export function onCallEnded(listener: (event: CallActionEvent) => void): Subscription {
  if (!native) return NOTHING;
  const sub = native.addListener("onCallEnded", listener);
  scheduleColdStartFlush();
  return sub;
}

export function onCallMuted(listener: (event: CallMuteEvent) => void): Subscription {
  if (!native) return NOTHING;
  const sub = native.addListener("onCallMuted", listener);
  scheduleColdStartFlush();
  return sub;
}

export function onSiriCallRequested(listener: (event: SiriCallEvent) => void): Subscription {
  if (!native) return NOTHING;
  const sub = native.addListener("onSiriCallRequested", listener);
  scheduleColdStartFlush();
  return sub;
}

export function playCue(name: CueName, options: CueOptions = {}): void {
  if (!native?.playCue) return;
  const vol = typeof options.volume === "number" && Number.isFinite(options.volume) ? Math.max(0, Math.min(1, options.volume)) : 1;
  native.playCue(name, options.loop === true, vol);
}

export function stopCue(fadeMs = 60): void {
  if (!native?.stopCue) return;
  const ms = Number.isFinite(fadeMs) ? Math.max(0, Math.min(500, fadeMs)) : 60;
  native.stopCue(ms);
}

export function onNetworkPath(listener: (event: NetworkPathEvent) => void): Subscription {
  return native?.addListener("onNetworkPath", listener) ?? NOTHING;
}
