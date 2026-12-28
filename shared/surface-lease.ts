/**
 * Contract 2 — Living Paper Surface Lease Broker (Track T6 → Track T8).
 *
 * Canonical spec: docs/research/2026-12-29-featherweight-feynest-architecture.md
 * (Sections 2.D, 4.3).
 *
 * Replaces the two separate, non-cooperating page limits in
 * `src/stores/browserDiscardStore.ts` (6 browsers) and
 * `src/artifacts/livePages.ts` (6 artifacts) with ONE unified surface lease
 * broker contract covering both `browser` and `artifact` tiles:
 *
 * 1. Paper by default: tiles keep their URL/record, scroll position, and a
 *    sharp snapshot picture (`SurfaceSnapshotMeta`).
 * 2. One shared budget: browsers and artifacts draw from a single memory-aware
 *    live pool (`DEFAULT_UNIFIED_SURFACE_LIVE_BUDGET = 4`, scaled down on
 *    low-RAM Macs or memory pressure).
 * 3. Freeze first, discard/paper second: never evict a surface with unsaved
 *    form input or protected lease reasons (`media_playing`, `download`,
 *    `auth_flow`, `unsaved_form`, `pinned`, `agent_active`).
 * 4. Stillness by default: T8 calls `canAnimate(surfaceId)` so only actively
 *    leased, non-headless surfaces animate — targeting the dominant WindowServer
 *    GPU/compositor cost directly.
 */

export type SurfaceKind = "browser" | "artifact";

export type SurfaceLifecycleState =
  | "paper"
  | "waking"
  | "live"
  | "frozen"
  | "pinned";

export type SurfaceLeaseReason =
  | "hover"
  | "focus"
  | "agent_active"
  | "media_playing"
  | "download"
  | "auth_flow"
  | "unsaved_form"
  | "pinned";

/**
 * Lease reasons that must stay live regardless of budget pressure
 * (Section 2.D: audio/video calls, downloads, unsaved forms, sign-ins in
 * progress, pinned tiles, and active agent sessions).
 */
export const PROTECTED_SURFACE_LEASE_REASONS: readonly SurfaceLeaseReason[] = Object.freeze([
  "media_playing",
  "download",
  "auth_flow",
  "unsaved_form",
  "pinned",
  "agent_active",
]);

const PROTECTED_REASON_SET: ReadonlySet<SurfaceLeaseReason> = new Set(
  PROTECTED_SURFACE_LEASE_REASONS,
);

/** Unified live-page cap across BOTH browser and artifact tiles under normal memory. */
export const DEFAULT_UNIFIED_SURFACE_LIVE_BUDGET = 4;
/** Maximum frozen pages kept warm in memory before demoting oldest to paper snapshots. */
export const DEFAULT_UNIFIED_SURFACE_FROZEN_BUDGET = 6;
/** Idle duration (ms) before an unleased live surface becomes eligible to freeze. */
export const DEFAULT_SURFACE_IDLE_FREEZE_MS = 60_000;
/** Idle duration (ms) before a frozen surface becomes eligible to discard to paper. */
export const DEFAULT_SURFACE_IDLE_PAPER_MS = 5 * 60_000;

/** Matches existing `browserMemoryPolicy` thresholds in `src/stores/browserDiscardStore.ts`. */
export const SURFACE_LOW_RAM_THRESHOLD_BYTES = 8 * 1024 ** 3;
export const SURFACE_CRITICAL_AVAILABLE_RATIO = 0.12;

export interface SurfaceSnapshotMeta {
  /** Absolute or scheme path to the persisted PNG/WebP snapshot image, or null if not yet captured. */
  snapshotPath: string | null;
  /** Timestamp (ms since epoch) of the most recent snapshot capture, or null if never captured. */
  capturedAt: number | null;
  scrollX: number;
  scrollY: number;
  /** True when the tile state changed since `capturedAt` so UI can indicate staleness quietly. */
  stale: boolean;
  width?: number;
  height?: number;
  url?: string;
}

export interface SurfaceLeaseRecord {
  surfaceId: string;
  kind: SurfaceKind;
  workdeskId: string;
  state: SurfaceLifecycleState;
  reasons: readonly SurfaceLeaseReason[];
  snapshot: SurfaceSnapshotMeta;
  /** Timestamp (ms) when the current live/pinned lease was acquired, or null when not leased. */
  leasedAt: number | null;
  /** Timestamp (ms) of the last user/agent interaction for LRU eviction ordering. */
  lastInteractedAt: number;
  /**
   * True when an agent is driving the surface off-screen/undrawn (Section 2.D #4:
   * "Agents don't need pixels. An agent's page can be live but not drawn, and
   * its tile refreshes its picture about once a second.").
   */
  headless: boolean;
  /** Explicit flag for dirty form input; prevents discarding to `paper`. */
  hasUnsavedInput: boolean;
}

