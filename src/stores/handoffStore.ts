import { useEffect } from "react";
import { create } from "zustand";
import { isAgentTerminalType } from "../../shared/agent-adapters";
import { isVendorCloudExecution, type CloudVendor, type ExecutionTargetV1, type ObservationV1 } from "../../shared/execution-target";
import { handoffStageIndex } from "../../shared/handoff-contract";
import type {
  BringToMacPreflightReport,
  BringToMacPreflightRequest,
  BringToMacRequest,
  BringToMacResult,
  HandoffPreflightReport,
  HandoffPreflightRequest,
  HandoffRecordV1,
  HandoffStage,
  LeavingDeskCandidate,
  ListRemoteBranchesRequest,
  ListRemoteBranchesResult,
  MoveToCloudRequest,
  MoveToCloudResult,
  OutboxCandidate,
} from "../../shared/handoff-contract";
import { getTranslations } from "../i18n/useT";
import type { ProjectData } from "../types";
import { canOfferCloud } from "./cloudExecutionStore";

/**
 * Moves between this Mac and a vendor's Cloud. Main owns each handoff's
 * record; this is the window's copy, plus which handoff dialog is open, so
 * any surface can open one.
 */

export interface HandoffTargetRef {
  terminalId: string;
  provider: CloudVendor;
  cwd: string;
  title: string;
}

/** A check either comes back with a report or says why it couldn't run. */
export type Checked<T> = { ok: true; report: T } | { ok: false; error: string };

interface HandoffState {
  records: Record<string, HandoffRecordV1>;
  moveTarget: HandoffTargetRef | null;
  bringTarget: HandoffTargetRef | null;
  leavingDeskOpen: boolean;
  hydrate: () => Promise<void>;
  preflightMoveToCloud: (request: HandoffPreflightRequest) => Promise<Checked<HandoffPreflightReport>>;
  startMoveToCloud: (request: MoveToCloudRequest) => Promise<MoveToCloudResult>;
  rollbackHandoff: (handoffId: string) => Promise<{ ok: boolean; record?: HandoffRecordV1; error?: string }>;
  preflightBringToMac: (request: BringToMacPreflightRequest) => Promise<Checked<BringToMacPreflightReport>>;
  listRemoteBranches: (request: ListRemoteBranchesRequest) => Promise<ListRemoteBranchesResult>;
  executeBringToMac: (request: BringToMacRequest) => Promise<BringToMacResult>;
  openMove: (target: HandoffTargetRef) => void;
  closeMove: () => void;
  openBring: (target: HandoffTargetRef) => void;
  closeBring: () => void;
  openLeavingDesk: () => void;
  closeLeavingDesk: () => void;
}

function handoffApi() {
  return typeof window === "undefined" ? undefined : window.feynest?.cloudHandoff;
}

const reasonOf = (error: unknown) => (error instanceof Error ? error.message : String(error));
const unavailable = () => getTranslations().handoff_unavailable;

/** A record never goes back to an older one, whichever way it arrives. */
function withRecords(
  current: Record<string, HandoffRecordV1>,
  incoming: readonly HandoffRecordV1[],
): Record<string, HandoffRecordV1> {
  const next = { ...current };
  for (const record of incoming) {
    const known = next[record.handoffId];
    if (!known || record.updatedAt >= known.updatedAt) next[record.handoffId] = record;
  }
  return next;
}

let hydration: Promise<void> | null = null;
let unsubscribe: (() => void) | null = null;

