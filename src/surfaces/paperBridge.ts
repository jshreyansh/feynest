import {
  DEFAULT_FEATHERWEIGHT_FLAGS,
  type FeatherweightFlagsSnapshot,
} from "../../shared/featherweight-flags";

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
}

interface OptionalFeynestWindow {
  feynest?: {
    surfaces?: FeynestSurfaceBridge;
    paper?: FeynestSurfaceBridge;
    featherweight?: {
      getFlags?: () => Promise<FeatherweightFlagsSnapshot>;
    };
    app?: {
      getMemoryInfo?: () => Promise<{ totalBytes: number; availableBytes: number }>;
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
 * Safely defaults to `false` (exact legacy behavior) when unavailable or on error.
 */
export async function fetchLivingPaperFlag(): Promise<boolean> {
  if (typeof window === "undefined") return DEFAULT_FEATHERWEIGHT_FLAGS.livingPaper;
  const getter = (window as unknown as OptionalFeynestWindow).feynest?.featherweight?.getFlags;
  if (typeof getter !== "function") return DEFAULT_FEATHERWEIGHT_FLAGS.livingPaper;
  try {
    const snap = await getter();
    return snap?.flags?.livingPaper === true;
  } catch {
    return DEFAULT_FEATHERWEIGHT_FLAGS.livingPaper;
  }
}
