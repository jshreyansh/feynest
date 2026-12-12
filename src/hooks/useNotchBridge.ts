import { useEffect } from "react";
import { focusCanvasNode } from "../board/canvasGuide";
import { usePreferencesStore } from "../stores/preferencesStore";

/**
 * Main-window bridge for Feynest Notch Island (T-103):
 * - Syncs `notchPrefs` to the main process Notch controller
 * - Focuses terminal or browser tiles when jumping from the Notch
 */
export function useNotchBridge(): void {
  const notchPrefs = usePreferencesStore((s) => s.notchPrefs);

  useEffect(() => {
    void window.feynest?.notch?.configure(notchPrefs);
  }, [notchPrefs]);

  useEffect(() => {
    const api = window.feynest?.notch;
    if (!api) return;

    const unsubJump = api.onJump((target) => {
      if (target.kind === "browser") {
        focusCanvasNode({ id: target.cardId, kind: "browser", mode: "open" });
      } else if (target.kind === "terminal") {
        focusCanvasNode({ id: target.terminalId, kind: "terminal", mode: "open" });
      }
    });

    return () => {
      unsubJump();
    };
  }, []);
}
