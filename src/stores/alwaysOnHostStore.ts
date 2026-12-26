import { create } from "zustand";
import type {
  HostAgentSessionV1,
  HostConfigureRemoteRequest,
  HostEndpointConfigV1,
  HostMobileStatusV1,
  HostServiceTemplateV1,
  HostStartAgentRequest,
  HostStatusV1,
  PullOnWakeIntentV1,
} from "../../shared/host-contract";
import type { FeynestAPI } from "../types";
import { getTranslations } from "../i18n/useT";

type HostApi = FeynestAPI["alwaysOnHost"];
export type EnqueuePullIntentInput = Parameters<HostApi["enqueuePullIntent"]>[0];
/** What is being done now. Per-item keys keep only that row busy. */
export type HostBusy =
  | "start"
  | "stop"
  | "connect"
  | "reset"
  | "enqueue"
  | `cancel:${string}`
  | "start-agent"
  | `stop-agent:${string}`
  | "mobile-toggle"
  | "mobile-pair"
  | "mobile-cancel";

type Outcome = {
  ok: boolean;
  config?: HostEndpointConfigV1;
  status?: HostStatusV1;
  intent?: PullOnWakeIntentV1;
  agent?: HostAgentSessionV1;
  mobile?: HostMobileStatusV1;
  error?: string;
};

export interface AlwaysOnHostState {
  config: HostEndpointConfigV1 | null;
  status: HostStatusV1 | null;
  intents: PullOnWakeIntentV1[];
  /** Why the queue couldn't be read, so it never looks empty when it isn't. */
  intentsError: string | null;
  agents: HostAgentSessionV1[];
  agentFolders: string[];
  /** Why host agents couldn't be read, so an outage never reads as zero agents. */
  agentsError: string | null;
  mobile: HostMobileStatusV1 | null;
  template: HostServiceTemplateV1 | null;
  loading: boolean;
  busy: HostBusy | null;
  error: string | null;
  /** The action `error` came from, so it shows beside what caused it. Null for a refresh. */
  errorFrom: HostBusy | null;
  /** `quiet` is for the timer: it shows no spinner and keeps the last action's error. */
  refresh: (options?: { quiet?: boolean }) => Promise<void>;
  startLocal: () => Promise<boolean>;
  stopLocal: () => Promise<boolean>;
  configureRemote: (request: HostConfigureRemoteRequest) => Promise<boolean>;
  resetToLocal: () => Promise<boolean>;
  enqueuePullIntent: (request: EnqueuePullIntentInput) => Promise<boolean>;
  cancelPullIntent: (intentId: string) => Promise<boolean>;
  startAgent: (request: HostStartAgentRequest) => Promise<boolean>;
  stopAgent: (sessionKey: string) => Promise<boolean>;
  setMobileEnabled: (enabled: boolean) => Promise<boolean>;
  startMobilePairing: () => Promise<boolean>;
  cancelMobilePairing: () => Promise<boolean>;
  loadServiceTemplate: (platform?: "darwin" | "linux") => Promise<void>;
}

const hostApi = (): HostApi | undefined => (typeof window === "undefined" ? undefined : window.feynest?.alwaysOnHost);
/** Electron puts the channel's name in front of an error a handler threw. */
const reasonOf = (error: unknown): string =>
  (error instanceof Error ? error.message : String(error)).replace(/^Error invoking remote method '[^']+': (?:\w*Error: )?/, "");

const withIntent = (intents: PullOnWakeIntentV1[], intent: PullOnWakeIntentV1): PullOnWakeIntentV1[] =>
  intents.some((known) => known.intentId === intent.intentId)
    ? intents.map((known) => (known.intentId === intent.intentId ? intent : known))
    : [intent, ...intents];

const withAgent = (agents: HostAgentSessionV1[], agent: HostAgentSessionV1): HostAgentSessionV1[] =>
  agents.some((known) => known.sessionKey === agent.sessionKey)
    ? agents.map((known) => (known.sessionKey === agent.sessionKey ? agent : known))
    : [agent, ...agents];

