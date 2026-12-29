import { create } from "zustand";
import { DEFAULT_FEATHERWEIGHT_FLAGS } from "../../shared/featherweight-flags";
import {
  canSurfaceAnimate,
  computeSurfaceBudgetPolicy,
  createDefaultSurfaceSnapshot,
  createNoopSurfaceLeaseBroker,
  DEFAULT_UNIFIED_SURFACE_LIVE_BUDGET,
  isSurfaceProtectedFromDiscard,
  selectSurfaceEvictions,
  type AcquireSurfaceLeaseOptions,
  type RegisterSurfaceInput,
  type SurfaceBudgetPolicy,
  type SurfaceEvictionDecision,
  type SurfaceLeaseBroker,
  type SurfaceLeaseFilter,
  type SurfaceLeaseReason,
  type SurfaceLeaseRecord,
  type SurfaceLifecycleState,
  type SurfaceMemorySample,
  type SurfaceSnapshotMeta,
} from "../../shared/surface-lease";
import { fetchLivingPaperFlag, isInlineDataUrl } from "./paperBridge";

/**
 * Unified Living Paper Surface Lease Broker & Renderer Store
 * (Featherweight Feynest Wave 1 & Wave 2 — Track T6 / T6b).
 *
 * Wraps `shared/surface-lease.ts` behind the `livingPaper` feature flag
 * (`shared/featherweight-flags.ts`, default-on `true` in v0.67 with clean
 * rollback to `false` via `FEYNEST_FW_LIVING_PAPER=0` or config):
 *
 * - Single shared memory-aware live + frozen pool across BOTH managed browsers
 *   (`browser:<id>`) and artifacts (`artifact:<id>`):
 *   Wave 2 defaults to `3` active live slots + `1` warm frozen slot (`<= 4`
 *   total mounted), scaling down adaptively under low-RAM (`<= 8 GB` or `< 20%`
 *   available -> `2 live + 1 frozen`) and critical memory pressure (`< 12%`
 *   available -> `2 live + 0 frozen`).
 * - Freeze-first lifecycle (`live -> frozen -> paper`): untouched background
 *   tiles freeze first (preserving DOM/scroll for synchronous `<= 300 ms` wake)
 *   and demote to `paper` after idle timeout (unmounting `<webview>` to drop
 *   heavy RAM `<= 550 MB`).
 * - Protects pinned, Grid-projected, focused, active-audio/media, download,
 *   auth/secret-locked, unsaved-form, and active-agent surfaces from eviction.
 * - Never retains base64 `data:` URLs in Zustand/renderer heap when Living
 *   Paper is active (only `feynest-paper://` / `feynest-artifact://` URLs).
 * - Tracks `lastWakeLatencyMs` (plus frozen vs paper breakdowns) so
 *   `weight-bench.mjs` and tests can assert `<= 300 ms` frozen / `<= 1,000 ms`
 *   paper wake budgets directly.
 * - Exposes `isSurfaceLeased(surfaceId)` (`data-surface-leased="true|false"`)
 *   and `canAnimate(surfaceId)` for Track T8 Stillness-by-Default.
 */

export const LIVING_PAPER_MAX_LIVE_PAGES = DEFAULT_UNIFIED_SURFACE_LIVE_BUDGET;
/** Wave 2 default active live pool (3 active + 1 warm frozen = <= 4 total mounted). */
export const LIVING_PAPER_WAVE2_MAX_LIVE = 3;
export const LIVING_PAPER_WAVE2_MAX_FROZEN = 1;
/** Untouched background tiles freeze after 45s of inactivity. */
export const LIVING_PAPER_IDLE_FREEZE_MS = 45_000;
/** Frozen background tiles demote to paper (unmounting <webview>) after 3m. */
export const LIVING_PAPER_IDLE_PAPER_MS = 3 * 60_000;
/** Background idle governor sweep cadence (ms). */
export const LIVING_PAPER_SWEEP_INTERVAL_MS = 15_000;
/** Wake latency budgets from Section 4.4 gates. */
export const WAKE_BUDGET_FROZEN_MS = 300;
export const WAKE_BUDGET_PAPER_MS = 1_000;
/** Moderate memory pressure ratio (< 20% available RAM). */
export const SURFACE_MODERATE_AVAILABLE_RATIO = 0.2;

const MAX_RECENT_WAKES = 20;

export function browserSurfaceId(cardId: string): string {
  return `browser:${cardId}`;
}

export function artifactSurfaceId(tileId: string): string {
  return `artifact:${tileId}`;
}

export type SurfaceWakeKind = "frozen-to-live" | "paper-to-live" | "live-noop";

export interface SurfaceWakeMetric {
  surfaceId: string;
  kind: SurfaceWakeKind;
  latencyMs: number;
  recordedAt: number;
}

export interface SurfaceWakeDiagnostics {
  lastWakeLatencyMs: number | null;
  lastWakeKind: SurfaceWakeKind | null;
  lastFrozenWakeLatencyMs: number | null;
  lastPaperWakeLatencyMs: number | null;
  recentWakes: readonly SurfaceWakeMetric[];
  withinBudgets: {
    frozen: boolean;
    paper: boolean;
  };
}

/**
 * Lightweight runtime handle registered by mounted `BrowserCard` and
 * `ArtifactTileNode` components so freeze/wake transitions can reveal frozen
 * `<webview>` DOM synchronously and coordinate guarded main-process captures.
 */
export interface SurfaceRuntimeHandle {
  surfaceId: string;
  kind: "browser" | "artifact";
  workdeskId: string;
  getWebContentsId: () => number | null;
  getTheme?: () => "dark" | "light";
  getCssSize?: () => { width: number; height: number } | null;
  getScrollOffset?: () => { x: number; y: number };
  /** Synchronous DOM style unhide for instant `frozen -> live` wake (zero React delay). */
  revealSync?: () => void;
}

export interface LivingPaperBrokerOptions {
  /** Override budget ceilings (e.g. `maxLive: 3`, `maxFrozen: 1`). */
  budgetOverrides?: Partial<Omit<SurfaceBudgetPolicy, "pressureLevel">>;
  /**
   * When true, eviction & idle demotion transition `live -> frozen` FIRST
   * (preserving DOM for instant `<= 300 ms` wake) and `frozen -> paper` once
   * `maxFrozen` or `idlePaperMs` is exceeded.
   */
  preferFreezeBeforePaper?: boolean;
  /**
   * When true, `reconcile(now)` automatically transitions untouched background
   * `live` surfaces to `frozen` after `idleFreezeMs` and `frozen` surfaces to
   * `paper` after `idlePaperMs` even when live count is within `maxLive`.
   */
  idleAutoDemote?: boolean;
  /**
   * When true, `getBudget(memory)` scales down `maxLive` / `maxFrozen` under
   * low-RAM (`<= 8 GB`), moderate (`< 20%` available), and critical (`< 12%`
   * available) memory pressure while keeping overrides as upper ceilings.
   */
  adaptiveMemoryScaling?: boolean;
  /** Clock override for deterministic tests. */
  now?: () => number;
  /** Optional memory telemetry reader. */
  getMemory?: () => SurfaceMemorySample | undefined;
}

