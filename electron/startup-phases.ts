/**
 * Electron main-process startup phase coordinator & Featherweight flag reader
 * (Wave 0 — Track T0).
 *
 * Canonical spec: docs/research/2026-12-29-featherweight-feynest-architecture.md
 * (Sections 1.3, 4.2, 4.3, 4.5).
 *
 * Separates `electron/main.ts`'s `app.whenReady()` startup into four explicit,
 * measurable phases:
 *   1. `pre_window_infra`    — shell integration, partitions, protocols, IPC
 *   2. `auth_init`           — saved sign-in hydration (`initAuth()`)
 *   3. `window_create`       — survivor reconciliation + `createWindow()`
 *   4. `post_window_services`— mobile bridge, pro service, notch, updater, sync
 *
 * Wave 0 default (`deferAuthAfterWindow: false`): runs in the EXACT current
 * sequential order (`pre_window_infra` -> `auth_init` -> `window_create` ->
 * `post_window_services`) with zero behavior change.
 *
 * Wave 1 Track T11 can flip `deferAuthAfterWindow: true` so `createWindow()`
 * opens immediately without waiting on network sign-in refresh while `authInit`
 * runs non-blocking in the background.
 */

import fs from "node:fs";
import path from "node:path";
import {
  resolveFeatherweightFlagsWithSources,
  type FeatherweightFlagsSnapshot,
} from "../shared/featherweight-flags";

export type StartupPhaseName =
  | "pre_window_infra"
  | "auth_init"
  | "window_create"
  | "post_window_services";

export interface StartupPhaseTiming {
  readonly phase: StartupPhaseName;
  readonly startedAtMs: number;
  readonly durationMs: number;
  readonly blocking: boolean;
}

export interface StartupPhasesPlan {
  preWindowInfra: () => void | Promise<void>;
  authInit: () => void | Promise<void>;
  windowCreate: () => void | Promise<void>;
  postWindowServices: () => void | Promise<void>;
}

export interface StartupExecutionOptions {
  /**
   * Wave 0 default is `false` (exact legacy order: await `authInit` before
   * `windowCreate`). Track T11 flips this to `true` so the window paints before
   * network auth completes.
   */
  deferAuthAfterWindow?: boolean;
  now?: () => number;
  onPhaseComplete?: (timing: StartupPhaseTiming) => void;
  onDeferredAuthError?: (error: unknown) => void;
}

export interface StartupRunResult {
  readonly order: readonly StartupPhaseName[];
  readonly timings: readonly StartupPhaseTiming[];
  readonly authDeferred: boolean;
  /** Resolves once `authInit` finishes (already settled when `authDeferred` is false). */
  readonly authPromise: Promise<void>;
}

/**
 * Executes Electron startup phases with deterministic ordering and per-phase
 * timing telemetry.
 */
export async function runStartupPhases(
  plan: StartupPhasesPlan,
  options: StartupExecutionOptions = {},
): Promise<StartupRunResult> {
  const now = options.now ?? (() => Date.now());
  const deferAuthAfterWindow = options.deferAuthAfterWindow === true;
  const order: StartupPhaseName[] = [];
  const timings: StartupPhaseTiming[] = [];

  const runBlockingPhase = async (
    phase: StartupPhaseName,
    fn: () => void | Promise<void>,
  ): Promise<void> => {
    const startedAtMs = now();
    order.push(phase);
    await fn();
    const timing: StartupPhaseTiming = {
      phase,
      startedAtMs,
      durationMs: Math.max(0, now() - startedAtMs),
      blocking: true,
    };
    timings.push(timing);
    options.onPhaseComplete?.(timing);
  };

  await runBlockingPhase("pre_window_infra", plan.preWindowInfra);

  let authPromise: Promise<void>;
  if (!deferAuthAfterWindow) {
    await runBlockingPhase("auth_init", plan.authInit);
    authPromise = Promise.resolve();
    await runBlockingPhase("window_create", plan.windowCreate);
  } else {
    await runBlockingPhase("window_create", plan.windowCreate);
    const startedAtMs = now();
    order.push("auth_init");
    const invokeAuth = (): Promise<void> => {
      try {
        return Promise.resolve(plan.authInit());
      } catch (error) {
        return Promise.reject(error);
      }
    };
    authPromise = invokeAuth()
      .then(() => {
        const timing: StartupPhaseTiming = {
          phase: "auth_init",
          startedAtMs,
          durationMs: Math.max(0, now() - startedAtMs),
          blocking: false,
        };
        timings.push(timing);
        options.onPhaseComplete?.(timing);
      })
      .catch((error: unknown) => {
        const timing: StartupPhaseTiming = {
          phase: "auth_init",
          startedAtMs,
          durationMs: Math.max(0, now() - startedAtMs),
          blocking: false,
        };
        timings.push(timing);
        options.onPhaseComplete?.(timing);
        options.onDeferredAuthError?.(error);
      });
  }

  await runBlockingPhase("post_window_services", plan.postWindowServices);

  return {
    order,
    timings,
    authDeferred: deferAuthAfterWindow,
    authPromise,
  };
}

export const FEATHERWEIGHT_FLAGS_FILENAME = "featherweight-flags.json";

/**
 * Resolves Featherweight feature flags from disk (`<feynestDir>/featherweight-flags.json`)
 * merged with `FEYNEST_FW_*` environment overrides. Missing or corrupt files
 * safely fall back to `DEFAULT_FEATHERWEIGHT_FLAGS`.
 */
export function readFeatherweightFlagsFromDisk(options: {
  feynestDir: string;
  env?: Readonly<Record<string, string | undefined>>;
}): FeatherweightFlagsSnapshot {
  const filePath = path.join(options.feynestDir, FEATHERWEIGHT_FLAGS_FILENAME);
  let rawConfig: string | null = null;
  try {
    rawConfig = fs.readFileSync(filePath, "utf8");
  } catch {
    rawConfig = null;
  }
  return resolveFeatherweightFlagsWithSources({
    env: options.env ?? process.env,
    config: rawConfig,
  });
}
