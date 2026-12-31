#!/usr/bin/env node
/**
 * The packaged app, as people get it, with three agents writing: does it
 * start, draw their chats, and keep answering? Its own home, data folder and
 * keychain stand-in, a fake `claude`, so it never touches the installed app.
 *
 *   node eval/perf/packaged-smoke.mjs <path to Feynest.app>
 */
import fs from "node:fs";
import path from "node:path";
import { execFileSync, spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { createHarness, processes, checks, wait, until } from "./harness.mjs";
import { evaluate, freePort } from "../../tests/browser-e2e/lib.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const bundle = path.resolve(process.argv[2]);
const h = createHarness("packaged-smoke");
const { check, failed } = checks();
let app;
const limit = setTimeout(() => { console.error("Stopped at the 100 s limit"); end(1); }, 100_000);
async function end(code) {
  clearTimeout(limit);
  if (app) { try { process.kill(-app.pid, "SIGTERM"); } catch {} await wait(3000); try { process.kill(-app.pid, "SIGKILL"); } catch {} }
  if (code === 0) fs.rmSync(h.RUN, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 }); else console.log("logs:", h.logs);
  process.exit(code);
}
try {
  h.makeRepo();
  fs.writeFileSync(path.join(h.home, ".local/bin/claude"), `#!/bin/sh\nexec ${JSON.stringify(process.execPath)} ${JSON.stringify(path.join(HERE, "fake-streaming-claude.mjs"))} "$@"\n`, { mode: 0o755 });
  fs.mkdirSync(path.join(h.home, "Library", "Application Support"), { recursive: true });
  const port = await freePort();
  const log = fs.openSync(path.join(h.logs, "app.log"), "a");
  const env = { ...process.env, HOME: h.home, CFFIXED_USER_HOME: h.home, FEYNEST_SKIP_LOCK: "1", FEYNEST_NO_TELEMETRY: "1", PATH: `${path.join(h.home, ".local/bin")}:${process.env.PATH}` };
  app = spawn(path.join(bundle, "Contents/MacOS/Feynest"), [`--user-data-dir=${h.userData}`, "--use-mock-keychain", `--remote-debugging-port=${port}`], { detached: true, stdio: ["ignore", log, log], env });
  const ui = (x) => evaluate(port, "index.html", x);
  await until("the window", () => ui("!!window.__tcApi").catch(() => false), 60_000, 500);
  const portFile = path.join(h.home, ".feynest", "port");
  await until("the API", () => fs.existsSync(portFile), 30_000);
  const [apiPort, , auth] = fs.readFileSync(portFile, "utf8").trim().split("\n");
  h.conn = { apiPort, auth };
  h.ui = ui;
  check("it started, with its own data", true, await ui("location.href"));
  const cwd = await h.addFolder();
  await ui(`(() => { [...document.querySelectorAll("button")].find((e) => /skip setup/i.test(e.textContent))?.click(); return 1; })()`);
  const ids = [];
  for (let i = 0; i < 3; i++) {
    ids.push(await h.newTerminal(cwd));
    const r = await ui(`window.__tcApi.mobileStartChat(${JSON.stringify(ids[i])}).then((r) => { (window.__r ??= []).push(r); return r; })`);
    check(`chat ${i + 1} opened`, r?.ok === true, r);
  }
  const say = (id, text) => ui(`window.feynest.chat.send(${JSON.stringify(id)}, ${JSON.stringify(text)}).then(() => 1)`);
  const quiet = (id) => until("the turn over", () => ui(`window.feynest.chat.snapshot(${JSON.stringify(id)}).then((s) => s.events.at(-1)?.kind === "turn_ended" || s.events.slice(-3).some((e) => e.kind === "turn_ended"))`), 20_000, 200);
  for (const id of ids) { await say(id, "tools 150 2000"); await quiet(id); }
  const shown = () => ui(`document.querySelectorAll("[data-msg-id]").length`);
  check("the chats are drawn", (await shown()) >= 6, await shown());
  const windowPid = processes(new RegExp(h.userData)).filter((p) => /--type=renderer/.test(p.command)).sort((a, b) => b.rssMb - a.rssMb)[0].pid;
  const cpu = () => execFileSync("ps", ["-o", "time=", "-p", String(windowPid)], { encoding: "utf8" }).trim().split(":").reduce((s, x) => s * 60 + Number(x), 0);
  const letters = () => ui(`document.body.innerText.length`);
  const before = await letters();
  for (const id of ids) await say(id, "stream 30 9");
  await wait(800);
  await ui(`(() => { window.__long = []; new PerformanceObserver((l) => l.getEntries().forEach((e) => window.__long.push(Math.round(e.duration)))).observe({ entryTypes: ["longtask"] }); return 1; })()`);
  // Beside it, outside the app: how long the Mac itself holds a program up.
  const probe = spawn(process.execPath, [path.join(HERE, "stall-probe.mjs")], { stdio: ["ignore", "pipe", "ignore"] });
  let probed = "";
  probe.stdout.on("data", (d) => (probed += d));
  await until("the probe", () => probed.includes("ready"), 5000, 20);
  // One connection kept open, so only the window's own answer is timed.
  const target = (await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()).find((t) => t.url.includes("index.html"));
  const ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((r) => (ws.onopen = r));
  const ask = () => new Promise((r) => { ws.onmessage = r; ws.send(JSON.stringify({ id: 1, method: "Runtime.evaluate", params: { expression: "1" } })); });
  const slow = [];
  const c0 = cpu(), t0 = performance.now();
  let slowest = 0;
  while (performance.now() - t0 < 7000) { const t = performance.now(); await ask(); const took = performance.now() - t; slowest = Math.max(slowest, took); if (took > 100) slow.push([Math.round(t - t0), Math.round(took)]); await wait(50); }
  const used = Math.round(((cpu() - c0) / ((performance.now() - t0) / 1000)) * 100);
  ws.close();
  probe.kill("SIGTERM");
  await new Promise((r) => probe.on("close", r));
  console.log("slow answers [at, took]", JSON.stringify(slow), "long tasks", await ui("JSON.stringify(window.__long)"), "mac", probed.split("\n")[1]);
  check("3 agents writing: window under 60%", used < 60, `${used}%`);
  check("3 agents writing: answers within 100 ms", slowest <= 100, `${Math.round(slowest)} ms`);
  for (const id of ids) await quiet(id);
  check("their text shows", (await letters()) - before > 1000, (await letters()) - before);
  const text = fs.readFileSync(path.join(h.logs, "app.log"), "utf8");
  check("no uncaught error in its log", !/Uncaught|EPIPE|TypeError|ReferenceError/.test(text));
  await end(failed().length ? 1 : 0);
} catch (error) { console.error(error); await end(1); }
