import * as Application from "expo-application";
import * as Device from "expo-device";
import { useSyncExternalStore } from "react";
import { nativeKeys } from "../../modules/feynest-keys";
import { MultiHostManager, type MultiLinkState } from "./multiHostManager";

/** The multi-device manager coordinating all paired Macs for this iPhone. */
let manager: MultiHostManager | null = null;

export function macLink(): MultiHostManager {
  manager ??= new MultiHostManager({ keys: nativeKeys, deviceName: Device.deviceName ?? "iPhone", pushSandbox: false });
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
