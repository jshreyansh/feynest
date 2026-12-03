import { app, BrowserWindow, ipcMain, webContents, Menu } from "electron";
import { createMenu } from "../../electron/menu";
import { isSelectAllShortcutInput, routeSelectAll } from "../../electron/select-all-shortcut";

app.setPath("userData", process.env.QA_USER_DATA!);
await app.whenReady();
const win = new BrowserWindow({
  width: 900, height: 650,
  webPreferences: { webviewTag: true, preload: process.env.QA_PRELOAD },
});
createMenu(win, { reloadWindow() {} });
win.webContents.on("before-input-event", (event, input) => {
  if (!isSelectAllShortcutInput(input)) return;
  event.preventDefault();
  routeSelectAll(win.webContents, webContents.getFocusedWebContents());
});
ipcMain.handle("qa:menu-select-all", () => {
  Menu.getApplicationMenu()!.items.find(item => item.label === "Edit")!
    .submenu!.items.find(item => item.label === "Select All")!.click();
});
const guest = `<body><p id="prose" tabindex="0">Browser page selection</p><input id="field" value="Browser field selection"><iframe srcdoc="<input id='nested' value='Nested frame selection'>"></iframe></body>`;
await win.loadURL(`data:text/html,${encodeURIComponent(`
  <style>body{font:16px sans-serif} webview{display:flex;height:380px;border:1px solid #888}</style>
  <h1>Select All focus fixture</h1>
  <input id="address" value="Address bar selection">
  <textarea id="composer">Composer selection</textarea>
  <div id="editor" contenteditable="true">Editable selection</div>
  <textarea id="terminal" class="xterm-helper-textarea">Terminal helper</textarea>
  <webview src="data:text/html,${encodeURIComponent(guest)}"></webview>
`)}`);
