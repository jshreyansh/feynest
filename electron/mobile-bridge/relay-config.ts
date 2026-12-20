/**
 * Where the phone relay lives. It is a Supabase project used only for
 * Realtime broadcast: no tables, no accounts, no sign-in. Its key is the
 * project's public (publishable) key, which is safe to ship in the app.
 *
 * FEYNEST_RELAY_URL and FEYNEST_RELAY_KEY point a Mac at another project.
 * With neither set and no default here, the phone link stays off and Settings
 * says the relay isn't set up.
 */

import type { RelayConfig } from "../../shared/mobile-protocol";

const DEFAULT_RELAY: RelayConfig = {
  url: "",
  key: "",
};

export function relayConfig(env: NodeJS.ProcessEnv = process.env): RelayConfig | null {
  const url = (env.FEYNEST_RELAY_URL ?? DEFAULT_RELAY.url).trim();
  const key = (env.FEYNEST_RELAY_KEY ?? DEFAULT_RELAY.key).trim();
  if (!/^https:\/\/[^\s/]+/.test(url) || !key) return null;
  return { url: url.replace(/\/+$/, ""), key };
}
