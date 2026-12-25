import { useEffect, useMemo } from "react";
import { create } from "zustand";
import {
  defaultCapabilitiesFor,
  type AgentCapabilitySnapshot,
} from "../../shared/agent-capabilities";
import {
  createInitialCloudExecution,
  formatObservationStatus,
  getAllVendorCloudProfiles,
  getVendorCloudProfile,
  isAllowedVendorCloudUrl,
  isVendorCloudExecution,
  supportsVendorCloud,
  type CloudFollowUpResult,
  type CloudLaunchRequest,
  type CloudTeleportResult,
  type CloudVendor,
  type ExecutionTargetV1,
  type VendorCloudProfile,
} from "../../shared/execution-target";
import { useProjectStore } from "./projectStore";

/**
 * Where each Cloud session runs and what was last heard from it. Main owns
 * the record; this is the window's copy, kept current by onExecutionChanged.
 */

/** What the person can fill in before a Cloud launch; blank means the vendor's default. */
export type CloudLaunchInput = Pick<
  CloudLaunchRequest,
  "environmentId" | "projectRef" | "useLocalBundle" | "prompt" | "model" | "effort" | "mode"
>;

export interface ClaudeCloudFollowUpEntry {
  id: string;
  text: string;
  at: number;
}

type Profiles = Record<CloudVendor, VendorCloudProfile>;

interface CloudExecutionState {
  executions: Record<string, ExecutionTargetV1>;
  profiles: Profiles;
  /** Shared live-discovered capabilities by agent key ("claude", "codex", "antigravity", "opencode", "custom:<id>"). */
  capabilities: Record<string, AgentCapabilitySnapshot>;
  /** Initial prompt submitted when creating a Claude Cloud session (in-memory for timeline). */
  initialPrompts: Record<string, string>;
  /** Follow-up messages queued for a Claude Cloud session in this window. */
  claudeFollowUps: Record<string, ClaudeCloudFollowUpEntry[]>;
  /** Per-terminal toggle to peek at the raw launch terminal log after Claude Cloud links. */
  showTerminalLog: Record<string, boolean>;
  /** When a Claude follow-up was last accepted, by terminal. Queued is all we know of it. */
  queuedAt: Record<string, number>;
  hydrate: () => Promise<void>;
  registerExecution: (terminalId: string, req: CloudLaunchRequest) => Promise<ExecutionTargetV1>;
  sendClaudeFollowUp: (terminalId: string, text: string) => Promise<CloudFollowUpResult>;
  setShowTerminalLog: (terminalId: string, show: boolean) => void;
  teleportClaude: (terminalId: string, cwd: string) => Promise<CloudTeleportResult>;
  openVendorUrl: (url: string) => Promise<{ ok: boolean; error?: string }>;
  getForTerminal: (terminalId: string) => ExecutionTargetV1 | null;
}

const UNAVAILABLE = "Cloud sessions are unavailable in this window.";

export function cloudApi() {
  return typeof window === "undefined" ? undefined : window.feynest?.cloud;
}

const reasonOf = (error: unknown) => (error instanceof Error ? error.message : String(error));

let hydration: Promise<void> | null = null;
let unsubscribe: (() => void) | null = null;
let unsubscribeCaps: (() => void) | null = null;
/** Heard while the list was being fetched, so newer than what the list says. */
let heardWhileListing: Record<string, ExecutionTargetV1> | null = null;

