import type { ComponentType } from "react";
import type { StyleProp, ViewStyle } from "react-native";

export type AvatarCompanion = "her" | "her2" | "him";
export type AvatarState = "idle" | "listening" | "working" | "speaking" | "confirming";
export type AvatarFraming = "full" | "half";
export const AVATAR_GESTURES = ["wave", "spin", "dance", "nod", "bow", "celebrate", "shrug", "think"] as const;
export type AvatarGesture = (typeof AVATAR_GESTURES)[number];
export interface AvatarVisemes {
  aa: number;
  ih: number;
  ou: number;
  ee: number;
  oh: number;
}
export type AvatarPhase = "idle" | "downloading" | "parsing" | "ready" | "error";
export interface AvatarStatusEvent {
  phase: AvatarPhase;
  progress?: number;
  loadedBytes?: number;
  totalBytes?: number;
  message?: string;
}
export interface FeynestAvatarViewProps {
  companion: AvatarCompanion;
  state: AvatarState;
  framing?: AvatarFraming;
  modelUrl: string;
  modelSha256: string;
  modelBytes: number;
  paused?: boolean;
  style?: StyleProp<ViewStyle>;
  onStatus?: (event: { nativeEvent: AvatarStatusEvent }) => void;
}
interface NativeAvatar {
  setAudioLevel(level: number): void;
  setVisemes?(aa: number, ih: number, ou: number, ee: number, oh: number): void;
  triggerGesture?(gesture: string): void;
  isCached(companion: string, sha256: string): boolean;
  clearCache(): Promise<void>;
}
// Metro resolves the literal require. Node/older binaries may not have Expo's
// native runtime at all: don't evaluate its native imports outside this guard.
declare const require: (name: "expo-modules-core") => typeof import("expo-modules-core");
let native: NativeAvatar | null = null;
let View: ComponentType<FeynestAvatarViewProps> | null = null;
try {
  const { requireOptionalNativeModule, requireNativeViewManager } = require("expo-modules-core");
  const candidate = requireOptionalNativeModule<NativeAvatar>("FeynestAvatar");
  if (candidate) {
    View = requireNativeViewManager<FeynestAvatarViewProps>("FeynestAvatar");
    native = candidate;
  }
} catch {
  // Explicit compatibility contract: absent native runtime => unavailable view.
  native = null;
  View = null;
}
export function isNativeAvatarAvailable(): boolean { return native !== null && View !== null; }
export function setAvatarAudioLevel(level: number): void {
  if (!Number.isFinite(level)) return;
  native?.setAudioLevel(Math.max(0, Math.min(1, level)));
}
const clampUnit = (n: number): number => (Number.isFinite(n) ? Math.max(0, Math.min(1, n)) : 0);
export function setAvatarVisemes(weights: AvatarVisemes): void {
  native?.setVisemes?.(clampUnit(weights.aa), clampUnit(weights.ih), clampUnit(weights.ou), clampUnit(weights.ee), clampUnit(weights.oh));
}
export function triggerAvatarGesture(gesture: AvatarGesture): boolean {
  if (!native?.triggerGesture || !(AVATAR_GESTURES as readonly string[]).includes(gesture)) return false;
  native.triggerGesture(gesture);
  return true;
}
export function isAvatarCached(companion: AvatarCompanion, sha256: string): boolean {
  return native?.isCached(companion, sha256) ?? false;
}
export async function clearAvatarCache(): Promise<void> { await native?.clearCache(); }
export const FeynestAvatarView: ComponentType<FeynestAvatarViewProps> | null = View;
