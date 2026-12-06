import { useT } from "../i18n/useT";
import { useWorkdeskViewStore } from "../stores/workdeskViewStore";
import { showGridOnFocusedNode, showOpenNodeOnCanvas } from "../workdesk/workdeskModeSwitch";
import { useShortcutStore, formatShortcut } from "../stores/shortcutStore";
import { CanvasModeIcon, GridModeIcon } from "./railIcons";

const platform = window.feynest?.app.platform ?? "darwin";
const isMac = platform === "darwin";

/**
 * Canvas or Grid, at the foot of the left rail (T-29): both always in view,
 * the one you're in lit, a thumb sliding between them. The old single button
 * showed the mode it would switch *to*, so it never said where you were.
 * Either way keeps you on the node you're on (workdeskModeSwitch.ts).
 *
 * Zoom, Fit and Focus adjust the canvas you're looking at, so they live with
 * the board's tools at the bottom right (board/BoardChrome.tsx ZoomPill).
 */
export function ViewControls() {
  const t = useT();
  const grid = useWorkdeskViewStore((s) => s.mode) === "grid";
  const keys = formatShortcut(useShortcutStore((s) => s.shortcuts.toggleWorkdeskView), isMac);
  return (
    <div className="tc-rail-seg" role="group" aria-label={t.nav_view_switch}>
      <span aria-hidden="true" className="tc-rail-seg-thumb" data-second={grid ? "" : undefined} />
      <button
        type="button"
        aria-pressed={!grid}
        title={`${t.workdesk_view_canvas} (${keys})`}
        aria-label={t.workdesk_view_canvas}
        onClick={() => grid && void showOpenNodeOnCanvas()}
      >
        <CanvasModeIcon />
      </button>
      <button
        type="button"
        aria-pressed={grid}
        title={`${t.workdesk_view_grid} (${keys})`}
        aria-label={t.workdesk_view_grid}
        onClick={() => !grid && showGridOnFocusedNode()}
      >
        <GridModeIcon />
      </button>
    </div>
  );
}
