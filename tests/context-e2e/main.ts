import { app, BrowserWindow, ipcMain } from "electron";
import { EventEmitter } from "node:events";
import { PassThrough, Writable } from "node:stream";
import type { ChildProcessWithoutNullStreams } from "node:child_process";
import { ChatEngine } from "../../electron/manager-chat/chat-engine";
import { registerContextIpc } from "../../electron/manager-chat/context-ipc";
import { chatModeStore } from "../../electron/manager-chat/chat-modes";
import path from "node:path";
import fs from "node:fs";
const trace = (s: string) => fs.appendFileSync(process.env.QA_USER_DATA! + "/trace.log", s + "\n");
trace("module loaded");
app.setPath("userData", process.env.QA_USER_DATA!);
class NativeFixture extends EventEmitter {
  stdout = new PassThrough(); stderr = new PassThrough();
  n = 0;
  stdin = new Writable({ write: (chunk, _enc, done) => {
    for (const line of String(chunk).split("\n").filter(Boolean)) {
      const m = JSON.parse(line);
      if (m.type === "control_request" && m.request?.subtype === "initialize") {
        this.print({ type: "control_response", response: { request_id: m.request_id, subtype: "success", response: { commands: [{ name: "compact" }] } } });
        this.print({ type: "system", subtype: "init", session_id: "qa-native", slash_commands: ["compact"] });
      }
      if (m.type === "user") {
        const compact = JSON.stringify(m.message.content).includes("/compact");
        if (compact) this.print({ type: "system", subtype: "status", status: "compacting" });
        setTimeout(() => {
          if (compact) this.print({ type: "system", subtype: "compact_boundary", compact_metadata: { trigger: "manual", pre_tokens: 400_000 } });
          this.print({ type: "assistant", message: { id: `m${++this.n}`, model: "claude", content: [{ type: "text", text: compact ? "Compacted" : "Fixture task done" }], usage: { input_tokens: 2, cache_read_input_tokens: compact ? 3000 : 400_000, cache_creation_input_tokens: 0, output_tokens: 10 } } });
          this.print({ type: "result", subtype: "success", modelUsage: { claude: { contextWindow: 1_000_000 } } });
        }, 100);
      }
    }
    done();
  } });
  print(value: unknown) { this.stdout.write(JSON.stringify(value) + "\n"); }
  kill() { this.emit("exit", 0); return true; }
}
trace("before ready");
void app.whenReady().then(async () => {
trace("ready");
const qaWindow = new BrowserWindow({ width: 900, height: 550, webPreferences: { preload: process.env.QA_PRELOAD!, contextIsolation: true, nodeIntegration: false } });
const engine = new ChatEngine({ spawn: () => new NativeFixture() as unknown as ChildProcessWithoutNullStreams,
  prepare: async () => ({ command: "fixture", bridgeArgs: [], env: {} }), modes: chatModeStore(path.join(process.env.QA_USER_DATA!, "chat-modes.json")),
  onEvent: (id, event) => { if (!qaWindow.isDestroyed()) qaWindow.webContents.send("chat:events", [{ terminalId: id, event }]); } });
registerContextIpc(ipcMain, engine, (event) => event.sender === qaWindow.webContents && event.senderFrame === qaWindow.webContents.mainFrame);
ipcMain.handle("chat:start", async (_event, req) => { await engine.start(req); return { ok: true }; });
ipcMain.handle("chat:send", (_event, id, text) => engine.send(id, text));
ipcMain.handle("chat:snapshot", (_event, id) => ({ running: engine.isRunning(id), sessionId: engine.sessionIdOf(id), events: engine.snapshot(id) }));
ipcMain.handle("chat:stop", (_event, id) => engine.stop(id));
app.on("before-quit", () => engine.stopAll());
trace("window created");
await qaWindow.loadURL(process.env.QA_URL!);
trace("page loaded");

});
