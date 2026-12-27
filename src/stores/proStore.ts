import { create } from "zustand";
import type { BillingHistoryItemV1, DeletionPreviewV1, ProApi, ProBillingPage, ProError, ProProvider, ProResult, ProState } from "../../shared/pro-account";

/** What is being done now. Per-item keys keep only that row busy. */
export type ProBusy =
  | `sign-in:${ProProvider}`
  | `reauth:${ProProvider}`
  | `link:${ProProvider}`
  | `unlink:${string}`
  | "sign-out"
  | "checkout"
  | "cancel-checkout"
  | `billing:${ProBillingPage | "app_store"}`
  | "history"
  | `receipt:${string}`
  | `approve:${string}`
  | `revoke:${string}`
  | "preview-deletion"
  | "delete";

export interface ProStoreState {
  state: ProState | null;
  loading: boolean;
  busy: ProBusy | null;
  error: ProError | null;
  /** The action `error` came from, so it shows beside what caused it. Null for a refresh. */
  errorFrom: ProBusy | null;
  history: BillingHistoryItemV1[] | null;
  historyCursor: string | null;
  /** Why the history couldn't be read, so an outage never reads as no payments. */
  historyError: ProError | null;
  /** What the person asked for, waiting until they confirm who they are. */
  confirming: ProBusy | null;
  load: () => Promise<void>;
  refresh: () => Promise<void>;
  signIn: (provider: ProProvider) => Promise<boolean>;
  cancelSignIn: () => Promise<void>;
  /** Confirms who the person is, then goes on with what they asked for. */
  confirmIdentity: (provider: ProProvider) => Promise<boolean>;
  stopConfirming: () => void;
  linkIdentity: (provider: ProProvider) => Promise<boolean>;
  unlinkIdentity: (provider: ProProvider, subjectRef: string) => Promise<boolean>;
  signOut: () => Promise<boolean>;
  startCheckout: () => Promise<boolean>;
  cancelCheckout: () => Promise<boolean>;
  openBilling: (page: ProBillingPage) => Promise<boolean>;
  openAppStoreSubscriptions: () => Promise<boolean>;
  loadHistory: (more?: boolean) => Promise<void>;
  openReceipt: (id: string) => Promise<boolean>;
  approveDevice: (deviceId: string) => Promise<boolean>;
  revokeDevice: (deviceId: string) => Promise<boolean>;
  previewDeletion: () => Promise<DeletionPreviewV1 | null>;
  deleteAccount: (losesOnlyInCloud: number) => Promise<boolean>;
  dismissDeletion: () => Promise<void>;
  dismissError: () => void;
}

const proApi = (): ProApi | undefined => (typeof window === "undefined" ? undefined : window.feynest?.pro);
const broken: ProError = { code: "bad_reply", message: "" };
/** A handler that threw instead of answering, or no bridge at all. */
const ask = async <T>(run: (api: ProApi) => Promise<ProResult<T>>): Promise<ProResult<T>> => {
  const api = proApi();
  if (!api) return { ok: false, error: { code: "not_configured", message: "" } };
  try {
    return await run(api);
  } catch {
    return { ok: false, error: broken };
  }
};