export const useAlwaysOnHostStore = create<AlwaysOnHostState>((set, get) => {
  // An answer asked for before a newer question or action is out of date.
  let asked = 0;
  let templateAsked = 0;

  const act = async (busy: HostBusy, run: (api: HostApi) => Promise<Outcome>): Promise<boolean> => {
    const api = hostApi();
    if (!api) {
      set({ error: getTranslations().host.unavailable, errorFrom: busy });
      return false;
    }
    if (get().busy) return false;
    asked += 1;
    set({ busy, error: null, errorFrom: null, loading: false });
    let outcome: Outcome;
    try {
      outcome = await run(api);
    } catch (error) {
      outcome = { ok: false, error: reasonOf(error) };
    }
    asked += 1;
    const { ok, config, status, intent, agent, mobile, error } = outcome;
    set((s) => ({
      busy: null,
      error: ok ? null : (error ?? getTranslations().host.failed),
      errorFrom: ok ? null : busy,
      config: config ?? s.config,
      // A refused connection reports on the address tried, not on the host in use.
      status: status && (ok || busy !== "connect") ? status : s.status,
      intents: intent ? withIntent(s.intents, intent) : s.intents,
      agents: agent ? withAgent(s.agents, agent) : s.agents,
      mobile: mobile !== undefined ? mobile : s.mobile,
    }));
    if (ok) await get().refresh({ quiet: true });
    return ok;
  };

  return {
    config: null,
    status: null,
    intents: [],
    intentsError: null,
    agents: [],
    agentFolders: [],
    agentsError: null,
    mobile: null,
    template: null,
    loading: false,
    busy: null,
    error: null,
    errorFrom: null,

    refresh: async ({ quiet = false } = {}) => {
      const api = hostApi();
      if (!api || get().busy) return;
      const mine = ++asked;
      if (!quiet) set({ loading: true, error: null, errorFrom: null });
      try {
        const [config, status] = await Promise.all([api.getConfig(), api.getStatus()]);
        let intents: PullOnWakeIntentV1[] = [];
        let intentsError: string | null = null;
        let agents: HostAgentSessionV1[] = [];
        let agentFolders: string[] = [];
        let agentsError: string | null = null;
        let mobile: HostMobileStatusV1 | null = null;
        if (status.state === "running") {
          const [intentsRes, agentsRes, mobileRes] = await Promise.allSettled([
            api.listPullIntents(),
            typeof api.listAgents === "function" ? api.listAgents() : Promise.resolve({ agents: [], folders: [] }),
            typeof api.getMobileStatus === "function" ? api.getMobileStatus() : Promise.resolve(null),
          ]);
          if (intentsRes.status === "fulfilled") intents = intentsRes.value;
          else intentsError = reasonOf(intentsRes.reason);
          if (agentsRes.status === "fulfilled") {
            agents = agentsRes.value.agents;
            agentFolders = agentsRes.value.folders;
          } else {
            agentsError = reasonOf(agentsRes.reason);
          }
          if (mobileRes.status === "fulfilled") mobile = mobileRes.value;
        }
        if (mine === asked) {
          set({ config, status, intents, intentsError, agents, agentFolders, agentsError, mobile, loading: false });
        }
      } catch (error) {
        if (mine === asked) set({ error: reasonOf(error), errorFrom: null, loading: false });
      }
    },

    startLocal: () => act("start", (api) => api.startLocal()),
    stopLocal: () => act("stop", (api) => api.stopLocal()),
    configureRemote: (request) => act("connect", (api) => api.configureRemote(request)),
    resetToLocal: () => act("reset", (api) => api.resetToLocal()),
    enqueuePullIntent: (request) => act("enqueue", (api) => api.enqueuePullIntent(request)),
    cancelPullIntent: (intentId) => act(`cancel:${intentId}`, (api) => api.cancelPullIntent(intentId)),
    startAgent: (request) => act("start-agent", (api) => api.startAgent(request)),
    stopAgent: (sessionKey) => act(`stop-agent:${sessionKey}`, (api) => api.stopAgent(sessionKey)),
    setMobileEnabled: (enabled) => act("mobile-toggle", (api) => api.setMobileEnabled(enabled)),
    startMobilePairing: () => act("mobile-pair", (api) => api.startMobilePairing()),
    cancelMobilePairing: () => act("mobile-cancel", (api) => api.cancelMobilePairing()),

    loadServiceTemplate: async (platform) => {
      const api = hostApi();
      if (!api) return;
      const mine = ++templateAsked;
      try {
        const template = await api.getServiceTemplate(platform);
        if (mine === templateAsked) set({ template });
      } catch (error) {
        if (mine === templateAsked) set({ error: reasonOf(error), errorFrom: null });
      }
    },
  };
});
