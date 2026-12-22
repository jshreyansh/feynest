import { ImageManipulator, SaveFormat } from "expo-image-manipulator";
import * as ImagePicker from "expo-image-picker";
import { createContext, useContext, useSyncExternalStore } from "react";
import { Settings } from "react-native";
import { clampLook, DEFAULT_LOOK, NO_WALLPAPER, parseWallpaper, type LookField, type Wallpaper } from "./wallpaperModel";

/**
 * One wallpaper for every chat, kept in the phone's own settings
 * (NSUserDefaults): no native module, and it's read synchronously, so a chat
 * never opens without it for a frame. The picture and its look are separate
 * keys, so moving a slider doesn't rewrite the picture.
 */
const IMAGE_KEY = "feynest.wallpaper.image.v1";
const LOOK_KEY = "feynest.wallpaper.look.v1";

const MAX_CHARS = 450_000;
const STEPS = [
  { side: 1280, compress: 0.78 },
  { side: 960, compress: 0.68 },
  { side: 960, compress: 0.5 },
  { side: 720, compress: 0.45 },
];

let state: Wallpaper | null = null;
const listeners = new Set<() => void>();

function current(): Wallpaper {
  state ??= parseWallpaper(Settings.get(IMAGE_KEY), Settings.get(LOOK_KEY));
  return state;
}

function commit(patch: Partial<Wallpaper>): void {
  const next = { ...current(), ...patch };
  const { uri, ...look } = next;
  // Settings can't hold null: an empty string is "no picture".
  Settings.set({ [LOOK_KEY]: JSON.stringify(look), ...("uri" in patch ? { [IMAGE_KEY]: uri ?? "" } : {}) });
  state = next;
  for (const l of listeners) l();
}

const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => void listeners.delete(l);
};

export const useWallpaper = (): Wallpaper => useSyncExternalStore(subscribe, current, current);

const isShown = () => !!current().uri && !current().hidden;
/** Only whether there's one to show: a chat doesn't re-render for every slider move. */
export const useWallpaperShown = (): boolean => useSyncExternalStore(subscribe, isShown, isShown);

export const setWallpaperLook = (field: LookField, value: number) => commit({ [field]: clampLook(field, value) });
export const resetWallpaperLook = () => commit(DEFAULT_LOOK);
export const setWallpaperHidden = (hidden: boolean) => commit({ hidden });
export const removeWallpaper = () => commit(NO_WALLPAPER);

/** Whether what's being drawn sits on a wallpaper, for the few things that need their own backing there. */
export const OnWallpaper = createContext(false);
export const useOnWallpaper = (): boolean => useContext(OnWallpaper);

/** Picks a photo and makes it the wallpaper, keeping the look already set. False when the person cancels. */
export async function chooseWallpaper(): Promise<boolean> {
  const result = await ImagePicker.launchImageLibraryAsync({ mediaTypes: "images", quality: 1 });
  const photo = result.canceled ? null : result.assets[0];
  if (!photo) return false;
  const longest = Math.max(photo.width, photo.height);
  for (const step of STEPS) {
    const ctx = ImageManipulator.manipulate(photo.uri);
    if (longest > step.side) ctx.resize(photo.width >= photo.height ? { width: step.side } : { height: step.side });
    const image = await ctx.renderAsync();
    const out = await image.saveAsync({ format: SaveFormat.JPEG, compress: step.compress, base64: true });
    if (out.base64 && out.base64.length <= MAX_CHARS) {
      commit({ uri: `data:image/jpeg;base64,${out.base64}`, width: out.width, height: out.height, hidden: false });
      return true;
    }
  }
  throw new Error("That photo is too detailed to save. Try another one.");
}
