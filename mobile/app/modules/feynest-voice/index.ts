import { requireOptionalNativeModule } from "expo-modules-core";
import { makeAudioBridge, type AudioRoute, type NativeAudioBridge, type NativeAudioCallbacks, type NativeVoice, type Subscription } from "./bridge";

export type { AudioRoute, AudioRouteKind, NativeAudioBridge, NativeAudioCallbacks } from "./bridge";

/** Null in builds before #11, which don't have the Swift side. */
const native = requireOptionalNativeModule<NativeVoice>("FeynestVoice");
const NOTHING: Subscription = { remove: () => {} };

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
