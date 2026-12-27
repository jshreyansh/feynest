import * as Application from "expo-application";
import * as Device from "expo-device";
import { useSyncExternalStore } from "react";
import { Settings } from "react-native";
import { nativeKeys } from "../../modules/feynest-keys";
import { MultiHostManager, type MultiLinkState } from "./multiHostManager";
import type { SendCacheStore } from "./sendCache";
import type { UsageCacheStore } from "./usageCache";

/** In the phone's own settings, which are read synchronously: Usage never opens without it for a frame. */
const inSettings = (name: string): UsageCacheStore & SendCacheStore => {
  const key = (macId: string) => `feynest.${name}.v1.${macId}`;
  return {
    read: (macId) => {
      const saved: unknown = Settings.get(key(macId));
      return typeof saved === "string" && saved ? saved : null;
    },
    write: (macId, sealed) => Settings.set({ [key(macId)]: sealed }),
    // Settings can't hold null: an empty string is "nothing".
    clear: (macId) => Settings.set({ [key(macId)]: "" }),
  };
};
const usageCache: UsageCacheStore = inSettings("usage");
const sendCache: SendCacheStore = inSettings("sends");

/** The multi-device manager coordinating all paired Macs for this iPhone. */
let manager: MultiHostManager | null = null;

export function macLink(): MultiHostManager {
  manager ??= new MultiHostManager({ keys: nativeKeys, deviceName: Device.deviceName ?? "iPhone", pushSandbox: false, usageCache, sendCache });
  return manager;
}

/** Development builds talk to Apple's test push service; TestFlight and the App Store to the real one. */
export async function pushSandbox(): Promise<boolean> {
  try {
    return (await Application.getIosPushNotificationServiceEnvironmentAsync()) === "development";
  } catch {
    return false;
  }
}

export function useLink<T>(select: (s: MultiLinkState) => T): T {
  const m = macLink();
  return useSyncExternalStore(m.subscribe, () => select(m.getState()));
}