export const useCloudExecutionStore = create<CloudExecutionState>((set, get) => ({
  executions: {},
  profiles: getAllVendorCloudProfiles(),
  capabilities: {},
  initialPrompts: {},
  claudeFollowUps: {},
  showTerminalLog: {},
  queuedAt: {},

  hydrate: () => {
    const api = cloudApi();
    if (!api) return Promise.resolve();
    // One subscription and one fetch, however many surfaces ask.
    hydration ??= (async () => {
      heardWhileListing = {};
      try {
        unsubscribe ??= api.onExecutionChanged(({ terminalId, execution }) => {
          if (heardWhileListing) heardWhileListing[terminalId] = execution;
          set((s) => ({ executions: { ...s.executions, [terminalId]: execution } }));
        });
        if (typeof api.onCapabilitiesChanged === "function") {
          unsubscribeCaps ??= api.onCapabilitiesChanged((snapshot) => {
            set((s) => ({ capabilities: { ...s.capabilities, [snapshot.agentKey]: snapshot } }));
          });
        }
        const [listed, profiles, capabilities] = await Promise.all([
          api.listExecutions(),
          api.getProfiles(),
          typeof api.getCapabilities === "function" ? api.getCapabilities().catch(() => ({})) : Promise.resolve({}),
        ]);
        const newer = heardWhileListing;
        set((s) => ({
          executions: { ...s.executions, ...listed, ...newer },
          profiles,
          capabilities: { ...s.capabilities, ...capabilities },
        }));
      } catch (error) {
        // The next surface to open asks again.
        hydration = null;
        console.warn("[cloud] could not load Cloud sessions:", reasonOf(error));
      } finally {
        heardWhileListing = null;
      }
    })();
    return hydration;
  },

  registerExecution: async (terminalId, req) => {
    const initial = createInitialCloudExecution(terminalId, req);
    set((s) => ({
      executions: { ...s.executions, [terminalId]: initial },
      ...(req.prompt?.trim() ? { initialPrompts: { ...s.initialPrompts, [terminalId]: req.prompt.trim() } } : {}),
    }));
    const api = cloudApi();
    if (!api) return initial;
    void get().hydrate();
    try {
      const execution = await api.registerExecution(terminalId, req);
      set((s) => ({ executions: { ...s.executions, [terminalId]: execution } }));
      return execution;
    } catch (error) {
      set((s) => {
        const { [terminalId]: _failed, ...executions } = s.executions;
        const { [terminalId]: _prompt, ...initialPrompts } = s.initialPrompts;
        return { executions, initialPrompts };
      });
      throw error;
    }
  },

  sendClaudeFollowUp: async (terminalId, text) => {
    const message = text.trim();
    if (!message) return { ok: false, error: "Write a message first." };
    const api = cloudApi();
    if (!api) return { ok: false, error: UNAVAILABLE };
    try {
      const result = await api.sendClaudeFollowUp(terminalId, message);
      if (result.ok) {
        const now = Date.now();
        set((s) => ({
          queuedAt: { ...s.queuedAt, [terminalId]: now },
          claudeFollowUps: {
            ...s.claudeFollowUps,
            [terminalId]: [
              ...(s.claudeFollowUps[terminalId] ?? []),
              { id: `fu-${now}-${Math.random().toString(36).slice(2, 6)}`, text: message, at: now },
            ],
          },
        }));
      }
      return result;
    } catch (error) {
      return { ok: false, error: reasonOf(error) };
    }
  },

  setShowTerminalLog: (terminalId, show) => {
    set((s) => ({ showTerminalLog: { ...s.showTerminalLog, [terminalId]: show } }));
  },

  teleportClaude: async (terminalId, cwd) => {
    const api = cloudApi();
    if (!api) return { ok: false, error: UNAVAILABLE };
    try {
      return await api.teleportClaude(terminalId, cwd);
    } catch (error) {
      return { ok: false, error: reasonOf(error) };
    }
  },

  openVendorUrl: async (url) => {
    if (!isAllowedVendorCloudUrl(url)) return { ok: false, error: "That link isn't a Cloud session page." };
    const api = cloudApi();
    if (!api) return { ok: false, error: UNAVAILABLE };
    try {
      return await api.openVendorUrl(url);
    } catch (error) {
      return { ok: false, error: reasonOf(error) };
    }
  },

  getForTerminal: (terminalId) => get().executions[terminalId] ?? null,
}));

/** For tests: forget the subscription and what was loaded. */
export function resetCloudExecutionStore(): void {
  unsubscribe?.();
  unsubscribe = null;
  unsubscribeCaps?.();
  unsubscribeCaps = null;
  hydration = null;
  heardWhileListing = null;
  useCloudExecutionStore.setState({
    executions: {},
    profiles: getAllVendorCloudProfiles(),
    capabilities: {},
    initialPrompts: {},
    claudeFollowUps: {},
    showTerminalLog: {},
    queuedAt: {},
  });
}

