import { customAgentDockId, isBuiltInDockId, profileDockId, type DockId } from "../stores/dockStore";

/**
 * What's open on the workdesk, by the rail icon it belongs to. Pure, so it's
 * tested without a DOM.
 */

export interface OpenTerminal {
  id: string;
  type: string;
  profileId?: string;
  customAgentId?: string;
  minimized?: boolean;
  stashed?: boolean;
}

/**
 * Each icon's open terminals and chats, in tile order. One started from a
 * profile is listed under its agent and under the profile. The manager has a
 * button of its own, so it's in neither.
 */
export function openByIcon(terminals: readonly OpenTerminal[], managerId: string | null): Map<DockId, string[]> {
  const out = new Map<DockId, string[]>();
  const add = (icon: DockId, id: string) => {
    const list = out.get(icon);
    if (list) list.push(id);
    else out.set(icon, [id]);
  };
  for (const terminal of terminals) {
    if (terminal.id === managerId || terminal.minimized || terminal.stashed) continue;
    if (terminal.customAgentId) add(customAgentDockId(terminal.customAgentId), terminal.id);
    else if (isBuiltInDockId(terminal.type)) add(terminal.type, terminal.id);
    if (terminal.profileId) add(profileDockId(terminal.profileId), terminal.id);
  }
  return out;
}

/**
 * Icons to show although they aren't pinned: something of theirs is open, and
 * no pinned icon lists it already. They go when it closes.
 */
export function openNotPinned(open: ReadonlyMap<DockId, readonly string[]>, pinned: readonly DockId[], browsers: number): DockId[] {
  const reached = new Set(pinned.flatMap((icon) => open.get(icon) ?? []));
  const out: DockId[] = [];
  for (const [icon, ids] of open) {
    if (pinned.includes(icon) || icon.startsWith("profile:")) continue;
    if (ids.some((id) => !reached.has(id))) out.push(icon);
  }
  if (browsers > 0 && !pinned.includes("browser")) out.push("browser");
  return out;
}
