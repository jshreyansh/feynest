#!/usr/bin/env node
// T-62: drives the isolated app panel.mjs started, then takes a screenshot.
//
//   node eval/memory/compounding/prove/panel-shot.mjs <run> <name> [--w 1600] [--h 1000] [--js "<expression>"] [--key Tab]...
//
// Each --js runs in the page (awaited) before the shot, and each --key is a
// real key press (Tab, Shift+Tab, Enter, Escape, ArrowDown, ...), in order; a
// short pause after each lets React settle. Screenshots go to <run>/screenshots/<name>.png.
import fs from "node:fs";
import path from "node:path";

const [run, name, ...rest] = process.argv.slice(2);
if (!run || !name) throw new Error("usage: panel-shot.mjs <run> <name> [--w N] [--h N] [--js expr]...");
const { cdpPort, vitePort } = JSON.parse(fs.readFileSync(path.join(run, "ports.json"), "utf8"));
let w = 1600, h = 1000;
const scripts = [];
for (let i = 0; i < rest.length; i += 2) {
  if (rest[i] === "--w") w = Number(rest[i + 1]);
  else if (rest[i] === "--h") h = Number(rest[i + 1]);
  else if (rest[i] === "--js") scripts.push({ js: rest[i + 1] });
  else if (rest[i] === "--key") scripts.push({ key: rest[i + 1] });
}
const list = await (await fetch(`http://127.0.0.1:${cdpPort}/json/list`)).json();
const target = list.find((x) => x.url.includes(`:${vitePort}`) && x.type === "page");
const ws = new WebSocket(target.webSocketDebuggerUrl);
await new Promise((r, j) => { ws.onopen = r; ws.onerror = j; });
let id = 0;
const pending = new Map();
ws.onmessage = (m) => { const d = JSON.parse(m.data); if (pending.has(d.id)) { pending.get(d.id)(d); pending.delete(d.id); } };
const send = (method, params = {}) => new Promise((r) => { id += 1; pending.set(id, r); ws.send(JSON.stringify({ id, method, params })); });
const pause = (ms) => new Promise((r) => setTimeout(r, ms));

await send("Emulation.setDeviceMetricsOverride", { width: w, height: h, deviceScaleFactor: 2, mobile: false });
await pause(400);
const KEYS = { Tab: 9, Enter: 13, Escape: 27, ArrowDown: 40, ArrowUp: 38, " ": 32 };
for (const step of scripts) {
  if (step.key) {
    const shift = step.key.startsWith("Shift+");
    const key = shift ? step.key.slice(6) : step.key;
    const base = { key, code: key === " " ? "Space" : key, windowsVirtualKeyCode: KEYS[key], modifiers: shift ? 8 : 0 };
    await send("Input.dispatchKeyEvent", { type: "keyDown", ...base, ...(key === "Enter" ? { text: "\r" } : key === " " ? { text: " " } : {}) });
    await send("Input.dispatchKeyEvent", { type: "keyUp", ...base });
    await pause(150);
    continue;
  }
  const expression = step.js;
  const r = await send("Runtime.evaluate", { expression: `(async () => { ${expression} })()`, awaitPromise: true, returnByValue: true });
  if (r.result?.exceptionDetails) console.error("script failed:", r.result.exceptionDetails.exception?.description ?? r.result.exceptionDetails.text);
  else if (r.result?.result?.value !== undefined) console.log(JSON.stringify(r.result.result.value));
  await pause(500);
}
await pause(400);
const shot = await send("Page.captureScreenshot", { format: "png" });
fs.mkdirSync(path.join(run, "screenshots"), { recursive: true });
const file = path.join(run, "screenshots", `${name}.png`);
fs.writeFileSync(file, Buffer.from(shot.result.data, "base64"));
console.log(file);
await send("Emulation.clearDeviceMetricsOverride");
ws.close();
