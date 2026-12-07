import { create } from "zustand";
import { useBrowserCardStore } from "./browserCardStore";
import { useWorkspaceStore } from "./workspaceStore";
import type { BrowserIdentity } from "../types/workspace";
import {
  DEFAULT_IDENTITY_ID,
  DEFAULT_IDENTITY_NAME,
  isAgentAllowed,
} from "../types/workspace";
import { managedBrowserBinding } from "../../shared/browser-controller";
import { partitionForBrowserIdentity, type ImportedBrowserIdentity } from "../../shared/browser-profile-import";

export function partitionForIdentity(identityId: string): string {
  return partitionForBrowserIdentity(identityId);
}

let identityIdCounter = 0;

function generateIdentityId(): string {
  return `identity-${Date.now().toString(36)}-${++identityIdCounter}`;
}

function uniqueIdentityName(
  baseName: string,
  identities: readonly BrowserIdentity[],
): string {
  const trimmed = baseName.trim() || DEFAULT_IDENTITY_NAME;
  const taken = new Set(identities.map((i) => i.name.toLowerCase()));
  if (!taken.has(trimmed.toLowerCase())) return trimmed;
  for (let i = 2; i < 1000; i += 1) {
    const candidate = `${trimmed} ${i}`;
    if (!taken.has(candidate.toLowerCase())) return candidate;
  }
  return `${trimmed} ${Date.now()}`;
}

function seedDefaultIdentity(): {
  identities: Record<string, BrowserIdentity>;
  activeIdentityId: string;
} {
  return {
    identities: {
      [DEFAULT_IDENTITY_ID]: {
        id: DEFAULT_IDENTITY_ID,
        name: DEFAULT_IDENTITY_NAME,
        createdAt: Date.now(),
      },
    },
    activeIdentityId: DEFAULT_IDENTITY_ID,
  };
}

/** The name the built-in profile shipped with before it became "Guest". */
const LEGACY_DEFAULT_IDENTITY_NAME = "Default";

/**
 * Existing workspaces store the built-in profile's name, so renaming the
 * constant only reached workspaces created after it changed. Rename it on
 * load — but only when it still carries the exact shipped name: a user who
 * renamed the built-in profile themselves has said what they want it called,
 * and that outranks our rename.
 *
 * A profile already called "Guest" (an imported Chrome profile can be) also
 * stops the migration, so the list never shows the same name twice.
 */
export function migrateBuiltInIdentityName(
  identities: readonly BrowserIdentity[],
): BrowserIdentity[] {
  const builtIn = identities.find((i) => i.id === DEFAULT_IDENTITY_ID);
  if (!builtIn || builtIn.name.trim() !== LEGACY_DEFAULT_IDENTITY_NAME) {
    return [...identities];
  }
  const nameTaken = identities.some(
    (i) =>
      i.id !== DEFAULT_IDENTITY_ID &&
      i.name.trim().toLowerCase() === DEFAULT_IDENTITY_NAME.toLowerCase(),
  );
  if (nameTaken) return [...identities];
  return identities.map((i) =>
    i.id === DEFAULT_IDENTITY_ID ? { ...i, name: DEFAULT_IDENTITY_NAME } : i,
  );
}

interface IdentityState {
  identities: Record<string, BrowserIdentity>;
  activeIdentityId: string;
}

interface IdentityActions {
  /** Replace the entire registry from a persisted document. */
  hydrate: (identities: BrowserIdentity[], activeIdentityId: string) => void;
  createIdentity: (name?: string) => string;
  registerImportedIdentity: (identity: ImportedBrowserIdentity) => void;
  renameIdentity: (id: string, name: string) => void;
  /**
   * Delete an identity. No-op if it's the last remaining one. Reassigns
   * any browser card currently on this identity to the fallback (the
   * remaining identity that was active, or the first remaining one), then
   * wipes the underlying session's cookies/storage via the main process —
   * the caller is responsible for awaiting that IPC before calling this,
   * since this store has no IPC access itself; see IdentityManagerModal.
   */
  deleteIdentity: (id: string) => void;
  setActiveIdentity: (id: string) => void;
  markOpened: (id: string) => void;
  /**
   * Allow or withhold this profile from agents. Global — it applies to every
   * canvas at once, and takes effect for the next action rather than
   * recalling one already in flight. It restricts agents only: the user can
   * still open a node on a withheld profile themselves, which is the whole
   * point of the asymmetry.
   */
  setAgentAllowed: (id: string, allowed: boolean) => void;
  /** Record that Sync from Chrome brought these imported profiles up to date. */
  markSynced: (ids: readonly string[], at: number) => void;
  /**
   * Put a profile back for storage that outlived its entry in the workspace —
   * an orphaned partition the user chose to keep. The id is the one the
   * partition is already named after, because that id *is* the link to the
   * cookies on disk; a new id would make a second empty profile and leave the
   * real one orphaned still. Returns the name it ended up with.
   */
  restoreOrphanIdentity: (id: string, createdAt: number, name: string) => string;
}