/** Whether a launcher may offer Cloud: a vendor's own agent, not a custom one or a profile with its own model connection. */
export function canOfferCloud(opts: { type: string | null | undefined; hasCustomAgent?: boolean; hasProfile?: boolean }): boolean {
  return supportsVendorCloud(opts.type) && !opts.hasCustomAgent && !opts.hasProfile;
}

/** The launch request for what was picked, with blanks left out and only the fields that vendor takes. */
export function buildCloudRequest(
  provider: CloudVendor,
  cwd: string,
  input: CloudLaunchInput = {},
  folderId?: string,
): CloudLaunchRequest {
  const environmentId = input.environmentId?.trim();
  const projectRef = input.projectRef?.trim();
  const prompt = input.prompt?.trim();
  const model = input.model?.trim();
  const effort = input.effort?.trim();
  const mode = input.mode?.trim();
  return {
    provider,
    cwd,
    ...(folderId ? { folderId } : {}),
    ...(prompt ? { prompt } : {}),
    ...(model && model !== "default" ? { model } : {}),
    ...(effort ? { effort } : {}),
    ...(mode ? { mode } : {}),
    ...(provider === "codex" && environmentId ? { environmentId } : {}),
    ...(provider === "claude" && input.useLocalBundle ? { useLocalBundle: true } : {}),
    ...(provider === "antigravity" && projectRef ? { projectRef } : {}),
  };
}

/** Only a vendor whose replies stream to us gets a chat; the others keep their real terminal. */
export function cloudOpensInChat(provider: CloudVendor): boolean {
  return getVendorCloudProfile(provider).surface === "native_chat";
}

/** True once a Claude Cloud session has finished its consent prompt and captured its session ID. */
export function isClaudeCloudLinked(execution: ExecutionTargetV1 | null | undefined): boolean {
  return (
    execution?.location.kind === "vendor_cloud" &&
    execution.location.provider === "claude" &&
    Boolean(execution.location.cloudSessionId)
  );
}

/** Shared live-discovered capabilities for any agent key (falls back to cold-start defaults). */
export function useAgentCapabilities(agentKey: string): AgentCapabilitySnapshot {
  useCloudHydration();
  const live = useCloudExecutionStore((s) => s.capabilities[agentKey]);
  return useMemo(() => live ?? defaultCapabilitiesFor(agentKey), [live, agentKey]);
}

/**
 * A record saved with the terminal, before anything is heard from main this
 * run: it says where the session is, not how it's doing.
 */
export function asLastKnown(execution: ExecutionTargetV1): ExecutionTargetV1 {
  return {
    ...execution,
    observation: { ...execution.observation, attachment: "unknown", certainty: "unknown" },
  };
}

/** The honest status line. Claude's launch process ending isn't its Cloud session finishing, so it's never "Finished". */
export function cloudStatus(
  execution: ExecutionTargetV1,
  queuedAt?: number,
  now = Date.now(),
): { label: string; queued: boolean } {
  const { location, observation } = execution;
  const claude = location.kind === "vendor_cloud" && location.provider === "claude";
  if (claude && queuedAt !== undefined && queuedAt >= (observation.lastConfirmedAt ?? 0)) {
    return { label: "", queued: true };
  }
  const honest =
    claude && observation.remoteState === "finished" ? { ...observation, remoteState: "unknown" as const } : observation;
  return { label: formatObservationStatus(honest, now).label, queued: false };
}

/** A terminal's Cloud record, or null when it runs on this Mac. */
export function useCloudExecution(terminalId: string): ExecutionTargetV1 | null {
  const live = useCloudExecutionStore((s) => s.executions[terminalId]);
  const saved = useProjectStore((s) => {
    for (const project of s.projects) {
      for (const worktree of project.worktrees) {
        const found = worktree.terminals.find((terminal) => terminal.id === terminalId);
        if (found) return found.execution;
      }
    }
    return undefined;
  });
  return useMemo(() => {
    const execution = live ?? (saved ? asLastKnown(saved) : null);
    return isVendorCloudExecution(execution) ? execution : null;
  }, [live, saved]);
}

/** Loads the Cloud records once a surface that shows them is open. */
export function useCloudHydration(): void {
  useEffect(() => {
    void useCloudExecutionStore.getState().hydrate();
  }, []);
}
