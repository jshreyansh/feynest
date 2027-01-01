import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { DEFAULT_MENU_LABELS, MENU_VIEWS, readNativeMenuState, type NativeMenuCommand, type NativeMenuState } from "../shared/native-menu";
import { workdeskMenu } from "../electron/workdesk-menu";
import { en } from "../src/i18n/en";
import { zh } from "../src/i18n/zh";

const state: NativeMenuState = {
  workdesks: [{ id: "one", name: "First" }, { id: "two", name: "Research & Craft" }],
  activeWorkdeskId: "two",
  labels: DEFAULT_MENU_LABELS,
};
const rows = (value: NativeMenuState = state) => workdeskMenu(value, () => {}, () => {}).submenu as Electron.MenuItemConstructorOptions[];

describe("native workdesk menu", () => {
  it("checks exactly the active workdesk and reflects rename, addition, removal and switch", () => {
    const desks = rows().filter((r) => r.type === "radio");
    assert.deepEqual(desks.map((r) => [r.label, r.checked]), [["First", false], [process.platform === "darwin" ? "Research & Craft" : "Research && Craft", true]]);
    const changed = rows({ ...state, activeWorkdeskId: "three", workdesks: [{ id: "two", name: "Renamed" }, { id: "three", name: "New" }] }).filter((r) => r.type === "radio");
    assert.deepEqual(changed.map((r) => [r.label, r.checked]), [["Renamed", false], ["New", true]]);
  });
  it("routes every native action as a fixed command and keeps Open Folder as its existing action", () => {
    const commands: NativeMenuCommand[] = [];
    let folders = 0;
    const menu = workdeskMenu(state, (command) => commands.push(command), () => { folders++; }).submenu as Electron.MenuItemConstructorOptions[];
    for (const row of menu) row.click?.({} as never, undefined, {} as never);
    assert.equal(folders, 1);
    assert.deepEqual(commands, [
      { kind: "switch-workdesk", id: "one" }, { kind: "switch-workdesk", id: "two" }, { kind: "new-workdesk" },
      ...MENU_VIEWS.map((view) => ({ kind: "view", view })),
      { kind: "new-task" }, { kind: "command-palette" }, { kind: "settings" },
    ]);
    // Renderer shortcuts stay with the renderer; duplicates are display-only.
    assert.ok(menu.filter((row) => row.accelerator).every((row) => row.registerAccelerator === false));
  });
  it("validates bounded workdesk and translated-label payloads", () => {
    assert.deepEqual(readNativeMenuState(state), state);
    for (const value of [null, {}, { ...state, activeWorkdeskId: "missing" }, { ...state, workdesks: [state.workdesks[0], state.workdesks[0]] }, { ...state, labels: {} }, { ...state, workdesks: [{ id: "one", name: "bad\nlabel" }] }, { ...state, workdesks: Array(501).fill(state.workdesks[0]) }]) {
      assert.equal(readNativeMenuState(value), null);
    }
  });
  it("keeps English and Chinese menu labels complete and localized", () => {
    for (const labels of [en.nativeMenu, zh.nativeMenu]) {
      assert.deepEqual(Object.keys(labels).sort(), Object.keys(DEFAULT_MENU_LABELS).sort());
      assert.ok(readNativeMenuState({ ...state, labels }));
    }
    assert.equal(workdeskMenu({ ...state, labels: zh.nativeMenu }, () => {}, () => {}).label, "工作台");
  });
});