export const WAVE2_LIVING_PAPER_BROKER_OPTS: Readonly<LivingPaperBrokerOptions> = Object.freeze({
  budgetOverrides: {
    maxLive: LIVING_PAPER_WAVE2_MAX_LIVE,
    maxFrozen: LIVING_PAPER_WAVE2_MAX_FROZEN,
    idleFreezeMs: LIVING_PAPER_IDLE_FREEZE_MS,
    idlePaperMs: LIVING_PAPER_IDLE_PAPER_MS,
  },
  preferFreezeBeforePaper: true,
  idleAutoDemote: true,
  adaptiveMemoryScaling: true,
});

function sanitizeSnapshotPatch(
  patch: Partial<SurfaceSnapshotMeta>,
  rejectInlineDataUrls: boolean,
): Partial<SurfaceSnapshotMeta> {
  if (!rejectInlineDataUrls || patch.snapshotPath === undefined) return patch;
  if (isInlineDataUrl(patch.snapshotPath)) {
    return { ...patch, snapshotPath: null };
  }
  return patch;
}

function defaultPerfNow(): number {
  if (typeof performance !== "undefined" && typeof performance.now === "function") {
    return performance.now();
  }
  return Date.now();
}

function roundMs(value: number): number {
  if (!Number.isFinite(value) || value < 0) return 0;
  return Math.round(value * 100) / 100;
}

/**
 * Concrete unified `SurfaceLeaseBroker` implementation shared by browsers and
 * artifacts under one memory-aware freeze-first budget.
 */
export class LivingPaperLeaseBroker implements SurfaceLeaseBroker {
  private readonly records = new Map<string, SurfaceLeaseRecord>();
  private readonly projectedIds = new Set<string>();
  private readonly frozenAtById = new Map<string, number>();
  private readonly listeners = new Set<() => void>();
  private readonly budgetOverrides: Partial<Omit<SurfaceBudgetPolicy, "pressureLevel">>;
  private readonly preferFreezeBeforePaper: boolean;
  private readonly idleAutoDemote: boolean;
  private readonly adaptiveMemoryScaling: boolean;
  private readonly clock: () => number;
  private readonly getMemory?: () => SurfaceMemorySample | undefined;

  constructor(opts: LivingPaperBrokerOptions = {}) {
    this.budgetOverrides = opts.budgetOverrides ?? {};
    this.preferFreezeBeforePaper = opts.preferFreezeBeforePaper ?? false;
    this.idleAutoDemote = opts.idleAutoDemote ?? false;
    this.adaptiveMemoryScaling = opts.adaptiveMemoryScaling ?? false;
    this.clock = opts.now ?? Date.now;
    this.getMemory = opts.getMemory;
  }

  private notify(): void {
    for (const fn of [...this.listeners]) fn();
  }

  private isLiveSlotState(state: SurfaceLifecycleState): boolean {
    return state === "live" || state === "waking" || state === "pinned";
  }

  private isProtected(rec: SurfaceLeaseRecord): boolean {
    return this.projectedIds.has(rec.surfaceId) || isSurfaceProtectedFromDiscard(rec);
  }

  private isActiveInteractive(rec: SurfaceLeaseRecord): boolean {
    return rec.reasons.includes("focus") || rec.reasons.includes("hover");
  }

  getFrozenAt(surfaceId: string): number | null {
    return this.frozenAtById.get(surfaceId) ?? null;
  }

  setProjected(surfaceId: string, projected: boolean, now = this.clock()): SurfaceLeaseRecord | null {
    if (projected) {
      this.projectedIds.add(surfaceId);
      const rec = this.records.get(surfaceId);
      if (!rec) return null;
      this.frozenAtById.delete(surfaceId);
      const nextState: SurfaceLifecycleState = rec.state === "pinned" ? "pinned" : "live";
      const reasons = rec.reasons.includes("focus") ? rec.reasons : [...rec.reasons, "focus" as const];
      const next: SurfaceLeaseRecord = {
        ...rec,
        state: nextState,
        reasons,
        leasedAt: rec.leasedAt ?? now,
        lastInteractedAt: now,
        snapshot: rec.snapshot.stale ? { ...rec.snapshot, stale: false } : rec.snapshot,
      };
      this.records.set(surfaceId, next);
      this.enforcePoolCap(surfaceId, now);
      this.notify();
      return this.records.get(surfaceId) ?? next;
    }
    const existed = this.projectedIds.delete(surfaceId);
    if (existed) this.notify();
    return this.records.get(surfaceId) ?? null;
  }

  isProjected(surfaceId: string): boolean {
    return this.projectedIds.has(surfaceId);
  }

  register(input: RegisterSurfaceInput): () => void {
    const now = input.now ?? this.clock();
    const initialState: SurfaceLifecycleState = input.initialState ?? "paper";
    const snapshotPatch = sanitizeSnapshotPatch(input.snapshot ?? {}, true);
    const record: SurfaceLeaseRecord = {
      surfaceId: input.surfaceId,
      kind: input.kind,
      workdeskId: input.workdeskId,
      state: initialState,
      reasons: initialState === "pinned" ? ["pinned"] : [],
      snapshot: createDefaultSurfaceSnapshot(snapshotPatch),
      leasedAt: this.isLiveSlotState(initialState) ? now : null,
      lastInteractedAt: now,
      headless: false,
      hasUnsavedInput: false,
    };
    this.records.set(input.surfaceId, record);
    if (initialState === "frozen") {
      this.frozenAtById.set(input.surfaceId, now);
    } else {
      this.frozenAtById.delete(input.surfaceId);
    }
    if (this.isLiveSlotState(initialState)) {
      this.enforcePoolCap(input.surfaceId, now);
    }
    this.notify();
    return () => {
      this.projectedIds.delete(input.surfaceId);
      this.frozenAtById.delete(input.surfaceId);
      if (this.records.delete(input.surfaceId)) {
        this.notify();
      }
    };
  }

