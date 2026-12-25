import { useGlasses } from "../../voice/glassesSession";
import { stageOf, type OrbState, type Stage } from "../../voice/stageState";
import { needsFaceId, useFocusedAsk } from "./AskCard";

/** What the conversation is doing, for the avatar and the words beside it. */
export function useStage(): Stage {
  const mode = useGlasses((v) => v.mode);
  const phase = useGlasses((v) => v.phase);
  const muted = useGlasses((v) => v.muted);
  const onHold = useGlasses((v) => v.onHold);
  const { ask } = useFocusedAsk();
  return stageOf({ mode, phase, muted, onHold }, ask?.kind === "approval" && !needsFaceId(ask));
}

/** What its light does: at rest unless a conversation is open. */
export function useCompanionLight(): OrbState {
  const live = useGlasses((v) => v.live);
  const working = useGlasses((v) => v.toolActivity !== null);
  const { orb } = useStage();
  if (!live) return "idle";
  // A running tool is its thinking light, unless it's talking or waiting for your word.
  return working && (orb === "idle" || orb === "listening") ? "thinking" : orb;
}
