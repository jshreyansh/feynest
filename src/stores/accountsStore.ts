import { create } from "zustand";
import type {
  AccountHarnessId,
  AccountLoginResult,
  AccountMutationResult,
  AccountsSnapshot,
  AccountView,
  HarnessReadOnlySummary,
  StartAccountLoginInput,
} from "../../shared/accounts";

interface AccountsState {
  accounts: AccountView[];
  defaults: Partial<Record<AccountHarnessId, string>>;
  folderDefaults: Record<string, Partial<Record<AccountHarnessId, string>>>;
  readOnlySummaries: HarnessReadOnlySummary[];
  migrationNotices: string[];
  loaded: boolean;
  refreshing: boolean;
  loginInProgress: boolean;
  load: () => Promise<void>;
  refresh: (options?: { forceQuota?: boolean }) => Promise<void>;
  applySnapshot: (snapshot: AccountsSnapshot) => void;
  startLogin: (input: StartAccountLoginInput) => Promise<AccountLoginResult>;
  cancelLogin: () => Promise<void>;
  reauth: (accountId: string) => Promise<AccountLoginResult>;
  setDefault: (accountId: string, source?: string) => Promise<AccountMutationResult>;
  setFolderDefault: (
    folderPath: string,
    harness: AccountHarnessId,
    accountId: string | null,
  ) => Promise<AccountMutationResult>;
  rename: (accountId: string, label: string) => Promise<AccountMutationResult>;
  remove: (accountId: string) => Promise<AccountMutationResult>;
}

const EMPTY_SNAPSHOT: AccountsSnapshot = {
  accounts: [],
  defaults: {},
  folderDefaults: {},
  readOnlySummaries: [],
  migrationNotices: [],
};