  acquireLease(
    surfaceId: string,
    reason: SurfaceLeaseReason,
    opts: AcquireSurfaceLeaseOptions = {},
  ): SurfaceLeaseRecord | null {
    const rec = this.records.get(surfaceId);
    if (!rec) return null;
    const now = opts.now ?? this.clock();
    this.frozenAtById.delete(surfaceId);
    const reasons = rec.reasons.includes(reason) ? rec.reasons : [...rec.reasons, reason];
    const nextState: SurfaceLifecycleState =
      reason === "pinned" || reasons.includes("pinned") ? "pinned" : "live";

    const next: SurfaceLeaseRecord = {
      ...rec,
      state: nextState,
      reasons,
      leasedAt: rec.leasedAt ?? now,
      lastInteractedAt: now,
      headless: opts.headless ?? rec.headless,
      snapshot: rec.snapshot.stale ? { ...rec.snapshot, stale: false } : rec.snapshot,
    };
    this.records.set(surfaceId, next);
    this.enforcePoolCap(surfaceId, now);
    this.notify();
    return this.records.get(surfaceId) ?? next;
  }

  /**
   * Starts waking a `"paper"` surface (`paper -> waking`) or synchronously
   * wakes a `"frozen"` surface (`frozen -> live`) while claiming a slot in the
   * unified pool immediately (evicting oldest unprotected tiles).
   */
  beginWake(
    surfaceId: string,
    reason: SurfaceLeaseReason,
    opts: AcquireSurfaceLeaseOptions = {},
  ): SurfaceLeaseRecord | null {
    const rec = this.records.get(surfaceId);
    if (!rec) return null;
    const now = opts.now ?? this.clock();
    this.frozenAtById.delete(surfaceId);
    const reasons = rec.reasons.includes(reason) ? rec.reasons : [...rec.reasons, reason];

    // Frozen/live/pinned tiles wake synchronously to live/pinned; paper transitions via waking.
    const nextState: SurfaceLifecycleState =
      reason === "pinned" || reasons.includes("pinned")
        ? "pinned"
        : rec.state === "paper"
          ? "waking"
          : "live";

    const next: SurfaceLeaseRecord = {
      ...rec,
      state: nextState,
      reasons,
      leasedAt: rec.leasedAt ?? now,
      lastInteractedAt: now,
      headless: opts.headless ?? rec.headless,
      snapshot:
        nextState === "live" || nextState === "pinned"
          ? { ...rec.snapshot, stale: false }
          : rec.snapshot,
    };
    this.records.set(surfaceId, next);
    this.enforcePoolCap(surfaceId, now);
    this.notify();
    return this.records.get(surfaceId) ?? next;
  }

  /**
   * Completes `waking -> live` (or clears `stale` on already `live`/`pinned`).
   * NEVER resurrects a `"frozen"` or `"paper"` surface (prevents late `dom-ready`
   * callbacks from escaping `enforcePoolCap()`).
   */
  markLive(surfaceId: string, now = this.clock()): SurfaceLeaseRecord | null {
    const rec = this.records.get(surfaceId);
    if (!rec) return null;
    if (rec.state === "frozen" || rec.state === "paper") return rec;
    this.frozenAtById.delete(surfaceId);
    const nextState: SurfaceLifecycleState = rec.reasons.includes("pinned") ? "pinned" : "live";
    if (rec.state === nextState && !rec.snapshot.stale) return rec;
    const next: SurfaceLeaseRecord = {
      ...rec,
      state: nextState,
      leasedAt: rec.leasedAt ?? now,
      lastInteractedAt: now,
      snapshot: { ...rec.snapshot, stale: false },
    };
    this.records.set(surfaceId, next);
    this.notify();
    return next;
  }

  /**
   * Explicitly reverts a `"frozen"` surface back to `"live"` when a main-process
   * guard blocked freeze, while immediately re-enforcing the unified pool cap.
   */
  revertBlockedFreeze(surfaceId: string, now = this.clock()): SurfaceLeaseRecord | null {
    const rec = this.records.get(surfaceId);
    if (!rec || rec.state !== "frozen") return rec ?? null;
    this.frozenAtById.delete(surfaceId);
    const nextState: SurfaceLifecycleState = rec.reasons.includes("pinned") ? "pinned" : "live";
    const next: SurfaceLeaseRecord = {
      ...rec,
      state: nextState,
      leasedAt: rec.leasedAt ?? now,
      lastInteractedAt: now,
      snapshot: { ...rec.snapshot, stale: false },
    };
    this.records.set(surfaceId, next);
    this.enforcePoolCap(surfaceId, now);
    this.notify();
    return this.records.get(surfaceId) ?? next;
  }

  releaseLease(
    surfaceId: string,
    reason: SurfaceLeaseReason,
    now = this.clock(),
  ): SurfaceLeaseRecord | null {
    const rec = this.records.get(surfaceId);
    if (!rec) return null;
    const reasons = rec.reasons.filter((r) => r !== reason);
    const nextState: SurfaceLifecycleState = reasons.includes("pinned")
      ? "pinned"
      : rec.state === "pinned"
        ? "live"
        : rec.state;
    const next: SurfaceLeaseRecord = {
      ...rec,
      state: nextState,
      reasons,
      leasedAt: reasons.length > 0 ? rec.leasedAt : null,
      lastInteractedAt: now,
      headless: reasons.includes("agent_active") ? rec.headless : false,
    };
    this.records.set(surfaceId, next);
    this.notify();
    return next;
  }

  pin(surfaceId: string, pinned: boolean, now = this.clock()): SurfaceLeaseRecord | null {
    return pinned
      ? this.acquireLease(surfaceId, "pinned", { now })
      : this.releaseLease(surfaceId, "pinned", now);
  }

  markUnsavedInput(surfaceId: string, hasUnsavedInput: boolean): void {
    const rec = this.records.get(surfaceId);
    if (!rec || rec.hasUnsavedInput === hasUnsavedInput) return;
    const reasons = hasUnsavedInput
      ? rec.reasons.includes("unsaved_form")
        ? rec.reasons
        : [...rec.reasons, "unsaved_form" as const]
      : rec.reasons.filter((r) => r !== "unsaved_form");
    this.records.set(surfaceId, { ...rec, hasUnsavedInput, reasons });
    this.notify();
  }

  updateSnapshot(surfaceId: string, patch: Partial<SurfaceSnapshotMeta>): void {
    const rec = this.records.get(surfaceId);
    if (!rec) return;
    const clean = sanitizeSnapshotPatch(patch, true);
    this.records.set(surfaceId, {
      ...rec,
      snapshot: { ...rec.snapshot, ...clean },
    });
    this.notify();
  }

  markStale(surfaceId: string, stale = true): void {
    const rec = this.records.get(surfaceId);
    if (!rec || rec.snapshot.stale === stale) return;
    this.records.set(surfaceId, {
      ...rec,
      snapshot: { ...rec.snapshot, stale },
    });
    this.notify();
  }

