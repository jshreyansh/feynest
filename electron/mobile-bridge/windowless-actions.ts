/**
 * Windowless mobile adapter helpers for `MobileService` wiring in `electron/main.ts`.
 *
 * When the desktop BrowserWindow is open & hydrated, delegates to the live
 * renderer (`window.__tcApi`) and keeps `MobileSnapshotCache` warm.
 * When the window is closed, disposed, crashed, or not yet ready, seamlessly
 * serves cached / persisted workdesks, managers, and notes, supports headless
 * `startChat` & `configureChat` directly against `ChatEngine`, and returns an
 * honest protocol-valid refusal for canvas-layout mutations.
 */

import { modeNeedsFaceId, type MobileRefusal } from "../../shared/mobile-protocol";
import type { MobileBridgeDeps, SpawnAgentResult } from "./bridge";
import type {
  MobileNoteSnapshot,
  MobileSnapshotCache,
  SavedTerminalLaunchSpec,
} from "./state-snapshot";

export type MobileActionResult =
  | { ok: true }
  | { ok: false; refusal?: MobileRefusal; detail?: string };

/**
 * Valid protocol refusal (`MobileRefusal` does not have `"window_closed"` so we
 * use `"failed"` with a clear human-readable detail for iOS compatibility).
 */
export const WINDOW_CLOSED_REFUSAL: Readonly<{
  ok: false;
  refusal: "failed";
  detail: string;
}> = Object.freeze({
  ok: false,
  refusal: "failed",
  detail: "Feynest's window is closed on your Mac. Reopen it to modify canvas layout.",
});

export interface RendererMobileBridgeApi {
  managers: () => Promise<unknown>;
  workdesks: () => Promise<unknown>;
  workdeskNotes: (workdeskId: string) => Promise<unknown>;
  startChat?: (terminalId: string) => Promise<MobileActionResult>;
  configureChat?: (
    terminalId: string,
    change: { model?: string | null; effort?: string | null; mode?: string },
  ) => Promise<MobileActionResult>;
  spawnAgent?: MobileBridgeDeps["spawnAgent"];
  spawnCloudAgent?: MobileBridgeDeps["spawnCloudAgent"];
  assignManager?: MobileBridgeDeps["assignManager"];
  removeManager?: MobileBridgeDeps["removeManager"];
}

export interface WindowlessMobileAdapterDeps {
  /** Shared main-process snapshot cache (live renderer + persisted `state.json` fallback). */
  cache: MobileSnapshotCache;
  /** True only when `mainWindow` exists, is not destroyed, and webContents is not crashed. */
  isWindowAvailable: () => boolean;
  /** Optional readiness guard (e.g. `false` before `did-finish-load` / `__tcApi` mount). */
  isRendererReady?: () => boolean;
  /** Live renderer bridge calls (invoked only when `isWindowAvailable()` is true). */
  renderer: RendererMobileBridgeApi;
  /** Whether `chatEngine.isRunning(terminalId)` is currently true in main. */
  isChatRunning?: (terminalId: string) => boolean;
  /**
   * Starts or resumes a chat headlessly via `chatEngine.start(...)` when window is closed.
   * Security invariant: callers MUST pass `fullAccess: false` when windowless (and destroy
   * any live PTY for `spec.terminalId` before starting chat). `startChat` always forces
   * `spec.autoApprove = false` before calling this hook.
   */
  startHeadlessChat?: (spec: SavedTerminalLaunchSpec) => Promise<MobileActionResult>;
  /** Configures a running chat headlessly via `chatEngine.configure(...)` when window is closed. */
  configureHeadlessChat?: (
    terminalId: string,
    change: { model?: string | null; effort?: string | null; mode?: string },
  ) => Promise<MobileActionResult | void>;
  /** Optional logger for non-fatal renderer fallback diagnostics. */
  log?: (line: string) => void;
}

export interface WindowlessMobileAdapters {
  managers: () => Promise<unknown>;
  workdesks: () => Promise<unknown>;
  workdeskNotes: (workdeskId: string) => Promise<MobileNoteSnapshot[]>;
  startChat: NonNullable<MobileBridgeDeps["startChat"]>;
  configureChat: NonNullable<MobileBridgeDeps["configureChat"]>;
  spawnAgent: NonNullable<MobileBridgeDeps["spawnAgent"]>;
  spawnCloudAgent: NonNullable<MobileBridgeDeps["spawnCloudAgent"]>;
  assignManager: NonNullable<MobileBridgeDeps["assignManager"]>;
  removeManager: NonNullable<MobileBridgeDeps["removeManager"]>;
}

