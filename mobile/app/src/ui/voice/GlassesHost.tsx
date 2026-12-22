import { useEffect } from "react";
import { glassesSession } from "../../voice/glassesSession";
import { VoiceStage } from "./VoiceStage";

/** Voice for the whole app: watches every Mac for asks, and holds the one voice stage, above any screen. */
export function GlassesHost() {
  useEffect(() => {
    const session = glassesSession();
    session.start();
    return () => session.stop();
  }, []);
  return <VoiceStage />;
}