  /** Transitions a live surface to `"frozen"` (preserving DOM) unless protected. */
  freezeSurface(surfaceId: string, now = this.clock()): boolean {
    const rec = this.records.get(surfaceId);
    if (!rec || rec.state !== "live") return false;
    if (this.isProtected(rec)) return false;
    this.frozenAtById.set(surfaceId, now);
    this.records.set(surfaceId, {
      ...rec,
      state: "frozen",
      reasons: [],
      leasedAt: null,
      headless: false,
    });
    this.notify();
    return true;
  }

  /** Demotes an unprotected live/frozen surface to `"paper"` (unmounting `<webview>`). */
  demoteToPaper(surfaceId: string, snapshotPatch?: Partial<SurfaceSnapshotMeta>): boolean {
    const rec = this.records.get(surfaceId);
    if (!rec || rec.state === "paper") return false;
    if (this.isProtected(rec)) return false;
    this.frozenAtById.delete(surfaceId);
    const clean = snapshotPatch ? sanitizeSnapshotPatch(snapshotPatch, true) : {};
    this.records.set(surfaceId, {
      ...rec,
      state: "paper",
      reasons: [],
      leasedAt: null,
      headless: false,
      snapshot: { ...rec.snapshot, ...clean, stale: true },
    });
    this.notify();
    return true;
  }

  getSurface(surfaceId: string): SurfaceLeaseRecord | undefined {
    return this.records.get(surfaceId);
  }

  listSurfaces(filter?: SurfaceLeaseFilter): SurfaceLeaseRecord[] {
    const out: SurfaceLeaseRecord[] = [];
    for (const rec of this.records.values()) {
      if (filter?.kind && rec.kind !== filter.kind) continue;
      if (filter?.workdeskId && rec.workdeskId !== filter.workdeskId) continue;
      if (filter?.state && rec.state !== filter.state) continue;
      out.push(rec);
    }
    return out;
  }

  getBudget(memory?: SurfaceMemorySample): SurfaceBudgetPolicy {
    const sample = memory ?? this.getMemory?.();
    if (!this.adaptiveMemoryScaling) {
      return computeSurfaceBudgetPolicy(sample, this.budgetOverrides);
    }
    const base = computeSurfaceBudgetPolicy(sample);
    const ceilLive = Math.max(
      1,
      Math.floor(this.budgetOverrides.maxLive ?? LIVING_PAPER_WAVE2_MAX_LIVE),
    );
    const ceilFrozen = Math.max(
      0,
      Math.floor(this.budgetOverrides.maxFrozen ?? LIVING_PAPER_WAVE2_MAX_FROZEN),
    );
    const ceilIdleFreeze = Math.max(
      0,
      this.budgetOverrides.idleFreezeMs ?? LIVING_PAPER_IDLE_FREEZE_MS,
    );
    const ceilIdlePaper = Math.max(
      0,
      this.budgetOverrides.idlePaperMs ?? LIVING_PAPER_IDLE_PAPER_MS,
    );

    const validSample =
      !!sample &&
      Number.isFinite(sample.totalBytes) &&
      Number.isFinite(sample.availableBytes) &&
      sample.totalBytes > 0;
    const availRatio = validSample ? sample.availableBytes / sample.totalBytes : 1;

    if (base.pressureLevel === "critical") {
      return {
        maxLive: Math.min(2, ceilLive),
        maxFrozen: 0,
        idleFreezeMs: Math.min(15_000, ceilIdleFreeze),
        idlePaperMs: Math.min(30_000, ceilIdlePaper),
        pressureLevel: "critical",
      };
    }
    if (base.pressureLevel === "low_ram" || (validSample && availRatio < SURFACE_MODERATE_AVAILABLE_RATIO)) {
      return {
        maxLive: Math.min(2, ceilLive),
        maxFrozen: Math.min(1, ceilFrozen),
        idleFreezeMs: Math.min(30_000, ceilIdleFreeze),
        idlePaperMs: Math.min(90_000, ceilIdlePaper),
        pressureLevel: base.pressureLevel === "low_ram" ? "low_ram" : "normal",
      };
    }
    return {
      maxLive: ceilLive,
      maxFrozen: ceilFrozen,
      idleFreezeMs: ceilIdleFreeze,
      idlePaperMs: ceilIdlePaper,
      pressureLevel: "normal",
    };
  }

  /**
   * Pure planning helper for `surfaceLifecycleDriver` to capture guarded
   * `feynest-paper://` snapshots BEFORE mutating idle surfaces into `frozen`
   * or `paper`.
   */
  planIdleTransitions(now = this.clock(), memory?: SurfaceMemorySample): SurfaceEvictionDecision {
    const policy = this.getBudget(memory);
    const records = [...this.records.values()];
    const freezeSet = new Set<string>();
    const paperSet = new Set<string>();

    const base = selectSurfaceEvictions(records, policy, now);
    for (const id of base.freeze) {
      const rec = this.records.get(id);
      if (!rec || this.isProtected(rec)) continue;
      if (this.preferFreezeBeforePaper && policy.maxFrozen > 0) freezeSet.add(id);
      else paperSet.add(id);
    }
    for (const id of base.paper) {
      const rec = this.records.get(id);
      if (!rec || this.isProtected(rec)) continue;
      paperSet.add(id);
    }

    if (this.idleAutoDemote) {
      // 1. Untouched background live tiles past idleFreezeMs -> freeze first (or paper if maxFrozen === 0).
      for (const rec of records) {
        if (rec.state !== "live") continue;
        if (this.isProtected(rec) || this.isActiveInteractive(rec)) continue;
        if (now - rec.lastInteractedAt < policy.idleFreezeMs) continue;
        if (this.preferFreezeBeforePaper && policy.maxFrozen > 0) {
          freezeSet.add(rec.surfaceId);
        } else {
          paperSet.add(rec.surfaceId);
        }
      }

      // 2. Frozen tiles past idlePaperMs (or when critical pressure sets maxFrozen = 0) -> paper.
      for (const rec of records) {
        if (rec.state !== "frozen") continue;
        if (this.isProtected(rec)) continue;
        const frozenSince = this.frozenAtById.get(rec.surfaceId) ?? rec.lastInteractedAt;
        if (policy.maxFrozen === 0 || now - frozenSince >= policy.idlePaperMs) {
          paperSet.add(rec.surfaceId);
        }
      }
    }

    // Ensure no surface appears in both sets (paper takes precedence).
    for (const id of paperSet) freezeSet.delete(id);

    // Cap newly planned freezes to at most `policy.maxFrozen` (keeping the newest
    // tiles warm in frozen and routing older excess directly to `paperSet`) so a
    // single idle sweep never overshoots `maxFrozen`.
    if (freezeSet.size > policy.maxFrozen) {
      const rankedFreezes = [...freezeSet]
        .map((id) => ({ id, lastInteractedAt: this.records.get(id)?.lastInteractedAt ?? 0 }))
        .sort((a, b) => b.lastInteractedAt - a.lastInteractedAt);
      for (const overflow of rankedFreezes.slice(policy.maxFrozen)) {
        freezeSet.delete(overflow.id);
        paperSet.add(overflow.id);
      }
    }

    // Also include frozen cap overflows if surviving frozen + newly planned freezes exceed maxFrozen.
    const existingFrozen = records
      .filter((r) => r.state === "frozen" && !this.isProtected(r) && !paperSet.has(r.surfaceId))
      .sort((a, b) => a.lastInteractedAt - b.lastInteractedAt);
    const projectedFrozen = existingFrozen.length + freezeSet.size;
    if (projectedFrozen > policy.maxFrozen) {
      const overflow = projectedFrozen - policy.maxFrozen;
      for (const f of existingFrozen.slice(0, overflow)) {
        paperSet.add(f.surfaceId);
      }
    }

    return { freeze: [...freezeSet], paper: [...paperSet] };
  }