export const useProStore = create<ProStoreState>((set, get) => {
  let retry: (() => Promise<boolean>) | null = null;
  let historyAsk = 0;

  /** The main process also sends every change, so the newest state always wins. */
  const take = (state: ProState) => {
    const before = get().state?.account?.accountId ?? null;
    const now = state.account?.accountId ?? null;
    if (before !== now) {
      historyAsk += 1;
      retry = null;
      set({ state, history: null, historyCursor: null, historyError: null, confirming: null });
    } else set({ state });
  };

  const act = async <T>(busy: ProBusy, run: (api: ProApi) => Promise<ProResult<T>>, done?: (value: T) => void): Promise<boolean> => {
    if (get().busy) return false;
    set({ busy, error: null, errorFrom: null });
    const result = await ask(run);
    set({ busy: null });
    if (result.ok) {
      done?.(result.value);
      return true;
    }
    if (result.error.code === "provider_reauth") {
      retry = () => act(busy, run, done);
      set({ confirming: busy });
    } else if (result.error.code !== "cancelled") set({ error: result.error, errorFrom: busy });
    return false;
  };

  return {
    state: null,
    loading: false,
    busy: null,
    error: null,
    errorFrom: null,
    history: null,
    historyCursor: null,
    historyError: null,
    confirming: null,

    load: async () => {
      const api = proApi();
      if (!api) return;
      try {
        take(await api.getState());
      } catch {
        set({ error: broken, errorFrom: null });
        return;
      }
      await get().refresh();
    },
    refresh: async () => {
      const known = get().state;
      if (get().loading || (!known?.account && known?.deletion?.state !== "deleting")) return;
      set({ loading: true });
      const result = await ask((api) => api.refresh());
      set({ loading: false });
      if (result.ok) {
        take(result.value);
        if (get().errorFrom === null) set({ error: null });
      } else if (!get().busy) set({ error: result.error, errorFrom: null });
    },

    signIn: (provider) => act(`sign-in:${provider}`, (api) => api.signIn(provider), take),
    cancelSignIn: async () => {
      const result = await ask((api) => api.cancelSignIn());
      if (result.ok) take(result.value);
    },
    confirmIdentity: async (provider) => {
      const next = retry;
      const waiting = get().confirming;
      if (!(await act(`reauth:${provider}`, (api) => api.reauth(provider), take))) return false;
      // Cancelled, or signed out, while the browser was open.
      if (!next || retry !== next || get().confirming !== waiting) return false;
      retry = null;
      set({ confirming: null });
      return next();
    },
    stopConfirming: () => {
      retry = null;
      set({ confirming: null });
    },
    linkIdentity: (provider) => act(`link:${provider}`, (api) => api.linkIdentity(provider), take),
    unlinkIdentity: (provider, subjectRef) => act(`unlink:${subjectRef}`, (api) => api.unlinkIdentity(provider, subjectRef), take),
    signOut: () => act("sign-out", (api) => api.signOut(), take),

    startCheckout: () => act("checkout", (api) => api.startCheckout(), take),
    cancelCheckout: () => act("cancel-checkout", (api) => api.cancelCheckout(), take),
    openBilling: (page) => act(`billing:${page}`, (api) => api.openBilling(page)),
    openAppStoreSubscriptions: () => act("billing:app_store", (api) => api.openAppStoreSubscriptions()),
    loadHistory: async (more = false) => {
      const cursor = more ? get().historyCursor : null;
      if (more && !cursor) return;
      const mine = ++historyAsk;
      const result = await ask((api) => api.listHistory(cursor ?? undefined));
      if (mine !== historyAsk) return;
      if (!result.ok) return set({ historyError: result.error });
      const kept = more ? (get().history ?? []) : [];
      const known = new Set(kept.map((item) => item.id));
      set({ history: [...kept, ...result.value.items.filter((item) => !known.has(item.id))], historyCursor: result.value.nextCursor, historyError: null });
    },
    openReceipt: (id) => act(`receipt:${id}`, (api) => api.openReceipt(id)),

    approveDevice: (deviceId) => act(`approve:${deviceId}`, (api) => api.approveDevice(deviceId), take),
    revokeDevice: (deviceId) => act(`revoke:${deviceId}`, (api) => api.revokeDevice(deviceId), take),

    previewDeletion: async () => {
      let preview: DeletionPreviewV1 | null = null;
      await act("preview-deletion", (api) => api.previewDeletion(), (value) => {
        preview = value;
      });
      return preview;
    },
    deleteAccount: (losesOnlyInCloud) => act("delete", (api) => api.deleteAccount(losesOnlyInCloud), take),
    dismissDeletion: async () => {
      const result = await ask((api) => api.dismissDeletion());
      if (result.ok) take(result.value);
    },
    dismissError: () => set({ error: null, errorFrom: null }),
  };
});

/** Follows what the main process learns: a checkout that went through, a sign-in that ended. */
export function watchPro(): () => void {
  return (
    proApi()?.onChanged((state) => {
      const { state: known, history } = useProStore.getState();
      const accountChanged = known?.account?.accountId !== state.account?.accountId;
      useProStore.setState({
        state,
        ...(accountChanged ? { history: null, historyCursor: null, historyError: null, confirming: null } : {}),
      });
      // A payment just landed: its receipt belongs in the list.
      if (!accountChanged && history && known?.summary?.status !== state.summary?.status) void useProStore.getState().loadHistory();
    }) ?? (() => {})
  );
}