function canUseRenderer(deps: WindowlessMobileAdapterDeps): boolean {
  if (!deps.isWindowAvailable()) return false;
  if (deps.isRendererReady && !deps.isRendererReady()) return false;
  return true;
}

function windowClosedRefusal(): { ok: false; refusal: "failed"; detail: string } {
  return {
    ok: false,
    refusal: WINDOW_CLOSED_REFUSAL.refusal,
    detail: WINDOW_CLOSED_REFUSAL.detail,
  };
}

export function createWindowlessMobileAdapters(
  deps: WindowlessMobileAdapterDeps,
): WindowlessMobileAdapters {
  const { cache, renderer } = deps;

  const managers = async (): Promise<unknown> => {
    if (canUseRenderer(deps)) {
      try {
        const live = await renderer.managers();
        if (Array.isArray(live)) {
          if (live.length > 0) {
            cache.updateFromRenderer({ managers: live });
            return cache.getManagers();
          }
          // Probe live workdesks to distinguish a genuine 0-manager workspace from an
          // unmounted/closing renderer (eliminates Promise.all([managers, workdesks]) races
          // and autosave source="persisted" traps).
          if (canUseRenderer(deps)) {
            const liveWds = await renderer.workdesks().catch(() => null);
            if (Array.isArray(liveWds) && liveWds.length > 0) {
              cache.updateFromRenderer({ workdesks: liveWds });
              if (cache.getWorkdesks().every((w) => w.managerId === null)) {
                cache.updateFromRenderer({ managers: [] }, { allowEmptyManagers: true });
                return [];
              }
            }
          }
        }
      } catch (error) {
        deps.log?.(`[mobile] live managers query failed, using snapshot fallback: ${error instanceof Error ? error.message : String(error)}`);
      }
    }
    return cache.getManagers();
  };

  const workdesks = async (): Promise<unknown> => {
    if (canUseRenderer(deps)) {
      try {
        const live = await renderer.workdesks();
        if (Array.isArray(live) && live.length > 0) {
          cache.updateFromRenderer({ workdesks: live });
          return cache.getWorkdesks();
        }
      } catch (error) {
        deps.log?.(`[mobile] live workdesks query failed, using snapshot fallback: ${error instanceof Error ? error.message : String(error)}`);
      }
    }
    return cache.getWorkdesks();
  };

  const workdeskNotes = async (workdeskId: string): Promise<MobileNoteSnapshot[]> => {
    if (canUseRenderer(deps)) {
      try {
        const live = await renderer.workdeskNotes(workdeskId);
        if (Array.isArray(live)) {
          if (live.length > 0) {
            cache.updateFromRenderer({ notes: { workdeskId, list: live } });
            return cache.getNotes(workdeskId);
          }
          // Probe live workdesks to distinguish genuine 0-notes / deleted workdesk from
          // an unmounted/closing renderer.
          if (canUseRenderer(deps)) {
            const liveWds = await renderer.workdesks().catch(() => null);
            if (Array.isArray(liveWds) && liveWds.length > 0) {
              cache.updateFromRenderer({ workdesks: liveWds });
              const noteCount = cache.getWorkdeskNoteCount(workdeskId);
              if (noteCount === 0 || noteCount === null) {
                cache.updateFromRenderer(
                  { notes: { workdeskId, list: [] } },
                  { allowEmptyNotes: true },
                );
                return [];
              }
            }
          }
        }
      } catch (error) {
        deps.log?.(`[mobile] live notes query failed, using snapshot fallback: ${error instanceof Error ? error.message : String(error)}`);
      }
    }
    return cache.getNotes(workdeskId);
  };

  const startChat: NonNullable<MobileBridgeDeps["startChat"]> = async (terminalId) => {
    if (canUseRenderer(deps) && renderer.startChat) {
      try {
        const res = await renderer.startChat(terminalId);
        if (res && typeof res === "object" && "ok" in res) {
          if (res.ok) cache.markTerminalChatMode(terminalId, true);
          return res;
        }
      } catch (error) {
        // If window closed mid-call, fall through to headless start below.
        if (canUseRenderer(deps)) {
          return {
            ok: false,
            refusal: "failed",
            detail: error instanceof Error ? error.message : "Couldn't start that chat.",
          };
        }
        deps.log?.(`[mobile] renderer startChat interrupted by window close, trying headless start`);
      }
    }

    // Windowless headless start/resume path.
    if (deps.isChatRunning?.(terminalId)) {
      cache.markTerminalChatMode(terminalId, true);
      return { ok: true };
    }

    const spec = cache.getTerminalSpec(terminalId);
    if (!spec) {
      return { ok: false, refusal: "unknown_manager" };
    }
    if (!spec.canChat) {
      return { ok: false, refusal: "not_a_chat", detail: "This agent doesn't support Chat mode." };
    }
    if (!spec.cwd) {
      return { ok: false, refusal: "failed", detail: "Working folder is unavailable for this agent." };
    }
    if (!deps.startHeadlessChat) {
      return { ok: false, refusal: "unsupported", detail: "Headless chat start is unavailable." };
    }

    try {
      // Fail-closed closed-window security: NEVER inherit persisted autoApprove/full-access while windowless.
      const safeSpec: SavedTerminalLaunchSpec = { ...spec, autoApprove: false };
      const started = await deps.startHeadlessChat(safeSpec);
      if (started.ok) {
        cache.markTerminalChatMode(terminalId, true);
        return { ok: true };
      }
      return {
        ok: false,
        refusal: started.refusal ?? "failed",
        ...(started.detail ? { detail: started.detail } : {}),
      };
    } catch (error) {
      return {
        ok: false,
        refusal: "failed",
        detail: error instanceof Error ? error.message : "Couldn't start that chat headlessly.",
      };
    }
  };

  const configureChat: NonNullable<MobileBridgeDeps["configureChat"]> = async (terminalId, change) => {
    if (canUseRenderer(deps) && renderer.configureChat) {
      try {
        const res = await renderer.configureChat(terminalId, change);
        if (res && typeof res === "object" && "ok" in res) {
          return res;
        }
      } catch (error) {
        if (canUseRenderer(deps)) {
          return {
            ok: false,
            refusal: "failed",
            detail: error instanceof Error ? error.message : "Couldn't update chat settings.",
          };
        }
        deps.log?.(`[mobile] renderer configureChat interrupted by window close, trying headless configure`);
      }
    }

    // Windowless headless configure path.
    if (typeof change.mode === "string" && modeNeedsFaceId(change.mode)) {
      return {
        ok: false,
        refusal: "failed",
        detail: "Feynest's window is closed on your Mac. Reopen it to enable automatic approval modes.",
      };
    }
    if (deps.isChatRunning && !deps.isChatRunning(terminalId)) {
      return { ok: false, refusal: "not_running", detail: "This chat is not currently running." };
    }
    if (!deps.configureHeadlessChat) {
      return { ok: false, refusal: "unsupported", detail: "Headless chat configuration is unavailable." };
    }
    try {
      const res = await deps.configureHeadlessChat(terminalId, change);
      if (res && typeof res === "object" && "ok" in res) {
        return res;
      }
      return { ok: true };
    } catch (error) {
      return {
        ok: false,
        refusal: "failed",
        detail: error instanceof Error ? error.message : "Couldn't update chat settings headlessly.",
      };
    }
  };

  const wrapLayoutMutation = <TReq, TRes extends SpawnAgentResult | MobileActionResult>(
    fn: ((req: TReq) => Promise<TRes>) | undefined,
  ): ((req: TReq) => Promise<TRes>) => {
    return async (req: TReq): Promise<TRes> => {
      if (!canUseRenderer(deps)) {
        return windowClosedRefusal() as TRes;
      }
      if (!fn) {
        return { ok: false, refusal: "unsupported" } as TRes;
      }
      try {
        const res = await fn(req);
        return res ?? ({ ok: false, refusal: "failed" } as TRes);
      } catch (error) {
        if (!canUseRenderer(deps)) {
          return windowClosedRefusal() as TRes;
        }
        return {
          ok: false,
          refusal: "failed",
          detail: error instanceof Error ? error.message : "Operation failed.",
        } as TRes;
      }
    };
  };

  return {
    managers,
    workdesks,
    workdeskNotes,
    startChat,
    configureChat,
    spawnAgent: wrapLayoutMutation(renderer.spawnAgent),
    spawnCloudAgent: wrapLayoutMutation(renderer.spawnCloudAgent),
    assignManager: wrapLayoutMutation(renderer.assignManager),
    removeManager: wrapLayoutMutation(renderer.removeManager),
  };
}
