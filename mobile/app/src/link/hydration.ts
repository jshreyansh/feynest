/** A live relay can still have an offline Mac: only that Mac can hydrate views. */
export function isHydrating(loaded: boolean, kind: string, macOnline: boolean, includeIdle = false): boolean {
  return !loaded && (kind === "connecting" || (kind === "live" && macOnline) || (includeIdle && kind === "idle"));
}

export const MAC_AWAY_GUIDANCE = "Open Feynest on your Mac and unlock it, then tap Refresh. If it stays away while your Mac is online, check the phone link in Mac Settings. Re-pair from Devices only if your phone is no longer listed.";