export interface SurfaceMemorySample {
  totalBytes: number;
  availableBytes: number;
}

export type SurfaceMemoryPressure = "normal" | "low_ram" | "critical";

export interface SurfaceBudgetPolicy {
  maxLive: number;
  maxFrozen: number;
  idleFreezeMs: number;
  idlePaperMs: number;
  pressureLevel: SurfaceMemoryPressure;
}

export interface SurfaceEvictionDecision {
  /** Live surfaces to freeze first (preserving DOM/form state). */
  freeze: string[];
  /** Frozen (or discardable live) surfaces to demote to `paper` snapshots. */
  paper: string[];
}

export interface RegisterSurfaceInput {
  surfaceId: string;
  kind: SurfaceKind;
  workdeskId: string;
  initialState?: SurfaceLifecycleState;
  snapshot?: Partial<SurfaceSnapshotMeta>;
  now?: number;
}

export interface AcquireSurfaceLeaseOptions {
  /** Run live without painting pixels on the canvas (for background agent driving). */
  headless?: boolean;
  now?: number;
}

export interface SurfaceLeaseFilter {
  kind?: SurfaceKind;
  workdeskId?: string;
  state?: SurfaceLifecycleState;
}

/**
 * Unified Living Paper lease broker interface implemented by Track T6 and
 * consumed by Track T8 ("Stillness by default") and canvas/workdesk surfaces.
 */
export interface SurfaceLeaseBroker {
  register(input: RegisterSurfaceInput): () => void;
  acquireLease(
    surfaceId: string,
    reason: SurfaceLeaseReason,
    opts?: AcquireSurfaceLeaseOptions,
  ): SurfaceLeaseRecord | null;
  releaseLease(
    surfaceId: string,
    reason: SurfaceLeaseReason,
    now?: number,
  ): SurfaceLeaseRecord | null;
  pin(surfaceId: string, pinned: boolean, now?: number): SurfaceLeaseRecord | null;
  markUnsavedInput(surfaceId: string, hasUnsavedInput: boolean): void;
  updateSnapshot(surfaceId: string, patch: Partial<SurfaceSnapshotMeta>): void;
  markStale(surfaceId: string, stale?: boolean): void;
  getSurface(surfaceId: string): SurfaceLeaseRecord | undefined;
  listSurfaces(filter?: SurfaceLeaseFilter): SurfaceLeaseRecord[];
  getBudget(memory?: SurfaceMemorySample): SurfaceBudgetPolicy;
  reconcile(now?: number, memory?: SurfaceMemorySample): SurfaceEvictionDecision;
  /**
   * T8 stillness-by-default hook: returns true ONLY when the tile is permitted
   * to run continuous animations / GPU-composited motion.
   */
  canAnimate(surfaceId: string): boolean;
  subscribe(listener: () => void): () => void;
}

export function createDefaultSurfaceSnapshot(
  patch: Partial<SurfaceSnapshotMeta> = {},
): SurfaceSnapshotMeta {
  return {
    snapshotPath: patch.snapshotPath ?? null,
    capturedAt: patch.capturedAt ?? null,
    scrollX: patch.scrollX ?? 0,
    scrollY: patch.scrollY ?? 0,
    stale: patch.stale ?? false,
    ...(patch.width !== undefined ? { width: patch.width } : {}),
    ...(patch.height !== undefined ? { height: patch.height } : {}),
    ...(patch.url !== undefined ? { url: patch.url } : {}),
  };
}

/**
 * Computes the unified browser + artifact budget policy given current host
 * memory telemetry. Scales down smoothly on <=8 GB Macs and under <12%
 * available RAM pressure.
 */
