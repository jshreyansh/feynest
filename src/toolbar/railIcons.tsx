import { PebbleIcon } from "../icons/pebbles/PebbleIcon";

/**
 * The left rail's marks are Pebbles (icons/pebbles): each a small coloured
 * object that previews its job on hover and answers a click. They replaced
 * the line glyphs, which said "open" by filling in; a Pebble is already
 * filled, so the rail's own highlight (data-lit) says what's showing.
 */

export const RAIL_ICON_SIZE = 20;

/** The manager's crown as a path, for marks drawn in one colour (ManagerMark). */
export const CROWN = "M7.6 13.2 7 8.4l2.9 2L12 6.9l2.1 3.5 2.9-2-.6 4.8z";

export function NavigatorIcon() {
  return <PebbleIcon name="navigator" size={RAIL_ICON_SIZE} />;
}

/** The workdesk manager: a crown on a cushion, its three jewels the agents. */
export function ManagerChatIcon({ notify }: { notify?: number }) {
  return <PebbleIcon name="manager" size={RAIL_ICON_SIZE} notify={notify} />;
}

export function TasksIcon({ notify }: { notify?: number }) {
  return <PebbleIcon name="tasks" size={RAIL_ICON_SIZE} notify={notify} />;
}

export function MemoryIcon({ notify }: { notify?: number }) {
  return <PebbleIcon name="memory" size={RAIL_ICON_SIZE} notify={notify} />;
}

export function ArtifactsIcon({ notify }: { notify?: number }) {
  return <PebbleIcon name="artifacts" size={RAIL_ICON_SIZE} notify={notify} />;
}

export function UsageIcon({ notify }: { notify?: number }) {
  return <PebbleIcon name="usage" size={RAIL_ICON_SIZE} notify={notify} />;
}

export function HubIcon({ notify }: { notify?: number }) {
  return <PebbleIcon name="hub" size={RAIL_ICON_SIZE} notify={notify} />;
}

export function SettingsIcon() {
  return <PebbleIcon name="settings" size={RAIL_ICON_SIZE} />;
}

/** Leaving desk: solid duotone cloud carrying work away while you're out. */
export function LeavingDeskIcon() {
  return <PebbleIcon name="away" size={RAIL_ICON_SIZE} />;
}

/** The canvas: cards laid out freely, a wire between them. */
export function CanvasModeIcon() {
  return <PebbleIcon name="canvas" size={RAIL_ICON_SIZE} />;
}

/** The grid: one pane stepping through the cells. */
export function GridModeIcon() {
  return <PebbleIcon name="grid" size={RAIL_ICON_SIZE} />;
}
