import type { AxiomRuntime } from "./types.ts";
import { StandaloneRuntime } from "./standalone.ts";
import { FeynestRuntime } from "./feynest.ts";

export type { AxiomRuntime, RuntimeTerminalRef, RuntimeTerminalStatus, RuntimeTelemetrySnapshot, TerminalCreateOptions } from "./types.ts";
export { StandaloneRuntime, FeynestRuntime };

let cachedRuntime: AxiomRuntime | null = null;
let cachedOverride: AxiomRuntime | null = null;

/**
 * Explicit override for tests or advanced callers. Subsequent getRuntime()
 * calls return this runtime until resetRuntime() is called.
 */
export function setRuntime(runtime: AxiomRuntime): void {
  cachedOverride = runtime;
  cachedRuntime = runtime;
}

/** Clear the cached runtime so the next getRuntime() re-detects. */
export function resetRuntime(): void {
  cachedRuntime = null;
  cachedOverride = null;
}

/**
 * Selector precedence:
 *   1. Test/explicit override via setRuntime()
 *   2. AXIOM_STANDALONE=1 → force standalone
 *   3. AXIOM_STANDALONE=0 → force Feynest
 *   4. Auto-detect: if caller is inside a Feynest terminal (env var set)
 *      OR the TC daemon port file exists → Feynest. Otherwise → standalone.
 *
 * Auto-detect keeps the local desktop path working by default. Users on
 * a bare machine (no TC, no env var) automatically get standalone mode
 * with zero configuration.
 */
export function getRuntime(): AxiomRuntime {
  if (cachedOverride) return cachedOverride;
  if (cachedRuntime) return cachedRuntime;

  const override = process.env.AXIOM_STANDALONE?.trim();
  if (override === "1" || override === "true") {
    cachedRuntime = new StandaloneRuntime();
    return cachedRuntime;
  }
  if (override === "0" || override === "false") {
    cachedRuntime = new FeynestRuntime();
    return cachedRuntime;
  }

  const tc = new FeynestRuntime();
  if (tc.isAvailable() || process.env.FEYNEST_TERMINAL_ID) {
    cachedRuntime = tc;
    return cachedRuntime;
  }
  cachedRuntime = new StandaloneRuntime();
  return cachedRuntime;
}
