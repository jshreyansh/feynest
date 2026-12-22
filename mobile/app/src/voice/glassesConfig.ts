import * as SecureStore from "expo-secure-store";
import { useSyncExternalStore } from "react";
import { Settings } from "react-native";
import { cleanCompanionName } from "./companion";
import { parseGlasses, type GlassesConfig } from "./glassesPrefs";

export * from "./glassesPrefs";

/**
 * Voice settings, kept in the phone's own settings (NSUserDefaults) like the
 * wallpaper: read synchronously, one cached snapshot, and a new object only
 * when something changes, so `useSyncExternalStore` never sees a fresh value
 * for the same state.
 *
 * API keys never go there: they live in the iPhone's Keychain, only on this
 * device, and the app's state only knows whether one is saved.
 * docs/architecture/meta-glasses-mode-plan.md §5, §10.
 */

const KEY = "feynest.glasses.v1";

let state: GlassesConfig | null = null;
const listeners = new Set<() => void>();

function emit(): void {
  for (const l of listeners) l();
}

export function glassesConfig(): GlassesConfig {
  state ??= parseGlasses(Settings.get(KEY));
  return state;
}

export function setGlasses(patch: Partial<GlassesConfig>): void {
  const next = { ...glassesConfig(), ...patch };
  next.companionName = cleanCompanionName(next.companionName);
  Settings.set({ [KEY]: JSON.stringify(next) });
  state = next;
  emit();
}

export const subscribeGlassesConfig = (l: () => void) => {
  listeners.add(l);
  return () => void listeners.delete(l);
};

export const useGlassesConfig = (): GlassesConfig => useSyncExternalStore(subscribeGlassesConfig, glassesConfig, glassesConfig);

// ── API keys, in the Keychain ───────────────────────────────────────────────

export type VoiceProvider = "openai" | "muse";

export interface ByokSlot {
  provider: VoiceProvider;
  /** Keychain item name; the key itself is never in app state. */
  keychainKey: string;
  label: string;
  hint: string;
}

export const BYOK_SLOTS: readonly ByokSlot[] = Object.freeze([
  { provider: "openai", keychainKey: "feynest.glasses.byok.openai", label: "OpenAI", hint: "sk-…" },
  { provider: "muse", keychainKey: "feynest.glasses.byok.muse", label: "Meta Muse", hint: "Paste your key" },
]) as readonly ByokSlot[];

const KEYCHAIN: SecureStore.SecureStoreOptions = { keychainAccessible: SecureStore.AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY };

function slotOf(provider: VoiceProvider): ByokSlot {
  const slot = BYOK_SLOTS.find((s) => s.provider === provider);
  if (!slot) throw new Error(`No key slot for ${provider}`);
  return slot;
}

/** Which providers have a key saved; a new object only when that changes. */
export type ByokSaved = Readonly<Record<VoiceProvider, boolean>>;
const NO_KEYS: ByokSaved = Object.freeze({ openai: false, muse: false });
let saved: ByokSaved = NO_KEYS;
let savedLoaded = false;
const savedListeners = new Set<() => void>();

function setSaved(provider: VoiceProvider, has: boolean): void {
  if (saved[provider] === has) return;
  saved = Object.freeze({ ...saved, [provider]: has });
  for (const l of savedListeners) l();
}

/** Looks in the Keychain once, so Settings can show which keys are saved. */
export async function loadByokSaved(): Promise<void> {
  if (savedLoaded) return;
  savedLoaded = true;
  for (const slot of BYOK_SLOTS) {
    const value = await SecureStore.getItemAsync(slot.keychainKey, KEYCHAIN);
    setSaved(slot.provider, !!value);
  }
}

export async function saveByokKey(provider: VoiceProvider, key: string): Promise<void> {
  const trimmed = key.trim();
  if (!trimmed) throw new Error("Paste a key first.");
  await SecureStore.setItemAsync(slotOf(provider).keychainKey, trimmed, KEYCHAIN);
  setSaved(provider, true);
}

export async function clearByokKey(provider: VoiceProvider): Promise<void> {
  await SecureStore.deleteItemAsync(slotOf(provider).keychainKey, KEYCHAIN);
  setSaved(provider, false);
}

/** The key itself, read straight from the Keychain: for the Test button and the live voice engine. */
export async function readByokKey(provider: VoiceProvider): Promise<string | null> {
  return SecureStore.getItemAsync(slotOf(provider).keychainKey, KEYCHAIN);
}

const subscribeSaved = (l: () => void) => {
  savedListeners.add(l);
  return () => void savedListeners.delete(l);
};
const currentSaved = () => saved;
export const useByokSaved = (): ByokSaved => useSyncExternalStore(subscribeSaved, currentSaved, currentSaved);
