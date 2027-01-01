import { app, Menu, BrowserWindow, dialog, ipcMain, shell, webContents } from "electron";
import os from "node:os";
import { workdeskMenu } from "./workdesk-menu";
import { DEFAULT_MENU_LABELS, type NativeMenuCommand, type NativeMenuState } from "../shared/native-menu";
import { openBugReportWithFallback } from "./bug-reports/ipc";
import { routeSelectAll } from "./select-all-shortcut";

export { buildDeadWindowGitHubUrl, openBugReportWithFallback } from "./bug-reports/ipc";

export interface MenuActions {
  /** Loads the window's page again; agents keep running (main.ts reloadWindow). */
  reloadWindow: () => void;
  /** Optional custom handler for Help → Report a problem… */
  reportProblem?: () => void;
}

export function createMenu(mainWindow: BrowserWindow, actions: MenuActions, state?: NativeMenuState) {
  const isMac = process.platform === "darwin";
  const isDev = !!process.env.VITE_DEV_SERVER_URL;

  const send = (command: NativeMenuCommand) => {
    if (!mainWindow.isDestroyed() && !mainWindow.webContents.isDestroyed()) mainWindow.webContents.send("menu:command", command);
  };
  const openFolder = async () => {
    const result = await dialog.showOpenDialog(mainWindow, { properties: ["openDirectory"] });
    if (!result.canceled && result.filePaths.length > 0 && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send("menu:open-folder", result.filePaths[0]);
    }
  };
  const settings: Electron.MenuItemConstructorOptions = {
    label: (state?.labels ?? DEFAULT_MENU_LABELS).settings,
    accelerator: "CmdOrCtrl+,",
    // The existing renderer binding owns the key (and toggles Settings).
    registerAccelerator: false,
    click: () => send({ kind: "settings" }),
  };

  const template: Electron.MenuItemConstructorOptions[] = [
    ...(isMac
      ? [
          {
            label: app.name,
            submenu: [
              { role: "about" as const },
              { type: "separator" as const },
              settings,
              { type: "separator" as const },
              { role: "hide" as const },
              { role: "hideOthers" as const },
              { role: "unhide" as const },
              { type: "separator" as const },
              { role: "quit" as const },
            ],
          },
        ]
      : []),
    {
      label: "File",
      submenu: [
        {
          label: (state?.labels ?? DEFAULT_MENU_LABELS).openFolder,
          accelerator: "CmdOrCtrl+O",
          click: openFolder,
        },
        { type: "separator" as const },
        isMac ? { role: "close" as const } : { role: "quit" as const },
      ],
    },
    workdeskMenu(state, send, () => { void openFolder(); }),
    {
      label: "Edit",
      submenu: [
        { role: "undo" as const },
        { role: "redo" as const },
        { type: "separator" as const },
        { role: "cut" as const },
        { role: "copy" as const },
        { role: "paste" as const },
        {
          label: "Select All",
          accelerator: "CmdOrCtrl+A",
          click: () => {
            routeSelectAll(mainWindow.webContents, webContents.getFocusedWebContents());
          },
        },
      ],
    },
    {
      label: "View",
      submenu: [
        ...(isDev
          ? [
              { role: "reload" as const },
              { role: "forceReload" as const },
              { role: "toggleDevTools" as const },
              { type: "separator" as const },
            ]
          : []),
        // Keep View menu zoom items clickable, while letting the renderer's
        // Cmd+= / Cmd+- / Cmd+0 handler route zoom cleanly to Chat text size,
        // Browser pages, or Canvas zoom without macOS stealing the keys.
        { role: "resetZoom" as const, registerAccelerator: false },
        { role: "zoomIn" as const, registerAccelerator: false },
        { role: "zoomOut" as const, registerAccelerator: false },
        { type: "separator" as const },
        { role: "togglefullscreen" as const },
      ],
    },
    {
      label: "Window",
      role: "window" as const,
      submenu: [
        { role: "minimize" as const },
        { role: "zoom" as const },
        { type: "separator" as const },
        {
          // For a window that went blank or stopped drawing. Agents keep
          // running and the page reattaches to them.
          label: "Reload",
          click: () => actions.reloadWindow(),
        },
        ...(isMac
          ? [{ type: "separator" as const }, { role: "front" as const }]
          : []),
      ],
    },
    {
      label: "Help",
      role: "help" as const,
      submenu: [
        {
          label: "Report a problem…",
          click: () => {
            if (actions.reportProblem) {
              actions.reportProblem();
              return;
            }
            const osVersion =
              typeof process.getSystemVersion === "function"
                ? process.getSystemVersion()
                : os.release();
            void openBugReportWithFallback({
              mainWindow,
              ipcMain,
              openExternal: (url) => shell.openExternal(url),
              appVersion: app.getVersion(),
              osVersion,
            });
          },
        },
      ],
    },
  ];

  const menu = Menu.buildFromTemplate(template);
  Menu.setApplicationMenu(menu);
}
