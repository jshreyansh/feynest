import type { AudioRoute } from "../../modules/feynest-voice/bridge";
import type { GlassesView } from "./glassesSession";

/** What the voice stage and its pill show, from the session's view. Pure (no React Native). */

export type OrbState = "idle" | "connecting" | "listening" | "thinking" | "speaking" | "confirming" | "muted" | "hold";

export interface Stage {
  orb: OrbState;
  /** Under the orb. */
  label: string;
  /** In the pill: one or two words. */
  short: string;
}

type StageView = Pick<GlassesView, "mode" | "phase" | "muted" | "onHold">;

const CONFIRM: Stage = { orb: "confirming", label: "Say “confirm” to allow", short: "Confirm" };

/** `permission`: a permission that can be allowed by voice is on the line. */
export function stageOf(v: StageView, permission: boolean): Stage {
  if (v.onHold) return { orb: "hold", label: "On hold", short: "On hold" };
  const live = v.mode === "realtime";
  switch (v.phase) {
    case "off":
      return { orb: "idle", label: "Ended", short: "Ended" };
    case "connecting":
      return { orb: "connecting", label: "Connecting", short: "Connecting" };
    case "thinking":
      return { orb: "thinking", label: "Thinking", short: "Thinking" };
    case "sending":
      return { orb: "thinking", label: "One moment", short: "Sending" };
    case "speaking":
      return { orb: "speaking", label: "Speaking", short: "Speaking" };
    case "confirming":
      // Apple's: your own words, read back before they're sent.
      return live ? CONFIRM : { orb: "listening", label: "Say “send” or “cancel”", short: "Listening" };
    case "listening":
      if (live && v.muted) return { orb: "muted", label: "Muted", short: "Muted" };
      if (!live && permission) return CONFIRM;
      return { orb: "listening", label: "Listening", short: "Listening" };
    case "ready":
      return { orb: "idle", label: "Tap the mic to talk", short: "Ready" };
  }
}

export interface MicButton {
  icon: "mic" | "micOff" | "stop";
  label: string;
  on: boolean;
  disabled: boolean;
}

export function micButtonOf(v: StageView): MicButton {
  if (v.mode === "realtime") {
    return { icon: v.muted ? "micOff" : "mic", label: v.muted ? "Unmute" : "Mute", on: v.muted, disabled: v.phase === "connecting" || v.phase === "off" };
  }
  const listening = v.phase === "listening" || v.phase === "confirming";
  if (listening) return { icon: "stop", label: "Done talking", on: true, disabled: false };
  if (v.phase === "speaking") return { icon: "stop", label: "Stop speaking", on: false, disabled: false };
  return { icon: "mic", label: "Talk", on: false, disabled: v.phase === "off" || v.phase === "sending" };
}

/** The route's name, or the phone's when this build can't tell. */
export const routeName = (route: AudioRoute | null): string => route?.name || "iPhone";
