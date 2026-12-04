import { app, BrowserWindow } from "electron";
app.setPath("userData", process.env.QA_USER_DATA!);
void app.whenReady().then(async () => {
  const win = new BrowserWindow({ width: 1000, height: 850, webPreferences: { contextIsolation: true } });
  await win.loadURL(process.env.QA_URL!);
});