export const useAccountsStore = create<AccountsState>((set) => ({
  ...EMPTY_SNAPSHOT,
  loaded: false,
  refreshing: false,
  loginInProgress: false,

  applySnapshot: (snapshot) =>
    set({
      accounts: snapshot.accounts,
      defaults: snapshot.defaults,
      folderDefaults: snapshot.folderDefaults ?? {},
      readOnlySummaries: snapshot.readOnlySummaries,
      migrationNotices: snapshot.migrationNotices,
      loaded: true,
    }),

  load: async () => {
    const api = typeof window !== "undefined" ? window.feynest?.accounts : undefined;
    if (!api) {
      set({ loaded: true });
      return;
    }
    try {
      const snapshot = await api.list();
      set({
        accounts: snapshot.accounts,
        defaults: snapshot.defaults,
        folderDefaults: snapshot.folderDefaults ?? {},
        readOnlySummaries: snapshot.readOnlySummaries,
        migrationNotices: snapshot.migrationNotices,
        loaded: true,
      });
    } catch {
      set({ loaded: true });
    }
  },

  refresh: async (options) => {
    const api = typeof window !== "undefined" ? window.feynest?.accounts : undefined;
    if (!api) return;
    set({ refreshing: true });
    try {
      const snapshot = await api.refresh(options);
      set({
        accounts: snapshot.accounts,
        defaults: snapshot.defaults,
        folderDefaults: snapshot.folderDefaults ?? {},
        readOnlySummaries: snapshot.readOnlySummaries,
        migrationNotices: snapshot.migrationNotices,
        loaded: true,
        refreshing: false,
      });
    } catch {
      set({ refreshing: false });
    }
  },

  startLogin: async (input) => {
    const api = typeof window !== "undefined" ? window.feynest?.accounts : undefined;
    if (!api) {
      return { ok: false, errorCode: "cli_error", error: "Accounts API is unavailable." };
    }
    set({ loginInProgress: true });
    try {
      const result = await api.startLogin(input);
      if (result.ok) {
        const snapshot = await api.list();
        set({
          accounts: snapshot.accounts,
          defaults: snapshot.defaults,
          readOnlySummaries: snapshot.readOnlySummaries,
          migrationNotices: snapshot.migrationNotices,
          loaded: true,
        });
      }
      return result;
    } finally {
      set({ loginInProgress: false });
    }
  },

  cancelLogin: async () => {
    const api = typeof window !== "undefined" ? window.feynest?.accounts : undefined;
    await api?.cancelLogin();
    set({ loginInProgress: false });
  },

  reauth: async (accountId) => {
    const api = typeof window !== "undefined" ? window.feynest?.accounts : undefined;
    if (!api) {
      return { ok: false, errorCode: "cli_error", error: "Accounts API is unavailable." };
    }
    set({ loginInProgress: true });
    try {
      const result = await api.reauth(accountId);
      if (result.ok) {
        const snapshot = await api.list();
        set({
          accounts: snapshot.accounts,
          defaults: snapshot.defaults,
          readOnlySummaries: snapshot.readOnlySummaries,
          migrationNotices: snapshot.migrationNotices,
          loaded: true,
        });
      }
      return result;
    } finally {
      set({ loginInProgress: false });
    }
  },

  setDefault: async (accountId, source = "Settings") => {
    const api = typeof window !== "undefined" ? window.feynest?.accounts : undefined;
    if (!api) return { ok: false, error: "Accounts API is unavailable." };
    const result = await api.setDefault(accountId, source);
    if (result.ok && result.snapshot) {
      set({
        accounts: result.snapshot.accounts,
        defaults: result.snapshot.defaults,
        folderDefaults: result.snapshot.folderDefaults ?? {},
        readOnlySummaries: result.snapshot.readOnlySummaries,
        migrationNotices: result.snapshot.migrationNotices,
        loaded: true,
      });
    }
    return result;
  },

  setFolderDefault: async (folderPath, harness, accountId) => {
    const api = typeof window !== "undefined" ? window.feynest?.accounts : undefined;
    if (!api?.setFolderDefault) return { ok: false, error: "Accounts API is unavailable." };
    const result = await api.setFolderDefault(folderPath, harness, accountId);
    if (result.ok && result.snapshot) {
      set({
        accounts: result.snapshot.accounts,
        defaults: result.snapshot.defaults,
        folderDefaults: result.snapshot.folderDefaults ?? {},
        readOnlySummaries: result.snapshot.readOnlySummaries,
        migrationNotices: result.snapshot.migrationNotices,
        loaded: true,
      });
    }
    return result;
  },

  rename: async (accountId, label) => {
    const api = typeof window !== "undefined" ? window.feynest?.accounts : undefined;
    if (!api) return { ok: false, error: "Accounts API is unavailable." };
    const result = await api.rename(accountId, label);
    if (result.ok && result.snapshot) {
      set({
        accounts: result.snapshot.accounts,
        defaults: result.snapshot.defaults,
        readOnlySummaries: result.snapshot.readOnlySummaries,
        migrationNotices: result.snapshot.migrationNotices,
        loaded: true,
      });
    }
    return result;
  },

  remove: async (accountId) => {
    const api = typeof window !== "undefined" ? window.feynest?.accounts : undefined;
    if (!api) return { ok: false, error: "Accounts API is unavailable." };
    const result = await api.remove(accountId);
    if (result.ok && result.snapshot) {
      set({
        accounts: result.snapshot.accounts,
        defaults: result.snapshot.defaults,
        readOnlySummaries: result.snapshot.readOnlySummaries,
        migrationNotices: result.snapshot.migrationNotices,
        loaded: true,
      });
    }
    return result;
  },
}));

/** Subscribe to main-process account updates and hydrate initial snapshot. */
export function initAccountsStore(): () => void {
  void useAccountsStore.getState().load();
  const api = typeof window !== "undefined" ? window.feynest?.accounts : undefined;
  if (!api?.onChanged) return () => {};
  return api.onChanged((snapshot) => {
    useAccountsStore.getState().applySnapshot(snapshot);
  });
}

export function selectAccountsForHarness(
  accounts: readonly AccountView[],
  harness: AccountHarnessId,
): AccountView[] {
  return accounts.filter((a) => a.harness === harness);
}

export function findAccountById(
  accounts: readonly AccountView[],
  accountId: string | undefined | null,
): AccountView | undefined {
  if (!accountId) return undefined;
  return accounts.find((a) => a.id === accountId);
}
