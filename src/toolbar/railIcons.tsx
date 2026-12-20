import { useId } from "react";
import { Activity, BarChart3, Brain } from "lucide-react";

/**
 * The left rail's own glyphs (T-29), drawn on lucide's 24px grid at the rail's
 * one size and stroke so they sit beside the lucide Brain and Activity
 * without looking borrowed. Each draws its own page: a side panel holding a
 * list, the manager's chat (the crown is how Feynest marks the manager, as on
 * its Activity entries), and the board of work to be checked off.
 *
 * The two panel switches (Navigator, Manager chat) say they're open by
 * filling in, as VS Code's sidebar button and Apple's outline/fill symbols
 * do: the panel beside the rail already shows it, so the icon only agrees.
 * Both faces are drawn and cross-faded (.tc-rail-faces).
 */

export const RAIL_ICON_SIZE = 18;
export const RAIL_ICON_STROKE = 1.7;

function Glyph({ children, className }: { children: React.ReactNode; className?: string }) {
  return (
    <svg
      className={className}
      width={RAIL_ICON_SIZE}
      height={RAIL_ICON_SIZE}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={RAIL_ICON_STROKE}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      {children}
    </svg>
  );
}

/** A switch's two faces, outline (closed) and filled (open), cross-faded. */
function SwitchFaces({ open, outline, filled }: { open: boolean; outline: React.ReactNode; filled: React.ReactNode }) {
  return (
    <span className="tc-rail-faces" data-open={open ? "" : undefined}>
      <Glyph className="tc-rail-face-out">{outline}</Glyph>
      <Glyph className="tc-rail-face-fill">{filled}</Glyph>
    </span>
  );
}

/** A side panel with a list in it: chats, folders, files. Open, its column fills. */
export function NavigatorIcon({ open = false }: { open?: boolean }) {
  return (
    <SwitchFaces
      open={open}
      outline={
        <>
          <rect x="3" y="3.5" width="18" height="17" rx="2.5" />
          <path d="M10 3.5v17M5.6 8h1.8M5.6 11.5h1.8M5.6 15h1.8" />
        </>
      }
      filled={
        <>
          <path d="M5.5 3.5H10v17H5.5A2.5 2.5 0 0 1 3 18V6a2.5 2.5 0 0 1 2.5-2.5z" fill="currentColor" />
          <rect x="3" y="3.5" width="18" height="17" rx="2.5" />
          <path d="M10 3.5v17" />
        </>
      }
    />
  );
}

const BUBBLE = "M3 6a2.5 2.5 0 0 1 2.5-2.5h13A2.5 2.5 0 0 1 21 6v8.5a2.5 2.5 0 0 1-2.5 2.5H10.5L6 20.5V17h-.5A2.5 2.5 0 0 1 3 14.5z";
export const CROWN = "M7.6 13.2 7 8.4l2.9 2L12 6.9l2.1 3.5 2.9-2-.6 4.8z";

/**
 * A speech bubble wearing the manager's crown. Open, the bubble fills and the
 * crown is cut out of it (a mask, so the rail's glass shows through).
 */
export function ManagerChatIcon({ open = false }: { open?: boolean }) {
  const mask = `tc-crown-${useId().replace(/[^a-zA-Z0-9_-]/g, "")}`;
  return (
    <SwitchFaces
      open={open}
      outline={
        <>
          <path d={BUBBLE} />
          <path d={CROWN} fill="currentColor" strokeWidth={0.8} />
        </>
      }
      filled={
        <>
          <defs>
            <mask id={mask} maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24">
              <rect x="0" y="0" width="24" height="24" fill="white" />
              <path d={CROWN} fill="black" stroke="black" strokeWidth={0.8} />
            </mask>
          </defs>
          <path d={BUBBLE} fill="currentColor" mask={`url(#${mask})`} />
        </>
      }
    />
  );
}

/** A clipboard with a tick. The board's outline breaks under the clip, so nothing has to paint over it. */
export function TasksIcon() {
  return (
    <Glyph>
      <path d="M8.5 4.5H7A2.5 2.5 0 0 0 4.5 7v12A2.5 2.5 0 0 0 7 21.5h10a2.5 2.5 0 0 0 2.5-2.5V7A2.5 2.5 0 0 0 17 4.5h-1.5" />
      <rect x="8.5" y="2.5" width="7" height="4" rx="1.3" />
      <path d="M8.5 13.5l2.3 2.3L15.5 11" />
    </Glyph>
  );
}

export function MemoryIcon() {
  return <Brain size={RAIL_ICON_SIZE} strokeWidth={RAIL_ICON_STROKE} aria-hidden="true" />;
}

/** The approved Artifacts rail mark: one solid diamond. */
export function ArtifactsIcon() {
  return (
    <svg width={RAIL_ICON_SIZE} height={RAIL_ICON_SIZE} viewBox="0 0 16 16" fill="currentColor" aria-hidden="true">
      <path d="M8 1.5 14.5 8 8 14.5 1.5 8z" />
    </svg>
  );
}

export function ActivityIcon() {
  return <Activity size={RAIL_ICON_SIZE} strokeWidth={RAIL_ICON_STROKE} aria-hidden="true" />;
}

export function UsageIcon() {
  return <BarChart3 size={RAIL_ICON_SIZE} strokeWidth={RAIL_ICON_STROKE} aria-hidden="true" />;
}

/** The canvas: cards laid out freely. */
export function CanvasModeIcon() {
  return (
    <Glyph>
      <rect x="2.5" y="4" width="8" height="6" rx="1.5" />
      <rect x="13.5" y="9" width="8" height="6" rx="1.5" />
      <rect x="5" y="15" width="7" height="5" rx="1.5" />
    </Glyph>
  );
}

/** The grid: the same cards in rows. */
export function GridModeIcon() {
  return (
    <Glyph>
      <rect x="3" y="3" width="7" height="7" rx="1.5" />
      <rect x="14" y="3" width="7" height="7" rx="1.5" />
      <rect x="3" y="14" width="7" height="7" rx="1.5" />
      <rect x="14" y="14" width="7" height="7" rx="1.5" />
    </Glyph>
  );
}