export function computeSurfaceBudgetPolicy(
  memory?: SurfaceMemorySample,
  overrides: Partial<Omit<SurfaceBudgetPolicy, "pressureLevel">> = {},
): SurfaceBudgetPolicy {
  const validMemory =
    !!memory &&
    Number.isFinite(memory.totalBytes) &&
    Number.isFinite(memory.availableBytes) &&
    memory.totalBytes > 0;
  const critical =
    validMemory &&
    memory.availableBytes / memory.totalBytes < SURFACE_CRITICAL_AVAILABLE_RATIO;
  const lowRam =
    validMemory && memory.totalBytes <= SURFACE_LOW_RAM_THRESHOLD_BYTES;

  const pressureLevel: SurfaceMemoryPressure = critical
    ? "critical"
    : lowRam
      ? "low_ram"
      : "normal";

  const base: SurfaceBudgetPolicy = critical
    ? {
        maxLive: 2,
        maxFrozen: 2,
        idleFreezeMs: 15_000,
        idlePaperMs: 30_000,
        pressureLevel,
      }
    : lowRam
      ? {
          maxLive: 3,
          maxFrozen: 4,
          idleFreezeMs: 30_000,
          idlePaperMs: 120_000,
          pressureLevel,
        }
      : {
          maxLive: DEFAULT_UNIFIED_SURFACE_LIVE_BUDGET,
          maxFrozen: DEFAULT_UNIFIED_SURFACE_FROZEN_BUDGET,
          idleFreezeMs: DEFAULT_SURFACE_IDLE_FREEZE_MS,
          idlePaperMs: DEFAULT_SURFACE_IDLE_PAPER_MS,
          pressureLevel,
        };

  return {
    ...base,
    ...(overrides.maxLive !== undefined ? { maxLive: Math.max(1, Math.floor(overrides.maxLive)) } : {}),
    ...(overrides.maxFrozen !== undefined ? { maxFrozen: Math.max(0, Math.floor(overrides.maxFrozen)) } : {}),
    ...(overrides.idleFreezeMs !== undefined ? { idleFreezeMs: Math.max(0, overrides.idleFreezeMs) } : {}),
    ...(overrides.idlePaperMs !== undefined ? { idlePaperMs: Math.max(0, overrides.idlePaperMs) } : {}),
  };
}

/**
 * True when a surface must NOT be discarded to `paper` because doing so would
 * drop active media, downloads, sign-in state, unsaved form input, a pinned
 * tile, or an active agent session.
 */
export function isSurfaceProtectedFromDiscard(
  record: Pick<SurfaceLeaseRecord, "state" | "reasons" | "hasUnsavedInput">,
): boolean {
  if (record.state === "pinned") return true;
  if (record.hasUnsavedInput) return true;
  return record.reasons.some((reason) => PROTECTED_REASON_SET.has(reason));
}

/**
 * Stillness-by-default predicate for T8 (`src/canvas/**`, `src/workdesk/**`).
 *
 * A surface may animate ONLY when:
 * - it is registered,
 * - it is NOT running in headless agent mode (no painted pixels),
 * - its lifecycle state is `"live"` or `"pinned"`, and
 * - it holds at least one active lease reason (or is `"pinned"`).
 *
 * `"paper"`, `"waking"`, and `"frozen"` surfaces NEVER animate.
 */
export function canSurfaceAnimate(
  record: Pick<SurfaceLeaseRecord, "state" | "reasons" | "headless"> | undefined,
): boolean {
  if (!record) return false;
  if (record.headless) return false;
  if (record.state === "pinned") return true;
  if (record.state !== "live") return false;
  return record.reasons.length > 0;
}

/**
 * Pure eviction planner for T6's broker: enforces one unified live budget
 * across browsers and artifacts, preferring **freeze first, paper second**,
 * ordered by oldest `lastInteractedAt`, and respecting all protection
 * invariants.
 */
export function selectSurfaceEvictions(
  records: readonly SurfaceLeaseRecord[],
  policy: SurfaceBudgetPolicy,
  now: number,
): SurfaceEvictionDecision {
  const activeLive = records.filter(
    (r) => r.state === "live" || r.state === "pinned",
  );
  const frozen = records.filter((r) => r.state === "frozen");

  const freeze: string[] = [];
  const liveExcess = activeLive.length - policy.maxLive;
  if (liveExcess > 0) {
    const freezeEligible = activeLive
      .filter(
        (r) =>
          r.state === "live" &&
          r.reasons.length === 0 &&
          !isSurfaceProtectedFromDiscard(r) &&
          now - r.lastInteractedAt >= policy.idleFreezeMs,
      )
      .sort((a, b) => a.lastInteractedAt - b.lastInteractedAt);
    for (const candidate of freezeEligible.slice(0, liveExcess)) {
      freeze.push(candidate.surfaceId);
    }
  }

  const paper: string[] = [];
  const projectedFrozenCount = frozen.length + freeze.length;
  const frozenExcess = projectedFrozenCount - policy.maxFrozen;
  const paperEligible = frozen
    .filter(
      (r) =>
        !isSurfaceProtectedFromDiscard(r) &&
        now - r.lastInteractedAt >= policy.idlePaperMs,
    )
    .sort((a, b) => a.lastInteractedAt - b.lastInteractedAt);

  if (frozenExcess > 0) {
    for (const candidate of paperEligible.slice(0, frozenExcess)) {
      paper.push(candidate.surfaceId);
    }
  } else {
    // Even within `maxFrozen`, demote deeply idle frozen surfaces once past `idlePaperMs`
    // only when memory pressure is elevated.
    if (policy.pressureLevel !== "normal") {
      for (const candidate of paperEligible) {
        paper.push(candidate.surfaceId);
      }
    }
  }

  return { freeze, paper };
}