  /**
   * Enforces the unified `maxLive` and `maxFrozen` pool caps immediately when
   * a tile wakes or registers live, evicting oldest unprotected live tiles
   * (browsers & artifacts jointly) while preserving pinned + Grid-projected
   * tiles and at least 1 active unpinned interactive slot.
   */
  private enforcePoolCap(
    protectSurfaceId: string | null,
    now: number,
    memory?: SurfaceMemorySample,
  ): SurfaceEvictionDecision {
    const policy = this.getBudget(memory);
    const all = [...this.records.values()];
    const active = all.filter((r) => this.isLiveSlotState(r.state));
    const pinnedOrProjectedCount = active.filter(
      (r) => r.state === "pinned" || this.projectedIds.has(r.surfaceId),
    ).length;
    // Allow at least 1 unpinned interactive slot even when pinned/projected >= maxLive.
    const effectiveLimit = Math.max(policy.maxLive, pinnedOrProjectedCount + 1);
    const excess = active.length - effectiveLimit;
    const freeze: string[] = [];
    const paper: string[] = [];
    const useFreeze = this.preferFreezeBeforePaper && policy.maxFrozen > 0;

    if (excess > 0) {
      const candidates = active
        .filter(
          (r) =>
            r.surfaceId !== protectSurfaceId &&
            r.state === "live" &&
            !this.isProtected(r) &&
            !r.reasons.includes("focus"),
        )
        .sort((a, b) => a.lastInteractedAt - b.lastInteractedAt);

      // If still over budget after evicting unfocused tiles, evict oldest non-protected
      // focused tiles too (except the newly-woken tile).
      const secondary =
        candidates.length < excess
          ? active
              .filter(
                (r) =>
                  r.surfaceId !== protectSurfaceId &&
                  r.state === "live" &&
                  !this.isProtected(r) &&
                  r.reasons.includes("focus"),
              )
              .sort((a, b) => a.lastInteractedAt - b.lastInteractedAt)
          : [];

      const victims = [...candidates, ...secondary].slice(0, excess);

      for (const victim of victims) {
        if (useFreeze) {
          this.frozenAtById.set(victim.surfaceId, now);
          this.records.set(victim.surfaceId, {
            ...victim,
            state: "frozen",
            reasons: [],
            leasedAt: null,
            headless: false,
          });
          freeze.push(victim.surfaceId);
        } else {
          this.frozenAtById.delete(victim.surfaceId);
          this.records.set(victim.surfaceId, {
            ...victim,
            state: "paper",
            reasons: [],
            leasedAt: null,
            headless: false,
            snapshot: { ...victim.snapshot, stale: true },
          });
          paper.push(victim.surfaceId);
        }
      }
    }

    // Enforce maxFrozen cap (also demotes all unprotected frozen tiles when maxFrozen === 0).
    const frozen = [...this.records.values()]
      .filter((r) => r.state === "frozen" && !this.isProtected(r))
      .sort((a, b) => a.lastInteractedAt - b.lastInteractedAt);
    const frozenExcess = frozen.length - policy.maxFrozen;
    if (frozenExcess > 0) {
      for (const f of frozen.slice(0, frozenExcess)) {
        this.frozenAtById.delete(f.surfaceId);
        this.records.set(f.surfaceId, {
          ...f,
          state: "paper",
          reasons: [],
          leasedAt: null,
          headless: false,
          snapshot: { ...f.snapshot, stale: true },
        });
        paper.push(f.surfaceId);
      }
    }

    return { freeze, paper };
  }

  reconcile(now = this.clock(), memory?: SurfaceMemorySample): SurfaceEvictionDecision {
    const planned = this.planIdleTransitions(now, memory);
    const freezeSet = new Set<string>();
    const paperSet = new Set<string>();

    let changed = false;
    for (const id of planned.freeze) {
      const rec = this.records.get(id);
      if (!rec || rec.state !== "live" || this.isProtected(rec)) continue;
      this.frozenAtById.set(id, now);
      this.records.set(id, {
        ...rec,
        state: "frozen",
        reasons: [],
        leasedAt: null,
        headless: false,
      });
      freezeSet.add(id);
      changed = true;
    }

    for (const id of planned.paper) {
      const rec = this.records.get(id);
      if (!rec || rec.state === "paper" || this.isProtected(rec)) continue;
      this.frozenAtById.delete(id);
      this.records.set(id, {
        ...rec,
        state: "paper",
        reasons: [],
        leasedAt: null,
        headless: false,
        snapshot: { ...rec.snapshot, stale: true },
      });
      paperSet.add(id);
      changed = true;
    }

    // Also enforce immediate pool caps (maxLive + maxFrozen).
    const capDecision = this.enforcePoolCap(null, now, memory);
    for (const id of capDecision.freeze) {
      freezeSet.add(id);
      changed = true;
    }
    for (const id of capDecision.paper) {
      freezeSet.delete(id);
      paperSet.add(id);
      changed = true;
    }

    if (changed) this.notify();
    return { freeze: [...freezeSet], paper: [...paperSet] };
  }

  canAnimate(surfaceId: string): boolean {
    return canSurfaceAnimate(this.records.get(surfaceId));
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }
}

// ── Runtime Handle Registry & Reactive Zustand Store ─────────────────────────

const runtimeHandles = new Map<string, SurfaceRuntimeHandle>();
const pendingWakeStarts = new Map<
  string,
  { startedAtPerf: number; fromState: SurfaceLifecycleState }
>();

