/**
 * Phase 3 Proof Lens store ("circle a promise", §4.2).
 *
 * Uses the shared `VisualMark` contract (`shared/mark.ts`).
 * Three states:
 *   - `open`: circled promise waiting for proof
 *   - `shown`: before/after evidence attached, waiting for human review
 *   - `kept`: accepted by the human
 *
 * Rules enforced here:
 *   1. Only a human can close a visual promise (`acceptPromise(id, "human")`).
 *      An agent or passing machine check can attach evidence (`shown`), never
 *      transition to `kept`.
 *   2. Whenever the worktree's diff fingerprint changes, any `shown` or `kept`
 *      promise automatically reopens to `open`.
 */

import { create } from "zustand";
import type { VisualMark } from "../../shared/mark";

const STORAGE_KEY = "feynest.proofLens.v1";

export type ProofPromiseState = "open" | "shown" | "kept";

export interface ProofMachineCheck {
  command: string;
  passed: boolean;
  outputTail?: string;
  checkedAt: number;
}

export interface ProofEvidence {
  id: string;
  capturedAt: number;
  viewportWidth: number;
  beforeImageUrl?: string | null;
  afterImageUrl?: string | null;
  diffFingerprint: string;
  machineCheck?: ProofMachineCheck | null;
  submittedBy: "agent" | "human";
}

export interface ProofPromise {
  id: string;
  worktreePath: string;
  surfaceId: string;
  surfaceLabel: string;
  viewportWidth: number;
  mark: VisualMark;
  statement: string;
  state: ProofPromiseState;
  diffFingerprint: string;
  evidence: ProofEvidence | null;
  reopenedReason: string | null;
  createdAt: number;
  updatedAt: number;
  keptAt: number | null;
  keptBy: "human" | null;
}

export interface CreateProofPromiseInput {
  worktreePath: string;
  surfaceId: string;
  surfaceLabel: string;
  viewportWidth: number;
  mark: VisualMark;
  statement: string;
  diffFingerprint: string;
  createdAt?: number;
}

export interface AttachProofEvidenceInput {
  viewportWidth: number;
  beforeImageUrl?: string | null;
  afterImageUrl?: string | null;
  diffFingerprint: string;
  machineCheck?: ProofMachineCheck | null;
  submittedBy?: "agent" | "human";
  capturedAt?: number;
}

export type AcceptProofResult =
  | { ok: true; promise: ProofPromise }
  | { ok: false; error: string };

function getStorage(): Pick<Storage, "getItem" | "setItem" | "removeItem"> | null {
  try {
    return (globalThis as { localStorage?: Storage }).localStorage ?? null;
  } catch {
    return null;
  }
}

