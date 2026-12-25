import { ORB_PALETTES, palettes } from "../theme";
import { useCompanionLight } from "./useStage";
import { VoiceOrb } from "./VoiceOrb";

/** The companion's one light: obsidian and silver. */
export const SILVER = ORB_PALETTES.obsidian;

/**
 * Your companion, doing what it's really doing: at rest unless a conversation
 * is open. `seamless` melts it into a dark background, for the big stage.
 */
export function LiveCompanion({ size, seamless }: { size: number; seamless?: boolean }) {
  const state = useCompanionLight();
  // Dark glass whatever the phone's setting.
  return <VoiceOrb state={state} size={size} palette={SILVER} c={palettes.dark} seamless={seamless} />;
}
