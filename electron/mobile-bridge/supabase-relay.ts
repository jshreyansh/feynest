/**
 * The relay between the Mac and its phones: one Supabase Realtime broadcast
 * channel per Mac, named by the Mac's relay secret (shared only through the
 * pairing QR code). No sign-in: the client uses the relay project's public
 * key. Nothing on the channel is stored, and everything after pairing is
 * sealed end to end, so the relay only ever carries locked boxes.
 */

import { createClient, type RealtimeChannel, type SupabaseClient } from "@supabase/supabase-js";
import { macTopic, type MobileWire, type RelayConfig, type RelayState } from "../../shared/mobile-protocol";

export type { RelayState };

export interface RelayDeps {
  config: () => RelayConfig | null;
  relaySecret: string;
  onWire: (wire: unknown) => void;
  onState?: (state: RelayState) => void;
  log?: (line: string) => void;
}

export class SupabaseRelay {
  private client: SupabaseClient | null = null;
  private channel: RealtimeChannel | null = null;
  private state: RelayState = "off";

  constructor(private readonly deps: RelayDeps) {}

  get current(): RelayState {
    return this.state;
  }

  private set(state: RelayState): void {
    if (this.state === state) return;
    this.state = state;
    this.deps.onState?.(state);
  }

  async start(): Promise<void> {
    await this.stop();
    const config = this.deps.config();
    if (!config) return this.set("not_configured");
    this.set("connecting");
    this.client ??= createClient(config.url, config.key, {
      auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
    });
    const channel = this.client.channel(macTopic(this.deps.relaySecret), { config: { broadcast: { self: false } } });
    channel.on("broadcast", { event: "to_mac" }, (message) => this.deps.onWire(message.payload));
    channel.subscribe((status, err) => {
      if (status === "SUBSCRIBED") this.set("live");
      else if (status === "CHANNEL_ERROR" || status === "TIMED_OUT") {
        this.deps.log?.(`[mobile] relay ${status}${err ? `: ${err.message}` : ""}`);
        this.set("error");
      } else if (status === "CLOSED") this.set("off");
    });
    this.channel = channel;
  }

  send(wire: MobileWire): void {
    const channel = this.channel;
    if (!channel || this.state !== "live") return;
    void channel.send({ type: "broadcast", event: "to_phone", payload: wire }).catch((err: unknown) => {
      this.deps.log?.(`[mobile] send failed: ${err instanceof Error ? err.message : String(err)}`);
    });
  }

  async stop(): Promise<void> {
    const channel = this.channel;
    this.channel = null;
    if (channel) await this.client?.removeChannel(channel);
    this.set("off");
  }
}
