import * as Haptics from "expo-haptics";
import { AppState } from "react-native";

/**
 * Feynest's haptic grammar for a conversation's lifecycle. One place, so the
 * whole chat speaks with one restrained voice:
 *
 * - `launch`    you sent something            (light impact, the composer owns it)
 * - `accepted`  the Mac took it               (selection tick, the lightest there is)
 * - `answer`    the reply starts arriving      (soft impact)
 * - `attention` an approval or question lands  (medium impact)
 * - `complete`  a long run finished            (success notification)
 * - `detent`    a gesture crossed its detent   (light impact, swipe-to-quote)
 *
 * Signals the person didn't cause themselves (`accepted`, `answer`, `attention`,
 * `complete`) never fire while the app is in the background, and never closer
 * together than `QUIET_MS`, so a busy multi-agent run can't turn into a buzz.
 */
export type HapticBeat = "launch" | "accepted" | "answer" | "attention" | "complete" | "detent";

const QUIET_MS = 650;
let lastAmbient = 0;

const AMBIENT: ReadonlySet<HapticBeat> = new Set(["accepted", "answer", "attention", "complete"]);

export function haptic(beat: HapticBeat): void {
  if (AMBIENT.has(beat)) {
    if (AppState.currentState !== "active") return;
    const now = Date.now();
    // An attention beat matters more than a tick that just happened; everything else waits its turn.
    if (now - lastAmbient < QUIET_MS && beat !== "attention") return;
    lastAmbient = now;
  }
  switch (beat) {
    case "launch":
    case "detent":
      void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
      return;
    case "accepted":
      void Haptics.selectionAsync();
      return;
    case "answer":
      void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Soft);
      return;
    case "attention":
      void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
      return;
    case "complete":
      void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
      return;
  }
}

/** A turn this long or longer earns the `complete` beat when it settles. */
export const LONG_RUN_MS = 20_000;
