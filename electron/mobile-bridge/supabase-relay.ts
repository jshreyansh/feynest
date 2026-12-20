/**
 * The relay between the Mac and its phones: one private Supabase Realtime
 * broadcast channel per Mac. Only the account that registered the Mac can
 * join it (supabase/migrations/*_mobile_relay.sql), nothing on it is stored,
 * and everything after pairing is sealed end to end anyway.
 */

import type { RealtimeChannel, SupabaseClient } from "@supabase/supabase-js";
import { macTopic, type MobileWire, type RelayState } from "../../shared/mobile-protocol";

export type { RelayState };

export interface RelayDeps {
  client: () => SupabaseClient | null;
  macId: string;
  macName: () => string;
  onWire: (wire: unknown) => void;
  onState?: (state: RelayState) => void;
  log?: (line: string) => void;
}

export class SupabaseRelay {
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
    const client = this.deps.client();
    if (!client) return this.set("signed_out");
    const { data } = await client.auth.getSession();
    if (!data.session) return this.set("signed_out");
    this.set("connecting");
    // The Mac's row is what lets this account, and only it, join the channel.
    const { error } = await client.from("mobile_macs").upsert({ mac_id: this.deps.macId, name: this.deps.macName(), updated_at: new Date().toISOString() });
    if (error) {
      this.deps.log?.(`[mobile] couldn't register this Mac: ${error.message}`);
      return this.set("error");
    }
    await client.realtime.setAuth(data.session.access_token);
    const channel = client.channel(macTopic(this.deps.macId), { config: { private: true, broadcast: { self: false } } });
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
    if (channel) await this.deps.client()?.removeChannel(channel);
    this.set("off");
  }
}
