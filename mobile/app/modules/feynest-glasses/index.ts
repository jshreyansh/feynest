export type GlassesRegistrationState = "unavailable" | "unregistered" | "registering" | "registered";
export type GlassesLinkState = "disconnected" | "connecting" | "connected";
export type GlassesSessionState = "idle" | "starting" | "started" | "paused" | "stopping" | "stopped";
export type GlassesStreamState = "stopped" | "waitingForDevice" | "starting" | "streaming" | "paused" | "stopping";
export type GlassesPermissionStatus = "unknown" | "granted" | "denied";
export interface GlassesDeviceInfo { id: string; name: string; linkState: GlassesLinkState; compatible: boolean }
export interface GlassesState {
  available: boolean; registrationState: GlassesRegistrationState; devices: GlassesDeviceInfo[];
  activeDeviceName: string | null; sessionState: GlassesSessionState; streamState: GlassesStreamState;
  cameraPermission: GlassesPermissionStatus; liveVisionActive: boolean;
}
export interface GlassesCaptureResult { uri: string; base64: string; width: number; height: number; mime: "image/jpeg"; bytes: number }
export interface GlassesCaptureOptions { maxWidth?: number; quality?: number }
export interface GlassesLiveVisionOptions { backgroundCodec?: boolean }
export type CaptureStage = "joining" | "transferring" | "received" | "idle";
interface NativeGlasses {
  isAvailable(): boolean; getState(): GlassesState;
  registerGlasses(): Promise<GlassesState>; unregisterGlasses(): Promise<GlassesState>;
  checkCameraPermission(): Promise<{ status: GlassesPermissionStatus }>;
  requestCameraPermission(): Promise<{ status: GlassesPermissionStatus }>;
  capturePhoto(maxWidth: number, quality: number): Promise<GlassesCaptureResult>;
  startLiveVision(backgroundCodec: boolean): Promise<GlassesState>; stopLiveVision(): Promise<GlassesState>;
  addListener(name: string, callback: (event: any) => void): { remove(): void };
  setKeepWarm(seconds: number): Promise<void>;
}
let native: NativeGlasses | null = null;
try { native = require("expo-modules-core").requireOptionalNativeModule("FeynestGlasses") as NativeGlasses | null; }
catch { /* Node, web and older binaries intentionally have no native glasses bridge. */ }
const unavailable = (): GlassesState => ({ available: false, registrationState: "unavailable", devices: [], activeDeviceName: null, sessionState: "idle", streamState: "stopped", cameraPermission: "unknown", liveVisionActive: false });
function required(): NativeGlasses { if (!native) throw new Error("Meta glasses require the DAT-enabled Feynest iPhone build"); return native; }
export function isGlassesAvailable(): boolean { return native?.isAvailable() ?? false; }
export function getGlassesState(): GlassesState { return native ? native.getState() : unavailable(); }
export async function registerGlasses(): Promise<GlassesState> { return required().registerGlasses(); }
export async function unregisterGlasses(): Promise<GlassesState> { return required().unregisterGlasses(); }
export async function checkGlassesCameraPermission(): Promise<GlassesPermissionStatus> { return native ? (await native.checkCameraPermission()).status : "unknown"; }
export async function requestGlassesCameraPermission(): Promise<GlassesPermissionStatus> { return (await required().requestCameraPermission()).status; }
export async function captureGlassesPhoto(options: GlassesCaptureOptions = {}): Promise<GlassesCaptureResult> {
  const width = options.maxWidth ?? 1280, quality = options.quality ?? 0.8;
  if (!Number.isFinite(width) || width < 160 || width > 2560 || !Number.isFinite(quality) || quality < 0.1 || quality > 1) throw new Error("Photo width must be 160–2560 and quality 0.1–1");
  return required().capturePhoto(Math.round(width), quality);
}
// HEVC by default so an existing background voice call can keep receiving frames.
export async function startGlassesLiveVision(options: GlassesLiveVisionOptions = {}): Promise<GlassesState> { return required().startLiveVision(options.backgroundCodec ?? true); }
export async function stopGlassesLiveVision(): Promise<void> { if (native) await native.stopLiveVision(); }
export async function setGlassesKeepWarm(seconds: number): Promise<void> {
  if (!Number.isFinite(seconds)) throw new Error("Keep-warm seconds must be finite");
  if (native) await native.setKeepWarm(Math.max(0, Math.min(180, seconds)));
}
export function subscribeGlassesState(listener: (state: GlassesState) => void): () => void {
  const subscription = native?.addListener("onState", listener); return () => subscription?.remove();
}
export function subscribeGlassesError(listener: (message: string) => void): () => void {
  const subscription = native?.addListener("onError", (event: { message: string }) => listener(event.message)); return () => subscription?.remove();
}
export function subscribeGlassesCaptureStage(listener: (stage: CaptureStage) => void): () => void {
  const subscription = native?.addListener("onCaptureStage", (event: { stage: CaptureStage }) => listener(event.stage));
  return () => subscription?.remove();
}
