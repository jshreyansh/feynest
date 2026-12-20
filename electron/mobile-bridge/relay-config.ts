/**
 * Where the Feynest relay lives (relay/ in this repo, on Cloudflare).
 * FEYNEST_RELAY_URL points a Mac at another one, such as your own. Setting it
 * to an empty string turns the phone link off.
 */

import type { RelayConfig } from "../../shared/mobile-protocol";

/** The Feynest relay on Cloudflare. A custom domain can replace this later. */
const DEFAULT_RELAY_URL = "https://feynest-relay.jshreyansh34.workers.dev";

export function relayConfig(env: NodeJS.ProcessEnv = process.env): RelayConfig | null {
  const url = (env.FEYNEST_RELAY_URL ?? DEFAULT_RELAY_URL).trim();
  if (!/^https:\/\/[^\s/]+/.test(url)) return null;
  return { url: url.replace(/\/+$/, "") };
}