export const useHandoffStore = create<HandoffState>((set) => {
  const keep = (...records: Array<HandoffRecordV1 | undefined>) =>
    set((s) => ({ records: withRecords(s.records, records.filter((r) => r !== undefined)) }));

  return {
    records: {},
    moveTarget: null,
    bringTarget: null,
    leavingDeskOpen: false,

    hydrate: () => {
      const api = handoffApi();
      if (!api) return Promise.resolve();
      // One subscription and one fetch, however many surfaces ask.
      hydration ??= (async () => {
        try {
          unsubscribe ??= api.onHandoffChanged((record) => keep(record));
          keep(...(await api.listHandoffs()));
        } catch (error) {
          // The next surface to open asks again.
          hydration = null;
          console.warn("[handoff] could not load handoffs:", reasonOf(error));
        }
      })();
      return hydration;
    },

    preflightMoveToCloud: async (request) => {
      const api = handoffApi();
      if (!api) return { ok: false, error: unavailable() };
      try {
        return { ok: true, report: await api.preflightMoveToCloud(request) };
      } catch (error) {
        return { ok: false, error: reasonOf(error) };
      }
    },

    startMoveToCloud: async (request) => {
      const api = handoffApi();
      if (!api) return { ok: false, error: unavailable() };
      try {
        const result = await api.startMoveToCloud(request);
        keep(result.record);
        return result;
      } catch (error) {
        return { ok: false, error: reasonOf(error) };
      }
    },

    rollbackHandoff: async (handoffId) => {
      const api = handoffApi();
      if (!api) return { ok: false, error: unavailable() };
      try {
        const result = await api.rollbackHandoff(handoffId);
        keep(result.record);
        return result;
      } catch (error) {
        return { ok: false, error: reasonOf(error) };
      }
    },

    preflightBringToMac: async (request) => {
      const api = handoffApi();
      if (!api) return { ok: false, error: unavailable() };
      try {
        return { ok: true, report: await api.preflightBringToMac(request) };
      } catch (error) {
        return { ok: false, error: reasonOf(error) };
      }
    },

    listRemoteBranches: async (request) => {
      const api = handoffApi();
      if (!api?.listRemoteBranches) {
        return { ok: false, defaultBranch: null, remoteUrl: null, branches: [], error: unavailable() };
      }
      try {
        return await api.listRemoteBranches(request);
      } catch (error) {
        return { ok: false, defaultBranch: null, remoteUrl: null, branches: [], error: reasonOf(error) };
      }
    },

    executeBringToMac: async (request) => {
      const api = handoffApi();
      if (!api) return { ok: false, importedArtifacts: [], error: unavailable() };
      try {
        return await api.executeBringToMac(request);
      } catch (error) {
        return { ok: false, importedArtifacts: [], error: reasonOf(error) };
      }
    },

    openMove: (moveTarget) => set({ moveTarget }),
    closeMove: () => set({ moveTarget: null }),
    openBring: (bringTarget) => set({ bringTarget }),
    closeBring: () => set({ bringTarget: null }),
    openLeavingDesk: () => set({ leavingDeskOpen: true }),
    closeLeavingDesk: () => set({ leavingDeskOpen: false }),
  };
});

/** For tests: forget the subscription, the records and any open dialog. */
export function resetHandoffStore(): void {
  unsubscribe?.();
  unsubscribe = null;
  hydration = null;
  useHandoffStore.setState({ records: {}, moveTarget: null, bringTarget: null, leavingDeskOpen: false });
}

/** Loads the handoffs once a surface that shows them is open. */
export function useHandoffHydration(): void {
  useEffect(() => {
    void useHandoffStore.getState().hydrate();
  }, []);
}

/** Only a vendor's own agent, running here, can move to that vendor's Cloud. */
export function canMoveToCloud(opts: {
  type: string | null | undefined;
  inCloud?: boolean;
  hasCustomAgent?: boolean;
  hasProfile?: boolean;
}): boolean {
  return !opts.inCloud && canOfferCloud(opts);
}

/** The handoff under way for a terminal, from either end, or null. */
export function activeHandoffFor(
  records: Record<string, HandoffRecordV1>,
  terminalId: string,
): HandoffRecordV1 | null {
  let latest: HandoffRecordV1 | null = null;
  for (const record of Object.values(records)) {
    if (record.status !== "active") continue;
    // A finished import rests here: nothing is under way any more.
    if (record.direction === "cloud_to_local" && record.stage === "pushed") continue;
    if (record.sourceTerminalId !== terminalId && record.targetTerminalId !== terminalId) continue;
    if (!latest || record.updatedAt > latest.updatedAt) latest = record;
  }
  return latest;
}

export function useActiveHandoff(terminalId: string): HandoffRecordV1 | null {
  return useHandoffStore((s) => activeHandoffFor(s.records, terminalId));
}

