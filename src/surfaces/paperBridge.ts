import {
  DEFAULT_FEATHERWEIGHT_FLAGS,
  type FeatherweightFlagsSnapshot,
} from "../../shared/featherweight-flags";
import type { SurfaceMemorySample } from "../../shared/surface-lease";

/**
 * Optional typed bridge helper for Living Paper main-process APIs
 * (`window.feynest?.surfaces` / `window.feynest?.paper`) and Wave 0
 * `window.feynest?.featherweight?.getFlags()`.
 *
 * Designed so renderer code works seamlessly both before and after T0 wires
 * `electron/preload.ts` and `src/types/index.ts`.
 */

export interface PaperCaptureRequest {
  workdeskId: string;
  tileId: string;
  webContentsId: number;
  maxWidth?: number;
  maxHeight?: number;
  targetCssWidth?: number;
  targetCssHeight?: number;
  devicePixelRatio?: number;
  quality?: number;
  theme?: "dark" | "light";
}

export interface PaperCaptureResponse {
  ok: boolean;
  blocked?: boolean;
  reasons?: string[];
  placeholder?: "redacted" | "live-busy";
  message?: string;
  url: string | null;
  width?: number;
  height?: number;
  bytes?: number;
  decodedRgbaBytes?: number;
  capturedAt?: number;
  version?: number;
}

export interface SurfaceLifecycleResponse {
  ok: boolean;
  mode: string;
  reasons?: string[];
}

export interface SurfacePaperMetaResponse {
  workdeskId: string;
  tileId: string;
  version: number;
  url: string;
  width: number;
  height: number;
  bytes: number;
  capturedAt: number;
}

export interface OffscreenHandoffResponse {
  tileId: string;
  workdeskId: string;
  url: string;
  title: string;
  partition: string;
  scrollOffset: { x: number; y: number };
  paper: SurfacePaperMetaResponse | null;
  paperBlocked: boolean;
}

export interface PaperUpdatedEventPayload {
  workdeskId: string;
  tileId: string;
  url: string;
  capturedAt: number;
  width?: number;
  height?: number;
}

export interface FeynestSurfaceBridge {
  capturePaper?(args: PaperCaptureRequest): Promise<PaperCaptureResponse | null>;
  setLifecycleState?(args: {
    tileId: string;
    webContentsId: number;
    state: "active" | "frozen";
  }): Promise<SurfaceLifecycleResponse>;
  getPaper?(args: {
    workdeskId: string;
    tileId: string;
  }): Promise<SurfacePaperMetaResponse | null>;
  deletePaper?(args: { workdeskId: string; tileId: string }): Promise<boolean | void>;
  clearWorkdesk?(workdeskId: string): Promise<number | void>;
  ensureArtifactPartition?(workdeskId: string): Promise<{ partition: string }>;
  offscreenAcquire?(args: {
    workdeskId: string;
    tileId: string;
    url: string;
    partition: string;
    width?: number;
    height?: number;
    driven?: boolean;
    theme?: "dark" | "light";
  }): Promise<
    | { ok: true; tileId: string; workdeskId: string; webContentsId: number; partition: string; url: string; reused: boolean }
    | { ok: false; code: string; message: string }
  >;
  offscreenSetDriven?(args: { tileId: string; driven: boolean }): Promise<boolean>;
  offscreenHandoff?(args: { tileId: string }): Promise<OffscreenHandoffResponse | null>;
  offscreenClose?(args: { tileId: string }): Promise<boolean>;
  onPaperUpdated?(cb: (payload: PaperUpdatedEventPayload) => void): () => void;
}

interface OptionalFeynestWindow {
  feynest?: {
    surfaces?: FeynestSurfaceBridge;
    paper?: FeynestSurfaceBridge;
    featherweight?: {
      getFlags?: () => Promise<FeatherweightFlagsSnapshot>;
    };
    app?: {
      getMemoryInfo?: () => Promise<SurfaceMemorySample>;
    };
  };
}

/** Returns the optional main-process Living Paper bridge if T0 has wired it on `window.feynest`. */
export function getSurfacePaperBridge(): FeynestSurfaceBridge | null {
  if (typeof window === "undefined") return null;
  const feynest = (window as unknown as OptionalFeynestWindow).feynest;
  if (!feynest) return null;
  return feynest.surfaces ?? feynest.paper ?? null;
}

/** Reads optional host memory telemetry via `window.feynest.app.getMemoryInfo()`. */
export async function fetchHostMemorySample(): Promise<SurfaceMemorySample | undefined> {
  if (typeof window === "undefined") return undefined;
  const getter = (window as unknown as OptionalFeynestWindow).feynest?.app?.getMemoryInfo;
  if (typeof getter !== "function") return undefined;
  try {
    const sample = await getter();
    if (
      sample &&
      typeof sample.totalBytes === "number" &&
      typeof sample.availableBytes === "number" &&
      Number.isFinite(sample.totalBytes) &&
      Number.isFinite(sample.availableBytes) &&
      sample.totalBytes > 0
    ) {
      return sample;
    }
    return undefined;
  } catch {
    return undefined;
  }
}

/** True iff `url` is a protocol-served paper or artifact thumbnail URL (never a base64 `data:` URL). */
export function isProtocolPaperUrl(url: string | null | undefined): url is string {
  if (typeof url !== "string" || url.length === 0) return false;
  return url.startsWith("feynest-paper://") || url.startsWith("feynest-artifact://");
}

/** True when `url` is an inline base64 / data URL that must NOT be retained in Living Paper state. */
export function isInlineDataUrl(url: string | null | undefined): boolean {
  return typeof url === "string" && /^data:/i.test(url.trim());
}

/**
 * Fetches the `livingPaper` feature flag from `window.feynest.featherweight.getFlags()`.
 * Falls back to `DEFAULT_FEATHERWEIGHT_FLAGS.livingPaper` (`true` in v0.67) when unavailable or on error.
 */
export async function fetchLivingPaperFlag(): Promise<boolean> {
  if (typeof window === "undefined") return DEFAULT_FEATHERWEIGHT_FLAGS.livingPaper;
  const getter = (window as unknown as OptionalFeynestWindow).feynest?.featherweight?.getFlags;
  if (typeof getter !== "function") return DEFAULT_FEATHERWEIGHT_FLAGS.livingPaper;
  try {
    const snap = await getter();
    if (typeof snap?.flags?.livingPaper === "boolean") {
      return snap.flags.livingPaper;
    }
    return DEFAULT_FEATHERWEIGHT_FLAGS.livingPaper;
  } catch {
    return DEFAULT_FEATHERWEIGHT_FLAGS.livingPaper;
  }
}
