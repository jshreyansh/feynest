import * as Application from "expo-application";
import * as Device from "expo-device";
import { useSyncExternalStore } from "react";
import { nativeKeys } from "../../modules/feynest-keys";
import { MacLink, type LinkState } from "./macLink";

/** The one link this app holds to its Mac. */
let link: MacLink | null = null;

export function macLink(): MacLink {
  link ??= new MacLink({ keys: nativeKeys, deviceName: Device.deviceName ?? "iPhone", pushSandbox: false });
  return link;
}

/** Development builds talk to Apple's test push service; TestFlight and the App Store to the real one. */
export async function pushSandbox(): Promise<boolean> {
  try {
    return (await Application.getIosPushNotificationServiceEnvironmentAsync()) === "development";
  } catch {
    return false;
  }
}

export function useLink<T>(select: (s: LinkState) => T): T {
  const l = macLink();
  return useSyncExternalStore(l.subscribe, () => select(l.getState()));
}