/** Registers a mounted surface's live `<webview>` handle for sync reveal & capture. */
export function registerSurfaceRuntimeHandle(handle: SurfaceRuntimeHandle): () => void {
  runtimeHandles.set(handle.surfaceId, handle);
  return () => {
    if (runtimeHandles.get(handle.surfaceId) === handle) {
      runtimeHandles.delete(handle.surfaceId);
    }
  };
}

export function getSurfaceRuntimeHandle(surfaceId: string): SurfaceRuntimeHandle | null {
  return runtimeHandles.get(surfaceId) ?? null;
}

let activeLivingPaperBroker = new LivingPaperLeaseBroker(WAVE2_LIVING_PAPER_BROKER_OPTS);
let noopFallbackBroker = createNoopSurfaceLeaseBroker({ legacyAlwaysAnimate: true });
let flagHydrationPromise: Promise<boolean> | null = null;

export function getActiveSurfaceBroker(): SurfaceLeaseBroker {
  return useSurfaceLeaseStore.getState().livingPaperEnabled
    ? activeLivingPaperBroker
    : noopFallbackBroker;
}

export function getLivingPaperBroker(): LivingPaperLeaseBroker {
  return activeLivingPaperBroker;
}

function snapshotRecordMap(broker: SurfaceLeaseBroker): Record<string, SurfaceLeaseRecord> {
  const map: Record<string, SurfaceLeaseRecord> = {};
  for (const rec of broker.listSurfaces()) {
    map[rec.surfaceId] = rec;
  }
  return map;
}

export interface SurfaceLeaseStoreState {
  /** Gated by `shared/featherweight-flags.ts` `livingPaper` (defaults `true` in v0.67). */
  livingPaperEnabled: boolean;
  /** Snapshot of all registered surfaces for reactive selectors. */
  surfaces: Record<string, SurfaceLeaseRecord>;
  /** Pinned surface IDs (preserved across re-registrations). */
  pinnedIds: Record<string, true>;
  /** Currently Grid-projected browser surface IDs (protected from eviction). */
  projectedIds: Record<string, true>;
  /** Surfaces whose snapshot capture was blocked by `secretLocks` or auth flows. */
  redactedReasons: Record<string, string>;
  /** Most recent wake latency (ms) across frozen->live or paper->live transitions. */
  lastWakeLatencyMs: number | null;
  /** Kind of the most recent wake transition. */
  lastWakeKind: SurfaceWakeKind | null;
  /** Most recent `frozen -> live` wake latency (ms, Gate <= 300 ms). */
  lastFrozenWakeLatencyMs: number | null;
  /** Most recent `paper -> live` wake latency (ms, Gate <= 1,000 ms). */
  lastPaperWakeLatencyMs: number | null;
  /** Bounded diagnostic log of the last 20 wakes. */
  recentWakes: readonly SurfaceWakeMetric[];
  /** Set `livingPaper` enabled state (used on flag hydration & tests / instant rollback). */
  setLivingPaperEnabled: (enabled: boolean) => void;
  /** Hydrates `livingPaper` flag once from `window.feynest.featherweight.getFlags()`. */
  hydrateFlag: () => Promise<boolean>;
  registerSurface: (input: RegisterSurfaceInput) => () => void;
  wakeSurface: (
    surfaceId: string,
    reason: SurfaceLeaseReason,
    opts?: AcquireSurfaceLeaseOptions & { immediateLive?: boolean; perfNow?: number },
  ) => SurfaceLeaseRecord | null;
  markSurfaceLive: (
    surfaceId: string,
    now?: number,
    perfNow?: number,
  ) => SurfaceLeaseRecord | null;
  revertBlockedFreeze: (surfaceId: string, now?: number) => SurfaceLeaseRecord | null;
  releaseSurfaceLease: (
    surfaceId: string,
    reason: SurfaceLeaseReason,
    now?: number,
  ) => SurfaceLeaseRecord | null;
  setPinLive: (surfaceId: string, pinned: boolean, now?: number) => SurfaceLeaseRecord | null;
  togglePinLive: (surfaceId: string, now?: number) => boolean;
  setProjected: (surfaceId: string, projected: boolean, now?: number) => SurfaceLeaseRecord | null;
  setGuardReason: (
    surfaceId: string,
    reason: SurfaceLeaseReason,
    active: boolean,
    now?: number,
  ) => void;
  markUnsavedInput: (surfaceId: string, hasUnsavedInput: boolean) => void;
  updateSnapshot: (surfaceId: string, patch: Partial<SurfaceSnapshotMeta>) => void;
  setRedacted: (surfaceId: string, reason: string | null) => void;
  demoteToPaper: (surfaceId: string, snapshotPatch?: Partial<SurfaceSnapshotMeta>) => boolean;
  freezeSurface: (surfaceId: string, now?: number) => boolean;
  reconcile: (now?: number, memory?: SurfaceMemorySample) => SurfaceEvictionDecision;
  canAnimate: (surfaceId: string) => boolean;
  isSurfaceLeased: (surfaceId: string) => boolean;
  getWakeDiagnostics: () => SurfaceWakeDiagnostics;
  resetForTests: (
    opts?: LivingPaperBrokerOptions & { enabled?: boolean; wave2Defaults?: boolean },
  ) => void;
}