/** A move can be taken back until its launch begins; after that main refuses. */
export function canRollBack(record: HandoffRecordV1 | null): record is HandoffRecordV1 {
  return record?.status === "active" && handoffStageIndex(record.stage) < handoffStageIndex("launching");
}

export type LeavingDeskReason = "in_cloud" | "other_agent" | "shell" | "custom_setup";

/** One row of the leaving desk list. Agents no Cloud takes are listed too, so `provider` can be null. */
export interface LeavingDeskRow extends Omit<LeavingDeskCandidate, "provider" | "reason"> {
  type: string;
  provider: CloudVendor | null;
  reason?: LeavingDeskReason;
  projectName?: string;
  worktreeName?: string;
  isManager?: boolean;
  cloudState?: ObservationV1["remoteState"];
  cloudSessionId?: string;
  cloudUrl?: string;
}

export function buildLeavingDeskCandidates(
  projects: readonly ProjectData[],
  executions: Readonly<Record<string, ExecutionTargetV1>>,
  busyIds: ReadonlySet<string>,
  managerTerminalId?: string | null,
): LeavingDeskRow[] {
  const rows: LeavingDeskRow[] = [];
  for (const project of projects) {
    for (const worktree of project.worktrees) {
      for (const terminal of worktree.terminals) {
        // A view of another agent's job, not something running by itself.
        if (terminal.jobSource) continue;
        const execution = executions[terminal.id] ?? terminal.execution;
        const inCloud = isVendorCloudExecution(execution);
        const custom = !!terminal.customAgentId || !!terminal.profileId;
        const eligible = canMoveToCloud({
          type: terminal.type,
          inCloud,
          hasCustomAgent: !!terminal.customAgentId,
          hasProfile: !!terminal.profileId,
        });
        const vendor =
          inCloud && execution.location.kind === "vendor_cloud"
            ? execution.location.provider
            : canOfferCloud({ type: terminal.type })
              ? (terminal.type as CloudVendor)
              : null;
        const reason: LeavingDeskReason | undefined = eligible
          ? undefined
          : inCloud
            ? "in_cloud"
            : custom
              ? "custom_setup"
              : isAgentTerminalType(terminal.type)
                ? "other_agent"
                : "shell";
        rows.push({
          terminalId: terminal.id,
          title: terminal.customTitle || terminal.title,
          type: terminal.type,
          provider: vendor,
          cwd: worktree.path,
          busy: busyIds.has(terminal.id),
          eligible,
          projectName: project.name,
          worktreeName: worktree.name,
          ...(managerTerminalId && terminal.id === managerTerminalId ? { isManager: true } : {}),
          ...(inCloud && execution.location.kind === "vendor_cloud"
            ? {
                cloudState: execution.observation.remoteState,
                ...(execution.location.cloudSessionId ? { cloudSessionId: execution.location.cloudSessionId } : {}),
                ...(execution.location.cloudUrl ? { cloudUrl: execution.location.cloudUrl } : {}),
              }
            : {}),
          ...(reason ? { reason } : {}),
        });
      }
    }
  }
  return rows;
}

/** What a stage is called where the person reads it. */
export function formatHandoffStage(stage: HandoffStage): string {
  const t = getTranslations();
  const labels: Record<HandoffStage, string> = {
    preflight: t.handoff_stage_preflight,
    quiescing: t.handoff_stage_quiescing,
    snapshotted: t.handoff_stage_snapshotted,
    pushed: t.handoff_stage_pushed,
    launching: t.handoff_stage_launching,
    verified: t.handoff_stage_verified,
    committed: t.handoff_stage_committed,
  };
  return labels[stage];
}

/** Whether something picked would replace a local artifact nobody has agreed to replace. */
export function hasUnconfirmedArtifactOverwrites(
  outbox: readonly OutboxCandidate[],
  selectedSlugs: readonly string[],
  overwriteSlugs: readonly string[],
): boolean {
  return outbox.some(
    (item) => item.existsLocally && selectedSlugs.includes(item.slug) && !overwriteSlugs.includes(item.slug),
  );
}