export type IdentityStore = IdentityState & IdentityActions;

function markDirty() {
  useWorkspaceStore.getState().markDirty();
}

export const useIdentityStore = create<IdentityStore>((set, get) => ({
  ...seedDefaultIdentity(),

  hydrate: (identities, activeIdentityId) => {
    if (identities.length === 0) {
      set(seedDefaultIdentity());
      return;
    }
    const byId: Record<string, BrowserIdentity> = {};
    for (const identity of migrateBuiltInIdentityName(identities)) {
      byId[identity.id] = identity;
    }
    const activeId = byId[activeIdentityId]
      ? activeIdentityId
      : identities[0].id;
    set({ identities: byId, activeIdentityId: activeId });
  },

  createIdentity: (name) => {
    const { identities } = get();
    const list = Object.values(identities);
    const id = generateIdentityId();
    const finalName = uniqueIdentityName(
      name?.trim() || `Profile ${list.length + 1}`,
      list,
    );
    const identity: BrowserIdentity = {
      id,
      name: finalName,
      createdAt: Date.now(),
    };
    set({
      identities: { ...identities, [id]: identity },
      activeIdentityId: id,
    });
    markDirty();
    return id;
  },

  registerImportedIdentity: (identity) => {
    const { identities } = get();
    if (identities[identity.id]) return;
    const finalIdentity = { ...identity, name: uniqueIdentityName(identity.name, Object.values(identities)) };
    set({ identities: { ...identities, [identity.id]: finalIdentity }, activeIdentityId: identity.id });
    markDirty();
  },

  renameIdentity: (id, name) => {
    const { identities } = get();
    const target = identities[id];
    if (!target) return;
    const others = Object.values(identities).filter((i) => i.id !== id);
    const finalName = uniqueIdentityName(name, others);
    if (finalName === target.name) return;
    set({
      identities: {
        ...identities,
        [id]: { ...target, name: finalName },
      },
    });
    markDirty();
  },

  deleteIdentity: (id) => {
    const { identities, activeIdentityId } = get();
    const list = Object.values(identities);
    if (list.length <= 1) return;
    const remaining = list.filter((i) => i.id !== id);
    const fallback =
      activeIdentityId !== id && identities[activeIdentityId]
        ? identities[activeIdentityId]
        : remaining[0];

    // Any card left pointing at the deleted identity falls back so it
    // never references a partition nothing manages anymore.
    const cards = useBrowserCardStore.getState().cards;
    for (const card of Object.values(cards)) {
      if (card.identityId === id && card.backend?.kind !== "connected-tab") {
        useBrowserCardStore
          .getState()
          .updateCard(card.id, {
            identityId: fallback.id,
            backend: managedBrowserBinding(fallback.id),
          });
      }
    }

    const nextIdentities: Record<string, BrowserIdentity> = {};
    for (const identity of remaining) nextIdentities[identity.id] = identity;
    set({
      identities: nextIdentities,
      activeIdentityId:
        activeIdentityId === id ? fallback.id : activeIdentityId,
    });
    markDirty();
  },

  restoreOrphanIdentity: (id, createdAt, name) => {
    const { identities } = get();
    const existing = identities[id];
    if (existing) return existing.name;
    const finalName = uniqueIdentityName(name, Object.values(identities));
    set({
      identities: {
        ...identities,
        [id]: { id, name: finalName, createdAt: createdAt || Date.now() },
      },
    });
    markDirty();
    return finalName;
  },

  setActiveIdentity: (id) => {
    const { identities, activeIdentityId } = get();
    if (id === activeIdentityId || !identities[id]) return;
    set({ activeIdentityId: id });
    markDirty();
  },

  markOpened: (id) => {
    const target = get().identities[id];
    if (!target) return;
    set((state) => ({ identities: { ...state.identities, [id]: { ...target, lastOpenedAt: Date.now() } } }));
    markDirty();
  },

  setAgentAllowed: (id, allowed) => {
    const { identities } = get();
    const target = identities[id];
    if (!target) return;
    if (isAgentAllowed(target) === allowed) return;
    set({
      identities: { ...identities, [id]: { ...target, agentAllowed: allowed } },
    });
    markDirty();
  },

  markSynced: (ids, at) => {
    const next = { ...get().identities };
    let changed = false;
    for (const id of ids) {
      const target = next[id];
      if (!target?.provenance) continue;
      next[id] = { ...target, provenance: { ...target.provenance, syncedAt: at } };
      changed = true;
    }
    if (!changed) return;
    set({ identities: next });
    markDirty();
  },
}));