/**
 * Safe fallback broker used when `livingPaper` feature flag is `false`
 * (Wave 0 & rollback). Tracks registrations in memory without evicting pages,
 * and allows legacy animation behavior when `legacyAlwaysAnimate` is true.
 */
export function createNoopSurfaceLeaseBroker(
  options: { legacyAlwaysAnimate?: boolean } = {},
): SurfaceLeaseBroker {
  const legacyAlwaysAnimate = options.legacyAlwaysAnimate ?? true;
  const records = new Map<string, SurfaceLeaseRecord>();
  const listeners = new Set<() => void>();
  const notify = () => {
    for (const fn of [...listeners]) fn();
  };

  return {
    register(input) {
      const now = input.now ?? Date.now();
      records.set(input.surfaceId, {
        surfaceId: input.surfaceId,
        kind: input.kind,
        workdeskId: input.workdeskId,
        state: input.initialState ?? "live",
        reasons: [],
        snapshot: createDefaultSurfaceSnapshot(input.snapshot),
        leasedAt: now,
        lastInteractedAt: now,
        headless: false,
        hasUnsavedInput: false,
      });
      notify();
      return () => {
        if (records.delete(input.surfaceId)) notify();
      };
    },
    acquireLease(surfaceId, reason, opts) {
      const rec = records.get(surfaceId);
      if (!rec) return null;
      const now = opts?.now ?? Date.now();
      const reasons = rec.reasons.includes(reason)
        ? rec.reasons
        : [...rec.reasons, reason];
      const next: SurfaceLeaseRecord = {
        ...rec,
        state: reason === "pinned" ? "pinned" : "live",
        reasons,
        leasedAt: rec.leasedAt ?? now,
        lastInteractedAt: now,
        headless: opts?.headless ?? rec.headless,
      };
      records.set(surfaceId, next);
      notify();
      return next;
    },
    releaseLease(surfaceId, reason, now = Date.now()) {
      const rec = records.get(surfaceId);
      if (!rec) return null;
      const reasons = rec.reasons.filter((r) => r !== reason);
      const next: SurfaceLeaseRecord = {
        ...rec,
        state: reasons.includes("pinned") ? "pinned" : rec.state === "pinned" ? "live" : rec.state,
        reasons,
        lastInteractedAt: now,
      };
      records.set(surfaceId, next);
      notify();
      return next;
    },
    pin(surfaceId, pinned, now = Date.now()) {
      return pinned
        ? this.acquireLease(surfaceId, "pinned", { now })
        : this.releaseLease(surfaceId, "pinned", now);
    },
    markUnsavedInput(surfaceId, hasUnsavedInput) {
      const rec = records.get(surfaceId);
      if (!rec || rec.hasUnsavedInput === hasUnsavedInput) return;
      records.set(surfaceId, { ...rec, hasUnsavedInput });
      notify();
    },
    updateSnapshot(surfaceId, patch) {
      const rec = records.get(surfaceId);
      if (!rec) return;
      records.set(surfaceId, {
        ...rec,
        snapshot: { ...rec.snapshot, ...patch },
      });
      notify();
    },
    markStale(surfaceId, stale = true) {
      const rec = records.get(surfaceId);
      if (!rec || rec.snapshot.stale === stale) return;
      records.set(surfaceId, {
        ...rec,
        snapshot: { ...rec.snapshot, stale },
      });
      notify();
    },
    getSurface: (surfaceId) => records.get(surfaceId),
    listSurfaces(filter) {
      const out: SurfaceLeaseRecord[] = [];
      for (const rec of records.values()) {
        if (filter?.kind && rec.kind !== filter.kind) continue;
        if (filter?.workdeskId && rec.workdeskId !== filter.workdeskId) continue;
        if (filter?.state && rec.state !== filter.state) continue;
        out.push(rec);
      }
      return out;
    },
    getBudget: (memory) => computeSurfaceBudgetPolicy(memory),
    reconcile: () => ({ freeze: [], paper: [] }),
    canAnimate: (surfaceId) =>
      legacyAlwaysAnimate ? true : canSurfaceAnimate(records.get(surfaceId)),
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}
