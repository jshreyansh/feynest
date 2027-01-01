import type { MenuItemConstructorOptions } from "electron";
import { DEFAULT_MENU_LABELS, MENU_VIEWS, type NativeMenuCommand, type NativeMenuState } from "../shared/native-menu";

/** Pure menu builder: actions are always fixed callbacks, never renderer code. */
export function workdeskMenu(
  state: NativeMenuState | undefined,
  send: (command: NativeMenuCommand) => void,
  openFolder: () => void,
): MenuItemConstructorOptions {
  const labels = state?.labels ?? DEFAULT_MENU_LABELS;
  return {
    label: labels.workdesk,
    submenu: [
      ...(state?.workdesks ?? []).map((desk): MenuItemConstructorOptions => ({
        label: process.platform === "darwin" ? desk.name : desk.name.replace(/&/g, "&&"),
        // Radio semantics keep a click on the active workdesk checked.
        type: "radio",
        checked: desk.id === state?.activeWorkdeskId,
        click: () => send({ kind: "switch-workdesk", id: desk.id }),
      })),
      ...(state?.workdesks.length ? [{ type: "separator" as const }] : []),
      { label: labels.newWorkdesk, click: () => send({ kind: "new-workdesk" }) },
      { label: labels.openFolder, accelerator: "CmdOrCtrl+O", registerAccelerator: false, click: openFolder },
      { type: "separator" },
      ...MENU_VIEWS.map((view) => ({ label: labels[view], click: () => send({ kind: "view" as const, view }) })),
      { type: "separator" },
      { label: labels.newTask, click: () => send({ kind: "new-task" }) },
      { label: labels.commandPalette, click: () => send({ kind: "command-palette" }) },
      { label: labels.settings, accelerator: "CmdOrCtrl+,", registerAccelerator: false, click: () => send({ kind: "settings" }) },
    ],
  };
}