export const useSurfaceLeaseStore = create<SurfaceLeaseStoreState>((set, get) => {
  const sync = () => {
    const broker = get().livingPaperEnabled ? activeLivingPaperBroker : noopFallbackBroker;
    set({ surfaces: snapshotRecordMap(broker) });
  };

  const recordWakeMetric = (
    surfaceId: string,
    kind: SurfaceWakeKind,
    latencyMs: number,
    recordedAt: number,
  ) => {
    const cleanLatency = roundMs(latencyMs);
    const entry: SurfaceWakeMetric = { surfaceId, kind, latencyMs: cleanLatency, recordedAt };
    set((s) => {
      const nextRecent = [...s.recentWakes, entry].slice(-MAX_RECENT_WAKES);
      return {
        lastWakeLatencyMs: cleanLatency,
        lastWakeKind: kind,
        lastFrozenWakeLatencyMs:
          kind === "frozen-to-live" ? cleanLatency : s.lastFrozenWakeLatencyMs,
        lastPaperWakeLatencyMs:
          kind === "paper-to-live" ? cleanLatency : s.lastPaperWakeLatencyMs,
        recentWakes: nextRecent,
      };
    });
  };

  return {
    livingPaperEnabled: DEFAULT_FEATHERWEIGHT_FLAGS.livingPaper,
    surfaces: {},
    pinnedIds: {},
    projectedIds: {},
    redactedReasons: {},
    lastWakeLatencyMs: null,
    lastWakeKind: null,
    lastFrozenWakeLatencyMs: null,
    lastPaperWakeLatencyMs: null,
    recentWakes: [],

    setLivingPaperEnabled: (enabled) => {
      if (get().livingPaperEnabled === enabled) return;
      if (!enabled) {
        pendingWakeStarts.clear();
      }
      set({
        livingPaperEnabled: enabled,
        surfaces: snapshotRecordMap(enabled ? activeLivingPaperBroker : noopFallbackBroker),
        ...(!enabled ? { redactedReasons: {} } : {}),
      });
    },

    hydrateFlag: async () => {
      if (!flagHydrationPromise) {
        flagHydrationPromise = fetchLivingPaperFlag().then((enabled) => {
          get().setLivingPaperEnabled(enabled);
          return enabled;
        });
      }
      return flagHydrationPromise;
    },

    registerSurface: (input) => {
      const isPinned = Boolean(get().pinnedIds[input.surfaceId]);
      const isProjected = Boolean(get().projectedIds[input.surfaceId]);
      const livingInitial: SurfaceLifecycleState = isPinned
        ? "pinned"
        : isProjected
          ? "live"
          : input.initialState ?? "paper";
      const unsubLiving = activeLivingPaperBroker.register({
        ...input,
        initialState: livingInitial,
      });
      const unsubNoop = noopFallbackBroker.register({
        ...input,
        initialState: "live",
      });
      if (isPinned) {
        activeLivingPaperBroker.pin(input.surfaceId, true, input.now);
      }
      if (isProjected) {
        activeLivingPaperBroker.setProjected(input.surfaceId, true, input.now);
      }
      sync();
      return () => {
        pendingWakeStarts.delete(input.surfaceId);
        unsubLiving();
        unsubNoop();
        set((s) => {
          const hasRedacted = input.surfaceId in s.redactedReasons;
          const hasProjected = input.surfaceId in s.projectedIds;
          if (!hasRedacted && !hasProjected) return s;
          const { [input.surfaceId]: _goneR, ...redactedReasons } = s.redactedReasons;
          const { [input.surfaceId]: _goneP, ...projectedIds } = s.projectedIds;
          return { redactedReasons, projectedIds };
        });
        sync();
      };
    },

    wakeSurface: (surfaceId, reason, opts = {}) => {
      const enabled = get().livingPaperEnabled;
      if (!enabled) {
        const rec = noopFallbackBroker.acquireLease(surfaceId, reason, opts);
        sync();
        return rec;
      }

      const prevState = activeLivingPaperBroker.getSurface(surfaceId)?.state;
      const startedPerf = opts.perfNow ?? defaultPerfNow();

      // Synchronous DOM unhide for instant `frozen -> live` wake (<= 300 ms budget).
      if (prevState === "frozen") {
        runtimeHandles.get(surfaceId)?.revealSync?.();
      }

      const rec = opts.immediateLive
        ? activeLivingPaperBroker.acquireLease(surfaceId, reason, opts)
        : activeLivingPaperBroker.beginWake(surfaceId, reason, opts);
      sync();

      if (rec && prevState === "frozen" && (rec.state === "live" || rec.state === "pinned")) {
        pendingWakeStarts.delete(surfaceId);
        const endPerf = opts.perfNow !== undefined ? opts.perfNow : defaultPerfNow();
        recordWakeMetric(surfaceId, "frozen-to-live", endPerf - startedPerf, opts.now ?? Date.now());
      } else if (rec && prevState === "paper") {
        if (rec.state === "live" || rec.state === "pinned") {
          pendingWakeStarts.delete(surfaceId);
          const endPerf = opts.perfNow !== undefined ? opts.perfNow : defaultPerfNow();
          recordWakeMetric(surfaceId, "paper-to-live", endPerf - startedPerf, opts.now ?? Date.now());
        } else if (rec.state === "waking") {
          pendingWakeStarts.set(surfaceId, { startedAtPerf: startedPerf, fromState: "paper" });
        }
      }

      return rec;
    },

    markSurfaceLive: (surfaceId, now, perfNow) => {
      if (!get().livingPaperEnabled) {
        const rec = noopFallbackBroker.getSurface(surfaceId) ?? null;
        sync();
        return rec;
      }
      const pending = pendingWakeStarts.get(surfaceId);
      const rec = activeLivingPaperBroker.markLive(surfaceId, now);
      sync();
      if (pending && rec && (rec.state === "live" || rec.state === "pinned")) {
        pendingWakeStarts.delete(surfaceId);
        const endPerf = perfNow ?? defaultPerfNow();
        const kind: SurfaceWakeKind =
          pending.fromState === "frozen" ? "frozen-to-live" : "paper-to-live";
        recordWakeMetric(surfaceId, kind, endPerf - pending.startedAtPerf, now ?? Date.now());
      }
      return rec;
    },

    revertBlockedFreeze: (surfaceId, now) => {
      if (!get().livingPaperEnabled) {
        const rec = noopFallbackBroker.getSurface(surfaceId) ?? null;
        sync();
        return rec;
      }
      const rec = activeLivingPaperBroker.revertBlockedFreeze(surfaceId, now);
      sync();
      return rec;
    },

    releaseSurfaceLease: (surfaceId, reason, now) => {
      const broker = get().livingPaperEnabled ? activeLivingPaperBroker : noopFallbackBroker;
      const rec = broker.releaseLease(surfaceId, reason, now);
      sync();
      return rec;
    },

    setPinLive: (surfaceId, pinned, now) => {
      set((s) => {
        if (pinned) {
          if (s.pinnedIds[surfaceId]) return s;
          return { pinnedIds: { ...s.pinnedIds, [surfaceId]: true as const } };
        }
        if (!(surfaceId in s.pinnedIds)) return s;
        const { [surfaceId]: _gone, ...pinnedIds } = s.pinnedIds;
        return { pinnedIds };
      });
      const rec = get().livingPaperEnabled
        ? activeLivingPaperBroker.pin(surfaceId, pinned, now)
        : noopFallbackBroker.pin(surfaceId, pinned, now);
      sync();
      return rec;
    },

    togglePinLive: (surfaceId, now) => {
      const next = !get().pinnedIds[surfaceId];
      get().setPinLive(surfaceId, next, now);
      return next;
    },

    setProjected: (surfaceId, projected, now) => {
      set((s) => {
        if (projected) {
          if (s.projectedIds[surfaceId]) return s;
          return { projectedIds: { ...s.projectedIds, [surfaceId]: true as const } };
        }
        if (!(surfaceId in s.projectedIds)) return s;
        const { [surfaceId]: _gone, ...projectedIds } = s.projectedIds;
        return { projectedIds };
      });
      const rec = activeLivingPaperBroker.setProjected(surfaceId, projected, now);
      sync();
      return rec;
    },

    setGuardReason: (surfaceId, reason, active, now) => {
      const broker = get().livingPaperEnabled ? activeLivingPaperBroker : noopFallbackBroker;
      if (active) {
        broker.acquireLease(surfaceId, reason, { now });
      } else {
        broker.releaseLease(surfaceId, reason, now);
      }
      sync();
    },

    markUnsavedInput: (surfaceId, hasUnsavedInput) => {
      activeLivingPaperBroker.markUnsavedInput(surfaceId, hasUnsavedInput);
      noopFallbackBroker.markUnsavedInput(surfaceId, hasUnsavedInput);
      sync();
    },

    updateSnapshot: (surfaceId, patch) => {
      activeLivingPaperBroker.updateSnapshot(surfaceId, patch);
      noopFallbackBroker.updateSnapshot(surfaceId, patch);
      // A fresh valid protocol URL clears prior redaction; null does not.
      if (patch.snapshotPath && !isInlineDataUrl(patch.snapshotPath)) {
        set((s) => {
          if (!(surfaceId in s.redactedReasons)) return s;
          const { [surfaceId]: _gone, ...redactedReasons } = s.redactedReasons;
          return { redactedReasons };
        });
      }
      sync();
    },

    setRedacted: (surfaceId, reason) => {
      if (reason) {
        // Never keep a stale snapshot picture when a surface is redacted.
        activeLivingPaperBroker.updateSnapshot(surfaceId, { snapshotPath: null, stale: true });
      }
      set((s) => {
        if (!reason) {
          if (!(surfaceId in s.redactedReasons)) return s;
          const { [surfaceId]: _gone, ...redactedReasons } = s.redactedReasons;
          return { redactedReasons };
        }
        if (s.redactedReasons[surfaceId] === reason) return s;
        return { redactedReasons: { ...s.redactedReasons, [surfaceId]: reason } };
      });
      sync();
    },

    demoteToPaper: (surfaceId, snapshotPatch) => {
      if (!get().livingPaperEnabled) return false;
      pendingWakeStarts.delete(surfaceId);
      const ok = activeLivingPaperBroker.demoteToPaper(surfaceId, snapshotPatch);
      if (ok) sync();
      return ok;
    },

    freezeSurface: (surfaceId, now) => {
      if (!get().livingPaperEnabled) return false;
      pendingWakeStarts.delete(surfaceId);
      const ok = activeLivingPaperBroker.freezeSurface(surfaceId, now);
      if (ok) sync();
      return ok;
    },

    reconcile: (now, memory) => {
      if (!get().livingPaperEnabled) return { freeze: [], paper: [] };
      const decision = activeLivingPaperBroker.reconcile(now, memory);
      sync();
      return decision;
    },

    canAnimate: (surfaceId) => {
      const broker = get().livingPaperEnabled ? activeLivingPaperBroker : noopFallbackBroker;
      return broker.canAnimate(surfaceId);
    },

    isSurfaceLeased: (surfaceId) => {
      if (!get().livingPaperEnabled) return true;
      const rec = activeLivingPaperBroker.getSurface(surfaceId);
      if (!rec) return false;
      return rec.state === "live" || rec.state === "pinned" || rec.state === "waking";
    },

    getWakeDiagnostics: () => {
      const s = get();
      return {
        lastWakeLatencyMs: s.lastWakeLatencyMs,
        lastWakeKind: s.lastWakeKind,
        lastFrozenWakeLatencyMs: s.lastFrozenWakeLatencyMs,
        lastPaperWakeLatencyMs: s.lastPaperWakeLatencyMs,
        recentWakes: s.recentWakes,
        withinBudgets: {
          frozen:
            s.lastFrozenWakeLatencyMs === null ||
            s.lastFrozenWakeLatencyMs <= WAKE_BUDGET_FROZEN_MS,
          paper:
            s.lastPaperWakeLatencyMs === null ||
            s.lastPaperWakeLatencyMs <= WAKE_BUDGET_PAPER_MS,
        },
      };
    },

    resetForTests: (opts = {}) => {
      flagHydrationPromise = null;
      pendingWakeStarts.clear();
      runtimeHandles.clear();
      const baseOpts: LivingPaperBrokerOptions = opts.wave2Defaults
        ? {
            ...WAVE2_LIVING_PAPER_BROKER_OPTS,
            ...opts,
            budgetOverrides: {
              ...WAVE2_LIVING_PAPER_BROKER_OPTS.budgetOverrides,
              ...(opts.budgetOverrides ?? {}),
            },
          }
        : {
            budgetOverrides: opts.budgetOverrides ?? {
              maxLive: LIVING_PAPER_MAX_LIVE_PAGES,
              maxFrozen: 2,
            },
            preferFreezeBeforePaper: opts.preferFreezeBeforePaper ?? false,
            idleAutoDemote: opts.idleAutoDemote ?? false,
            adaptiveMemoryScaling: opts.adaptiveMemoryScaling ?? false,
            now: opts.now,
            getMemory: opts.getMemory,
          };
      activeLivingPaperBroker = new LivingPaperLeaseBroker(baseOpts);
      noopFallbackBroker = createNoopSurfaceLeaseBroker({ legacyAlwaysAnimate: true });
      set({
        livingPaperEnabled: opts.enabled ?? DEFAULT_FEATHERWEIGHT_FLAGS.livingPaper,
        surfaces: {},
        pinnedIds: {},
        projectedIds: {},
        redactedReasons: {},
        lastWakeLatencyMs: null,
        lastWakeKind: null,
        lastFrozenWakeLatencyMs: null,
        lastPaperWakeLatencyMs: null,
        recentWakes: [],
      });
    },
  };
});

/** Convenience helper for checking if Living Paper is currently active. */
export function isLivingPaperEnabled(): boolean {
  return useSurfaceLeaseStore.getState().livingPaperEnabled;
}

export function setLivingPaperEnabled(enabled: boolean): void {
  useSurfaceLeaseStore.getState().setLivingPaperEnabled(enabled);
}

export function hydrateLivingPaperFlag(): Promise<boolean> {
  return useSurfaceLeaseStore.getState().hydrateFlag();
}

export function formatSurfaceAge(capturedAt: number | null, now = Date.now()): string {
  if (!capturedAt || !Number.isFinite(capturedAt)) return "Snapshot";
  const sec = Math.max(0, Math.round((now - capturedAt) / 1000));
  if (sec < 60) return "Snapshot · now";
  const min = Math.round(sec / 60);
  if (min < 60) return `Snapshot · ${min}m`;
  const hrs = Math.round(min / 60);
  if (hrs < 24) return `Snapshot · ${hrs}h`;
  return `Snapshot · ${Math.round(hrs / 24)}d`;
}