function loadPromises(): Record<string, ProofPromise> {
  try {
    const raw = getStorage()?.getItem(STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    const out: Record<string, ProofPromise> = {};
    for (const [id, value] of Object.entries(parsed as Record<string, unknown>)) {
      if (!value || typeof value !== "object") continue;
      const v = value as Partial<ProofPromise>;
      if (
        typeof v.id === "string" &&
        typeof v.worktreePath === "string" &&
        typeof v.statement === "string" &&
        (v.state === "open" || v.state === "shown" || v.state === "kept") &&
        v.mark &&
        typeof v.mark === "object"
      ) {
        out[id] = v as ProofPromise;
      }
    }
    return out;
  } catch {
    return {};
  }
}

function savePromises(promises: Record<string, ProofPromise>): void {
  try {
    getStorage()?.setItem(STORAGE_KEY, JSON.stringify(promises));
  } catch {
    // Ignore storage quota / restricted env.
  }
}

let idCounter = 0;

function nextId(prefix: string): string {
  idCounter += 1;
  return `${prefix}_${Date.now().toString(36)}_${idCounter.toString(36)}`;
}

interface ProofLensStoreState {
  promisesById: Record<string, ProofPromise>;
  createPromise: (input: CreateProofPromiseInput) => ProofPromise;
  attachEvidence: (
    id: string,
    input: AttachProofEvidenceInput,
  ) => ProofPromise | null;
  acceptPromise: (id: string, actor: "human" | "agent") => AcceptProofResult;
  reopenPromise: (id: string, reason?: string) => ProofPromise | null;
  /**
   * Reopens any `shown` or `kept` promise in `worktreePath` whose recorded
   * `diffFingerprint` differs from `currentDiffFingerprint`.
   */
  syncDiffFingerprint: (
    worktreePath: string,
    currentDiffFingerprint: string,
  ) => string[];
  removePromise: (id: string) => void;
  resetForTesting: () => void;
}

export const useProofLensStore = create<ProofLensStoreState>((set, get) => ({
  promisesById: loadPromises(),

  createPromise: (input) => {
    const now = input.createdAt ?? Date.now();
    const promise: ProofPromise = {
      id: nextId("pl"),
      worktreePath: input.worktreePath,
      surfaceId: input.surfaceId,
      surfaceLabel: input.surfaceLabel,
      viewportWidth: input.viewportWidth,
      mark: input.mark,
      statement: input.statement.trim(),
      state: "open",
      diffFingerprint: input.diffFingerprint,
      evidence: null,
      reopenedReason: null,
      createdAt: now,
      updatedAt: now,
      keptAt: null,
      keptBy: null,
    };
    set((state) => {
      const next = { ...state.promisesById, [promise.id]: promise };
      savePromises(next);
      return { promisesById: next };
    });
    return promise;
  },

  attachEvidence: (id, input) => {
    const existing = get().promisesById[id];
    if (!existing) return null;
    const capturedAt = input.capturedAt ?? Date.now();
    const evidence: ProofEvidence = {
      id: nextId("pe"),
      capturedAt,
      viewportWidth: input.viewportWidth,
      beforeImageUrl: input.beforeImageUrl ?? null,
      afterImageUrl: input.afterImageUrl ?? null,
      diffFingerprint: input.diffFingerprint,
      machineCheck: input.machineCheck ?? null,
      submittedBy: input.submittedBy ?? "agent",
    };
    // Even if a machineCheck passed, a visual promise moves only to "shown"
    // until the human inspects and accepts it.
    const updated: ProofPromise = {
      ...existing,
      state: "shown",
      diffFingerprint: input.diffFingerprint,
      evidence,
      reopenedReason: null,
      updatedAt: capturedAt,
      keptAt: null,
      keptBy: null,
    };
    set((state) => {
      const next = { ...state.promisesById, [id]: updated };
      savePromises(next);
      return { promisesById: next };
    });
    return updated;
  },

  acceptPromise: (id, actor) => {
    const existing = get().promisesById[id];
    if (!existing) {
      return { ok: false, error: "Proof promise not found." };
    }
    if (actor !== "human") {
      return {
        ok: false,
        error: "Only a human can close a visual promise.",
      };
    }
    if (existing.state !== "shown" || !existing.evidence) {
      return {
        ok: false,
        error: "Attach visual evidence before keeping this promise.",
      };
    }
    const now = Date.now();
    const updated: ProofPromise = {
      ...existing,
      state: "kept",
      reopenedReason: null,
      updatedAt: now,
      keptAt: now,
      keptBy: "human",
    };
    set((state) => {
      const next = { ...state.promisesById, [id]: updated };
      savePromises(next);
      return { promisesById: next };
    });
    return { ok: true, promise: updated };
  },

  reopenPromise: (id, reason = "Reopened for another check") => {
    const existing = get().promisesById[id];
    if (!existing) return null;
    const now = Date.now();
    const updated: ProofPromise = {
      ...existing,
      state: "open",
      reopenedReason: reason,
      updatedAt: now,
      keptAt: null,
      keptBy: null,
    };
    set((state) => {
      const next = { ...state.promisesById, [id]: updated };
      savePromises(next);
      return { promisesById: next };
    });
    return updated;
  },

  syncDiffFingerprint: (worktreePath, currentDiffFingerprint) => {
    const current = get().promisesById;
    const reopenedIds: string[] = [];
    const now = Date.now();
    let changed = false;
    const next: Record<string, ProofPromise> = { ...current };

    for (const [id, promise] of Object.entries(current)) {
      if (promise.worktreePath !== worktreePath) continue;
      if (promise.state === "open") continue;
      if (promise.diffFingerprint === currentDiffFingerprint) continue;

      changed = true;
      reopenedIds.push(id);
      next[id] = {
        ...promise,
        state: "open",
        diffFingerprint: currentDiffFingerprint,
        reopenedReason: "Code changed since evidence was captured",
        updatedAt: now,
        keptAt: null,
        keptBy: null,
      };
    }

    if (changed) {
      savePromises(next);
      set({ promisesById: next });
    }
    return reopenedIds;
  },

  removePromise: (id) => {
    set((state) => {
      if (!(id in state.promisesById)) return state;
      const next = { ...state.promisesById };
      delete next[id];
      savePromises(next);
      return { promisesById: next };
    });
  },

  resetForTesting: () => {
    try {
      getStorage()?.removeItem(STORAGE_KEY);
    } catch {
      // Ignore storage errors in tests.
    }
    set({ promisesById: {} });
  },
}));
