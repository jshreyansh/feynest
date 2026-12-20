/**
 * Where the Feynest relay lives (relay/ in this repo, on Cloudflare).
 * FEYNEST_RELAY_URL points a Mac at another one, such as your own. With
 * neither set, the phone link stays off and Settings says the relay isn't
 * set up.
 */

import type { RelayConfig } from "../../shared/mobile-protocol";

/** Filled in once the relay is deployed. */
const DEFAULT_RELAY_URL = "";

export function relayConfig(env: NodeJS.ProcessEnv = process.env): RelayConfig | null {
  const url = (env.FEYNEST_RELAY_URL ?? DEFAULT_RELAY_URL).trim();
  if (!/^https:\/\/[^\s/]+/.test(url)) return null;
  return { url: url.replace(/\/+$/, "") };
}
